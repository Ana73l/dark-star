import {
	Entity, IS_WORKER, World, archetype, assert, component, f32, query, read, resource, system, tag, u32, write
} from '../packages/ecs/dist/esm/index.js';

import { createArenaRenderer } from './arena-renderer.mjs';
import { isSleepScene } from './matrix.mjs';
import { contactNormal, ContactSearch, NO_CONTACT } from './spatial-contact.mjs';
import { CELLS_PER_UNIT, detectSlab, gridCell, makeContactGrid, packGrid, packSlab, partitionGrid } from './spatial-grid.mjs';
import { makeTree } from './spatial-index.mjs';
import { makePartitionedSlabPhase, makeSlabPhase } from './spatial-jobs.mjs';
import { indexSleep, makeSleep, scanSleep, seedSleep, settleBodies, updateQuiet, wakeBodies } from './spatial-sleep.mjs';
import { random, seedBody, seedVelocity } from './spatial.mjs';

const stepSeconds = 1 / 60;

export const sceneSize = ({ entityCount, archetypeCount, payload }) => payload === 'density' || payload === 'sleep-density'
	? 16 * Math.cbrt(entityCount / 200_000)
	: makeTree(entityCount, archetypeCount).side;

const advance = (count, { slot }, position, velocity, grid, limit, travel, sleep) => {
	const { x: positionX, y: positionY, z: positionZ } = position;
	const { x: vx, y: vy, z: vz } = velocity;
	const { source: { x: sx, y: sy, z: sz }, cellBySlot } = grid;
	for (let row = 0; row < count; row++) {
		const id = slot[row];
		const x = positionX[row] + vx[row] * travel;
		const y = positionY[row] + vy[row] * travel;
		const z = positionZ[row] + vz[row] * travel;
		const px = Math.max(0, Math.min(limit, x));
		const py = Math.max(0, Math.min(limit, y));
		const pz = Math.max(0, Math.min(limit, z));
		sx[id] = positionX[row] = px;
		sy[id] = positionY[row] = py;
		sz[id] = positionZ[row] = pz;
		if (px !== x) {
			vx[row] *= -1;
		}
		if (py !== y) {
			vy[row] *= -1;
		}
		if (pz !== z) {
			vz[row] *= -1;
		}
		cellBySlot[id] = gridCell(grid, Math.fround(px), Math.fround(py), Math.fround(pz));
		if (sleep) {
			sleep.vx[id] = vx[row];
			sleep.vy[id] = vy[row];
			sleep.vz[id] = vz[row];
		}
	}
};

const bestContact = (local, incoming, row) => {
	const homeDepth = local.depth[row];
	const incomingDepth = incoming.depth[row];
	return incomingDepth > homeDepth || (homeDepth === incomingDepth && incoming.other[row] < local.other[row])
		? incoming : local;
};

const respond = (count, { slot }, { x: vx, y: vy, z: vz }, { count: hits }, grid, sleep) => {
	const { local, incoming, rowBySlot, packed, responsePositions, normal } = grid;
	const usePacked = responsePositions === packed;
	for (let row = 0; row < count; row++) {
		const id = slot[row];
		const index = rowBySlot[id];
		const best = bestContact(local, incoming, index);
		const depth = Math.fround(best.depth[index]);
		if (depth > 0) {
			const other = best.other[index];
			contactNormal(normal, responsePositions, usePacked ? index : id, usePacked ? rowBySlot[other] : other, id < other ? -1 : 1);
			const x = Math.fround(normal.x);
			const y = Math.fround(normal.y);
			const z = Math.fround(normal.z);
			const approach = vx[row] * x + vy[row] * y + vz[row] * z;
			const impulse = Math.min(depth, 0.16) - Math.min(0, approach) * 0.5;
			vx[row] = Math.max(-1, Math.min(1, vx[row] + x * impulse));
			vy[row] = Math.max(-1, Math.min(1, vy[row] + y * impulse));
			vz[row] = Math.max(-1, Math.min(1, vz[row] + z * impulse));
			hits[row]++;
		}
		if (sleep) {
			vx[row] *= 0.98;
			vy[row] *= 0.98;
			vz[row] *= 0.98;
			updateQuiet(sleep, id, vx[row], vy[row], vz[row]);
		}
	}
};

const makeDraw = (side, count, mixed) => {
	const vertices = new Float32Array(count * 3);
	const backend = createArenaRenderer(vertices);
	const lower = side * 0.2;
	const upper = side * 0.7;
	const first = Math.floor(lower * CELLS_PER_UNIT);
	const last = Math.floor(upper * CELLS_PER_UNIT);
	const scale = 2 / (upper - lower);
	const rows = mixed ? new Int32Array(count).fill(-1) : null;
	const slots = mixed ? new Uint32Array(count) : null;
	let sleepersVisible = 0;
	return {
		backend, visible: 0, frames: 0, extractMs: 0, drawMs: 0, searchMs: 0, packMs: 0,
		candidates: 0, overlaps: 0, actualPairs: 0, pruned: 0,
		addSleeper(slot, source) {
			const x = source.x[slot];
			const y = source.y[slot];
			if (this.visibleAt(x, y, source.z[slot])) {
				const row = sleepersVisible++;
				rows[slot] = row;
				slots[row] = slot;
				vertices[row * 3] = scale * (x - lower) - 1;
				vertices[row * 3 + 1] = scale * (y - lower) - 1;
				vertices[row * 3 + 2] = source.box[slot];
			}
		},
		removeSleeper(slot) {
			const row = rows[slot];
			if (row >= 0) {
				const last = --sleepersVisible;
				const moved = slots[last];
				slots[row] = moved;
				rows[moved] = row;
				rows[slot] = -1;
				vertices.copyWithin(row * 3, last * 3, (last + 1) * 3);
			}
		},
		draw({ source, packed: { x, y, z, box }, offsets, plane, cellsPerAxis, stats, packStats, pruned }, commonExtraction = false) {
			const start = performance.now();
			let offset = sleepersVisible * 3;
			if (commonExtraction) {
				for (let slot = 0; slot < count; slot++) {
					const px = source.x[slot];
					const py = source.y[slot];
					if (this.visibleAt(px, py, source.z[slot])) {
						vertices[offset++] = scale * (px - lower) - 1;
						vertices[offset++] = scale * (py - lower) - 1;
						vertices[offset++] = source.box[slot];
					}
				}
			} else {
				for (let cz = first; cz <= last; cz++) {
					for (let cy = first; cy <= last; cy++) {
						const base = cz * plane + cy * cellsPerAxis;
						const begin = offsets[base + first];
						const end = offsets[base + last + 1];
						for (let row = begin; row < end; row++) {
							const px = x[row];
							const py = y[row];
							const pz = z[row];
							if (px >= lower && px < upper && py >= lower && py < upper && pz >= lower && pz < upper) {
								vertices[offset++] = scale * (px - lower) - 1;
								vertices[offset++] = scale * (py - lower) - 1;
								vertices[offset++] = box[row];
							}
						}
					}
				}
			}
			const extracted = performance.now();
			this.visible = offset / 3;
			backend.draw(this.visible);
			this.extractMs += extracted - start;
			this.drawMs += performance.now() - extracted;
			this.frames++;
			let earliest = Infinity;
			let latest = -Infinity;
			for (let i = 0; i < stats.length; i += 5) {
				this.candidates += stats[i];
				this.overlaps += stats[i + 1];
				this.actualPairs += stats[i + 2];
				earliest = Math.min(earliest, stats[i + 3]);
				latest = Math.max(latest, stats[i + 4]);
			}
			this.searchMs += latest - earliest;
			for (const skipped of pruned) {
				this.pruned += skipped;
			}
			earliest = Infinity;
			latest = -Infinity;
			for (let i = 0; i < packStats.length; i += 2) {
				earliest = Math.min(earliest, packStats[i]);
				latest = Math.max(latest, packStats[i + 1]);
			}
			this.packMs += latest - earliest;
		},
		visibleAt(x, y, z) {
			return x >= lower && x < upper && y >= lower && y < upper && z >= lower && z < upper;
		},
		dispose: () => backend.dispose()
	};
};

export const seedPairSource = (source, spec, side) => {
	const next = random(0x4e6f6465);
	const { archetypeCount: variants, entityCount, payload } = spec;
	for (let slot = 0; slot < entityCount; slot++) {
		seedBody(source, slot, side, slot % variants, payload === 'combat' || payload === 'wake', next);
	}
};

const seed = (grid, spec, side, sleep) => {
	const { source, packed } = grid;
	const { archetypeCount: variants, entityCount } = spec;
	seedPairSource(source, spec, side);
	if (sleep) {
		seedSleep(sleep, spec, grid, side);
	}
	packGrid(grid);
	grid.order.set(packed.slot);
	if (sleep) {
		indexSleep(sleep, grid);
	}
	const counts = new Uint32Array(variants * (sleep ? 2 : 1));
	const groupOf = (slot) => slot % variants + (sleep?.asleep[slot] ? variants : 0);
	for (let slot = 0; slot < entityCount; slot++) {
		counts[groupOf(slot)]++;
	}
	const groups = Array.from(counts, (count) => new Uint32Array(count));
	counts.fill(0);
	for (const slot of packed.slot) {
		const group = groupOf(slot);
		groups[group][counts[group]++] = slot;
	}
	return groups;
};

const verifySleep = (grid, sleep, seen, tagged) => {
	const { asleep, active, activeCount, activeRows, index } = sleep;
	let sleepers = 0;
	for (const [count, bodies] of tagged) {
		for (let row = 0; row < count; row++) {
			const id = bodies.slot[row];
			assert(seen[id] === 1 && asleep[id] === 1, 'Sleeping tag and spatial state disagree');
			seen[id] = 2;
			sleepers++;
		}
	}
	for (let id = 0; id < asleep.length; id++) {
		if (asleep[id]) {
			const cell = grid.cellBySlot[id] * 3;
			const row = index.rows[id];
			assert(seen[id] === 2 && row < index.headers[cell + 1] && index.slots[index.headers[cell] + row] === id,
				'Sleeper is missing from its persistent cell');
		} else {
			assert(activeRows[id] < activeCount && active[activeRows[id]] === id, 'Awake body is missing from its dense list');
		}
	}
	assert(activeCount + sleepers === asleep.length, 'Sleeping and awake counts do not cover the world');
	if (sleep.groupSize > 0) {
		assert(sleep.groupWoken, 'The impact failed to wake the linked group');
	}
};

const verifyAndReport = (spec, grid, batches, draw, partitionTime, run, sleep, tagged) => {
	const { entityCount } = spec;
	let checksum = 0;
	let contacts = 0;
	return {
		phases: [{
			operation: 'spatial-frame', units: entityCount, run,
			verify(iterations) {
				const { source, packed, rowBySlot, local, incoming, normal } = grid;
				const seen = new Uint8Array(entityCount);
				const sample = entityCount <= 2048 ? 1 : Math.floor(entityCount / 24) | 1;
				const unrestricted = sleep ? null : Uint32Array.from({ length: entityCount }, (_, i) => i);
				const brute = new ContactSearch(source);
				let rows = 0;
				let visible = 0;
				let respondingMember = false;
				for (const [count, { slot }, position, velocity, hits] of batches) {
					for (let row = 0; row < count; row++) {
						const id = slot[row];
						const x = position.x[row];
						const y = position.y[row];
						const z = position.z[row];
						assert(seen[id] === 0 && (sleep || packed.slot[rowBySlot[id]] === id), 'The grid lost or duplicated a body');
						assert(x === source.x[id] && y === source.y[id] && z === source.z[id], 'Grid position is out of date');
						seen[id] = 1;
						rows++;
						visible += Number(draw.visibleAt(x, y, z));
						const packedRow = rowBySlot[id];
						const best = bestContact(local, incoming, packedRow);
						const depth = sleep?.asleep[id] ? 0 : Math.fround(best.depth[packedRow]);
						const other = depth > 0 ? best.other[packedRow] : NO_CONTACT;
						contacts += Number(depth > 0);
						if (sleep?.asleep[id]) {
							assert(velocity.x[row] === 0 && velocity.y[row] === 0 && velocity.z[row] === 0, 'Sleeping body retains velocity');
						}
						if (sleep && id > 0 && id <= sleep.groupSize && hits.count[row] > 0) {
							respondingMember = true;
						}
						if (!sleep && id % sample === 0) {
							brute.start(id);
							brute.scan(unrestricted, 0, entityCount);
							if (depth > 0) {
								contactNormal(normal, source, id, other);
							}
							assert(brute.other === other && Math.fround(brute.depth) === depth && (depth === 0 ||
								(Math.fround(brute.nx) === Math.fround(normal.x) && Math.fround(brute.ny) === Math.fround(normal.y) &&
									Math.fround(brute.nz) === Math.fround(normal.z))), 'Grid contact differs from brute force');
						}
						const positionHash = (x * 4096 | 0) ^ (y * 16384 | 0) ^ (z * 65536 | 0);
						const motionHash = (velocity.x[row] * 32768 | 0) ^ (velocity.y[row] * 4096 | 0) ^ (velocity.z[row] * 2048 | 0);
						checksum ^= Math.imul(id + 1, positionHash ^ motionHash ^ other ^ hits.count[row] ^ (sleep?.asleep[id] ?? 0));
					}
				}
				assert(rows === entityCount && draw.frames === iterations, 'A grid body or frame is missing');
				assert(visible === draw.visible, 'Grid culling lost a visible body');
				if (sleep) {
					verifySleep(grid, sleep, seen, tagged);
					assert(sleep.groupSize === 0 || respondingMember, 'The woken group received no collision response');
				}
				draw.backend.verify?.();
			}
		}],
		details() {
			const { frames } = draw;
			return {
				checksum, contacts, visible: draw.visible, renderer: draw.backend.backend,
				gridCells: grid.cells, slabs: grid.slabs, gridMs: (partitionTime() + draw.packMs) / frames,
				partitionMs: partitionTime() / frames, packMs: draw.packMs / frames,
				searchMs: draw.searchMs / frames, extractMs: draw.extractMs / frames, drawMs: draw.drawMs / frames,
				candidates: draw.candidates / frames, pruned: draw.pruned / frames,
				overlaps: draw.overlaps / frames, actualPairs: draw.actualPairs / frames,
				...(sleep ? { initialAwake: sleep.initialAwake, awake: sleep.activeCount,
					activity: Array.from({ length: sleep.frames.length / 5 }, (_, frame) => sleep.frames.slice(frame * 5, frame * 5 + 5)),
					groupSize: sleep.groupSize, groupWoken: sleep.groupWoken ?? false, crossedImpact: sleep.crossedImpact ?? false } : {})
			};
		}
	};
};

export const prepareDirectPairs = (spec, createDetector) => {
	const start = performance.now();
	const { entityCount, payload } = spec;
	const side = sceneSize(spec);
	const limit = side - 0.0001;
	const travel = payload === 'combat' ? 0.095 : 0.055;
	const grid = makeContactGrid(entityCount, side);
	const draw = makeDraw(side, entityCount);
	const buildMs = performance.now() - start;
	const populateStart = performance.now();
	const batches = seed(grid, spec, side).map((slot) => {
		const count = slot.length;
		const vectors = () => ({ x: new Float32Array(count), y: new Float32Array(count), z: new Float32Array(count) });
		const position = vectors();
		const velocity = vectors();
		for (let row = 0; row < count; row++) {
			const id = slot[row];
			position.x[row] = grid.source.x[id];
			position.y[row] = grid.source.y[id];
			position.z[row] = grid.source.z[id];
			velocity.x[row] = seedVelocity(id, 0x243f6a89);
			velocity.y[row] = seedVelocity(id, 0x9e3779b1);
			velocity.z[row] = seedVelocity(id, 0xb5297a4d);
		}
		return [count, { slot }, position, velocity, { count: new Uint32Array(count) }];
	});
	const detector = createDetector?.(grid);
	if (detector) {
		grid.responsePositions = grid.source;
		for (let slot = 0; slot < entityCount; slot++) {
			grid.rowBySlot[slot] = grid.packed.slot[slot] = slot;
		}
	}
	let partitionMs = 0;
	return {
		buildMs, populateMs: performance.now() - populateStart, initialSyncMs: 0,
		dispatches: () => ({}), dispose: () => {
			detector?.dispose();
			draw.dispose();
		},
		storage: () => ({ tableBufferBytes: entityCount * 32, rows: entityCount, pages: batches.length, tableCount: batches.length }),
		...verifyAndReport(spec, grid, batches, draw, () => partitionMs, () => {
			for (const [count, slots, position, velocity] of batches) {
				advance(count, slots, position, velocity, grid, limit, travel);
			}
			if (detector) {
				detector.detect();
			} else {
				const beforePack = performance.now();
				partitionGrid(grid, grid.order, entityCount, true);
				partitionMs += performance.now() - beforePack;
				for (let slab = 0; slab < grid.slabs; slab++) {
					packSlab(grid, slab);
				}
				for (let slab = 0; slab < grid.slabs; slab++) {
					detectSlab(grid, slab);
				}
			}
			for (const [count, slots, _position, velocity, hits] of batches) {
				respond(count, slots, velocity, hits, grid);
			}
			draw.draw(grid, spec.commonExtraction);
		})
	};
};

export const definePairs = (builder, spec) => {
	const partitioned = spec.mode === 'partitioned';
	const makePhase = partitioned ? makePartitionedSlabPhase : makeSlabPhase;

	const { entityCount, archetypeCount, payload } = spec;
	const mixedSleep = isSleepScene(payload);
	const side = sceneSize(spec);
	const limit = side - 0.0001;
	const travel = payload === 'combat' || payload === 'wake' ? 0.095 : 0.055;
	const Position = component({ x: f32, y: f32, z: f32 });
	const Velocity = component({ x: f32, y: f32, z: f32 });
	const Body = component({ slot: u32 });
	const Sphere = component({ radius: f32 });
	const Box = component({ half: f32 });
	const Hits = component({ count: u32 });
	const Extra = component({ mass: f32, restitution: f32 });
	const Sleeping = tag();
	const tags = Array.from({ length: Math.ceil(Math.log2(archetypeCount)) }, () => tag());
	const BufferType = spec.workers > 0 ? SharedArrayBuffer : ArrayBuffer;
	const grid = makeContactGrid(entityCount, side, BufferType, !IS_WORKER, mixedSleep);
	const sleep = mixedSleep ? makeSleep(spec, grid, BufferType, !IS_WORKER) : null;
	const ids = mixedSleep && !IS_WORKER ? new BigUint64Array(entityCount) : null;
	let sleepingId;
	const Grid = resource(() => grid, { mainThreadOnly: false });
	const Renderer = resource(() => makeDraw(side, entityCount, mixedSleep));
	const Sleep = resource(() => sleep, {
		mainThreadOnly: false,
		// Detection's regions include the corresponding wake output spans.
		conflictsWith: partitioned && mixedSleep ? (other) => other === Grid || other?.target === Grid : undefined
	});
	for (const descriptor of [Position, Velocity, Body, Sphere, Box, Hits, Extra, ...tags]) {
		builder.registerComponent(descriptor);
	}
	builder.registerResource(Grid).registerResource(Renderer);
	if (mixedSleep) {
		builder.registerComponent(Sleeping).registerResource(Sleep);
	}
	const parallel = (step) => {
		if (spec.workers > 0 && entityCount >= 4096) {
			assert(step.parallel().isParallel, 'The grid query must support page sharding');
		}
		return step;
	};
	const awakeQuery = mixedSleep ? query().without(Sleeping) : query();
	const motion = parallel(awakeQuery.with(Body, Position, Velocity).select(read(Body), write(Position), write(Velocity))
		.system(mixedSleep ? [write(Grid), write(Sleep)] : [write(Grid)], (bodies, frame, state) => {
			for (const [count, slots, position, velocity] of bodies) {
				advance(count, slots, position, velocity, frame, limit, travel, state);
			}
		}));
	let partitionMs = 0;
	let awakeAtStart = entityCount;
	const capacity = spec.workers > 0 ? grid.slabs + 1 : 1;
	const weights = new Float64Array(grid.slabs);
	const previousRows = new Uint32Array(grid.slabs);
	const partition = system(mixedSleep ? [World, write(Grid), read(Sleep)] : [World, write(Grid)], (world, frame, state) => {
		const start = performance.now();
		awakeAtStart = state?.activeCount ?? entityCount;
		partitionGrid(frame, state?.active ?? frame.order, awakeAtStart, true);
		if (capacity > 1) {
			for (let slab = 0; slab < grid.slabs; slab++) {
				weights[slab] = frame.slabEnds[slab + 1] - frame.slabEnds[slab];
			}
			const packJobs = awakeAtStart <= 20000 ? 1 : Math.max(spec.workers, Math.ceil(awakeAtStart / 16000));
			packing.plan(world.systems, frame, weights, awakeAtStart, packJobs);
			let work = 0;
			const initialPairsPerBody = (awakeAtStart + 2 * (entityCount - awakeAtStart)) * 13.5 / grid.cells;
			for (let slab = 0; slab < grid.slabs; slab++) {
				const count = weights[slab];
				const pairsPerBody = previousRows[slab] > 0
					? (frame.stats[slab * 5] + frame.pruned[slab]) / previousRows[slab] : initialPairsPerBody;
				previousRows[slab] = count;
				weights[slab] = count * (2 + pairsPerBody);
				work += weights[slab];
			}
			const detectJobs = work <= 18000 ? 1 : Math.max(spec.workers * 2, Math.ceil(work / 22000));
			detect.plan(world.systems, frame, weights, work, detectJobs);
		}
		partitionMs += performance.now() - start;
	}).forceOnMainThread().after(motion);
	const packing = makePhase(Grid, Sleep, 'packRanges', capacity, packSlab, [partition]);
	const detect = makePhase(Grid, Sleep, 'detectRanges', capacity, (frame, slab) => {
		detectSlab(frame, slab);
		if (sleep) {
			scanSleep(frame, sleep, slab);
		}
	}, packing.systems);
	let wakeMs = 0;
	const wake = mixedSleep ? system([World, write(Grid), write(Sleep)], (world, frame, state) => {
		const start = performance.now();
		wakeBodies(state, frame, (id) => world.registry.detachComponent(ids[id], sleepingId));
		wakeMs = performance.now() - start;
	}).after(...detect.systems) : null;
	const response = parallel(awakeQuery.with(Body, Velocity, Hits).select(read(Body), write(Velocity), write(Hits))
		.system(mixedSleep ? [read(Grid), write(Sleep)] : [read(Grid)], (bodies, frame, state) => {
			for (const [count, slots, velocity, hits] of bodies) {
				respond(count, slots, velocity, hits, frame, state);
			}
		})).after(...(wake ? [wake] : detect.systems));
	const draw = system([read(Grid), Renderer], (frame, renderer) => renderer.draw(frame, spec.commonExtraction)).after(response);
	const settle = mixedSleep ? system([World, read(Grid), write(Sleep), Renderer], (world, frame, state, renderer) => {
		const start = performance.now();
		const slept = settleBodies(state, frame, renderer, (id) => {
			const velocity = world.registry.getComponent(ids[id], Velocity);
			velocity.x = velocity.y = velocity.z = 0;
			world.registry.attachComponent(ids[id], sleepingId);
		});
		state.frames.push(awakeAtStart, state.wokenCount, slept, wakeMs, performance.now() - start);
	}).after(draw) : null;
	for (const step of [motion, partition, ...packing.systems, ...detect.systems, ...(wake ? [wake] : []), response, draw, ...(settle ? [settle] : [])]) {
		builder.registerSystem(step);
	}
	return {
		builder,
		selector: query().with(Body, Position, Velocity, Hits)
			.select(read(Body), read(Position), read(Velocity), read(Hits)),
		populate(registry, world) {
			if (sleep) {
				sleepingId = registry.resolveComponentId(Sleeping);
			}
			for (const [group, slots] of seed(grid, spec, side, sleep).entries()) {
				const variant = group % archetypeCount;
				const asleep = group >= archetypeCount;
				const shape = archetype(Position, Velocity, Body, variant & 1 ? Box : Sphere, Hits,
					...(spec.layout === 'mixed' && variant & 1 ? [Extra] : []),
					...(asleep ? [Sleeping] : []),
					...tags.filter((_, bit) => (variant & (1 << bit)) !== 0));
				registry.createEntity(slots.length, shape, (position, velocity, body, collider, ...rest) => {
					const slot = slots[rest.at(-1)];
					body.slot = slot;
					position.x = grid.source.x[slot];
					position.y = grid.source.y[slot];
					position.z = grid.source.z[slot];
					const still = asleep || (mixedSleep && slot !== 0 && slot % 13 === 2);
					const impact = payload === 'wake' && slot === 0;
					velocity.x = impact ? 1 : still ? 0 : seedVelocity(slot, 0x243f6a89);
					velocity.y = impact || still ? 0 : seedVelocity(slot, 0x9e3779b1);
					velocity.z = impact || still ? 0 : seedVelocity(slot, 0xb5297a4d);
					if (variant & 1) {
						collider.half = grid.source.extent[slot];
					} else {
						collider.radius = grid.source.extent[slot];
					}
				});
			}
			if (sleep) {
				const renderer = world.resources.get(Renderer);
				for (const [count, entities, bodies] of query().with(Body).select(Entity, read(Body)).resolve(world)) {
					for (let row = 0; row < count; row++) {
						const id = bodies.slot[row];
						ids[id] = entities[row];
						if (sleep.asleep[id]) {
							renderer.addSleeper(id, grid.source);
						}
					}
				}
			}
		},
		workload: (world, batches) => verifyAndReport(spec, grid, batches, world.resources.get(Renderer), () => partitionMs,
			() => world.tick(stepSeconds), sleep, sleep ? query().with(Sleeping, Body).select(read(Body)).resolve(world) : null)
	};
};
