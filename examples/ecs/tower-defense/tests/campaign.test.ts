import { Entity, NIL_ID, query, read, World, write } from '@dark-star/ecs';
import { Point3 } from '@dark-star/geometry3';
import { Acceleration3, Velocity3 } from '@dark-star/kinematics3';
import { Position3, Rotation3 } from '@dark-star/transforms3';
import { expect, it } from 'vitest';

import { populateBattlefield } from '../src/battlefield';
import createGame from '../src/bootstrap';
import { BuildGrid } from '../src/building/build-grid';
import { BuildRequested } from '../src/building/build-requested.event';
import { SelectedTower } from '../src/building/selected-tower.component';
import { createTower } from '../src/building/tower';
import { TowerLevel } from '../src/building/tower-level.component';
import { UpgradeRequested } from '../src/building/upgrade-requested.event';
import { Damage } from '../src/combat/damage.component';
import { Enemy } from '../src/combat/enemy.tag';
import { EnemyIndex } from '../src/combat/enemy-index';
import { FireRate } from '../src/combat/fire-rate.component';
import { Health } from '../src/combat/health.component';
import { Range } from '../src/combat/range.component';
import { Target } from '../src/combat/target.component';
import { Turret } from '../src/combat/turret.component';
import { MatchPhase, MatchState } from '../src/core/match-state.component';
import { PauseRequested } from '../src/core/pause-requested.event';
import { Gold } from '../src/economy/gold.component';
import { PathId } from '../src/enemy-ai/path-id.component';
import { WaveConfig } from '../src/enemy-ai/wave-config.component';
import { WaypointIndex } from '../src/enemy-ai/waypoint-index.component';
import { getPath } from '../src/enemy-ai/path-data';
import { NEXT_WAVE_DELAY } from '../src/enemy-ai/waves';
import { MoveSpeed } from '../src/movement/move-speed.component';
import { Lifetime } from '../src/projectiles/lifetime.component';
import { Projectile } from '../src/projectiles/projectile.tag';

const STEP = 1 / 64;

it('seeds stress enemies from main after the world is built', async () => {
	const world = await createGame().useThreads(1).build();
	try {
		const enemies = query().with(Enemy).select(Entity).resolve(world);
		expect([...enemies]).toHaveLength(0);
		await world.execute([World], (world) => populateBattlefield(world, 32));
		expect([...enemies].reduce((total, [count]) => total + count, 0)).toBe(32);

		await world.tick(STEP);
		const [, ids] = [...enemies][0];
		const { x, y, z } = world.registry.getComponent(ids[0], Position3)!;
		expect(world.resources.get(EnemyIndex).nearest(x, y, z, 0)).toBe(ids[0]);
	} finally {
		await world.dispose();
	}
});

it('uses the world tick delta for the wave countdown and respects pause', async () => {
	const world = await createGame().useThreads(1).build();
	try {
		const match = write(MatchState).resolve(world);
		const wave = write(WaveConfig).resolve(world);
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
		expect(wave.waveId).toBe(1);
		expect([...enemies][0][0]).toBe(1);
	} finally {
		await world.dispose();
	}
});

it('aims and resolves hits using the same updated enemy position after crossing cells', async () => {
	const world = await createGame().useThreads(1).build();
	try {
		const { registry } = world;
		const tower = createTower(registry, 28, 40, 10, 0);
		const z = registry.getComponent(tower, Position3)!.z;
		const enemy = registry.createEntity([Enemy, Point3, Position3, Velocity3, Health]);
		registry.setComponent(enemy, Position3, { x: 190, y: 40, z });
		registry.setComponent(enemy, Velocity3, { x: -600, y: 0, z: 0 });
		registry.setComponent(enemy, Health, { current: 10, max: 10 });

		const shot = registry.createEntity([Projectile, Position3, Damage, Lifetime]);
		registry.setComponent(shot, Position3, { x: 40, y: 40, z });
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

it('uses 3D center distances, breaks ties in enemy order and drops despawned targets', async () => {
	const world = await createGame().useThreads(1).build();
	try {
		const { registry } = world;
		const index = world.resources.get(EnemyIndex);
		const addEnemy = (x: number, z: number) => {
			const id = registry.createEntity([Enemy, Point3, Position3]);
			registry.setComponent(id, Position3, { x, y: 40, z });
			return id;
		};
		const first = addEnemy(29, 20);
		const second = addEnemy(27, 20);
		const elevated = addEnemy(28, 22);
		const other = registry.createEntity([Point3, Position3]);
		registry.setComponent(other, Position3, { x: 28, y: 40, z: 20 });

		await world.tick(STEP);
		expect(index.nearest(28, 40, 20, 0.99)).toBe(NIL_ID);
		expect(index.nearest(28, 40, 20, 1)).toBe(first);
		registry.destroyEntity(first);
		await world.tick(STEP);
		expect(index.nearest(28, 40, 20, 1)).toBe(second);
		registry.destroyEntity(second);
		await world.tick(STEP);
		expect(index.nearest(28, 40, 20, 1.3)).toBe(NIL_ID);
		expect(index.nearest(28, 40, 20, 2)).toBe(elevated);
		registry.destroyEntity(elevated);
		await world.tick(STEP);
		expect(index.nearest(28, 40, 20, 100)).toBe(NIL_ID);
	} finally {
		await world.dispose();
	}
});

it('lets shots travel and turrets settle during an intermission', async () => {
	const world = await createGame().useThreads(1).build();
	try {
		const { registry } = world;
		const tower = createTower(registry, 100, 100, 22, 0.25);
		const turret = registry.getComponent(tower, Turret)!;
		const rotation = registry.getComponent(tower, Rotation3)!;
		turret.currentYaw = 1;
		turret.currentPitch = -0.5;
		const shot = registry.createEntity([Projectile, Position3, Velocity3, Lifetime, Damage]);
		registry.setComponent(shot, Velocity3, { x: 10, y: 0, z: 0 });
		registry.setComponent(shot, Lifetime, { seconds: 0.25 });
		const match = write(MatchState).resolve(world);
		const wave = write(WaveConfig).resolve(world);
		match.phase = MatchPhase.Assault;
		wave.waveId = 1;
		await world.tick(STEP);
		expect(match.phase).toBe(MatchPhase.Preparation);
		expect(wave.countdown).toBe(NEXT_WAVE_DELAY);
		expect(2 * (rotation.x * rotation.z - rotation.w * rotation.y)).toBeCloseTo(Math.sin(turret.currentPitch));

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
		expect(rotation.z).toBeCloseTo(Math.sin(0.25 / 2));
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
		const gold = read(Gold).resolve(world);
		expect(gold.value).toBe(450);
		await world.execute([write(SelectedTower), write(UpgradeRequested)], (selected, requests) => {
			selected.id = tower;
			requests.emit({ tower });
			requests.emit({ tower });
			requests.emit({ tower });
		});
		await world.tick(STEP);
		expect(gold.value).toBe(140);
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
		write(WaveConfig).resolve(world).countdown = 0;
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
		expect(1 - 2 * (y * y + z * z)).toBeCloseTo(dx / length);
		expect(2 * (x * y + w * z)).toBeCloseTo(dy / length);
		expect(2 * (x * z - w * y)).toBeCloseTo(dz / length);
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
