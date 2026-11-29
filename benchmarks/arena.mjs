import {
	Entity,
	EntityCommands,
	archetype,
	assert,
	component,
	f32,
	i32,
	query,
	read,
	resource,
	system,
	tag,
	u32,
	write
} from '../packages/ecs/dist/esm/index.js';

import { collectPoints, groupBodies, jobSpan, makeArenaFrame } from './arena-frame.mjs';
import { createArenaRenderer } from './arena-renderer.mjs';

const TICK = 1 / 60;
const DIAMETER = 0.44;
const DIAMETER_SQUARED = DIAMETER * DIAMETER;
const TTL = 509;

const findContacts = (bodies, { x, y, shapeOffsets, cellEnds, packedX, packedY, packedSlots }, side, shapeCount) => {
	for (const [count, agents, contacts] of bodies) {
		const base = shapeOffsets[agents.slot[0] % shapeCount];
		for (let row = 0; row < count; row++) {
			const slot = agents.slot[row];
			const body = base + (slot / shapeCount | 0);
			const px = x[body];
			const py = y[body];
			const left = Math.max(0, px - DIAMETER) | 0;
			const right = Math.min(side - 1, px + DIAMETER) | 0;
			const top = Math.max(0, py - DIAMETER) | 0;
			const bottom = Math.min(side - 1, py + DIAMETER) | 0;
			let nearest = DIAMETER_SQUARED;
			let neighbor = -1;

			// Adjacent cells along X share one packed span.
			for (let gy = top; gy <= bottom; gy++) {
				const start = cellEnds[gy * side + left];
				const end = cellEnds[gy * side + right + 1];
				for (let other = start; other < end; other++) {
					if (packedSlots[other] === slot) {
						continue;
					}
					const dx = px - packedX[other];
					const dy = py - packedY[other];
					const distance = dx * dx + dy * dy;
					if (distance < nearest || (distance === nearest && neighbor >= 0 && packedSlots[other] < packedSlots[neighbor])) {
						nearest = distance;
						neighbor = other;
					}
				}
			}

			contacts.depth[row] = 0;
			if (neighbor >= 0) {
				const distance = Math.sqrt(nearest);
				contacts.depth[row] = (DIAMETER - distance) * 0.5;
				contacts.x[row] = distance > 0 ? (px - packedX[neighbor]) / distance : slot < packedSlots[neighbor] ? -1 : 1;
				contacts.y[row] = distance > 0 ? (py - packedY[neighbor]) / distance : 0;
			}
		}
	}
};

export const defineArena = (builder, spec) => {
	const side = Math.ceil(Math.sqrt(spec.entityCount / 2));
	const limit = side - 0.001;
	const Position = component({ x: f32, y: f32 });
	const Velocity = component({ x: f32, y: f32 });
	const Agent = component({ slot: u32, age: u32 });
	const Life = component({ ticks: i32, health: i32 });
	const Contact = component({ x: f32, y: f32, depth: f32 });
	const Appearance = component({ detail: f32, scale: f32 });
	const tags = Array.from({ length: Math.ceil(Math.log2(spec.archetypeCount)) }, () => tag());
	const shapes = Array.from({ length: spec.archetypeCount }, (_, index) => archetype(
		Position, Velocity, Agent, Life, Contact,
		...tags.filter((_, bit) => (index & (1 << bit)) !== 0),
		...(spec.layout === 'mixed' && index % 2 === 0 ? [Appearance] : [])
	));
	const Frame = resource(() => makeArenaFrame(side, spec.entityCount, shapes.length, spec.workers), { mainThreadOnly: false });
	const GridBands = Frame.partition((frame) => frame.packers);
	const RenderRanges = Frame.partition((frame) => frame.extractors);
	const Renderer = resource(() => {
		const vertices = new Float32Array(spec.entityCount * 3);
		const backend = createArenaRenderer(vertices);
		return {
			vertices,
			backend,
			visible: 0,
			frames: 0,
			cullingMs: 0,
			copyMs: 0,
			drawMs: 0,
			dispose: () => backend.dispose()
		};
	});

	for (const descriptor of [Position, Velocity, Agent, Life, Contact, Appearance, ...tags]) {
		builder.registerComponent(descriptor);
	}
	builder.registerResource(Frame).registerResource(Renderer);

	const parallel = (step) => {
		if (spec.mode === 'parallel') {
			assert(step.parallel().isParallel, 'Expected an arena loop to support page sharding');
		}
		return step;
	};

	const steer = parallel(query().with(Agent, Velocity).select(write(Agent), write(Velocity)).system((bodies) => {
		for (const [count, agents, velocities] of bodies) {
			for (let i = 0; i < count; i++) {
				const direction = ((agents.age[i]++ >>> 5) + agents.slot[i]) & 3;
				const axis = direction & 1;
				const acceleration = direction < 2 ? 0.05 : -0.05;
				velocities.x[i] = velocities.x[i] * 0.95 + (axis === 0 ? acceleration : 0);
				velocities.y[i] = velocities.y[i] * 0.95 + (axis === 1 ? acceleration : 0);
			}
		}
	}));

	const age = parallel(query().with(Life).select(write(Life)).system((bodies) => {
		for (const [count, lives] of bodies) {
			for (let i = 0; i < count; i++) {
				lives.ticks[i]--;
			}
		}
	}));

	const shapeCount = shapes.length;
	const advance = parallel(query().with(Position, Velocity, Agent).select(write(Position), write(Velocity), read(Agent))
		.system([write(Frame)], (bodies, { x, y, bodyCells, shapeOffsets }) => {
			for (const [count, positions, velocities, agents] of bodies) {
				// Each archetype owns a contiguous slice of the frame arrays.
				const base = shapeOffsets[agents.slot[0] % shapeCount];
				for (let i = 0; i < count; i++) {
					const px = positions.x[i] + velocities.x[i] * TICK;
					const py = positions.y[i] + velocities.y[i] * TICK;
					const bx = Math.max(0, Math.min(limit, px));
					const by = Math.max(0, Math.min(limit, py));

					positions.x[i] = bx;
					positions.y[i] = by;
					if (bx !== px) {
						velocities.x[i] *= -0.5;
					}
					if (by !== py) {
						velocities.y[i] *= -0.5;
					}

					const body = base + (agents.slot[i] / shapeCount | 0);
					x[body] = positions.x[i];
					y[body] = positions.y[i];
					bodyCells[body] = (positions.y[i] | 0) * side + (positions.x[i] | 0);
				}
			}
		})).after(steer);

	let groupingMs = 0;
	let packingMs = 0;
	const group = system([write(Frame)], (frame) => {
		const start = performance.now();
		groupBodies(frame);
		groupingMs += performance.now() - start;
	}).forceOnMainThread().after(advance);
	const pack = parallel(system([write(GridBands)], (run) => run())).after(group);
	const detect = parallel(query().with(Agent, Contact).select(read(Agent), write(Contact))
		.system([read(Frame)], (bodies, frame) => findContacts(bodies, frame, side, shapeCount))).after(pack);

	const resolve = parallel(query().with(Position, Velocity, Life, Contact, Agent)
		.select(write(Position), write(Velocity), write(Life), read(Contact), read(Agent))
		.system([write(Frame)], (bodies, { x, y, shapeOffsets }) => {
			for (const [count, positions, velocities, lives, contacts, agents] of bodies) {
				const base = shapeOffsets[agents.slot[0] % shapeCount];
				for (let i = 0; i < count; i++) {
					const depth = contacts.depth[i];
					if (depth === 0) {
						continue;
					}
					const nx = contacts.x[i];
					const ny = contacts.y[i];
					positions.x[i] = Math.max(0, Math.min(limit, positions.x[i] + nx * depth));
					positions.y[i] = Math.max(0, Math.min(limit, positions.y[i] + ny * depth));
					const body = base + (agents.slot[i] / shapeCount | 0);
					x[body] = positions.x[i];
					y[body] = positions.y[i];
					const approach = velocities.x[i] * nx + velocities.y[i] * ny;
					if (approach < 0) {
						velocities.x[i] -= approach * nx * 1.5;
						velocities.y[i] -= approach * ny * 1.5;
					}
					lives.health[i]--;
				}
			}
		})).after(detect, age);

	const extract = parallel(system([write(RenderRanges)], (run) => run())).after(resolve);
	const draw = system([read(Frame), Renderer], (frame, renderer) => {
		packingMs += jobSpan(frame.packTimes);
		renderer.cullingMs += jobSpan(frame.extractTimes);
		const start = performance.now();
		renderer.visible = collectPoints(frame, renderer.vertices);
		const extracted = performance.now();
		renderer.backend.draw(renderer.visible);
		renderer.copyMs += extracted - start;
		renderer.drawMs += performance.now() - extracted;
		renderer.frames++;
	}).after(extract);

	const initialize = (slot, ticks, position, velocity, agent, life) => {
		position.x = ((Math.imul(slot + 1, 0x9e3779b1) >>> 0) / 2 ** 32) * limit;
		position.y = ((Math.imul(slot + 1, 0xb5297a4d) >>> 0) / 2 ** 32) * limit;
		velocity.x = 0;
		velocity.y = 0;
		agent.slot = slot;
		agent.age = slot & 127;
		life.ticks = ticks;
		life.health = 128;
	};
	const retired = shapes.map(() => []);
	let replacements = 0;

	const retire = query().with(Agent, Life).select(Entity, read(Agent), read(Life))
		.system([EntityCommands], (bodies, commands) => {
			for (const [count, ids, agents, lives] of bodies) {
				for (let i = 0; i < count; i++) {
					if (lives.ticks[i] <= 0 || lives.health[i] <= 0) {
						const slot = agents.slot[i];
						retired[slot % shapes.length].push(slot);
						commands.destroy(ids[i]);
					}
				}
			}

			for (const [shape, slots] of retired.entries()) {
				if (slots.length > 0) {
					commands.spawn(slots.length, shapes[shape], (position, velocity, agent, life, ...rest) => {
						const slot = slots[rest.at(-1)];
						initialize(slot, TTL + slot % 113, position, velocity, agent, life);
					});
					replacements += slots.length;
					slots.length = 0;
				}
			}
		}).forceOnMainThread().after(draw);

	for (const step of [steer, age, advance, group, pack, detect, resolve, extract, draw, retire]) {
		builder.registerSystem(step);
	}

	return {
		builder,
		selector: query().with(Position, Agent, Life, Contact)
			.select(read(Position), read(Agent), read(Life), read(Contact)),
		populate(registry) {
			for (const [shape, archetype] of shapes.entries()) {
				const count = Math.ceil((spec.entityCount - shape) / shapes.length);
				registry.createEntity(count, archetype, (position, velocity, agent, life, ...rest) => {
					const slot = rest.at(-1) * shapes.length + shape;
					initialize(slot, 1 + slot % TTL, position, velocity, agent, life);
				});
			}
		},
		workload(world, selector) {
			const renderer = world.resources.get(Renderer);
			let contactCount = 0;
			let checksum = 0;
			return {
				phases: [{
					operation: 'arena-frame',
					units: spec.entityCount,
					async run() {
						await world.tick(TICK);
						if (world.sync.hasPendingChanges()) {
							await world.sync.commit(false);
						}
					},
					verify(iterations) {
						const seen = new Uint8Array(spec.entityCount);
						let rows = 0;
						for (const [count, positions, agents, lives, contacts] of selector) {
							for (let row = 0; row < count; row++) {
								const slot = agents.slot[row];
								const x = positions.x[row];
								const y = positions.y[row];
								assert(slot < seen.length && seen[slot] === 0, 'An arena slot was reused twice');
								assert(x >= 0 && x < side && y >= 0 && y < side, 'An arena body left the world');
								assert(lives.ticks[row] > 0 && lives.health[row] > 0, 'An expired body remains live');
								seen[slot] = 1;
								rows++;
								contactCount += Number(contacts.depth[row] > 0);
								checksum ^= Math.imul(slot + 1, 31 * (x * 1024 | 0) + (y * 1024 | 0) + lives.health[row]);
							}
						}
						assert(rows === spec.entityCount && renderer.frames === iterations && replacements > 0,
							'Arena systems skipped a frame or lost entities');
						renderer.backend.verify?.();
					}
				}],
				details() {
					return {
						renderer: renderer.backend.backend,
						visible: renderer.visible,
						gridMs: (groupingMs + packingMs) / renderer.frames,
						groupingMs: groupingMs / renderer.frames,
						packingMs: packingMs / renderer.frames,
						extractionMs: (renderer.cullingMs + renderer.copyMs) / renderer.frames,
						copyMs: renderer.copyMs / renderer.frames,
						drawMs: renderer.drawMs / renderer.frames,
						replacements,
						contactCount,
						checksum
					};
				}
			};
		}
	};
};
