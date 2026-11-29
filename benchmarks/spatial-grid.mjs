import { contactDepth, MAX_EXTENT } from './spatial-contact.mjs';

export const CELLS_PER_UNIT = 1 / (2 * MAX_EXTENT);

export const makeContactGrid = (count, side, BufferType = ArrayBuffer, owner = true, sleeping = false) => {
	const cellsPerAxis = Math.ceil(side * CELLS_PER_UNIT);
	const plane = cellsPerAxis ** 2;
	const cells = cellsPerAxis * plane;
	const fineSlabs = !sleeping && count > cells;
	const slabDepth = fineSlabs ? Math.max(1, Math.floor(cellsPerAxis / 64)) : Math.max(2, Math.floor(cellsPerAxis / 32));
	const slabs = Math.ceil(cellsPerAxis / slabDepth);
	let pending;
	const grid = {
		cellsPerAxis, plane, cells, slabDepth, slabs,
		drainChanges() {
			const buffers = pending;
			pending = undefined;
			return buffers;
		},
		applyChanges([positions, packed, index, local, incoming, stats, jobs]) {
			const floats = (buffer, fields) => Object.fromEntries(fields.map((field, column) => [
				field, new Float32Array(buffer, column * count * 4, count)
			]));
			const contacts = (buffer) => ({
				depth: new Float64Array(buffer, 0, count),
				other: new Uint32Array(buffer, count * 8, count)
			});
			grid.source = { ...floats(positions, ['x', 'y', 'z', 'extent']), box: new Uint8Array(positions, count * 16, count) };
			grid.packed = {
				...floats(packed, ['x', 'y', 'z', 'extent']),
				slot: new Uint32Array(packed, count * 16, count),
				box: new Uint8Array(packed, count * 20, count)
			};
			// Bodies woken during detection still use source positions for this tick.
			grid.responsePositions = sleeping ? grid.source : grid.packed;
			grid.offsets = new Uint32Array(index, 0, cells + 1);
			grid.cursors = new Uint32Array(index, (cells + 1) * 4, cells);
			grid.cellBySlot = new Uint32Array(index, (cells * 2 + 1) * 4, count);
			grid.rowBySlot = new Uint32Array(index, (cells * 2 + count + 1) * 4, count);
			grid.bySlab = new Uint32Array(index, (cells * 2 + count * 2 + 1) * 4, count);
			grid.slabEnds = new Uint32Array(index, (cells * 2 + count * 3 + 1) * 4, slabs + 1);
			grid.occupied = new Uint32Array(index, (cells * 2 + count * 3 + slabs + 2) * 4, count);
			grid.occupiedEnds = new Uint32Array(index, (cells * 2 + count * 4 + slabs + 2) * 4, slabs);
			grid.local = contacts(local);
			grid.incoming = contacts(incoming);
			grid.stats = new Float64Array(stats, 0, slabs * 5);
			grid.packStats = new Float64Array(stats, slabs * 5 * 8, slabs * 2);
			grid.pruned = new Float64Array(stats, slabs * 7 * 8, slabs);
			grid.packRanges = new Uint32Array(jobs, 0, (slabs + 1) * 2);
			grid.detectRanges = new Uint32Array(jobs, (slabs + 1) * 8, (slabs + 1) * 2);
			grid.jobCounts = new Uint32Array(jobs, (slabs + 1) * 16, 2);
		},
		normal: { x: 0, y: 0, z: 0 },
		totals: { overlaps: 0, contacts: 0, candidates: 0 }
	};
	if (owner) {
		pending = [count * 17, count * 21, (cells * 2 + count * 4 + slabs * 2 + 2) * 4, count * 12, count * 12,
			slabs * 8 * 8, (slabs + 1) * 16 + 8]
			.map((bytes) => new BufferType(bytes));
		grid.applyChanges(pending);
		grid.packRanges[1] = grid.detectRanges[1] = slabs;
		grid.order = new Uint32Array(count);
		grid.slabCursor = new Uint32Array(slabs);
		for (let slot = 0; slot < count; slot++) {
			grid.order[slot] = slot;
		}
	}
	return grid;
};

export const gridCell = (grid, x, y, z) =>
	(x * CELLS_PER_UNIT | 0) + (y * CELLS_PER_UNIT | 0) * grid.cellsPerAxis + (z * CELLS_PER_UNIT | 0) * grid.plane;

export const partitionGrid = (grid, active = grid.order, count = active.length, knownCells = false) => {
	const { slabEnds, slabCursor, bySlab, cellBySlot, slabDepth, plane, offsets, cells, source } = grid;
	const slabCells = slabDepth * plane;
	slabEnds.fill(0);
	if (!knownCells) {
		for (let i = 0; i < count; i++) {
			const slot = active[i];
			cellBySlot[slot] = gridCell(grid, source.x[slot], source.y[slot], source.z[slot]);
		}
	}
	for (let i = 0; i < count; i++) {
		slabEnds[((cellBySlot[active[i]] / slabCells) | 0) + 1]++;
	}
	for (let slab = 0; slab < slabCursor.length; slab++) {
		slabCursor[slab] = slabEnds[slab];
		slabEnds[slab + 1] += slabEnds[slab];
	}
	for (let i = 0; i < count; i++) {
		const slot = active[i];
		bySlab[slabCursor[(cellBySlot[slot] / slabCells) | 0]++] = slot;
	}
	offsets[cells] = count;
};

export const packSlab = (grid, slab) => {
	const { source, packed, offsets, cursors, cellBySlot, rowBySlot, plane, cells, slabDepth, slabEnds, bySlab, packStats,
		occupied, occupiedEnds } = grid;
	packStats[slab * 2] = performance.timeOrigin + performance.now();
	const { x, y, z, box, extent } = source;
	const { x: px, y: py, z: pz, box: kinds, extent: extents, slot: slots } = packed;
	const firstCell = slab * slabDepth * plane;
	const lastCell = Math.min(cells, firstCell + slabDepth * plane);
	const start = slabEnds[slab];
	const end = slabEnds[slab + 1];
	if (start === end) {
		offsets.fill(start, firstCell, lastCell);
		occupiedEnds[slab] = start;
		packStats[slab * 2 + 1] = performance.timeOrigin + performance.now();
		return;
	}
	cursors.fill(0, firstCell, lastCell);
	for (let i = start; i < end; i++) {
		cursors[cellBySlot[bySlab[i]]]++;
	}
	let out = start;
	let occupiedEnd = start;
	for (let cell = firstCell; cell < lastCell; cell++) {
		const count = cursors[cell];
		if (count > 0) {
			occupied[occupiedEnd++] = cell;
		}
		offsets[cell] = cursors[cell] = out;
		out += count;
	}
	occupiedEnds[slab] = occupiedEnd;
	const sorted = offsets[cells] > cells;
	if (sorted) {
		for (let i = start; i < end; i++) {
			const slot = bySlab[i];
			slots[cursors[cellBySlot[slot]]++] = slot;
		}
		// Consecutive cells along X then form a single sorted span.
		for (let i = start; i < occupiedEnd; i++) {
			const cell = occupied[i];
			const from = offsets[cell];
			const to = cursors[cell];
			for (let row = from + 1; row < to; row++) {
				const slot = slots[row];
				const center = x[slot];
				let at = row;
				while (at > from && x[slots[at - 1]] > center) {
					slots[at] = slots[at - 1];
					at--;
				}
				slots[at] = slot;
			}
		}
	}
	for (let i = start; i < end; i++) {
		const slot = sorted ? slots[i] : bySlab[i];
		const row = sorted ? i : cursors[cellBySlot[slot]]++;
		rowBySlot[slot] = row;
		px[row] = x[slot];
		py[row] = y[slot];
		pz[row] = z[slot];
		kinds[row] = box[slot];
		extents[row] = extent[slot];
		slots[row] = slot;
	}
	grid.local.depth.fill(0, start, end);
	grid.incoming.depth.fill(0, start, end);
	packStats[slab * 2 + 1] = performance.timeOrigin + performance.now();
};

export const packGrid = (grid, knownCells = false) => {
	partitionGrid(grid, grid.order, grid.order.length, knownCells);
	for (let slab = 0; slab < grid.slabs; slab++) {
		packSlab(grid, slab);
	}
};

const scanPairs = (grid, start, end, otherStart, otherEnd, sameRow, target, sorted) => {
	const { packed: { x, y, z, extent, box, slot }, local, totals } = grid;
	const { depth, other } = local;
	const { depth: targetDepth, other: targetOther } = target;
	let overlaps = 0;
	let contacts = 0;
	let candidates = 0;
	let lower = otherStart;
	let upper = otherStart;
	const sweep = sorted && (end - start) * (otherEnd - otherStart) >= 12;
	for (let a = start; a < end; a++) {
		const ax = x[a];
		if (sweep) {
			// Use the maximum reach along X to keep the window monotonic.
			// The exact extent tests still handle each surviving pair.
			while (lower < otherEnd && ax - x[lower] >= 2 * MAX_EXTENT) {
				lower++;
			}
			while (upper < otherEnd && ax - x[upper] > -2 * MAX_EXTENT) {
				upper++;
			}
		}
		const from = sameRow ? Math.max(a + 1, lower) : lower;
		const to = sweep ? upper : otherEnd;
		if (from >= to) {
			continue;
		}
		candidates += to - from;
		const ay = y[a];
		const az = z[a];
		const ae = extent[a];
		const ab = box[a];
		const aid = slot[a];
		const oldDepth = depth[a];
		const oldOther = other[a];
		let bestDepth = oldDepth;
		let bestOther = oldOther;
		for (let b = from; b < to; b++) {
			const be = extent[b];
			const radius = ae + be;
			const dz = Math.abs(az - z[b]);
			if (dz >= radius) {
				continue;
			}
			const dx = Math.abs(ax - x[b]);
			const dy = Math.abs(ay - y[b]);
			const separation = Math.max(dx, dy, dz);
			if (separation >= radius) {
				continue;
			}
			overlaps++;
			const bb = box[b];
			const half = ab === bb ? 0 : ab ? ae : be;
			const penetration = contactDepth(dx, dy, dz, separation, radius, half, !ab && !bb);
			if (penetration === 0) {
				continue;
			}
			contacts++;
			const bid = slot[b];
			const previous = targetDepth[b];
			if (penetration > bestDepth || (penetration === bestDepth && bid < bestOther)) {
				bestDepth = penetration;
				bestOther = bid;
			}
			if (penetration > previous || (penetration === previous && aid < targetOther[b])) {
				targetDepth[b] = penetration;
				targetOther[b] = aid;
			}
		}
		if (bestDepth !== oldDepth || bestOther !== oldOther) {
			depth[a] = bestDepth;
			other[a] = bestOther;
		}
	}
	totals.overlaps += overlaps;
	totals.contacts += contacts;
	totals.candidates += candidates;
};

export const detectSlab = (grid, slab) => {
	const { offsets, cellsPerAxis: size, plane, slabDepth, local, incoming, stats, totals, occupied, occupiedEnds, slabEnds } = grid;
	const z0 = slab * slabDepth;
	const z1 = Math.min(size, z0 + slabDepth);
	const statsIndex = slab * 5;
	const sorted = offsets[grid.cells] > grid.cells;
	totals.overlaps = totals.contacts = totals.candidates = 0;
	const startTime = performance.now();
	stats[statsIndex + 3] = performance.timeOrigin + startTime;
	let candidates = 0;
	for (let index = slabEnds[slab]; index < occupiedEnds[slab]; index++) {
		const cell = occupied[index];
		const z = (cell / plane) | 0;
		const localCell = cell - z * plane;
		const y = (localCell / size) | 0;
		const x = localCell - y * size;
		const nextBank = z + 1 < z1 ? local : incoming;
		const start = offsets[cell];
		const end = offsets[cell + 1];
		const count = end - start;
		const right = offsets[cell + (x + 1 < size ? 2 : 1)];
		if (right > start + 1) {
			candidates += count * ((count - 1) / 2 + right - end);
			scanPairs(grid, start, end, start, right, true, local, sorted);
		}
		// Forward neighbors form each unordered cell pair once. The only
		// cross-slab writes are into the next slab's separate incoming bank.
		for (let nz = z; nz <= z + 1 && nz < size; nz++) {
			const bank = nz === z ? local : nextBank;
			const minY = nz === z ? y + 1 : Math.max(0, y - 1);
			const maxY = Math.min(size - 1, y + 1);
			const minX = Math.max(0, x - 1);
			const maxX = Math.min(size - 1, x + 1);
			for (let ny = minY; ny <= maxY; ny++) {
				const base = ny * size + nz * plane;
				const from = offsets[base + minX];
				const to = offsets[base + maxX + 1];
				if (to > from) {
					candidates += count * (to - from);
					scanPairs(grid, start, end, from, to, false, bank, sorted);
				}
			}
		}
	}
	stats[statsIndex] = totals.candidates;
	grid.pruned[slab] = candidates - totals.candidates;
	stats[statsIndex + 1] = totals.overlaps;
	stats[statsIndex + 2] = totals.contacts;
	stats[statsIndex + 4] = performance.timeOrigin + performance.now();
};
