import { readdir } from 'node:fs/promises';
import { Entity, Time, query, read, write } from '@dark-star/ecs';
import { ActiveCamera, Animation, Mesh, OrbitCamera3 } from '@dark-star/graphics';
import { AnimationClips } from '@dark-star/render';
import { expect, it } from 'vitest';

import { createShowcase } from '../src/bootstrap';
import { BuildGrid } from '../src/building/build-grid';
import { BuildPad } from '../src/building/build-pad.tag';
import { BuildRequested } from '../src/building/build-requested.event';
import { TowerLevel } from '../src/building/tower-level.component';
import { TOWER_COST } from '../src/building/tower-levels';
import { Enemy } from '../src/combat/enemy.tag';
import { Health } from '../src/combat/health.component';
import { Turret } from '../src/combat/turret.component';
import type { BattlefieldPreset } from '../src/config/battlefield';
import { campaign } from '../src/config/campaign';
import { Creature, creatures, roster } from '../src/config/creatures';
import { stressTest } from '../src/config/stress';
import { BaseHealth } from '../src/core/base-health.component';
import { MatchPhase, MatchState } from '../src/core/match-state.component';
import { Gold } from '../src/economy/gold.component';
import { Reward } from '../src/economy/reward.component';
import { PathId } from '../src/enemy-ai/path-id.component';
import { WaveState } from '../src/enemy-ai/wave-state.component';
import { MoveSpeed } from '../src/movement/move-speed.component';
import { CameraControls } from '../src/scene/camera-controls.component';
import { CameraAction, CameraInput } from '../src/scene/camera-input.event';
import { CreatureModels } from '../src/scene/creature-models.resource';

import './local-models';

const build = (preset: BattlefieldPreset) => createShowcase({ preset }).builder.useThreads(1).build();
const enemies = query().with(Enemy).select(Entity);

it('uses each local enemy model exactly once in the campaign', async () => {
	const directory = new URL('../assets/enemies/', import.meta.url);
	const files = (await readdir(directory)).filter(file => file.endsWith('.glb'));
	const waves = campaign.waves.map(wave => `${creatures[wave.creatures[0]].file}.glb`);
	expect(waves.sort()).toEqual(files.sort());
});

it('starts exactly one campaign wave per local monster with its own movement clip', async () => {
	await using world = await build(campaign);
	const models = world.resources.get(CreatureModels);
	const wave = write(WaveState).resolve(world);
	const rows = enemies.resolve(world);
	const clips = world.resources.get(AnimationClips);
	expect(campaign.waves.map(level => level.creatures)).toEqual(roster.map(id => [id]));
	expect(new Set(models.map(model => model.asset)).size).toBe(roster.length);

	for (const creature of roster) {
		wave.countdown = 0;
		wave.remaining = 1;
		await world.tick(1 / 60);
		const [count, ids] = [...rows][0];
		expect(count).toBe(1);
		const id = ids[0];
		expect(world.registry.getComponent(id, Mesh)?.asset).toBe(models[creature].asset);
		expect(world.registry.getComponent(id, Animation)?.activeClip).toBe(models[creature].clips.move);
		expect(clips.owner(models[creature].clips.move)).toBe(models[creature].asset);
		expect(clips.duration(models[creature].clips.move)).toBeGreaterThan(0);
		world.registry.destroyEntity(id);
		await world.tick(1 / 60);
	}
	expect(read(MatchState).resolve(world).phase).toBe(MatchPhase.Victory);
}, 20_000);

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
	expect(controls.zoom).toBe(preset.camera.overview.zoom);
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
