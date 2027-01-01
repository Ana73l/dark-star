import { Entity, NIL_ID, query, read, write } from '@dark-star/ecs';
import { Point3 } from '@dark-star/geometry3';
import { Mesh, ShadowCaster3, ShadowReceiver3, Tint } from '@dark-star/graphics';
import { Acceleration3, Velocity3 } from '@dark-star/kinematics3';
import { ShadowSettings3 } from '@dark-star/render';
import { SpatialStatic } from '@dark-star/spatial';
import { Position3, Rotation3, Scale3 } from '@dark-star/transforms3';
import { expect, it } from 'vitest';

import createGame, { createShowcase } from '../src/bootstrap';
import { BuildGrid } from '../src/building/build-grid';
import { BuildRequested } from '../src/building/build-requested.event';
import { SelectedTower } from '../src/building/selected-tower.component';
import { createTower, MUZZLE_LENGTH, TURRET_HEIGHT } from '../src/building/tower';
import { TowerBase } from '../src/building/tower-base.tag';
import { TowerLevel } from '../src/building/tower-level.component';
import { UpgradeRequested } from '../src/building/upgrade-requested.event';
import { PROJECTILE_SPEED } from '../src/combat/aim.system';
import { Damage } from '../src/combat/damage.component';
import { Enemy } from '../src/combat/enemy.tag';
import { EnemyIndex } from '../src/combat/enemy-index';
import { FireRate } from '../src/combat/fire-rate.component';
import { Health } from '../src/combat/health.component';
import { Range } from '../src/combat/range.component';
import { Target } from '../src/combat/target.component';
import { Turret } from '../src/combat/turret.component';
import { campaign } from '../src/config/campaign';
import { stressTest } from '../src/config/stress';
import { BaseHealth } from '../src/core/base-health.component';
import { MatchPhase, MatchState } from '../src/core/match-state.component';
import { PauseRequested } from '../src/core/pause-requested.event';
import { Gold } from '../src/economy/gold.component';
import { Reward } from '../src/economy/reward.component';
import { PathId } from '../src/enemy-ai/path-id.component';
import { ReachedGoal } from '../src/enemy-ai/reached-goal.tag';
import { WaveState } from '../src/enemy-ai/wave-state.component';
import { WaypointIndex } from '../src/enemy-ai/waypoint-index.component';
import { getPath, LANES_PER_ROAD, STRESS_ROADS } from '../src/enemy-ai/path-data';
import { MoveSpeed } from '../src/movement/move-speed.component';
import { Lifetime } from '../src/projectiles/lifetime.component';
import { Projectile } from '../src/projectiles/projectile.tag';
import { ProjectileHit } from '../src/projectiles/projectile-hit.event';
import { BattlefieldMeshes } from '../src/scene/battlefield-meshes.singleton';
import { ImpactEmitter } from '../src/scene/impact-emitter.resource';
import { Impact } from '../src/scene/impact.component';
import { cellCenter } from '../src/terrain/build-cells';
import { DEFENSE_HEIGHT } from '../src/terrain/defense-terrain';

import './local-models';

const STEP = 1 / 64;

it('seeds the stress preset and its world-local models before the first tick', async () => {
	const { builder } = createShowcase({ preset: stressTest(32) });
	await using world = await builder.useThreads(1).build();
	const enemies = query().with(Enemy).select(Entity).resolve(world);
	const meshes = read(BattlefieldMeshes).resolve(world);
	expect(read(MatchState).resolve(world).phase).toBe(MatchPhase.Assault);
	expect(read(Gold).resolve(world).value).toBe(1200);
	expect(read(BaseHealth).resolve(world).current).toBe(200_000);
	expect(read(WaveState).resolve(world).remaining).toBe(Infinity);
	expect(meshes.pad).toBeGreaterThan(0);
	expect(meshes.towerBase).toBeGreaterThan(0);
	expect(meshes.turret).toBeGreaterThan(0);
	expect(read(ShadowSettings3).resolve(world).enabled).toBe(false);
	const props = query().with(SpatialStatic, Mesh, ShadowCaster3, ShadowReceiver3).select(Entity);
	expect([...props.resolve(world)].length).toBeGreaterThan(0);
	expect([...query().with(Enemy, ShadowCaster3).select(Entity).resolve(world)]).toHaveLength(0);
	expect(meshes.buildGrid).toBe(0);
	expect([...enemies].reduce((total, [count]) => total + count, 0)).toBe(32);

	await world.tick(STEP);
	const [, ids] = [...enemies][0];
	const { x, y, z } = world.registry.getComponent(ids[0], Position3)!;
	expect(world.resources.get(EnemyIndex).nearest(x, y, z, 0)).toBe(ids[0]);
});

it('keeps both outer lanes at the road elevation as a stress sector climbs', () => {
	const road = STRESS_ROADS[0].waypoints;
	const climb = road.findIndex((point, index) => index > 0 && point.y > road[index - 1].y);
	expect(climb).toBeGreaterThan(0);
	const right = getPath(0).waypoints[climb];
	const left = getPath(LANES_PER_ROAD - 1).waypoints[climb];
	expect(left.y).toBe(road[climb].y);
	expect(right.y).toBe(road[climb].y);
	expect(left.z).toBeLessThan(road[climb].z);
	expect(right.z).toBeGreaterThan(road[climb].z);
});

it('uses the world tick delta for the wave countdown and respects pause', async () => {
	const world = await createGame().useThreads(1).build();
	try {
		const match = write(MatchState).resolve(world);
		const wave = write(WaveState).resolve(world);
		const enemies = query().with(Enemy).select(Entity).resolve(world);
		wave.countdown = 2 * STEP;
		match.paused = 1;
		await world.tick(STEP);
		expect(wave.countdown).toBe(2 * STEP);

		match.paused = 0;
		await world.tick();
		expect(wave.countdown).toBe(2 * STEP);
		await world.tick(STEP / 2);
		expect(wave.countdown).toBe(1.5 * STEP);
		expect(match.phase).toBe(MatchPhase.Preparation);
		await world.tick(1.5 * STEP);
		expect(match.phase).toBe(MatchPhase.Assault);
		expect(wave.index).toBe(0);
		expect([...enemies][0][0]).toBe(1);
	} finally {
		await world.dispose();
	}
});

it('destroys only the turret owned by the demolished tower base', async () => {
	await using world = await createGame().useThreads(1).build();
	const turret = createTower(world, 28, 10, -40, 0);
	const bases = query().with(TowerBase).select(Entity).resolve(world);
	const [, ids] = [...bases][0];
	const base = ids[0];
	const other = createTower(world, 54, 7, -16, 0);

	world.commands.destroy(base);
	await world.tick(STEP);

	expect(world.registry.exists(turret)).toBe(false);
	expect(world.registry.exists(other)).toBe(true);
});

it('updates the turret when its base moves after several stationary ticks', async () => {
	await using world = await createGame().useThreads(1).build();
	const tower = createTower(world, 28, 10, -40, 0);
	const bases = query().with(TowerBase).select(Entity).resolve(world);
	const [, ids] = [...bases][0];
	const base = ids[0];
	await world.tick(STEP);
	await world.tick(STEP);

	world.registry.setComponent(base, Position3, { x: 54, y: 7, z: -16 });
	await world.tick(STEP);
	const position = world.registry.getComponent(tower, Position3)!;
	expect(position.x).toBe(54);
	expect(position.y).toBeCloseTo(7 + TURRET_HEIGHT);
	expect(position.z).toBe(-16);
});

it('aims and resolves hits using the same updated enemy position after crossing cells', async () => {
	const world = await createGame().useThreads(1).build();
	try {
		const { registry } = world;
		const tower = createTower(world, 28, 10, -40, Math.PI / 2);
		const y = registry.getComponent(tower, Position3)!.y;
		const enemy = registry.createEntity([Enemy, Point3, Position3, Velocity3, Health]);
		registry.setComponent(enemy, Position3, { x: 190, y, z: -40 });
		registry.setComponent(enemy, Velocity3, { x: -600, y: 0, z: 0 });
		registry.setComponent(enemy, Health, { current: 10, max: 10 });

		const shot = registry.createEntity([Projectile, Position3, Damage, Lifetime]);
		registry.setComponent(shot, Position3, { x: 40, y, z: -40 });
		registry.setComponent(shot, Damage, { value: 2 });
		registry.setComponent(shot, Lifetime, { seconds: 1 });

		await world.tick(0.25);
		expect(registry.getComponent(tower, Target)!.entity).toBe(enemy);
		expect(registry.getComponent(enemy, Health)!.current).toBe(8);
		expect(registry.getComponent(shot, Position3)).toBeNull();
	} finally {
		await world.dispose();
	}
});

it('marks arrivals at the last waypoint and charges the base exactly once on the next tick', async () => {
	await using world = await createGame().useThreads(1).build();
	const { registry } = world;
	const base = read(BaseHealth).resolve(world);
	const initialHealth = base.current;
	write(WaveState).resolve(world).countdown = 0;
	await world.tick(STEP);
	const enemies = query().with(Enemy).select(Entity).resolve(world);
	const [, ids] = [...enemies][0];
	const enemy = ids[0];
	const { waypoints } = getPath(registry.getComponent(enemy, PathId)!.value);
	const last = waypoints.length - 1;
	const { x, y, z } = waypoints[last];
	registry.setComponent(enemy, WaypointIndex, { value: last });
	registry.setComponent(enemy, Position3, { x, y, z });

	await world.tick(STEP);
	expect(registry.hasComponent(enemy, ReachedGoal)).toBe(true);
	expect(registry.getComponent(enemy, Velocity3)!.x).toBe(0);
	expect(base.current).toBe(initialHealth);

	await world.tick(STEP);
	expect(registry.getComponent(enemy, Health)).toBeNull();
	expect(base.current).toBe(initialHealth - 1);
	await world.tick(STEP);
	expect(base.current).toBe(initialHealth - 1);
});

it('resolves a lethal hit at the gate before base damage, rewards and impact cleanup', async () => {
	await using world = await createGame().useThreads(1).build();
	const { registry } = world;
	const position = { x: 100, y: 0, z: -100 };
	const enemy = registry.createEntity([Enemy, Point3, Position3, Health, Reward, ReachedGoal]);
	registry.setComponent(enemy, Position3, position);
	registry.setComponent(enemy, Health, { current: 1, max: 1 });
	registry.setComponent(enemy, Reward, { value: 9 });
	const shot = registry.createEntity([Projectile, Position3, Damage, Lifetime]);
	registry.setComponent(shot, Position3, position);
	registry.setComponent(shot, Damage, { value: 1 });
	registry.setComponent(shot, Lifetime, { seconds: 1 });

	const base = read(BaseHealth).resolve(world);
	const gold = read(Gold).resolve(world);
	const initialGold = gold.value;
	await world.tick(STEP);
	expect(registry.getComponent(enemy, Health)).toBeNull();
	expect(base.current).toBe(base.max);
	expect(gold.value).toBe(initialGold + 9);
	const impacts = query().with(Impact, Mesh).select(read(Mesh)).resolve(world);
	const meshes = read(BattlefieldMeshes).resolve(world);
	const particles = () => {
		const assets: number[] = [];
		for (const [count, mesh] of impacts) {
			for (let row = 0; row < count; row++) {
				assets.push(mesh.asset[row]);
			}
		}

		return assets.sort();
	};
	const burst = [
		meshes.flash, meshes.smoke, meshes.smoke,
		meshes.spark, meshes.spark, meshes.spark, meshes.spark
	].sort();
	expect(particles()).toEqual(burst);

	await world.tick(STEP);
	expect(gold.value).toBe(initialGold + 9);
	expect(particles()).toEqual(burst);

	await world.tick(0.1);
	expect(particles()).toEqual(burst.filter(id => id !== meshes.flash));
	await world.tick(0.3);
	expect(particles()).toEqual([meshes.smoke, meshes.smoke]);
	await world.tick(0.5);
	expect(particles()).toEqual([]);
});

it('skips distant bursts without skipping damage and pauses motion and fading together', async () => {
	await using world = await createGame().useThreads(1).build();
	const { registry } = world;
	const meshes = read(BattlefieldMeshes).resolve(world);
	const target = registry.createEntity([Health], (health) => {
		health.current = 100;
	});
	// At z = -50 the camera sees x = 100..200. Keep both edges, including drifting smoke.
	world.resources.get(ImpactEmitter).setCamera(
		{ x: 150, y: 20, z: 0 },
		{ x: 0, y: 0, z: 0, w: 1 },
		{ near: 1, far: 1000, fovY: Math.PI / 2 },
		1
	);
	await world.execute([write(ProjectileHit)], (hits) => {
		hits.emit({ target, amount: 1, x: 500, y: 20, z: -50 });
		hits.emit({ target, amount: 1, x: 100, y: 20, z: -50 });
		hits.emit({ target, amount: 1, x: 150, y: 20, z: 50 });
		hits.emit({ target, amount: 1, x: 200, y: 20, z: -50 });
	});
	await world.tick(STEP);

	const particles = query()
		.with(Impact, Position3, Mesh)
		.select(Entity, read(Position3), read(Mesh))
		.resolve(world);
	const origins: number[] = [];
	let smoke = NIL_ID;
	let spark = NIL_ID;
	for (const [count, ids, positions, models] of particles) {
		for (let row = 0; row < count; row++) {
			origins.push(positions.x[row]);
			if (models.asset[row] === meshes.smoke) {
				smoke = ids[row];
			}
			if (models.asset[row] === meshes.spark) {
				spark = ids[row];
			}
		}
	}
	expect(origins.sort()).toEqual([...Array(7).fill(100), ...Array(7).fill(200)]);
	expect(registry.getComponent(target, Health)!.current).toBe(96);

	const puff = () => ({
		y: registry.getComponent(smoke, Position3)!.y,
		size: registry.getComponent(smoke, Scale3)!.x,
		opacity: registry.getComponent(smoke, Tint)!.a,
		seconds: registry.getComponent(smoke, Impact)!.seconds
	});
	const start = puff();
	const launchSpeed = registry.getComponent(spark, Velocity3)!.y;
	expect(start.opacity).toBe(0);
	await world.tick(0.1);
	const rising = puff();
	expect(rising.y).toBeGreaterThan(start.y);
	expect(rising.size).toBeGreaterThan(start.size);
	expect(rising.opacity).toBeGreaterThan(0);
	expect(registry.getComponent(spark, Velocity3)!.y).toBeLessThan(launchSpeed);

	const toggle = () => world.execute([write(PauseRequested)], (requests) => requests.emit({ toggle: 1 }));
	await toggle();
	await world.tick(1);
	expect(puff()).toEqual(rising);
	await toggle();
	await world.tick(0.1);
	expect(puff().opacity).toBeLessThan(rising.opacity);
});

it('fires along the barrel toward a lower target and raises the impact above the hit', async () => {
	await using world = await createGame().useThreads(1).build();
	const { registry } = world;
	const tower = createTower(world, 100, DEFENSE_HEIGHT, -100, 0);
	const target = registry.createEntity([Enemy, Point3, Position3, Health]);
	registry.setComponent(target, Position3, { x: 112, y: 20, z: -64 });
	registry.setComponent(target, Health, { current: 100, max: 100 });
	await world.tick(0.2);

	const height = DEFENSE_HEIGHT + TURRET_HEIGHT;
	const length = Math.hypot(12, 20 - height, 36);
	const direction = [12 / length, (20 - height) / length, 36 / length];
	const shots = query()
		.with(Projectile, Position3, Velocity3)
		.select(read(Position3), read(Velocity3))
		.resolve(world);
	const [count, positions, velocities] = [...shots][0];
	expect(count).toBe(1);
	const origin = [100, height, -100];
	const { x, y, z, w } = registry.getComponent(tower, Rotation3)!;
	const barrel = [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)];
	for (const [index, axis] of (['x', 'y', 'z'] as const).entries()) {
		expect(barrel[index]).toBeCloseTo(direction[index]);
		expect(positions[axis][0]).toBeCloseTo(origin[index] + MUZZLE_LENGTH * direction[index]);
		expect(velocities[axis][0]).toBeCloseTo(PROJECTILE_SPEED * direction[index]);
	}

	await world.tick((length - MUZZLE_LENGTH) / PROJECTILE_SPEED);
	expect(registry.getComponent(target, Health)!.current).toBeLessThan(100);
	const impacts = query().with(Impact, Position3).select(read(Position3)).resolve(world);
	let hitCount = 0;
	for (const [size, hits] of impacts) {
		hitCount += size;
		for (let row = 0; row < size; row++) {
			expect(hits.x[row]).toBeCloseTo(112);
			expect(hits.y[row]).toBeCloseTo(22.25);
			expect(hits.z[row]).toBeCloseTo(-64);
		}
	}
	expect(hitCount).toBe(7);
});

it('uses 3D center distances, breaks ties in enemy order and drops despawned targets', async () => {
	const world = await createGame().useThreads(1).build();
	try {
		const { registry } = world;
		const index = world.resources.get(EnemyIndex);
		const addEnemy = (x: number, y: number) => {
			const id = registry.createEntity([Enemy, Point3, Position3]);
			registry.setComponent(id, Position3, { x, y, z: -40 });
			return id;
		};
		const first = addEnemy(29, 20);
		const second = addEnemy(27, 20);
		const elevated = addEnemy(28, 22);
		const other = registry.createEntity([Point3, Position3]);
		registry.setComponent(other, Position3, { x: 28, y: 20, z: -40 });

		await world.tick(STEP);
		expect(index.nearest(28, 20, -40, 0.99)).toBe(NIL_ID);
		expect(index.nearest(28, 20, -40, 1)).toBe(first);
		registry.destroyEntity(first);
		await world.tick(STEP);
		expect(index.nearest(28, 20, -40, 1)).toBe(second);
		registry.destroyEntity(second);
		await world.tick(STEP);
		expect(index.nearest(28, 20, -40, 1.3)).toBe(NIL_ID);
		expect(index.nearest(28, 20, -40, 2)).toBe(elevated);
		registry.destroyEntity(elevated);
		await world.tick(STEP);
		expect(index.nearest(28, 20, -40, 100)).toBe(NIL_ID);
	} finally {
		await world.dispose();
	}
});

it('lets shots travel and turrets settle during an intermission', async () => {
	const world = await createGame().useThreads(1).build();
	try {
		const { registry } = world;
		const tower = createTower(world, 100, 22, -100, 0.25);
		const turret = registry.getComponent(tower, Turret)!;
		const rotation = registry.getComponent(tower, Rotation3)!;
		turret.currentYaw = 1;
		turret.currentPitch = -0.5;
		const shot = registry.createEntity([Projectile, Position3, Velocity3, Lifetime, Damage]);
		registry.setComponent(shot, Velocity3, { x: 10, y: 0, z: 0 });
		registry.setComponent(shot, Lifetime, { seconds: 0.25 });
		const match = write(MatchState).resolve(world);
		const wave = write(WaveState).resolve(world);
		match.phase = MatchPhase.Assault;
		wave.remaining = 0;
		await world.tick(STEP);
		expect(match.phase).toBe(MatchPhase.Preparation);
		expect(wave.index).toBe(1);
		expect(wave.countdown).toBe(campaign.waves[1].delay);
		expect(2 * (rotation.y * rotation.z - rotation.w * rotation.x)).toBeCloseTo(Math.sin(turret.currentPitch));

		await world.tick(2 * STEP);
		expect(registry.getComponent(shot, Position3)!.x).toBe(10 * 3 * STEP);
		expect(registry.getComponent(shot, Lifetime)!.seconds).toBe(0.25 - 3 * STEP);
		for (let i = 0; i < 24; i++) {
			await world.tick(STEP);
		}
		expect(registry.getComponent(shot, Position3)).toBeNull();
		expect(registry.getComponent(tower, Target)!.entity).toBe(0n);
		expect(turret.currentYaw).toBeCloseTo(0.25);
		expect(turret.currentPitch).toBeCloseTo(0);
		expect(rotation.y).toBeCloseTo(Math.sin(0.25 / 2));
		expect(rotation.w).toBeCloseTo(Math.cos(0.25 / 2));
	} finally {
		await world.dispose();
	}
});

it('charges for cannon upgrades and updates the live turret stats', async () => {
	const world = await createGame().useThreads(1).build();
	try {
		const { registry } = world;
		const grid = world.resources.get(BuildGrid);
		const [column, row] = [...grid.cells][0];
		await world.execute([write(BuildRequested)], (requests) => requests.emit({ column, row }));
		await world.tick(STEP);
		const tower = grid.towerAt(column, row);
		const position = registry.getComponent(tower, Position3)!;
		expect(position.x).toBe(cellCenter(column));
		expect(position.y).toBeCloseTo(DEFENSE_HEIGHT + TURRET_HEIGHT);
		expect(position.z).toBe(-cellCenter(row));
		const gold = read(Gold).resolve(world);
		expect(gold.value).toBe(450);
		const models = read(BattlefieldMeshes).resolve(world);
		expect(registry.getComponent(tower, Mesh)!.asset).toBe(models.turret);
		await world.execute([write(SelectedTower), write(UpgradeRequested)], (selected, requests) => {
			selected.id = tower;
			requests.emit({ tower });
		});
		await world.tick(STEP);
		expect(registry.getComponent(tower, Mesh)!.asset).toBe(models.reinforcedTurret);
		await world.execute([write(UpgradeRequested)], (requests) => {
			requests.emit({ tower });
			requests.emit({ tower });
		});
		await world.tick(STEP);
		expect(gold.value).toBe(140);
		expect(registry.getComponent(tower, Mesh)!.asset).toBe(models.heavyTurret);
		expect(registry.getComponent(tower, TowerLevel)!.rank).toBe(2);
		expect(registry.getComponent(tower, Damage)!.value).toBe(38);
		expect(registry.getComponent(tower, Range)!.value).toBe(164);
		expect(registry.getComponent(tower, FireRate)!.shotsPerSecond).toBeCloseTo(1.9);
	} finally {
		await world.dispose();
	}
});

it('stops fast enemies at a waypoint so they can turn on the next tick', async () => {
	const world = await createGame().useThreads(1).build();
	try {
		const { registry } = world;
		write(WaveState).resolve(world).countdown = 0;
		await world.tick(STEP);
		const enemies = query().with(Enemy).select(Entity).resolve(world);
		const [, ids] = [...enemies][0];
		const id = ids[0];
		const lane = registry.getComponent(id, PathId)!.value;
		const [, turn, next] = getPath(lane).waypoints;
		registry.setComponent(id, MoveSpeed, { value: 22 });
		registry.setComponent(id, Position3, { x: turn.x - 0.15, y: turn.y, z: turn.z });

		await world.tick(STEP);
		expect(registry.getComponent(id, Position3)!.x).toBe(turn.x);
		expect(world.resources.get(EnemyIndex).nearest(turn.x, turn.y, turn.z, 0)).toBe(id);
		await world.tick();
		expect(registry.getComponent(id, WaypointIndex)!.value).toBe(1);
		expect(registry.getComponent(id, Position3)!.x).toBe(turn.x);
		await world.tick(STEP);
		expect(registry.getComponent(id, WaypointIndex)!.value).toBe(2);
		const { x, y, z, w } = registry.getComponent(id, Rotation3)!;
		const dx = next.x - turn.x;
		const dy = next.y - turn.y;
		const dz = next.z - turn.z;
		const length = Math.hypot(dx, dy, dz);
		expect(2 * (x * z + w * y)).toBeCloseTo(dx / length);
		expect(2 * (y * z - w * x)).toBeCloseTo(dy / length);
		expect(1 - 2 * (x * x + y * y)).toBeCloseTo(dz / length);
	} finally {
		await world.dispose();
	}
});

it('pauses and resumes kinematics on the tick that handles a pause request', async () => {
	const world = await createGame().useThreads(1).build();
	try {
		const { registry } = world;
		const shot = registry.createEntity([Projectile, Position3, Velocity3, Acceleration3, Lifetime]);
		registry.setComponent(shot, Velocity3, { x: 10, y: 0, z: 0 });
		registry.setComponent(shot, Acceleration3, { x: 64, y: 0, z: 0 });
		registry.setComponent(shot, Lifetime, { seconds: 0.25 });
		const requestPause = () => world.execute([write(PauseRequested)], (requests) => requests.emit({ toggle: 1 }));

		await requestPause();
		await world.tick(STEP);
		expect(registry.getComponent(shot, Velocity3)!.x).toBe(10);
		expect(registry.getComponent(shot, Position3)!.x).toBe(0);
		expect(registry.getComponent(shot, Lifetime)!.seconds).toBe(0.25);

		await requestPause();
		await world.tick(STEP);
		expect(registry.getComponent(shot, Velocity3)!.x).toBe(11);
		expect(registry.getComponent(shot, Position3)!.x).toBe(11 * STEP);
		expect(registry.getComponent(shot, Lifetime)!.seconds).toBe(0.25 - STEP);
	} finally {
		await world.dispose();
	}
});
