import { assert } from '../packages/ecs/dist/esm/index.js';

import { contactGeometry, MAX_EXTENT } from './spatial-contact.mjs';
import { CELLS_PER_UNIT } from './spatial-grid.mjs';
import { PackedMembership } from './spatial-index.mjs';

export const QUIET_TICKS = 8;
const SLEEP_SPEED_SQUARED = 0.03 ** 2;
const WAKE_SPEED = 0.08;

const wakeBank = (buffer, count) => ({
	depth: new Float64Array(buffer, 0, count),
	other: new Uint32Array(buffer, count * 8, count),
	next: new Int32Array(buffer, count * 12, count)
});

export const makeSleep = (spec, grid, BufferType, owner) => {
	assert(grid.slabDepth >= 2, 'Sleeping grids require slabs at least two planes deep');

	const count = spec.entityCount;
	const index = new PackedMembership({ leaves: grid.cells }, count, BufferType, owner);
	let pending;
	const state = {
		index,
		drainChanges() {
			const cells = index.drainChanges();
			if (pending || cells) {
				const delta = { buffers: pending, cells };
				pending = undefined;
				return delta;
			}
		},
		applyChanges({ buffers, cells }) {
			if (buffers) {
				const [flags, velocities, headBuffer, local, remote, bounds] = buffers;
				state.asleep = new Uint8Array(flags, 0, count);
				state.quiet = new Uint8Array(flags, count, count);
				state.vx = new Float32Array(velocities, 0, count);
				state.vy = new Float32Array(velocities, count * 4, count);
				state.vz = new Float32Array(velocities, count * 8, count);
				state.heads = new Int32Array(headBuffer);
				state.home = wakeBank(local, count);
				state.remote = wakeBank(remote, count);
				state.bounds = new Float32Array(bounds);
			}
			if (cells) {
				index.applyChanges(cells);
			}
		}
	};
	if (owner) {
		pending = [count * 2, count * 12, grid.slabs * 8, count * 16, count * 16, grid.cells * 7 * 4]
			.map((bytes) => new BufferType(bytes));
		state.applyChanges({ buffers: pending });
		state.active = new Uint32Array(count);
		state.activeRows = new Uint32Array(count);
		state.woken = new Uint32Array(count);
		state.activeCount = state.wokenCount = 0;
		state.groupSize = 0;
		state.frames = [];
	}
	return state;
};

export const seedSleep = (sleep, spec, grid, side) => {
	const { source } = grid;
	for (let slot = 0; slot < spec.entityCount; slot++) {
		sleep.asleep[slot] = Number((slot * spec.awakePercent) % 100 >= spec.awakePercent);
	}
	if (spec.payload !== 'wake') {
		return;
	}
	// A row of touching bodies represents a resting contact group; the first
	// active body is launched into it on the first step.
	const groupSize = Math.min(48, spec.entityCount - 1, Math.floor((side - 1) / (2 * MAX_EXTENT)));
	const boundary = grid.slabDepth / CELLS_PER_UNIT;
	sleep.groupSize = groupSize;
	for (let slot = 0; slot <= groupSize; slot++) {
		source.x[slot] = slot === 0 ? 0.23 : 0.5 + (slot - 1) * (2 * MAX_EXTENT);
		source.y[slot] = 0.3;
		source.z[slot] = boundary + (slot === 0 ? -0.01 : 0.01);
		source.extent[slot] = MAX_EXTENT;
		sleep.asleep[slot] = Number(slot > 0);
	}
};

const addActive = (sleep, id) => {
	sleep.activeRows[id] = sleep.activeCount;
	sleep.active[sleep.activeCount++] = id;
};

const addSleeper = ({ index, bounds }, { source, cellBySlot }, id) => {
	const cell = cellBySlot[id];
	const at = cell * 7;
	const x = source.x[id];
	const y = source.y[id];
	const z = source.z[id];
	const extent = source.extent[id];
	if (index.headers[cell * 3 + 1] === 0) {
		bounds[at] = bounds[at + 1] = x;
		bounds[at + 2] = bounds[at + 3] = y;
		bounds[at + 4] = bounds[at + 5] = z;
		bounds[at + 6] = extent;
	} else {
		bounds[at] = Math.min(bounds[at], x);
		bounds[at + 1] = Math.max(bounds[at + 1], x);
		bounds[at + 2] = Math.min(bounds[at + 2], y);
		bounds[at + 3] = Math.max(bounds[at + 3], y);
		bounds[at + 4] = Math.min(bounds[at + 4], z);
		bounds[at + 5] = Math.max(bounds[at + 5], z);
		bounds[at + 6] = Math.max(bounds[at + 6], extent);
	}
	// Removal can leave a conservative superset. Reuse it until the cell empties.
	index.add(cell, id);
};

export const indexSleep = (sleep, grid) => {
	for (const id of grid.packed.slot) {
		if (sleep.asleep[id]) {
			addSleeper(sleep, grid, id);
		} else {
			addActive(sleep, id);
		}
	}
	sleep.initialAwake = sleep.activeCount;
};

export const updateQuiet = (sleep, id, vx, vy, vz) => {
	if (vx * vx + vy * vy + vz * vz < SLEEP_SPEED_SQUARED) {
		if (sleep.quiet[id] < QUIET_TICKS) {
			sleep.quiet[id]++;
		}
	} else {
		sleep.quiet[id] = 0;
	}
};

const scanSleepingPairSpans = (grid, sleep, start, end, from, to, bound, bank, head) => {
	const { packed, local, normal, source, totals } = grid;
	const { index: { slots }, vx, vy, vz, heads, bounds } = sleep;
	const { x: sx, y: sy, z: sz, extent: se, box: sb } = source;
	let overlaps = 0;
	let contacts = 0;
	let candidates = 0;
	for (let a = start; a < end; a++) {
		const id = packed.slot[a];
		const ax = packed.x[a];
		const ay = packed.y[a];
		const az = packed.z[a];
		const extent = packed.extent[a];
		if (to - from >= 4) {
			const reach = extent + bounds[bound + 6];
			if (ax - bounds[bound + 1] >= reach || ax - bounds[bound] <= -reach ||
				ay - bounds[bound + 3] >= reach || ay - bounds[bound + 2] <= -reach ||
				az - bounds[bound + 5] >= reach || az - bounds[bound + 4] <= -reach) {
				continue;
			}
		}
		candidates += to - from;
		const box = packed.box[a];
		const ux = vx[id];
		const uy = vy[id];
		const uz = vz[id];
		for (let b = from; b < to; b++) {
			const other = slots[b];
			const be = se[other];
			const radius = extent + be;
			const dx = ax - sx[other];
			if (Math.abs(dx) >= radius) {
				continue;
			}
			const dy = ay - sy[other];
			const dz = az - sz[other];
			if (Math.abs(dy) >= radius || Math.abs(dz) >= radius) {
				continue;
			}
			overlaps++;
			const bb = sb[other];
			const half = box === bb ? 0 : box ? extent : be;
			const previous = bank.depth[other];
			const depth = contactGeometry(normal, dx, dy, dz, radius, half, !box && !bb, id < other ? -1 : 1, previous);
			if (depth === 0) {
				continue;
			}
			contacts++;
			if (depth > local.depth[a] || (depth === local.depth[a] && other < local.other[a])) {
				setContact(local, a, other, depth);
			}
			if (depth < previous || (depth === previous && id >= bank.other[other]) ||
				ux * normal.x + uy * normal.y + uz * normal.z >= -WAKE_SPEED) {
				continue;
			}
			if (previous === 0) {
				bank.next[other] = heads[head];
				heads[head] = other;
			}
			setContact(bank, other, id, depth);
		}
	}
	totals.overlaps += overlaps;
	totals.contacts += contacts;
	totals.candidates += candidates;
};

export const scanSleep = (grid, sleep, slab) => {
	const { cellsPerAxis: size, slabDepth, plane, offsets, occupied, occupiedEnds, slabEnds, totals, stats } = grid;
	const { index: { headers }, heads } = sleep;
	const home = slab * 2;
	heads[home] = heads[home + 1] = -1;
	if (offsets[grid.cells] === grid.source.x.length || slabEnds[slab] === occupiedEnds[slab]) {
		return;
	}
	const z0 = slab * slabDepth;
	const z1 = Math.min(size, z0 + slabDepth);
	let candidates = 0;
	totals.overlaps = totals.contacts = totals.candidates = 0;
	for (let i = slabEnds[slab]; i < occupiedEnds[slab]; i++) {
		const cell = occupied[i];
		const z = (cell / plane) | 0;
		const localCell = cell - z * plane;
		const y = (localCell / size) | 0;
		const x = localCell - y * size;
		const start = offsets[cell];
		const end = offsets[cell + 1];
		const minX = Math.max(0, x - 1);
		const maxX = Math.min(size - 1, x + 1);
		for (let nz = Math.max(0, z - 1); nz <= Math.min(size - 1, z + 1); nz++) {
			// With slabs at least two planes deep, a sleeper can receive a
			// cross-slab contact from only one neighboring slab.
			const crosses = nz < z0 || nz >= z1;
			const bank = crosses ? sleep.remote : sleep.home;
			const head = home + Number(crosses);
			for (let ny = Math.max(0, y - 1); ny <= Math.min(size - 1, y + 1); ny++) {
				const base = ny * size + nz * plane;
				for (let nx = minX; nx <= maxX; nx++) {
					const neighbor = base + nx;
					const bucket = neighbor * 3;
					const count = headers[bucket + 1];
					if (count > 0) {
						const from = headers[bucket];
						candidates += (end - start) * count;
						scanSleepingPairSpans(grid, sleep, start, end, from, from + count, neighbor * 7, bank, head);
					}
				}
			}
		}
	}
	const at = slab * 5;
	stats[at] += totals.candidates;
	grid.pruned[slab] += candidates - totals.candidates;
	stats[at + 1] += totals.overlaps;
	stats[at + 2] += totals.contacts;
	stats[at + 4] = performance.timeOrigin + performance.now();
};

const setContact = (bank, row, other, depth) => {
	bank.depth[row] = depth;
	bank.other[row] = other;
};

export const wakeBodies = (sleep, grid, wakeEntity) => {
	const { home, remote, heads, asleep, index, quiet, woken, groupSize } = sleep;
	const packedCount = grid.offsets[grid.cells];
	sleep.wokenCount = 0;
	const wake = (id) => {
		if (!asleep[id]) {
			return;
		}
		const a = home.depth[id];
		const b = remote.depth[id];
		if (id > 0 && id <= groupSize && b > 0 && remote.other[id] === 0) {
			sleep.crossedImpact = true;
		}
		const bank = b > a || (a === b && remote.other[id] < home.other[id]) ? remote : home;
		const row = packedCount + sleep.wokenCount;
		assert(row < grid.rowBySlot.length, 'Wake contact ran past packed capacity');
		setContact(grid.local, row, bank.other[id], bank.depth[id]);
		grid.incoming.depth[row] = 0;
		grid.rowBySlot[id] = row;
		home.depth[id] = remote.depth[id] = 0;
		quiet[id] = asleep[id] = 0;
		index.remove(grid.cellBySlot[id], id);
		addActive(sleep, id);
		woken[sleep.wokenCount++] = id;
		wakeEntity(id);
	};
	for (let i = 0; i < heads.length; i++) {
		const bank = i % 2 === 0 ? home : remote;
		for (let id = heads[i]; id >= 0; id = bank.next[id]) {
			if (asleep[id] && id > 0 && id <= groupSize) {
				for (let member = 1; member <= groupSize; member++) {
					wake(member);
				}
				sleep.groupWoken = true;
			} else {
				wake(id);
			}
		}
	}
	return sleep.wokenCount;
};

export const settleBodies = (sleep, grid, draw, sleepEntity) => {
	const { active, activeRows, asleep, quiet, woken, wokenCount, groupSize } = sleep;
	for (let i = 0; i < wokenCount; i++) {
		draw.removeSleeper(woken[i]);
	}
	let slept = 0;
	const settle = (id) => {
		const at = activeRows[id];
		const moved = active[--sleep.activeCount];
		active[at] = moved;
		activeRows[moved] = at;
		asleep[id] = 1;
		addSleeper(sleep, grid, id);
		draw.addSleeper(id, grid.source);
		sleepEntity(id);
		slept++;
	};
	let groupQuiet = groupSize > 0;
	for (let id = 1; id <= groupSize; id++) {
		if (!asleep[id] && quiet[id] < QUIET_TICKS) {
			groupQuiet = false;
			break;
		}
	}
	for (let at = 0; at < sleep.activeCount;) {
		const id = active[at];
		if (id > 0 && id <= groupSize ? groupQuiet : quiet[id] >= QUIET_TICKS) {
			settle(id);
		} else {
			at++;
		}
	}
	return slept;
};
