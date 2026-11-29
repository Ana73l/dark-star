import {
	Entity, IS_WORKER, World, archetype, assert, component, f32, query, read,
	relationship, resource, system, tag, u32, write
} from '../packages/ecs/dist/esm/index.js';

import { createArenaRenderer } from './arena-renderer.mjs';
import { ContactSearch, MAX_EXTENT, NO_CONTACT } from './spatial-contact.mjs';
import {
	LOOSE, PackedMembership, RelationshipMembership, cellOf, forEachNode, makeBounds, makeTree, staysInCell
} from './spatial-index.mjs';

const TICK = 1 / 60;
const STRIPE = 1024;

const makeFrame = (count, nodes, BufferType) => {
	const stripes = Math.ceil(count / STRIPE);
	let pending;
	const frame = {
		drainChanges() {
			const buffer = pending;
			pending = undefined;
			return buffer;
		},
		applyChanges(buffer) {
			frame.nodeIds = new BigUint64Array(buffer, 0, nodes);
			let offset = nodes * 8;
			for (const key of ['x', 'y', 'z', 'extent']) {
				frame[key] = new Float32Array(buffer, offset, count);
				offset += count * 4;
			}
			for (const key of ['box', 'leaf', 'previous', 'dirty']) {
				frame[key] = new Uint32Array(buffer, offset, count);
				offset += count * 4;
			}
			frame.lengths = new Uint32Array(buffer, offset, stripes);
			frame.epoch = new Uint32Array(buffer, offset + stripes * 4, 1);
		}
	};
	if (!IS_WORKER) {
		pending = new BufferType(nodes * 8 + (8 * count + stripes + 1) * 4);
		frame.applyChanges(pending);
	}
	return frame;
};

export const random = (seed) => {
	let value = seed;
	return () => {
		value ^= value << 13;
		value ^= value >>> 17;
		value ^= value << 5;
		return (value >>> 0) / 2 ** 32;
	};
};

export const seedBody = (frame, slot, side, variant, combat, next) => {
	const dense = combat && slot % 3 !== 0;
	const width = dense ? side * 0.58 : side;
	const anchor = dense ? side * 0.18 : 0;
	frame.x[slot] = Math.min(side - 0.0001, anchor + next() * width);
	frame.y[slot] = Math.min(side - 0.0001, anchor + next() * width);
	frame.z[slot] = Math.min(side - 0.0001, anchor + next() * width);
	frame.extent[slot] = 0.085 + next() * (MAX_EXTENT - 0.085);
	frame.box[slot] = variant & 1;
};

export const seedVelocity = (slot, multiplier) => ((Math.imul(slot + 1, multiplier) >>> 0) / 2 ** 32) * 2 - 1;

const integrate = (bodies, frame, side, travel, confined, shared) => {
	for (const [count, bodiesBySlot, position, velocity] of bodies) {
		for (let row = 0; row < count; row++) {
			const slot = bodiesBySlot.slot[row];
			const leaf = frame.leaf[slot];
			const x = position.x[row] + velocity.x[row] * travel;
			const y = position.y[row] + velocity.y[row] * travel;
			const z = position.z[row] + velocity.z[row] * travel;
			const ax = confined ? leaf % side : 0;
			const ay = confined ? ((leaf / side) | 0) % side : 0;
			const az = confined ? (leaf / (side * side)) | 0 : 0;
			const width = (confined ? 1 : side) - 0.0001;
			const px = Math.max(ax, Math.min(ax + width, x));
			const py = Math.max(ay, Math.min(ay + width, y));
			const pz = Math.max(az, Math.min(az + width, z));
			const storedX = Math.fround(px);
			const storedY = Math.fround(py);
			const storedZ = Math.fround(pz);
			frame.x[slot] = position.x[row] = storedX;
			frame.y[slot] = position.y[row] = storedY;
			frame.z[slot] = position.z[row] = storedZ;
			if (px !== x) {
				velocity.x[row] *= -1;
			}
			if (py !== y) {
				velocity.y[row] *= -1;
			}
			if (pz !== z) {
				velocity.z[row] *= -1;
			}
			if (!confined && !staysInCell(side, leaf, storedX, storedY, storedZ)) {
				const stripe = (slot / STRIPE) | 0;
				const offset = shared ? Atomics.add(frame.lengths, stripe, 1) : frame.lengths[stripe]++;
				frame.previous[slot] = leaf;
				frame.leaf[slot] = cellOf(side, storedX, storedY, storedZ);
				frame.dirty[stripe * STRIPE + offset] = slot;
			}
		}
	}
};

const makeRenderer = (tree, count, graph) => {
	const vertices = new Float32Array(count * 3);
	const backend = createArenaRenderer(vertices);
	const bounds = graph ? new Float32Array(tree.nodes * 4) : makeBounds(tree);
	const stack = new Uint32Array(1 + 7 * tree.levels.length);
	const lower = tree.side * 0.2;
	const upper = tree.side * 0.7;
	const scale = 2 / (upper - lower);
	let frame;
	let offset = 0;

	const gather = (slots, begin, end) => {
		const { x, y, z } = frame;
		for (let row = begin; row < end; row++) {
			const slot = slots[row];
			const px = x[slot];
			const py = y[slot];
			const pz = z[slot];
			if (px >= lower && px < upper && py >= lower && py < upper && pz >= lower && pz < upper) {
				vertices[offset++] = scale * (px - lower) - 1;
				vertices[offset++] = scale * (py - lower) - 1;
				vertices[offset++] = frame.box[slot];
			}
		}
	};

	return {
		backend,
		bounds,
		visible: 0,
		frames: 0,
		extractMs: 0,
		drawMs: 0,
		draw(data, membership) {
			const start = performance.now();
			frame = data;
			offset = 0;
			let length = 1;
			stack[0] = 0;
			while (length > 0) {
				const node = stack[--length];
				const index = node * 4;
				const x = bounds[index];
				const y = bounds[index + 1];
				const z = bounds[index + 2];
				const width = bounds[index + 3];
				if (x - LOOSE >= upper || y - LOOSE >= upper || z - LOOSE >= upper ||
					x + width + LOOSE < lower || y + width + LOOSE < lower || z + width + LOOSE < lower) {
					continue;
				}
				if (node >= tree.firstLeaf) {
					membership.forEachSpan(node - tree.firstLeaf, gather);
				} else {
					length = membership.pushChildren(node, stack, length);
				}
			}
			const extracted = performance.now();
			this.visible = offset / 3;
			backend.draw(this.visible);
			this.extractMs += extracted - start;
			this.drawMs += performance.now() - extracted;
			this.frames++;
		},
		countVisible({ x, y, z }) {
			let visible = 0;
			for (let i = 0; i < count; i++) {
				visible += Number(x[i] >= lower && x[i] < upper && y[i] >= lower && y[i] < upper && z[i] >= lower && z[i] < upper);
			}
			return visible;
		},
		dispose: () => backend.dispose()
	};
};

export const defineSpatial = (builder, spec) => {
	const { entityCount, archetypeCount, payload: scene } = spec;
	const graph = spec.scenario === 'octree-ecs';
	const stable = scene === 'stable';
	const combat = scene === 'combat';
	const tree = makeTree(entityCount, archetypeCount);
	const { side } = tree;
	const shared = spec.workers > 0;
	const BufferType = shared ? SharedArrayBuffer : ArrayBuffer;
	const Position = component({ x: f32, y: f32, z: f32 });
	const Velocity = component({ x: f32, y: f32, z: f32 });
	const Body = component({ slot: u32 });
	const Sphere = component({ radius: f32 });
	const Box = component({ half: f32 });
	const Contact = component({ other: u32, depth: f32, x: f32, y: f32, z: f32 });
	const Hits = component({ count: u32 });
	const Moving = tag();
	const Extra = component({ mass: f32, restitution: f32 });
	const Node = component({ ordinal: u32, x: f32, y: f32, z: f32, width: f32 });
	const InNode = relationship();
	const ChildOf = relationship();
	const variants = archetypeCount;
	const tags = Array.from({ length: Math.ceil(Math.log2(variants)) }, () => tag());
	const shapes = Array.from({ length: variants }, (_, variant) => archetype(
		Position, Velocity, Body, variant & 1 ? Box : Sphere, Contact, Hits,
		...(stable && variant % 2 === 0 ? [] : [Moving]),
		...(spec.layout === 'mixed' && variant & 1 ? [Extra] : []),
		...tags.filter((_, bit) => (variant & (1 << bit)) !== 0)
	));
	const Frame = resource(() => makeFrame(entityCount, graph ? tree.nodes : 0, BufferType), { mainThreadOnly: false });
	const Packed = resource(
		() => new PackedMembership(tree, entityCount, BufferType, !IS_WORKER),
		{ mainThreadOnly: false }
	);
	const Renderer = resource(() => makeRenderer(tree, entityCount, graph));
	const membershipFor = (world) => graph
		? new RelationshipMembership(world.registry, tree, world.resources.get(Frame).nodeIds, InNode, ChildOf, Body, Node)
		: world.resources.get(Packed);
	const Membership = {
		mainThreadOnly: false,
		resolve: membershipFor,
		conflictsWith: (other) => other === Membership || other === World
	};

	for (const descriptor of [Position, Velocity, Body, Sphere, Box, Contact, Hits, Moving, Extra, ...tags]) {
		builder.registerComponent(descriptor);
	}
	if (graph) {
		builder.registerComponent(Node).registerComponent(InNode).registerComponent(ChildOf);
	} else {
		builder.registerResource(Packed);
	}
	builder.registerResource(Frame).registerResource(Renderer);

	const parallel = (step) => {
		if (spec.mode === 'parallel') {
			assert(step.parallel().isParallel, 'The spatial body query must support page sharding');
		}
		return step;
	};
	const ids = new BigUint64Array(graph && !IS_WORKER ? entityCount : 0);
	const pairs = [];
	const pairIds = [];
	const tables = [];
	const stats = { relocations: 0, membershipMs: 0 };
	const move = parallel(query().with(Body, Position, Velocity, Moving).select(read(Body), write(Position), write(Velocity))
		.system([write(Frame)], (bodies, frame) => integrate(bodies, frame, side, combat ? 0.095 : 0.055, stable, shared)));
	const relocate = system([World, Frame], async (world, frame) => {
		const start = performance.now();
		const index = graph ? null : world.resources.get(Packed);
		const registry = world.registry;
		let changed = 0;
		for (let stripe = 0; stripe < frame.lengths.length; stripe++) {
			const length = frame.lengths[stripe];
			frame.lengths[stripe] = 0;
			changed += length;
			for (let row = 0; row < length; row++) {
				const slot = frame.dirty[stripe * STRIPE + row];
				const previous = frame.previous[slot];
				const leaf = frame.leaf[slot];
				if (graph) {
					const variant = slot % variants;
					const destination = leaf * variants + variant;
					let table = tables[destination];
					if (!table) {
						const source = tables[previous * variants + variant];
						table = registry.tableWith(registry.tableWithout(source, pairIds[previous]), pairIds[leaf]);
						tables[destination] = table;
					}
					registry.moveEntity(ids[slot], table);
				} else {
					index.remove(previous, slot);
					index.add(leaf, slot);
				}
			}
		}
		if (changed > 0 && world.sync.hasPendingChanges()) {
			await world.sync.commit(false);
		}
		frame.epoch[0]++;
		stats.relocations += changed;
		stats.membershipMs += performance.now() - start;
	}).after(move);

	let search;
	const detect = parallel(query().with(Body, Contact, Moving).select(read(Body), write(Contact))
		.system([read(Frame), Membership], (bodies, frame, index) => {
			search ??= new ContactSearch(frame, side, index);
			for (const [count, body, contact] of bodies) {
				for (let row = 0; row < count; row++) {
					search.find(body.slot[row]);
					contact.other[row] = search.other;
					contact.depth[row] = search.depth;
					contact.x[row] = search.nx;
					contact.y[row] = search.ny;
					contact.z[row] = search.nz;
				}
			}
		})).after(relocate);
	const respond = parallel(query().with(Velocity, Contact, Hits, Moving).select(write(Velocity), read(Contact), write(Hits))
		.system((bodies) => {
			for (const [count, velocity, contact, hits] of bodies) {
				for (let row = 0; row < count; row++) {
					const depth = contact.depth[row];
					if (depth === 0) {
						continue;
					}
					const x = contact.x[row];
					const y = contact.y[row];
					const z = contact.z[row];
					const approach = velocity.x[row] * x + velocity.y[row] * y + velocity.z[row] * z;
					const impulse = Math.min(depth, 0.16) - Math.min(0, approach) * 0.5;
					velocity.x[row] = Math.max(-1, Math.min(1, velocity.x[row] + x * impulse));
					velocity.y[row] = Math.max(-1, Math.min(1, velocity.y[row] + y * impulse));
					velocity.z[row] = Math.max(-1, Math.min(1, velocity.z[row] + z * impulse));
					hits.count[row]++;
				}
			}
		})).after(detect);
	const draw = system([read(Frame), Membership, Renderer], (frame, index, renderer) => {
		renderer.draw(frame, index);
	}).after(respond);

	for (const step of [move, relocate, detect, respond, draw]) {
		builder.registerSystem(step);
	}

	const selector = query().with(Body, Position, Velocity, Contact, Hits)
		.select(Entity, read(Body), read(Position), read(Velocity), read(Contact), read(Hits));
	return {
		builder,
		selector,
		populate(registry, world) {
			const frame = world.resources.get(Frame);
			const index = graph ? null : world.resources.get(Packed);
			if (graph) {
				const parents = [];
				forEachNode(tree, (node, parent, x, y, z, width) => {
					const shape = parent < 0 ? [Node] : [Node, parents[parent] ??= ChildOf(frame.nodeIds[parent])];
					frame.nodeIds[node] = registry.createEntity(shape, (view) => {
						view.ordinal = node;
						view.x = x;
						view.y = y;
						view.z = z;
						view.width = width;
					});
					if (node >= tree.firstLeaf) {
						const pair = InNode(frame.nodeIds[node]);
						pairs.push(pair);
						pairIds.push(registry.resolveComponentId(pair));
					}
				});
				const { bounds } = world.resources.get(Renderer);
				for (const [count, node] of query().with(Node).select(read(Node)).resolve(world)) {
					for (let row = 0; row < count; row++) {
						const offset = node.ordinal[row] * 4;
						bounds[offset] = node.x[row];
						bounds[offset + 1] = node.y[row];
						bounds[offset + 2] = node.z[row];
						bounds[offset + 3] = node.width[row];
					}
				}
			}

			const groups = [];
			const next = random(0x4e6f6465);
			for (let slot = 0; slot < entityCount; slot++) {
				const variant = slot % variants;
				seedBody(frame, slot, side, variant, combat, next);
				const leaf = cellOf(side, frame.x[slot], frame.y[slot], frame.z[slot]);
				frame.leaf[slot] = leaf;
				(groups[leaf * variants + variant] ??= []).push(slot);
				index?.add(leaf, slot);
			}
			for (let group = 0; group < groups.length; group++) {
				const slots = groups[group];
				if (!slots) {
					continue;
				}
				const variant = group % variants;
				const shape = graph ? shapes[variant].extend(pairs[(group / variants) | 0]) : shapes[variant];
				registry.createEntity(slots.length, shape, (position, velocity, body, collider, contact, ...rest) => {
					const slot = slots[rest.at(-1)];
					position.x = frame.x[slot];
					position.y = frame.y[slot];
					position.z = frame.z[slot];
					body.slot = slot;
					velocity.x = seedVelocity(slot, 0x243f6a89);
					velocity.y = seedVelocity(slot, 0x9e3779b1);
					velocity.z = seedVelocity(slot, 0xb5297a4d);
					contact.other = NO_CONTACT;
					if (variant & 1) {
						collider.half = frame.extent[slot];
					} else {
						collider.radius = frame.extent[slot];
					}
				});
			}
			if (graph) {
				for (const [count, entities, body] of selector.resolve(world)) {
					for (let row = 0; row < count; row++) {
						const slot = body.slot[row];
						const group = frame.leaf[slot] * variants + slot % variants;
						ids[slot] = entities[row];
						tables[group] ??= registry.getEntityTable(entities[row]);
					}
				}
			}
		},
		workload(world, result) {
			const frame = world.resources.get(Frame);
			const renderer = world.resources.get(Renderer);
			const index = membershipFor(world);
			let contacts = 0;
			let checksum = 0;
			return {
				phases: [{
					operation: 'spatial-frame',
					units: entityCount,
					run: () => world.tick(TICK),
					verify(iterations) {
						const indexed = new Uint8Array(entityCount);
						const actual = new Uint32Array(entityCount);
						const depths = new Float32Array(entityCount);
						for (let leaf = 0; leaf < tree.leaves; leaf++) {
							index.forEachSpan(leaf, (slots, start, end) => {
								for (let row = start; row < end; row++) {
									const slot = slots[row];
									assert(indexed[slot] === 0 && frame.leaf[slot] === leaf, 'Invalid octree membership');
									assert(staysInCell(side, leaf, frame.x[slot], frame.y[slot], frame.z[slot]), 'Body left its loose leaf');
									indexed[slot] = 1;
								}
							});
						}
						let rows = 0;
						for (const [count, entities, body, position, velocity, contact, hits] of result) {
							for (let row = 0; row < count; row++) {
								const slot = body.slot[row];
								assert(indexed[slot] === 1 && (!graph || entities[row] === ids[slot]), 'Missing or duplicated spatial body');
								assert(position.x[row] === frame.x[slot] && position.y[row] === frame.y[slot] &&
									position.z[row] === frame.z[slot], 'Position differs from collision snapshot');
								indexed[slot] = 2;
								actual[slot] = contact.other[row];
								depths[slot] = contact.depth[row];
								contacts += Number(contact.depth[row] > 0);
								const positionHash = (position.x[row] * 4096 | 0) ^ (position.y[row] * 16384 | 0) ^ (position.z[row] * 65536 | 0);
								const motionHash = (velocity.x[row] * 32768 | 0) ^ (velocity.y[row] * 4096 | 0) ^ (velocity.z[row] * 2048 | 0);
								checksum ^= Math.imul(slot + 1, positionHash ^ motionHash ^ actual[slot] ^ hits.count[row]);
								rows++;
							}
						}
						assert(rows === entityCount && renderer.frames === iterations, 'A spatial body or frame is missing');
						assert(renderer.visible === renderer.countVisible(frame), 'Octree traversal culled a visible body');
						const brute = new ContactSearch(frame, side, index);
						const slots = Uint32Array.from({ length: entityCount }, (_, i) => i);
						const sample = entityCount <= 2048 ? 1 : Math.floor(entityCount / 24) | 1;
						for (let slot = 0; slot < entityCount; slot += sample) {
							if (stable && slot % variants % 2 === 0) {
								continue;
							}
							brute.start(slot);
							brute.scan(slots, 0, slots.length);
							assert(brute.other === actual[slot] && Math.fround(brute.depth) === depths[slot], 'Broad phase missed a collision');
						}
						renderer.backend.verify?.();
					}
				}],
				details() {
					const frames = renderer.frames;
					const topology = graph ? query().with(Node).select(Entity).resolve(world).query.tables : [];
					let nodePageBytes = 0;
					for (const table of topology) {
						for (const page of table.pages) {
							nodePageBytes += page.buffer.byteLength;
						}
					}
					return {
						renderer: renderer.backend.backend, visible: renderer.visible, contacts, checksum,
						leaves: tree.leaves, packedBytes: graph ? 0 : index.bytes, nodePageBytes,
						snapshotBytes: frame.x.buffer.byteLength, relocations: stats.relocations,
						memberMs: stats.membershipMs / frames, extractMs: renderer.extractMs / frames, drawMs: renderer.drawMs / frames
					};
				}
			};
		}
	};
};
