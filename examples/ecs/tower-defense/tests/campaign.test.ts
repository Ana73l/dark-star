import { Entity, query, read, write } from '@dark-star/ecs';
import { expect, it } from 'vitest';

import game from '../src/bootstrap';
import { BuildGrid } from '../src/building/build-grid';
import { BuildRequested } from '../src/building/build-requested.event';
import { SelectedTower } from '../src/building/components';
import { createTower } from '../src/building/tower';
import { TowerLevel } from '../src/building/tower-levels';
import { UpgradeRequested } from '../src/building/upgrade-requested.event';
import { Damage, Enemy, FireRate, Range, Target } from '../src/combat/components';
import { MatchPhase, MatchState } from '../src/core/components';
import { Gold } from '../src/economy/components';
import { PathId, WaveConfig, WaypointIndex } from '../src/enemy-ai/components';
import { getPath } from '../src/enemy-ai/path-data';
import { NEXT_WAVE_DELAY } from '../src/enemy-ai/waves';
import { MoveSpeed, Movement } from '../src/movement/components';
import { Lifetime, Projectile } from '../src/projectiles/components';
import { Position, Rotation, Velocity } from '../src/transforms/components';

const STEP = 1 / 64;

it('starts a wave automatically and respects an explicit pause', async () => {
	const world = await game.useThreads(1).build();
	try {
		const match = write(MatchState).resolve(world);
		const wave = write(WaveConfig).resolve(world);
		const enemies = query().with(Enemy).select(Entity).resolve(world);
		wave.countdown = 2 * STEP;
		match.paused = 1;
		await world.tick(STEP);
		expect(wave.countdown).toBe(2 * STEP);

		match.paused = 0;
		await world.tick(STEP);
		expect(match.phase).toBe(MatchPhase.Preparation);
		await world.tick(STEP);
		expect(match.phase).toBe(MatchPhase.Assault);
		expect(wave.waveId).toBe(1);
		expect([...enemies][0][0]).toBe(1);
	} finally {
		await world.dispose();
	}
});

it('lets shots travel and turrets settle during an intermission', async () => {
	const world = await game.useThreads(1).build();
	try {
		const { registry } = world;
		const tower = createTower(registry, 100, 100, 22, 0.25);
		const rotation = registry.getComponent(tower, Rotation)!;
		rotation.radians = 1;
		rotation.pitch = -0.5;
		const shot = registry.createEntity([Projectile, Position, Movement, Velocity, Lifetime, Damage]);
		registry.setComponent(shot, Velocity, { x: 10, y: 0, z: 0 });
		registry.setComponent(shot, Lifetime, { seconds: 0.25 });
		const match = write(MatchState).resolve(world);
		const wave = write(WaveConfig).resolve(world);
		match.phase = MatchPhase.Assault;
		wave.waveId = 1;
		await world.tick(STEP);
		expect(match.phase).toBe(MatchPhase.Preparation);
		expect(wave.countdown).toBe(NEXT_WAVE_DELAY);

		await world.tick(STEP);
		expect(registry.getComponent(shot, Position)!.x).toBeGreaterThan(0);
		for (let i = 0; i < 24; i++) {
			await world.tick(STEP);
		}
		expect(registry.getComponent(shot, Position)).toBeNull();
		expect(registry.getComponent(tower, Target)!.entity).toBe(0n);
		expect(rotation.radians).toBeCloseTo(0.25);
		expect(rotation.pitch).toBeCloseTo(0);
	} finally {
		await world.dispose();
	}
});

it('charges for cannon upgrades and updates the live turret stats', async () => {
	const world = await game.useThreads(1).build();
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
	const world = await game.useThreads(1).build();
	try {
		const { registry } = world;
		write(WaveConfig).resolve(world).countdown = 0;
		await world.tick(STEP);
		const enemies = query().with(Enemy).select(Entity).resolve(world);
		const [, ids] = [...enemies][0];
		const id = ids[0];
		const lane = registry.getComponent(id, PathId)!.value;
		const turn = getPath(lane).waypoints[1];
		registry.setComponent(id, MoveSpeed, { value: 22 });
		registry.setComponent(id, Movement, { x: turn.x - 0.15, y: turn.y, z: turn.z });

		await world.tick(STEP);
		expect(registry.getComponent(id, Position)!.x).toBe(turn.x);
		await world.tick(STEP);
		expect(registry.getComponent(id, WaypointIndex)!.value).toBe(2);
	} finally {
		await world.dispose();
	}
});
