import { readdir } from 'node:fs/promises';
import { AssetStatus } from '@dark-star/assets';
import { Assets } from '@dark-star/assets/ecs';
import { Entity, Time, query, read, write } from '@dark-star/ecs';
import { ActiveCamera, Animation, Mesh, OrbitCamera3 } from '@dark-star/graphics';
import { AnimationClips } from '@dark-star/render';
import { Scale3 } from '@dark-star/transforms3';
import { expect, it, vi } from 'vitest';

import { createShowcase } from '../src/bootstrap';
import { BuildGrid } from '../src/building/build-grid';
import { BuildPad } from '../src/building/build-pad.tag';
import { BuildRequested } from '../src/building/build-requested.event';
import { TowerLevel } from '../src/building/tower-level.component';
import { TOWER_COST } from '../src/building/tower-levels';
import { Boss } from '../src/combat/boss.tag';
import { Enemy } from '../src/combat/enemy.tag';
import { Health } from '../src/combat/health.component';
import { Turret } from '../src/combat/turret.component';
import type { BattlefieldPreset } from '../src/config/battlefield';
import { campaign } from '../src/config/campaign';
import { BOSS_SCALE, Creature, creatures, roster } from '../src/config/creatures';
import { stressTest } from '../src/config/stress';
import { BaseHealth } from '../src/core/base-health.component';
import { MatchPhase, MatchState } from '../src/core/match-state.component';
import { Gold } from '../src/economy/gold.component';
import { Reward } from '../src/economy/reward.component';
import {
	BATTLEFIELD_DEPTH,
	BATTLEFIELD_WIDTH,
	GATE_SETBACK,
	getPath,
	LANES_PER_ROAD,
	STRESS_ROADS,
	STRONGHOLD,
	type PathWaypoint
} from '../src/enemy-ai/path-data';
import { PathId } from '../src/enemy-ai/path-id.component';
import { WaveState } from '../src/enemy-ai/wave-state.component';
import { MoveSpeed } from '../src/movement/move-speed.component';
import { CameraControls } from '../src/scene/camera-controls.component';
import { CameraAction, CameraInput } from '../src/scene/camera-input.event';
import { CreatureModels } from '../src/scene/creature-models.resource';
import { WaveLoad } from '../src/scene/wave-load.resource';
import { BUILD_CELL_SIZE } from '../src/terrain/build-cells';
import { CAMPAIGN_AREA, CAMPAIGN_ROAD_ELEVATION, TILE_SIZE } from '../src/terrain/campaign-terrain';

import './local-models';

const build = (preset: BattlefieldPreset) => createShowcase({ preset }).builder.useThreads(1).build();
const enemies = query().with(Enemy).select(Entity);

it('keeps every campaign lane on reserved cells and crosses the river on the bridge', () => {
	const { column, columns } = CAMPAIGN_AREA;
	const bank = (column + columns) * BUILD_CELL_SIZE;
	const { lanes, firstPath } = campaign.waves[0];
	expect(lanes).toBe(3);
	for (const wave of campaign.waves) {
		if (wave.boss) {
			expect(wave.lanes).toBe(1);
			const center = getPath(firstPath + 1);
			const boss = getPath(wave.firstPath);
			expect(boss.length).toBeCloseTo(center.length);
			for (const [index, point] of center.waypoints.entries()) {
				expect(boss.waypoints[index]).toMatchObject({
					x: point.x, y: point.y + 0.95 * (BOSS_SCALE - 1), z: point.z
				});
			}
			continue;
		}
		expect(wave.lanes).toBe(lanes);
		expect(wave.firstPath).toBe(firstPath);
	}

	for (let lane = 0; lane < lanes; lane++) {
		const { waypoints } = getPath(firstPath + lane);
		for (let index = 1; index < waypoints.length; index++) {
			const start = waypoints[index - 1];
			const end = waypoints[index];
			const length = Math.hypot(end.x - start.x, end.z - start.z);
			const steps = Math.ceil(length / (BUILD_CELL_SIZE / 2));
			for (let step = 0; step < steps; step++) {
				const x = start.x + (end.x - start.x) * step / steps;
				const z = start.z + (end.z - start.z) * step / steps;
				if (x < bank) {
					const column = Math.floor(x / BUILD_CELL_SIZE);
					const row = Math.floor(-z / BUILD_CELL_SIZE);
					expect(campaign.buildArea!.blocked(column, row)).toBe(true);
				}
			}
		}

		const crossing = waypoints.filter(point => point.x >= bank);
		expect(crossing[0].y).toBe(CAMPAIGN_ROAD_ELEVATION);
		expect(Math.max(...crossing.map(point => point.y))).toBeCloseTo(CAMPAIGN_ROAD_ELEVATION + 9.05);
		expect(crossing.at(-1)).toMatchObject({ x: bank + TILE_SIZE, y: CAMPAIGN_ROAD_ELEVATION });
	}
});

it('delivers all three lanes across the bridge and charges one breach per enemy', async () => {
	const wave = { ...campaign.waves[0], count: 3, delay: 0, rate: 3, speed: 500 };
	await using world = await build({ ...campaign, waves: [wave] });
	await world.tick(1);
	expect([...enemies.resolve(world)][0][0]).toBe(wave.count);

	// At this speed each tick reaches the next waypoint, including the bridge slopes.
	const { waypoints } = getPath(wave.firstPath);
	for (let tick = 0; tick <= waypoints.length; tick++) {
		await world.tick(1);
	}

	expect(read(BaseHealth).resolve(world).current).toBe(campaign.baseHealth - wave.count);
	expect([...enemies.resolve(world)]).toHaveLength(0);
});

it('uses each local enemy model exactly once in the campaign', async () => {
	const directory = new URL('../assets/enemies/', import.meta.url);
	const files = (await readdir(directory)).filter(file => file.endsWith('.glb'));
	const waves = campaign.waves.map(wave => `${creatures[wave.creatures[0]].file}.glb`);
	expect(waves.sort()).toEqual(files.sort());
});

it('reserves every tenth wave for a single boss with the full formation bounty', () => {
	const bosses = campaign.waves.flatMap((wave, index) => wave.boss ? [[index + 1, ...wave.creatures]] : []);
	expect(bosses).toEqual([
		[10, Creature.SkullOrc],
		[20, Creature.Yeti],
		[30, Creature.SkullGhost],
		[40, Creature.Demon],
		[50, Creature.DragonEvolved]
	]);

	for (const [index, wave] of campaign.waves.entries()) {
		if (!wave.boss) {
			expect(wave.count).toBeGreaterThan(1);
			continue;
		}
		const previous = campaign.waves[index - 1];
		const count = previous.count + 4;
		expect(wave.count).toBe(1);
		expect(wave.health).toBe(Math.round((previous.health + 12) * count * 0.75));
		expect(wave.speed).toBeCloseTo(previous.speed + 0.4);
		expect(wave.reward).toBe(previous.reward * count);
	}
});

it('keeps the boss in play until a cannon finishes it and pays the bounty once', async () => {
	const wave = { ...campaign.waves[9], delay: 0 };
	const { x, z } = getPath(wave.firstPath).waypoints[0];
	await using world = await build({
		...campaign,
		towers: [{ x: x + 36, z: z - 24, yaw: 0 }],
		waves: [wave]
	});

	await world.tick(0.25);
	const [count, ids] = [...enemies.resolve(world)][0];
	expect(count).toBe(1);
	const boss = ids[0];
	const match = write(MatchState).resolve(world);
	const animation = world.registry.getComponent(boss, Animation)!;
	const rate = animation.speed;
	expect(rate).toBeGreaterThan(0);
	match.paused = 1;
	await world.tick(0.1);
	expect(animation.speed).toBe(0);
	match.paused = 0;
	await world.tick(0.1);
	expect(animation.speed).toBeCloseTo(rate);
	expect(match.phase).toBe(MatchPhase.Assault);

	// Put the boss one hit away from death and let the tower aim and fire normally.
	world.registry.getComponent(boss, Health)!.current = 1;
	for (let tick = 0; tick < 90 && match.phase === MatchPhase.Assault; tick++) {
		await world.tick(1 / 30);
	}
	expect(match.phase).toBe(MatchPhase.Victory);
	expect(read(Gold).resolve(world).value).toBe(campaign.startingGold + wave.reward);
	expect(read(BaseHealth).resolve(world).current).toBe(campaign.baseHealth);
});

it('starts exactly one campaign wave per local monster with its own movement clip', async () => {
	await using world = await build(campaign);
	const models = world.resources.get(CreatureModels);
	const load = world.resources.get(WaveLoad);
	const wave = write(WaveState).resolve(world);
	const rows = enemies.resolve(world);
	const clips = world.resources.get(AnimationClips);
	expect(campaign.waves).toHaveLength(roster.length);
	expect(new Set(models.map(model => model.asset)).size).toBe(roster.length);

	for (const [index, level] of campaign.waves.entries()) {
		const [creature] = level.creatures;
		await vi.waitFor(() => expect(load.status).toBe(AssetStatus.Ready), { interval: 1 });
		expect(wave.index).toBe(index);
		expect(wave.remaining).toBe(level.count);
		wave.countdown = 0;
		if (!level.boss) {
			wave.remaining = 1;
		}
		await world.tick(1 / 60);
		const [count, ids] = [...rows][0];
		expect(count).toBe(1);
		const id = ids[0];
		expect(world.registry.hasComponent(id, Boss)).toBe(!!level.boss);
		expect(world.registry.hasComponent(id, Scale3)).toBe(!!level.boss);
		if (level.boss) {
			expect(world.registry.getComponent(id, Scale3)).toMatchObject({ x: BOSS_SCALE, y: BOSS_SCALE, z: BOSS_SCALE });
			expect(world.registry.getComponent(id, Health)).toMatchObject({ current: level.health, max: level.health });
			expect(world.registry.getComponent(id, Reward)?.value).toBe(level.reward);
			expect(world.registry.getComponent(id, MoveSpeed)?.value).toBeCloseTo(level.speed);
			expect(world.registry.getComponent(id, PathId)?.value).toBe(level.firstPath);
			expect(wave.remaining).toBe(0);
		}
		expect(world.registry.getComponent(id, Mesh)?.asset).toBe(models[creature].asset);
		expect(world.registry.getComponent(id, Animation)?.activeClip).toBe(models[creature].clips.move);
		expect(clips.owner(models[creature].clips.move)).toBe(models[creature].asset);
		expect(clips.duration(models[creature].clips.move)).toBeGreaterThan(0);
		world.registry.destroyEntity(id);
		await world.tick(1 / 60);
	}
	expect(read(MatchState).resolve(world).phase).toBe(MatchPhase.Victory);
}, 20_000);

it('keeps ticking through a slow download and waits for every model before spawning', async () => {
	const next = { ...campaign.waves[1], creatures: [Creature.PinkBlob, Creature.ChickenBlob], delay: 2 };
	await using world = await build({ ...campaign, waves: [campaign.waves[0], next] });
	const wave = write(WaveState).resolve(world);
	const match = write(MatchState).resolve(world);
	const models = world.resources.get(CreatureModels);
	const assets = world.resources.get(Assets);
	const load = world.resources.get(WaveLoad);
	const download = Promise.withResolvers<void>();
	const localFetch = globalThis.fetch;
	const requests = vi.fn(async (url: URL) => {
		if (url.pathname.endsWith('/chicken-blob.glb')) {
			await download.promise;
		}
		return localFetch(url);
	});
	vi.stubGlobal('fetch', requests);

	match.phase = MatchPhase.Assault;
	wave.remaining = 0;
	await world.tick(1 / 60);
	expect(wave.index).toBe(1);
	expect(load.status).toBe(AssetStatus.Loading);
	await world.tick(1);
	expect(wave.countdown).toBe(1);
	await vi.waitFor(() => expect(assets.status(models[Creature.PinkBlob].clips.move)).toBe(AssetStatus.Ready));
	await world.tick(1);
	await world.tick(5);
	expect(wave.countdown).toBe(0);
	expect(match.phase).toBe(MatchPhase.Preparation);
	expect(wave.spawned).toBe(0);
	expect([...enemies.resolve(world)]).toHaveLength(0);
	expect(requests).toHaveBeenCalledTimes(2);

	download.resolve();
	await vi.waitFor(() => expect(load.status).toBe(AssetStatus.Ready));
	expect(assets.status(models[Creature.ChickenBlob].clips.move)).toBe(AssetStatus.Ready);
	await world.tick(1 / 60);
	expect(match.phase).toBe(MatchPhase.Assault);
	expect(wave.spawned).toBe(1);
	expect(requests).toHaveBeenCalledTimes(2);
});

it('allows a failed zero-delay wave to retry without restarting or spawning early', async () => {
	const next = { ...campaign.waves[1], delay: 0 };
	await using world = await build({ ...campaign, waves: [campaign.waves[0], next] });
	const wave = write(WaveState).resolve(world);
	const match = write(MatchState).resolve(world);
	const load = world.resources.get(WaveLoad);
	const requests = vi.fn(globalThis.fetch).mockRejectedValueOnce(new Error('Offline'));
	vi.stubGlobal('fetch', requests);

	match.phase = MatchPhase.Assault;
	wave.remaining = 0;
	await world.tick(1 / 60);
	await vi.waitFor(() => expect(load.status).toBe(AssetStatus.Failed));
	await world.tick(1);
	expect(requests).toHaveBeenCalledOnce();
	expect(match.phase).toBe(MatchPhase.Preparation);
	expect(wave.spawned).toBe(0);

	load.status = AssetStatus.Unloaded;
	await world.tick(1 / 60);
	await vi.waitFor(() => expect(load.status).toBe(AssetStatus.Ready));
	await world.tick(1 / 60);
	expect(requests).toHaveBeenCalledTimes(2);
	expect(wave.index).toBe(1);
	expect(wave.spawned).toBe(1);
	expect(match.phase).toBe(MatchPhase.Assault);
});

it('randomizes same-tick spawns without changing existing animation offsets', async () => {
	await using world = await build({
		...campaign,
		waves: [{ ...campaign.waves[0], delay: 0, rate: 16, count: 16 }]
	});
	const models = world.resources.get(CreatureModels);
	const duration = world.resources.get(AnimationClips).duration(models[Creature.GreenBlob].clips.move);
	const rows = enemies.resolve(world);
	await world.tick(0.5);
	const [count, ids] = [...rows][0];
	expect(count).toBe(8);
	const offsets = Array.from(ids.slice(0, count), id => world.registry.getComponent(id, Animation)!.startOffset);
	expect(new Set(offsets).size).toBeGreaterThan(1);
	await world.tick(0.5);
	const [total, all] = [...rows][0];
	expect(total).toBe(16);
	const updated = Array.from(all.slice(0, total), id => world.registry.getComponent(id, Animation)!.startOffset);
	expect(updated.slice(0, count)).toEqual(offsets);
	expect(new Set(updated.slice(count)).size).toBeGreaterThan(1);
	expect(updated.every(offset => offset >= 0 && offset <= duration)).toBe(true);
});

it('routes two roads from each corner to separate gates of one central stronghold', () => {
	expect(STRONGHOLD.x).toBe(BATTLEFIELD_WIDTH / 2);
	expect(STRONGHOLD.z).toBe(-BATTLEFIELD_DEPTH / 2);
	const corners = [0, 0, 0, 0];
	const gates = new Set<string>();

	for (const { waypoints } of STRESS_ROADS) {
		const [start] = waypoints;
		const dx = start.x - STRONGHOLD.x;
		const dz = start.z - STRONGHOLD.z;
		expect(Math.abs(dx)).toBeGreaterThan(BATTLEFIELD_WIDTH / 3);
		expect(Math.abs(dz)).toBeGreaterThan(BATTLEFIELD_DEPTH / 3);
		corners[(dx > 0 ? 1 : 0) + (dz > 0 ? 2 : 0)]++;

		const end = waypoints.at(-1)!;
		const x = Math.abs(end.x - STRONGHOLD.x);
		const z = Math.abs(end.z - STRONGHOLD.z);
		expect(Math.max(x, z)).toBe(STRONGHOLD.halfWidth + GATE_SETBACK);
		expect(Math.min(x, z)).toBe(STRONGHOLD.halfWidth / 2);
		gates.add(`${end.x},${end.z}`);
	}
	expect(corners).toEqual([2, 2, 2, 2]);
	expect(gates.size).toBe(8);
});

it('charges the same base exactly once for each undefended stress lane', async () => {
	const preset = stressTest();
	const [wave] = preset.waves;
	await using world = await build({
		...preset,
		towers: [],
		initialEnemies: 0,
		waves: [{ ...wave, count: wave.lanes, rate: wave.lanes, speed: BATTLEFIELD_WIDTH }]
	});

	await world.tick(1);
	const paths = new Set<number>();
	const formation = query().with(Enemy, PathId).select(read(PathId));
	for (const [count, ids] of formation.resolve(world)) {
		for (let row = 0; row < count; row++) {
			paths.add(ids.value[row]);
		}
	}
	expect(paths.size).toBe(wave.lanes);

	const longest = Math.max(...STRESS_ROADS.map(road => road.waypoints.length));
	for (let tick = 0; tick <= longest; tick++) {
		await world.tick(1);
	}
	expect(read(BaseHealth).resolve(world).current).toBe(preset.baseHealth - wave.lanes);
	expect([...enemies.resolve(world)]).toHaveLength(0);
});

it('keeps scenery clear of the stress formations and every construction site', () => {
	const preset = stressTest();
	expect(preset.initialEnemies).toBe(200_000);
	expect(preset.waves[0].lanes).toBe(288);
	expect(preset.towers).toHaveLength(128);
	expect(preset.pads).toHaveLength(576);

	const sites = [...preset.towers, ...preset.pads];
	const props = preset.scenery().filter(batch => !batch.ground).flatMap(batch => batch.instances);
	for (const { x, z } of sites) {
		const occupied = props.some(prop => Math.abs(prop.x - x) < 6 && Math.abs(prop.z - z) < 6);
		expect(occupied).toBe(false);
	}

	// Test each trapezoid between the outer lanes, including the angled end lines.
	const leftOf = (a: PathWaypoint, b: PathWaypoint, x: number, z: number) =>
		(b.x - a.x) * (z - a.z) >= (b.z - a.z) * (x - a.x);
	for (let sector = 0; sector < STRESS_ROADS.length; sector++) {
		const first = sector * LANES_PER_ROAD;
		const north = getPath(first + LANES_PER_ROAD - 1).waypoints;
		const south = getPath(first).waypoints;
		for (let index = 1; index < north.length; index++) {
			const a = north[index - 1];
			const b = north[index];
			const c = south[index];
			const d = south[index - 1];
			const obstacle = props.find(({ x, z }) =>
				leftOf(a, b, x, z) && leftOf(b, c, x, z) && leftOf(c, d, x, z) && leftOf(d, a, x, z)
			);
			expect(obstacle).toBeUndefined();
		}
	}
});

it('staggers each stress-test creature across the opening formation and reinforcements', async () => {
	const preset = stressTest(4096);
	await using world = await build(preset);
	const clips = world.resources.get(AnimationClips);
	const rows = query().with(Enemy, Animation).select(read(Animation)).resolve(world);
	const formation = preset.waves[0].creatures;
	const models = world.resources.get(CreatureModels);
	const expected = new Set(formation.map(id => models[id].clips.move));

	// The browser starts with a zero-delta frame. Release several full groups together on the next tick.
	await world.tick(0);
	const reinforcements = formation.length * 8;
	write(WaveState).resolve(world).spawnAccumulator = reinforcements;
	await world.tick(1 / 60);

	const opening = new Map<number, Set<number>>();
	const arrivals = new Map<number, Set<number>>();
	for (const [count, animations] of rows) {
		const { activeClip, startOffset, startTime } = animations;
		for (let row = 0; row < count; row++) {
			const group = startTime[row] === 0 ? opening : arrivals;
			const clip = activeClip[row];
			const offsets = group.get(clip) ?? new Set<number>();
			offsets.add(startOffset[row]);
			group.set(clip, offsets);
		}
	}

	for (const group of [opening, arrivals]) {
		expect(new Set(group.keys())).toEqual(expected);
		for (const [clip, offsets] of group) {
			expect(offsets.size).toBeGreaterThan(1);
			expect(Math.min(...offsets)).toBeGreaterThanOrEqual(0);
			expect(Math.max(...offsets)).toBeLessThanOrEqual(clips.duration(clip));
		}
	}
});

it('freezes the mixed formation while the camera clock advances', async () => {
	const preset = stressTest(22);
	await using world = await build(preset);
	const models = world.resources.get(CreatureModels);
	const match = write(MatchState).resolve(world);
	const time = read(Time).resolve(world);
	const { creatures } = preset.waves[0];
	await world.tick(1 / 60);
	const [count, ids] = [...enemies.resolve(world)][0];
	expect(count).toBe(preset.initialEnemies);
	for (let i = 0; i < count; i++) {
		const model = models[creatures[i % creatures.length]];
		expect(world.registry.getComponent(ids[i], Mesh)?.asset).toBe(model.asset);
		expect(world.registry.getComponent(ids[i], Animation)?.activeClip).toBe(model.clips.move);
	}

	const id = ids[0];
	const duration = world.resources.get(AnimationClips).duration(models[creatures[0]].clips.move);
	const elapsed = () => {
		const { speed, startTime, startOffset } = world.registry.getComponent(id, Animation)!;
		return (startOffset + (time.elapsedSeconds - startTime) * speed) % duration;
	};
	await world.tick(0.1);
	const beforePause = elapsed();
	expect(beforePause).toBeGreaterThan(0);
	match.paused = 1;
	await world.tick(0.1);
	await world.tick(1);
	expect(elapsed()).toBeCloseTo(beforePause, 5);
	match.paused = 0;
	await world.tick(0.1);
	const rate = world.registry.getComponent(id, Animation)!.speed;
	expect(elapsed()).toBeCloseTo((beforePause + 0.1 * rate) % duration, 5);
});

it('runs an endless wave on the grid map alongside an independent campaign world', async () => {
	const preset: BattlefieldPreset = {
		...campaign,
		startingGold: 300,
		initialEnemies: 2,
		loseOnBreach: false,
		waves: [{
			...campaign.waves[0],
			count: Infinity,
			delay: 0,
			rate: 4,
			health: 57,
			speed: 7,
			reward: 13
		}]
	};
	await using world = await build(preset);
	await using other = await build(campaign);
	const rows = enemies.resolve(world);
	const match = write(MatchState).resolve(world);
	expect(match.phase).toBe(MatchPhase.Assault);
	expect(world.resources.get(BuildGrid).enabled).toBe(true);
	expect(read(Gold).resolve(world).value).toBe(300);
	expect([...rows][0][0]).toBe(2);

	write(BaseHealth).resolve(world).current = 0;
	await world.tick(0.125);
	expect([...rows][0][0]).toBe(2);
	match.paused = 1;
	await world.tick(1);
	match.paused = 0;
	await world.tick(0.125);
	expect(match.phase).toBe(MatchPhase.Assault);
	const [count, ids] = [...rows][0];
	expect(count).toBe(3);
	for (let i = 0; i < count; i++) {
		expect(world.registry.getComponent(ids[i], Health)?.max).toBe(57);
		expect(world.registry.getComponent(ids[i], MoveSpeed)?.value).toBe(7);
		expect(world.registry.getComponent(ids[i], Reward)?.value).toBe(13);
	}
	expect(world.registry.getComponent(ids[2], PathId)?.value).toBe(preset.waves[0].firstPath);

	await other.tick(1);
	expect(read(WaveState).resolve(other).countdown).toBe(19);
	expect(read(Gold).resolve(other).value).toBe(525);
	expect([...enemies.resolve(other)]).toHaveLength(0);
});

it('limits a finite wave to its budget and waits for survivors before declaring victory', async () => {
	const preset: BattlefieldPreset = {
		...campaign,
		waves: [{
			...campaign.waves[0],
			creatures: [Creature.Orc, Creature.Demon, Creature.GreenBlob],
			delay: 0.125, count: 3, lanes: 2, rate: 5
		}]
	};
	await using world = await build(preset);
	const match = read(MatchState).resolve(world);
	await world.tick(0.25);
	expect(read(WaveState).resolve(world).remaining).toBe(1);
	await world.tick(1);
	expect(read(WaveState).resolve(world).remaining).toBe(0);
	const [count, ids] = [...enemies.resolve(world)][0];
	expect(count).toBe(3);
	const first = preset.waves[0].firstPath;
	const spawned = Array.from(ids.slice(0, count));
	expect(spawned.map(id => world.registry.getComponent(id, PathId)?.value))
		.toEqual([first, first + 1, first]);
	const models = world.resources.get(CreatureModels);
	expect(spawned.map(id => world.registry.getComponent(id, Mesh)?.asset))
		.toEqual(preset.waves[0].creatures.map(creature => models[creature].asset));
	await world.tick(1);
	expect(match.phase).toBe(MatchPhase.Assault);
	for (const id of spawned) {
		world.registry.destroyEntity(id);
	}
	await world.tick(1);
	expect(match.phase).toBe(MatchPhase.Victory);
});

it('can end a match at zero health on a map with build pads', async () => {
	await using world = await build({ ...stressTest(1), loseOnBreach: true });
	write(BaseHealth).resolve(world).current = 0;
	await world.tick(1 / 60);
	expect(read(MatchState).resolve(world).phase).toBe(MatchPhase.Defeat);
});

it('leaves a map without build sites empty when the grid is omitted', async () => {
	await using world = await build({ ...campaign, buildArea: undefined });
	expect(world.resources.get(BuildGrid).enabled).toBe(false);
	expect([...query().with(BuildPad).select(Entity).resolve(world)]).toHaveLength(0);
	expect([...query().with(Turret).select(Entity).resolve(world)]).toHaveLength(0);
});

it('consumes a pad once and creates a fixed defense without an upgrade rank', async () => {
	const preset = stressTest(1);
	await using world = await build(preset);
	expect(world.resources.get(BuildGrid).enabled).toBe(false);
	const pads = query().with(BuildPad).select(Entity).resolve(world);
	const pad = [...pads][0][1][0];
	const towers = query().with(Turret).select(Entity).resolve(world);
	const count = () => [...towers].reduce((total, [size]) => total + size, 0);
	const before = count();
	expect(before).toBe(preset.towers.length);
	expect([...pads].reduce((total, [size]) => total + size, 0)).toBe(preset.pads.length);

	await world.execute([write(BuildRequested)], (requests) => {
		requests.emit({ pad });
		requests.emit({ pad });
		requests.emit({ column: 284, row: 114 });
	});
	await world.tick(1 / 60);
	expect(world.registry.exists(pad)).toBe(false);
	expect(count()).toBe(before + 1);
	expect(read(Gold).resolve(world).value).toBe(preset.startingGold - TOWER_COST);
	const ranked = query().with(Turret, TowerLevel).select(Entity).resolve(world);
	expect([...ranked]).toHaveLength(0);
});

it('restores a sector bookmark after overview independently of the current match phase', async () => {
	const preset = stressTest(1);
	await using world = await build(preset);
	const camera = query().with(ActiveCamera).select(Entity).resolve(world);
	const id = [...camera][0][1][0];
	const orbit = world.registry.getComponent(id, OrbitCamera3)!;
	const controls = world.registry.getComponent(id, CameraControls)!;
	const send = async (action: number, x = 0) => {
		await world.execute([write(CameraInput)], inputs => inputs.emit({ action, x }));
		await world.tick(1 / 60);
	};

	write(MatchState).resolve(world).phase = MatchPhase.Victory;
	await send(CameraAction.Sector, 5);
	await send(CameraAction.Overview);
	expect(controls.zoom).toBe(preset.camera.overview!.zoom);
	await send(CameraAction.Overview);
	const sector = preset.camera.sectors[5];
	expect(controls.sector).toBe(5);
	expect(controls.zoom).toBe(sector.zoom);
	expect(orbit.targetX).toBeCloseTo(sector.x);
	expect(orbit.targetZ).toBeCloseTo(sector.z);
});

it.each([0, -1, 200_001, 0.5, NaN])('rejects invalid stress populations of %s', (count) => {
	expect(() => stressTest(count)).toThrow('Choose 1 to 200,000 enemies');
});
