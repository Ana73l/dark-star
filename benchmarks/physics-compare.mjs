import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

import { parseOptions } from './matrix.mjs';
import { runNativeRapier } from './native-rapier/bridge.mjs';
import { measure, summarize, verify } from './run.mjs';
import { contactDepth } from './spatial-contact.mjs';
import { prepareDirectPairs } from './spatial-pairs.mjs';
import { prepareWorkload } from './workloads.mjs';

const require = createRequire(resolve(process.env.ECS_PHYSICS_DEPS ?? '.', 'package.json'));
const args = process.argv.slice(2);
const engineOption = args.find((arg) => arg.startsWith('--engines='));
const engines = (engineOption?.slice('--engines='.length) ?? 'dark-star,cannon,rapier').split(',');
assert(engines.every((name) => ['dark-star', 'cannon', 'rapier', 'rapier-simd', 'rapier-native'].includes(name)),
	'Choose dark-star, cannon, rapier, rapier-simd, or rapier-native');
const native = engines.includes('rapier-native') ? process.env.ECS_NATIVE_RAPIER_BIN : undefined;
assert(!engines.includes('rapier-native') || native, 'Set ECS_NATIVE_RAPIER_BIN to the native benchmark executable');
const options = parseOptions(['--counts=1000,10000', '--spatial=density,combat', '--workers=8',
	...args.filter((arg) => arg !== engineOption)]);
assert(options.runtime === 'node', 'The physics comparison runs in Node');
const CANNON = engines.includes('cannon') ? require('cannon-es') : null;
const rapierBuilds = [];
for (const [option, label, path] of [
	['rapier', 'Rapier 3D', '@dimforge/rapier3d-compat'],
	['rapier-simd', 'Rapier 3D SIMD', '@dimforge/rapier3d-simd-compat']
]) {
	if (engines.includes(option)) {
		const rapier = require(path);
		await rapier.init();
		rapierBuilds.push({ label, rapier });
	}
}

const adapter = ({ source, local, incoming, stats }, createIndex) => {
	const { x, y, z, extent, box } = source;
	const { depth, other } = local;
	let candidates = 0;
	let overlaps = 0;
	let contacts = 0;
	const index = createIndex(source, (a, b) => {
		candidates++;
		const dx = Math.abs(x[a] - x[b]);
		const dy = Math.abs(y[a] - y[b]);
		const dz = Math.abs(z[a] - z[b]);
		const ae = extent[a];
		const be = extent[b];
		const radius = ae + be;
		const separation = Math.max(dx, dy, dz);
		if (separation >= radius) {
			return;
		}
		overlaps++;
		const ab = box[a];
		const bb = box[b];
		const half = ab === bb ? 0 : ab ? ae : be;
		const penetration = contactDepth(dx, dy, dz, separation, radius, half, !ab && !bb);
		if (penetration === 0) {
			return;
		}
		contacts++;
		if (penetration > depth[a] || (penetration === depth[a] && b < other[a])) {
			depth[a] = penetration;
			other[a] = b;
		}
		if (penetration > depth[b] || (penetration === depth[b] && a < other[b])) {
			depth[b] = penetration;
			other[b] = a;
		}
	});
	return {
		detect() {
			const start = performance.timeOrigin + performance.now();
			depth.fill(0);
			incoming.depth.fill(0);
			candidates = overlaps = contacts = 0;
			index.detect();
			stats[0] = candidates;
			stats[1] = overlaps;
			stats[2] = contacts;
			const end = performance.timeOrigin + performance.now();
			for (let row = 0; row < stats.length; row += 5) {
				stats[row + 3] = start;
				stats[row + 4] = end;
			}
		},
		dispose: index.dispose
	};
};

const cannonIndex = ({ x, y, z, extent, box }, pair) => {
	const world = new CANNON.World();
	world.collisionMatrix = new CANNON.ObjectCollisionMatrix();
	world.collisionMatrixPrevious = new CANNON.ObjectCollisionMatrix();
	const sweep = new CANNON.SAPBroadphase(world);
	sweep.useBoundingBoxes = true;
	const first = [];
	const second = [];
	for (let id = 0; id < x.length; id++) {
		const radius = extent[id];
		const shape = box[id]
			? new CANNON.Box(new CANNON.Vec3(radius, radius, radius)) : new CANNON.Sphere(radius);
		world.addBody(new CANNON.Body({ shape, mass: 1, position: new CANNON.Vec3(x[id], y[id], z[id]) }));
	}
	sweep.autoDetectAxis();
	const { bodies } = world;
	return {
		detect() {
			first.length = second.length = 0;
			for (let id = 0; id < bodies.length; id++) {
				const body = bodies[id];
				body.position.set(x[id], y[id], z[id]);
				body.aabbNeedsUpdate = true;
			}
			sweep.dirty = true;
			sweep.collisionPairs(world, first, second);
			for (let i = 0; i < first.length; i++) {
				pair(first[i].index, second[i].index);
			}
		},
		dispose() {}
	};
};

const rapierIndex = (rapier, { x, y, z, extent, box }, pair) => {
	const world = new rapier.World({ x: 0, y: 0, z: 0 });
	const colliders = [];
	const ids = new Map();
	const translation = { x: 0, y: 0, z: 0 };
	for (let id = 0; id < x.length; id++) {
		const radius = extent[id];
		const desc = box[id] ? rapier.ColliderDesc.cuboid(radius, radius, radius) : rapier.ColliderDesc.ball(radius);
		const collider = world.createCollider(desc.setSensor(true).setActiveCollisionTypes(rapier.ActiveCollisionTypes.FIXED_FIXED)
			.setTranslation(x[id], y[id], z[id]));
		ids.set(collider.handle, id);
		colliders.push(collider);
	}
	const { narrowPhase } = world;
	let left = 0;
	const collect = (handle) => {
		const right = ids.get(handle);
		if (right > left) {
			pair(left, right);
		}
	};
	return {
		detect() {
			for (let id = 0; id < colliders.length; id++) {
				translation.x = x[id];
				translation.y = y[id];
				translation.z = z[id];
				colliders[id].setTranslation(translation);
			}
			world.step();
			for (left = 0; left < colliders.length; left++) {
				narrowPhase.intersectionPairsWith(colliders[left].handle, collect);
			}
		},
		dispose: () => world.free()
	};
};

const benchmark = async (engine, spec, createIndex) => {
	const workload = createIndex ? prepareDirectPairs(spec, (grid) => adapter(grid, createIndex)) : await prepareWorkload(spec);
	try {
		const { timings } = await measure(workload, options);
		await verify(workload, options.warmup + options.samples);
		const { checksum, contacts, visible, actualPairs, searchMs, candidates } = workload.details();
		const { p50Ms: p50, p95Ms: p95 } = summarize(workload.phases[0], timings[0]);
		return { scene: spec.payload, bodies: spec.entityCount, engine, workers: spec.workers, threads: spec.workers + 1,
			p50, p95, searchMs, candidates, checksum, contacts, visible, actualPairs };
	} finally {
		await workload.dispose();
	}
};

if (!options.json) {
	console.log('Scene    |   Bodies | Engine         | Threads |     p50 ms |     p95 ms |   Mean pairs');
}
for (const payload of options.spatial) {
	assert(['density', 'combat', 'moving'].includes(payload), 'Choose density, combat, or moving for physics comparison');
	for (const entityCount of options.counts) {
		const spec = { scenario: 'grid-pairs', entityCount, payload, archetypeCount: 2, componentCount: 5, layout: 'mixed',
			loop: 'raw', commonExtraction: true };
		let expected;
		const check = (record) => {
			const { engine, bodies, scene, threads, p50, p95, checksum, contacts, visible, actualPairs } = record;
			const outcome = [checksum, contacts, visible, actualPairs];
			expected ??= outcome;
			assert.deepEqual(outcome, expected, `${engine} produced different simulation results`);
			if (options.json) {
				console.log(JSON.stringify(record));
			} else {
				console.log([scene.padEnd(8), String(bodies).padStart(8), engine.padEnd(14), String(threads).padStart(7),
					p50.toFixed(3).padStart(10), p95.toFixed(3).padStart(10), actualPairs.toFixed(1).padStart(12)].join(' | '));
			}
		};
		const run = async (name, mode, workers, createIndex) => check(await benchmark(name, { ...spec, mode, workers }, createIndex));
		if (engines.includes('dark-star')) {
			await run('Dark Star', 'single', 0);
			for (const workers of options.workers) {
				await run('Dark Star', 'queued', workers);
			}
		}
		if (CANNON) {
			await run('Cannon-es', 'direct', 0, cannonIndex);
		}
		for (const { label, rapier } of rapierBuilds) {
			await run(label, 'direct', 0, (source, pair) => rapierIndex(rapier, source, pair));
		}
		if (native) {
			for (const record of runNativeRapier(native, spec, options)) {
				check(record);
			}
		}
	}
}
