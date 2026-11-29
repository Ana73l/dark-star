import {
	component,
	createWorkerWorld,
	createWorld,
	Entity,
	EntityCommands,
	f32,
	IS_WORKER,
	query,
	read,
	relationship,
	singleton,
	tag,
	u64,
	write
} from '../packages/ecs/dist/esm/index.js';

import { defineArena } from './arena.mjs';
import { defineSpatial } from './spatial.mjs';
import { definePairs, prepareDirectPairs } from './spatial-pairs.mjs';

const DT = 1 / 64;
const VELOCITY_X = 1;
const VELOCITY_Y = -2;
const MODIFIER = { level: 3 };

const check = (condition, message) => {
	if (!condition) {
		throw new Error(message);
	}
};

const motionSelector = (columns) =>
	query()
		.with(...columns)
		.select(...columns.map((column, index) => (index % 2 === 0 ? write(column) : read(column))));

const integrateRaw = (result) => {
	for (const batch of result) {
		const count = batch[0];
		for (let column = 1; column < batch.length; column += 2) {
			const { x, y } = batch[column];
			const { x: vx, y: vy } = batch[column + 1];
			for (let row = 0; row < count; row++) {
				x[row] += vx[row] * DT;
				y[row] += vy[row] * DT;
			}
		}
	}
};

const integratePair = (position, velocity) => {
	position.x += velocity.x * DT;
	position.y += velocity.y * DT;
};

const integrateRow = (...columns) => {
	for (let column = 0; column < columns.length; column += 2) {
		integratePair(columns[column], columns[column + 1]);
	}
};

const motionKernel = (loop, count) => {
	if (loop === 'raw') {
		return integrateRaw;
	}
	const callback = count === 2 ? integratePair : integrateRow;
	return (result) => result.each(callback);
};

const copyRow = (position, movement) => {
	position.x = movement.x;
	position.y = movement.y;
};

const copyBatch = (result) => {
	for (const [count, position, movement] of result) {
		for (let row = 0; row < count; row++) {
			position.x[row] = movement.x[row];
			position.y[row] = movement.y[row];
		}
	}
};

const enqueueComponentChanges = (commands, entities, modifier, data, attach) => {
	if (attach) {
		for (const id of entities) {
			commands.attach(id, modifier, data);
		}
	} else {
		for (const id of entities) {
			commands.detach(id, modifier);
		}
	}
};

const defineGraphWorkload = (spec, builder, columns, archetypes) => {
	const ChildOf = relationship();
	const pages = spec.scenario === 'graph-pages';
	const Root = pages ? singleton({ id: u64 }) : component({ size: f32, x: f32, y: f32 });
	const Activity = spec.layout === 'mixed' ? component({ ticks: f32 }) : null;
	const source = query().with(...columns).with(
		pages ? ChildOf('$root') : ChildOf('$this', '$root', { maxDepth: 2 })
	);
	const related = pages
		? source.select(...columns.map((column, i) => (i % 2 === 0 ? write(column) : read(column))))
		: source.select(...columns.map(read));
	const roots = pages ? null : query().with(Root).select(Entity, write(Root));
	const activity = Activity ? query().with(Activity).select(write(Activity)) : null;
	const register = (system) => {
		if (spec.mode === 'parallel') {
			check(system.parallel().isParallel, 'Expected graph system to support sharding');
		}
		builder.registerSystem(system);
	};

	builder.registerComponent(ChildOf);
	if (pages) {
		builder.registerComponent(Root, { id: 0n });
		register(related.system([read(Root)], (rows, root) => integrateRaw(rows.iterate(root.id))));
	} else {
		builder.registerComponent(Root);
		register(roots.system([related], (batch, children) => {
			for (const [count, ids, totals] of batch) {
				for (let i = 0; i < count; i++) {
					let x = 0;
					let y = 0;
					for (const [size, ...values] of children.iterate(ids[i])) {
						for (const value of values) {
							for (let row = 0; row < size; row++) {
								x += value.x[row];
								y += value.y[row];
							}
						}
					}
					totals.x[i] += x;
					totals.y[i] += y;
				}
			}
		}));
	}
	if (activity) {
		builder.registerComponent(Activity);
		register(activity.system((rows) => {
			for (const [count, values] of rows) {
				for (let i = 0; i < count; i++) {
					values.ticks[i]++;
				}
			}
		}));
	}

	const spawnLeaves = (registry, parent, count, type) => {
		const shape = [...type, ChildOf(parent)];
		if (Activity) {
			shape.push(Activity);
		}
		registry.createEntity(count, shape, (...values) => {
			for (let column = 1; column < columns.length; column += 2) {
				values[column].x = VELOCITY_X;
				values[column].y = VELOCITY_Y;
			}
		});
	};

	const populateGraph = (registry) => {
		if (pages) {
			const target = registry.createEntity();
			const other = registry.createEntity();
			registry.setComponent(registry.getComponentId(Root), Root, { id: target });
			for (const [i, type] of archetypes.entries()) {
				const count = Math.floor((i + 1) * spec.entityCount / archetypes.length)
					- Math.floor(i * spec.entityCount / archetypes.length);
				spawnLeaves(registry, target, count, type);
			}
			const distractors = Math.max(1, Math.floor(spec.entityCount / 8));
			spawnLeaves(registry, other, distractors, archetypes[0]);
			return { target, other, distractors };
		}

		const rootCount = Math.min(spec.entityCount, 2048);
		for (let i = 0; i < rootCount; i++) {
			const count = Math.floor((i + 1) * spec.entityCount / rootCount)
				- Math.floor(i * spec.entityCount / rootCount);
			const root = registry.createEntity([Root], (total) => { total.size = count; });
			const branch = registry.createEntity([ChildOf(root)]);
			spawnLeaves(registry, branch, count, archetypes[i % archetypes.length]);
		}
		return { rootCount };
	};

	const graphPhases = (world, population) => {
		const resolved = pages ? related.resolve(world) : roots.resolve(world);
		const background = activity?.resolve(world);
		return [{
			operation: 'graph-tick',
			units: spec.entityCount,
			run: () => world.tick(DT),
			verify(iterations) {
				if (pages) {
					checkMotion(resolved.iterate(population.target), spec.entityCount, iterations);
					checkMotion(resolved.iterate(population.other), population.distractors, 0);
				} else {
					let visited = 0;
					for (const [count, , totals] of resolved) {
						visited += count;
						for (let i = 0; i < count; i++) {
							const expected = totals.size[i] * iterations * columns.length / 2;
							check(totals.x[i] === expected * VELOCITY_X && totals.y[i] === expected * VELOCITY_Y,
								'Graph traversal produced the wrong root total');
						}
					}
					check(visited === population.rootCount, 'Graph root count differs from the scenario');
				}
				if (background) {
					for (const [count, values] of background) {
						for (let i = 0; i < count; i++) {
							check(values.ticks[i] === iterations, 'Background update was missed or applied twice');
						}
					}
				}
			}
		}];
	};

	return {
		builder,
		selector: motionSelector(columns),
		populate: populateGraph,
		workload: (world, selector, population) => ({
			phases: graphPhases(world, population),
			changedEntities: 0,
			verifyVelocities: () => checkVelocities(selector)
		})
	};
};

const defineWorkload = (spec) => {
	const builder = IS_WORKER ? createWorkerWorld() : createWorld();
	if (spec.scenario === 'arena') {
		return defineArena(builder, spec);
	}
	if (spec.scenario === 'octree-ecs' || spec.scenario === 'octree-pack') {
		return defineSpatial(builder, spec);
	}
	if (spec.scenario === 'grid-pairs') {
		return definePairs(builder, spec);
	}
	const columns = Array.from({ length: spec.componentCount }, () => component({ x: f32, y: f32 }));
	const pipeline = spec.scenario === 'pipeline' || spec.scenario === 'frame';
	const output = pipeline ? component({ x: f32, y: f32 }) : null;
	const modifier = spec.payload === 'tag' ? tag() : spec.payload === 'data' ? component({ level: f32 }) : null;
	const data = spec.payload === 'data' ? MODIFIER : undefined;
	const coldColumns =
		spec.layout === 'mixed'
			? [component({ scale: f32, offset: f32 }), component({ width: f32, height: f32, depth: f32, mass: f32 })]
			: [];
	const tags = Array.from({ length: Math.ceil(Math.log2(spec.archetypeCount)) }, () => tag());
	const storedColumns = output ? [...columns, output] : columns;
	const archetypes = Array.from({ length: spec.archetypeCount }, (_, index) => [
		...storedColumns,
		...coldColumns.filter((_, bit) => ((index + 1) & (1 << bit)) !== 0),
		...tags.filter((_, bit) => (index & (1 << bit)) !== 0)
	]);
	for (const descriptor of [...coldColumns, ...storedColumns, ...tags]) {
		builder.registerComponent(descriptor);
	}
	if (spec.scenario === 'graph-pages' || spec.scenario === 'graph-roots') {
		return defineGraphWorkload(spec, builder, columns, archetypes);
	}
	if (modifier) {
		builder.registerComponent(modifier);
	}

	const changes = Math.ceil((spec.entityCount * (spec.churnPercent ?? 0)) / 100);
	const cohort = new BigUint64Array(IS_WORKER ? 0 : changes);
	const selector = motionSelector(columns);
	let copySelector = null;
	let attached = false;
	const register = (motionSystem) => {
		if (spec.mode === 'parallel') {
			motionSystem.parallel();
		}
		builder.registerSystem(motionSystem);
		return motionSystem;
	};

	if (spec.scenario === 'independent') {
		const split = Math.floor(columns.length / 4) * 2;
		for (const group of [columns.slice(0, split), columns.slice(split)]) {
			register(motionSelector(group).system(motionKernel(spec.loop, group.length)));
		}
	} else if (pipeline || (spec.scenario === 'scan' && spec.mode !== 'direct')) {
		const integrate = register(selector.system(motionKernel(spec.loop, columns.length)));
		if (pipeline) {
			copySelector = query().with(output, columns[0]).select(write(output), read(columns[0]));
			const kernel = spec.loop === 'raw' ? copyBatch : (result) => result.each(copyRow);
			const copy = register(copySelector.system(kernel).after(integrate));
			if (spec.scenario === 'frame') {
				builder.registerSystem(
					copySelector
						.system([EntityCommands], (_result, commands) => {
							attached = !attached;
							enqueueComponentChanges(commands, cohort, modifier, data, attached);
						})
						.forceOnMainThread()
						.after(copy)
				);
			}
		}
	}

	return { builder, columns, archetypes, cohort, selector, copySelector, modifier, data };
};

export default function buildWorkerWorld() {
	const spec = JSON.parse(new URL(import.meta.url).searchParams.get('case'));
	return defineWorkload(spec).builder.build();
}

const populate = (registry, archetypes, cohort, entityCount) => {
	let captured = 0;
	for (let index = 0; index < entityCount; index++) {
		const type = archetypes[Math.floor((index * archetypes.length) / entityCount)];
		const id = registry.createEntity(type);
		if (captured < cohort.length && index === Math.floor((captured * entityCount) / cohort.length)) {
			cohort[captured++] = id;
		}
	}
	check(captured === cohort.length, 'Mutation cohort was not populated');
};

const shuffle = (values) => {
	let seed = 0x9e3779b9;
	for (let index = values.length - 1; index > 0; index--) {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		const other = seed % (index + 1);
		[values[index], values[other]] = [values[other], values[index]];
	}
};

const dispatchCounter = (pool) => {
	const counts = { runSystem: 0, runSystemBatch: 0, runJobQueue: 0, sync: 0, drainCommands: 0 };
	if (pool) {
		for (const method of ['call', 'all']) {
			const invoke = pool[method];
			pool[method] = function (operation, ...args) {
				if (Object.hasOwn(counts, operation)) {
					counts[operation]++;
				}
				return invoke.call(this, operation, ...args);
			};
		}
	}
	return () => ({ ...counts });
};

const storageStats = (queryResult) => {
	let tableCount = 0;
	let pages = 0;
	let rows = 0;
	let tableBufferBytes = 0;
	let maxDataColumns = 0;
	for (const table of queryResult.query.tables) {
		maxDataColumns = Math.max(maxDataColumns, table.columnLayout.length);
		let tableRows = 0;
		for (const page of table.pages) {
			pages++;
			tableRows += page.count;
			tableBufferBytes += page.buffer.byteLength;
		}
		tableCount += Number(tableRows > 0);
		rows += tableRows;
	}
	return { tableCount, pages, rows, tableBufferBytes, maxDataColumns };
};

const checkMotion = (result, entityCount, iterations) => {
	const x = VELOCITY_X * DT * iterations;
	const y = VELOCITY_Y * DT * iterations;
	let visits = 0;
	for (const batch of result) {
		visits += batch[0];
		for (let column = 1; column < batch.length; column += 2) {
			const positions = batch[column];
			for (let row = 0; row < batch[0]; row++) {
				check(
					positions.x[row] === x && positions.y[row] === y,
					'Movement result differs from the expected update'
				);
			}
		}
	}
	check(visits === entityCount, 'Movement validation counted an incorrect number of entities');
};

const checkCopy = (result, entityCount) => {
	let visits = 0;
	for (const [count, positions, movement] of result) {
		visits += count;
		for (let row = 0; row < count; row++) {
			check(
				positions.x[row] === movement.x[row] && positions.y[row] === movement.y[row],
				'Pipeline copy lost a movement update'
			);
		}
	}
	check(visits === entityCount, 'Pipeline validation counted an incorrect number of entities');
};

const checkVelocities = (result) => {
	for (const batch of result) {
		for (let column = 2; column < batch.length; column += 2) {
			const { x, y } = batch[column];
			for (let row = 0; row < batch[0]; row++) {
				check(x[row] === VELOCITY_X && y[row] === VELOCITY_Y, 'A stored velocity was changed or lost');
			}
		}
	}
};

const checkModifier = (registry, cohort, modifier, data, attached) => {
	for (const id of cohort) {
		check(registry.hasComponent(id, modifier) === attached, 'Component attachment differs from the expected state');
		if (attached && data) {
			check(registry.getComponent(id, modifier)?.level === data.level, 'Incorrect attached payload');
		}
	}
};

const mutationPhases = (world, spec, { archetypes, cohort, columns, modifier, data }) => {
	const { registry, commands, sync } = world;
	const units = cohort.length;

	if (spec.scenario === 'components') {
		const direct = spec.mode === 'direct';
		const attach = () => {
			if (!direct) {
				enqueueComponentChanges(commands, cohort, modifier, data, true);
				return sync.commit();
			}
			for (const id of cohort) {
				registry.attachComponent(id, modifier, data);
			}
		};
		const detach = () => {
			if (!direct) {
				enqueueComponentChanges(commands, cohort, modifier, data, false);
				return sync.commit();
			}
			for (const id of cohort) {
				registry.detachComponent(id, modifier);
			}
		};
		return [
			{
				operation: 'attach',
				units,
				run: attach,
				verify: () => checkModifier(registry, cohort, modifier, data, true)
			},
			{
				operation: 'detach',
				units,
				run: detach,
				verify: () => checkModifier(registry, cohort, modifier, data, false)
			}
		];
	}

	if (spec.scenario === 'entities') {
		const spawned = new BigUint64Array(units);
		return [
			{
				operation: 'spawn',
				units,
				run: () => {
					for (let i = 0; i < units; i++) {
						spawned[i] = registry.createEntity(archetypes[i % archetypes.length]);
					}
				},
				verify: () => {
					for (const id of spawned) {
						check(registry.hasComponent(id, columns[0]), 'Spawned entity is missing from its archetype');
					}
				}
			},
			{
				operation: 'despawn',
				units,
				run: () => {
					for (const id of spawned) {
						registry.destroyEntity(id);
					}
				},
				verify: () => {
					for (const id of spawned) {
						check(!registry.exists(id), 'Despawned entity still exists');
					}
				}
			}
		];
	}

	shuffle(cohort);
	return [
		{
			operation: 'lookup-update',
			units,
			run: () => {
				for (const id of cohort) {
					const position = registry.getComponent(id, columns[0]);
					position.x += 1;
				}
			},
			verify: (iterations) => {
				for (const id of cohort) {
					check(registry.getComponent(id, columns[0]).x === iterations, 'Lookup update was lost');
				}
			}
		}
	];
};

export const prepareWorkload = async (spec) => {
	if (spec.scenario === 'grid-pairs' && spec.mode === 'direct') {
		return prepareDirectPairs(spec);
	}
	const model = defineWorkload(spec);
	const { builder, archetypes, cohort, columns, selector, copySelector, modifier, data } = model;
	if (spec.workers > 0) {
		const source = new URL(import.meta.url);
		source.searchParams.set('case', JSON.stringify(spec));
		builder.useThreads(spec.workers, source.href);
	}
	const start = performance.now();
	const world = await builder.build();
	const buildMs = performance.now() - start;

	try {
		check(
			world.threads.ecsCount === spec.workers,
			`Expected ${spec.workers} workers, got ${world.threads.ecsCount}`
		);
		const populateStart = performance.now();
		if (model.populate) {
			const population = model.populate(world.registry, world);
			const result = selector.resolve(world);
			const populateMs = performance.now() - populateStart;
			const syncStart = performance.now();
			await world.sync.commit();
			const initialSyncMs = performance.now() - syncStart;
			return {
				...model.workload(world, result, population),
				buildMs,
				populateMs,
				initialSyncMs,
				dispatches: dispatchCounter(world.threads.ecs),
				storage: () => storageStats(result),
				dispose: () => world.dispose()
			};
		}

		populate(world.registry, archetypes, cohort, spec.entityCount);
		const result = selector.resolve(world);
		for (const batch of result) {
			for (let column = 2; column < batch.length; column += 2) {
				batch[column].x.fill(VELOCITY_X, 0, batch[0]);
				batch[column].y.fill(VELOCITY_Y, 0, batch[0]);
			}
		}
		const populateMs = performance.now() - populateStart;
		const syncStart = performance.now();
		await world.sync.commit();
		const initialSyncMs = performance.now() - syncStart;
		check(
			storageStats(result).tableCount === spec.archetypeCount,
			'Initial archetype count differs from the scenario'
		);

		const dispatches = dispatchCounter(world.threads.ecs);
		const copyResult = copySelector?.resolve(world);
		const motion = spec.scenario === 'scan' || spec.scenario === 'independent' || copyResult;
		const kernel = motionKernel(spec.loop, columns.length);
		const runFrame =
			spec.scenario === 'frame'
				? async () => {
						await world.tick(DT);
						if (world.sync.hasPendingChanges()) {
							await world.sync.commit();
						}
					}
				: () => world.tick(DT);

		const phases = motion
			? [
					{
						operation: spec.scenario === 'scan' ? 'iterate' : 'tick',
						units: spec.entityCount,
						run: spec.mode === 'direct' ? () => kernel(result) : runFrame,
						verify: (iterations) => {
							checkMotion(result, spec.entityCount, iterations);
							if (copyResult) {
								checkCopy(copyResult, spec.entityCount);
							}
							if (spec.scenario === 'frame') {
								checkModifier(world.registry, cohort, modifier, data, iterations % 2 === 1);
							}
						}
					}
				]
			: mutationPhases(world, spec, model);

		return {
			phases,
			buildMs,
			populateMs,
			initialSyncMs,
			dispatches,
			changedEntities: cohort.length,
			verifyVelocities: () => checkVelocities(result),
			storage: () => {
				const stats = storageStats(result);
				check(stats.rows === spec.entityCount, 'Final live entity count differs from the scenario');
				return stats;
			},
			dispose: () => world.dispose()
		};
	} catch (error) {
		await world.dispose();
		throw error;
	}
};
