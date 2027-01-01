import { AssetStatus } from '@dark-star/assets';
import { Assets } from '@dark-star/assets/ecs';
import { Entity, EntityCommands, Startup, query, read, system, write } from '@dark-star/ecs';
import { ActiveCamera, Animation, CameraUp, Mesh, OrbitCamera3, PerspectiveCamera3, Tint } from '@dark-star/graphics';
import { AnimationClips, CameraProjection3 } from '@dark-star/render';
import { Position3, Rotation3, Scale3 } from '@dark-star/transforms3';
import { expect, it } from 'vitest';

import { createShowcase } from '../src/bootstrap';
import { BuildGrid, CellStatus } from '../src/building/build-grid';
import { BuildPad } from '../src/building/build-pad.tag';
import { BuildPreview } from '../src/building/build-preview.component';
import { BuildResult } from '../src/building/build-result.component';
import { SelectedTower } from '../src/building/selected-tower.component';
import { TowerLevel } from '../src/building/tower-level.component';
import { TURRET_HEIGHT } from '../src/building/tower';
import { Enemy } from '../src/combat/enemy.tag';
import { Turret } from '../src/combat/turret.component';
import { campaign } from '../src/config/campaign';
import { Creature } from '../src/config/creatures';
import { WaveState } from '../src/enemy-ai/wave-state.component';
import { ScenePhase } from '../src/phases';
import { loadBattlefieldMeshes } from '../src/scene/battlefield-assets';
import { BattlefieldMeshes } from '../src/scene/battlefield-meshes.singleton';
import { frameCamera, isOverview, pointAtElevation } from '../src/scene/camera';
import { CameraControls } from '../src/scene/camera-controls.component';
import { CameraAction, CameraInput } from '../src/scene/camera-input.event';
import { CreatureModels } from '../src/scene/creature-models.resource';
import { Impact } from '../src/scene/impact.component';
import { PlacementCursor, PlacementGrid } from '../src/scene/placement.tag';
import { cellCenter } from '../src/terrain/build-cells';
import { DEFENSE_HEIGHT } from '../src/terrain/defense-terrain';

import './local-models';

it('uses world-local asset IDs for the terrain, creatures and their movement clips', async () => {
	const { builder, renderer } = createShowcase();
	let unrelated = 0;
	const reserveAsset = system([write(Assets)], (assets) => {
		unrelated = assets.register({ unrelated: 'https://example.test/other.gltf' }).unrelated;
	})
		.before(loadBattlefieldMeshes);
	await using world = await builder
		.useThreads(1)
		.registerSystem(reserveAsset, Startup)
		.build();

	const assets = world.resources.get(Assets);
	const ids = read(BattlefieldMeshes).resolve(world);

	expect(unrelated).toBeGreaterThan(0);
	expect(ids.terrain).toBeGreaterThan(unrelated);
	const creatures = world.resources.get(CreatureModels);
	const clips = world.resources.get(AnimationClips);
	expect(new Set(creatures.map(model => model.asset)).size).toBe(Object.keys(Creature).length);
	const blob = creatures[Creature.GreenBlob];
	expect(assets.status(blob.asset)).toBe(AssetStatus.Ready);
	expect(assets.status(blob.clips.move)).toBe(AssetStatus.Ready);
	expect(clips.owner(blob.clips.move)).toBe(blob.asset);
	expect(clips.duration(blob.clips.move)).toBeGreaterThan(0);
	expect(assets.status(creatures[Creature.Orc].asset)).toBe(AssetStatus.Unloaded);
	for (const id of [
		ids.terrain,
		ids.towerBase,
		ids.turret,
		ids.flash,
		ids.smoke,
		ids.spark,
		ids.projectile
	]) {
		expect(assets.status(id)).toBe(AssetStatus.Ready);
	}
	expect(ids.pad).toBe(0);
	write(WaveState).resolve(world).countdown = 0;
	await world.tick(1 / 60);

	const enemies = query().with(Enemy, Mesh, Animation).select(read(Mesh), read(Animation)).resolve(world);
	const [count, meshes, animations] = [...enemies][0];
	expect(count).toBe(1);
	expect(meshes.asset[0]).toBe(blob.asset);
	expect(animations.activeClip[0]).toBe(blob.clips.move);
	expect(animations.speed[0]).toBeGreaterThan(0);
	expect(animations.loop[0]).toBeTruthy();
	// Without a canvas the renderer still installs its loaders, but submits no draws.
	expect(renderer.stats(world).countInstances(blob.asset)).toBe(0);
});

it('publishes late gameplay commands to scene systems before the automatic tick-end commit', async () => {
	const visible: number[] = [];
	const inspectScene = query()
		.with(Impact)
		.select(read(Impact))
		.system((rows) => {
			for (const [count, impacts] of rows) {
				for (let row = 0; row < count; row++) {
					visible.push(impacts.seconds[row]);
				}
			}
		});
	const spawnImpact = system([EntityCommands], (commands) => {
		commands.spawn([Impact, Scale3, Tint], (impact) => {
			impact.duration = impact.seconds = 2;
		});
	});

	// Register the observer first and the producer last to exercise phase ordering.
	const { builder } = createShowcase();
	await using world = await builder
		.useThreads(1)
		.registerSystem(inspectScene, ScenePhase)
		.registerSystem(spawnImpact)
		.build();
	world.registry.createEntity([Impact, Scale3, Tint], (impact) => {
		impact.seconds = 0;
	});

	await world.tick(1 / 60);
	expect(visible).toEqual([2]);
});

it('fits the campaign on resize, locks its angle and keeps the pinch midpoint on the ground', async () => {
	const { builder } = createShowcase();
	await using world = await builder.useThreads(1).build();
	await world.tick(1 / 60);
	const id = [...query().with(ActiveCamera).select(Entity).resolve(world)][0][1][0];
	const orbit = world.registry.getComponent(id, OrbitCamera3)!;
	const controls = world.registry.getComponent(id, CameraControls)!;
	const lens = world.registry.getComponent(id, PerspectiveCamera3)!;
	const view = new CameraProjection3();
	const ground = (x: number, y: number) => {
		view.set(
			world.registry.getComponent(id, Position3)!,
			world.registry.getComponent(id, Rotation3)!,
			lens,
			1
		);
		return pointAtElevation(view, x, y, DEFENSE_HEIGHT)!;
	};
	const { bounds, minZoom } = campaign.camera;
	const { targetX, targetZ, yaw, pitch } = orbit;
	const initial = controls.zoom;
	expect(initial).toBe(controls.maxZoom);
	expect(isOverview(controls)).toBe(false);

	await world.execute([write(CameraInput)], (inputs) => {
		inputs.emit({ action: CameraAction.Orbit, x: 90, y: -50 });
		inputs.emit({ action: CameraAction.Zoom, x: -1500, aspect: 1 });
	});
	await world.tick(1 / 60);
	expect(orbit.yaw).toBe(yaw);
	expect(orbit.pitch).toBe(pitch);
	const before = ground(0.1, 0.2);
	const distance = controls.zoom;
	await world.execute([write(CameraInput)], (inputs) => {
		inputs.emit({
			action: CameraAction.Pan, x: 40, y: 20, aspect: 1, height: 400,
			anchorX: 0.3, anchorY: 0.1, scale: 0.5
		});
	});
	await world.tick(1 / 60);
	expect(controls.zoom).toBeCloseTo(distance / 2);
	const after = ground(0.3, 0.1);
	expect(after.x).toBeCloseTo(before.x);
	expect(after.z).toBeCloseTo(before.z);

	await world.execute([write(CameraInput)], (inputs) => {
		inputs.emit({ action: CameraAction.Zoom, x: -10000, aspect: 1 });
		inputs.emit({ action: CameraAction.Pan, x: 100000, y: -100000 });
	});
	await world.tick(1 / 60);
	expect(controls.zoom).toBe(minZoom);
	expect(orbit.targetX).toBeGreaterThan(bounds.minX);
	expect(orbit.targetX).toBeLessThan(targetX);
	expect(orbit.targetZ).toBeLessThan(bounds.maxZ);
	expect(orbit.targetZ).toBeGreaterThan(targetZ);

	await world.execute([write(CameraInput)], (inputs) => inputs.emit({ action: CameraAction.Overview }));
	await world.tick(1 / 60);
	expect(orbit.targetX).toBe(targetX);
	expect(orbit.targetZ).toBe(targetZ);
	expect(controls.zoom).toBe(initial);
	for (const aspect of [390 / 844, 844 / 390, 1]) {
		frameCamera(orbit, controls, campaign.camera, lens.fovY, aspect);
		expect(controls.zoom).toBe(controls.maxZoom);
		expect(isOverview(controls)).toBe(false);
	}
	expect(controls.zoom).toBe(initial);
});

it('focuses a minimap location without building, rotating or zooming out of a close-up', async () => {
	const { builder } = createShowcase();
	await using world = await builder.useThreads(1).build();
	await world.tick(1 / 60);
	const id = [...query().with(ActiveCamera).select(Entity).resolve(world)][0][1][0];
	const orbit = world.registry.getComponent(id, OrbitCamera3)!;
	const controls = world.registry.getComponent(id, CameraControls)!;
	const { pitch, yaw, targetX, targetZ } = orbit;
	const initial = controls.zoom;
	const focus = async (x: number, z: number) => {
		await world.execute([write(CameraInput)], input => input.emit({ action: CameraAction.Focus, x, y: z }));
		await world.tick(1 / 60);
	};

	write(BuildResult).resolve(world).mode = 1;
	await focus(targetX - 40, targetZ + 30);
	expect(orbit.targetX).toBeCloseTo(targetX - 40);
	expect(orbit.targetZ).toBeCloseTo(targetZ + 30);
	expect(controls.zoom).toBeLessThan(initial);
	expect(orbit.pitch).toBe(pitch);
	expect(orbit.yaw).toBe(yaw);
	expect(read(BuildResult).resolve(world).mode).toBe(1);
	expect([...query().with(TowerLevel).select(Entity).resolve(world)]).toHaveLength(0);

	controls.zoom = campaign.camera.minZoom;
	await focus(targetX, targetZ);
	await focus(campaign.camera.bounds.maxX + 1, targetZ);
	expect(controls.zoom).toBe(campaign.camera.minZoom);
	expect(orbit.targetX).toBe(targetX);
	expect(orbit.targetZ).toBe(targetZ);
});

it('picks the same XZ cell after orbiting and panning on a map with rotation enabled', async () => {
	const camera = { ...campaign.camera, orbit: true, maxZoom: 1000 };
	const { builder } = createShowcase({ preset: { ...campaign, camera } });
	await using world = await builder.useThreads(1).build();
	await world.tick(1 / 60);
	const cameras = query().with(ActiveCamera).select(Entity).resolve(world);
	const id = [...cameras][0][1][0];
	const { upAxis, targetX: originX, targetZ: originZ } = world.registry.getComponent(id, OrbitCamera3)!;
	expect(upAxis).toBe(CameraUp.Y);
	await world.execute([write(CameraInput)], (inputs) => {
		inputs.emit({ action: CameraAction.Pan, x: 10, y: 12 });
		inputs.emit({ action: CameraAction.Orbit, x: 90, y: -50 });
	});
	await world.tick(1 / 60);
	const orbit = world.registry.getComponent(id, OrbitCamera3)!;
	expect(orbit.targetX).toBeLessThan(originX);
	expect(orbit.targetZ).toBeLessThan(originZ);

	const aspect = 16 / 9;
	const view = new CameraProjection3().set(
		world.registry.getComponent(id, Position3)!,
		world.registry.getComponent(id, Rotation3)!,
		world.registry.getComponent(id, PerspectiveCamera3)!,
		aspect
	);
	const column = 284;
	const row = 114;
	const click = async (elevation: number) => {
		const { x, y } = view.project(cellCenter(column), elevation, -cellCenter(row))!;
		const point = pointAtElevation(view, x, y, elevation)!;
		expect(point.x).toBeCloseTo(cellCenter(column));
		expect(point.z).toBeCloseTo(-cellCenter(row));
		await world.execute([write(CameraInput)], (inputs) => {
			inputs.emit({ action: CameraAction.Click, x, y, aspect, height: 720 });
		});
		await world.tick(1 / 60);
	};

	write(BuildResult).resolve(world).mode = 1;
	await click(DEFENSE_HEIGHT);
	const tower = world.resources.get(BuildGrid).towerAt(column, row);
	expect(world.registry.getComponent(tower, Position3)?.y).toBeCloseTo(DEFENSE_HEIGHT + TURRET_HEIGHT);
	write(BuildResult).resolve(world).mode = 0;
	await click(DEFENSE_HEIGHT + TURRET_HEIGHT);
	expect(read(SelectedTower).resolve(world).id).toBe(tower);
});

it('picks a pad on the campaign map even when the build grid is enabled', async () => {
	const { x: siteX, z: siteZ } = campaign.camera.sectors[campaign.camera.initialSector];
	const site = { x: siteX, z: siteZ };
	const { builder } = createShowcase({ preset: { ...campaign, pads: [site] } });
	await using world = await builder.useThreads(1).build();
	await world.tick(1 / 60);

	const pads = query().with(BuildPad).select(Entity).resolve(world);
	const pad = [...pads][0][1][0];
	const models = read(BattlefieldMeshes).resolve(world);
	expect(models.buildGrid).toBeGreaterThan(0);
	expect(models.pad).toBeGreaterThan(0);
	expect(world.registry.getComponent(pad, Mesh)?.asset).toBe(models.pad);

	const cameras = query().with(ActiveCamera).select(Entity).resolve(world);
	const camera = [...cameras][0][1][0];
	const aspect = 16 / 9;
	const view = new CameraProjection3().set(
		world.registry.getComponent(camera, Position3)!,
		world.registry.getComponent(camera, Rotation3)!,
		world.registry.getComponent(camera, PerspectiveCamera3)!,
		aspect
	);
	const { x, y } = view.project(site.x, DEFENSE_HEIGHT, site.z)!;
	write(BuildResult).resolve(world).mode = 1;
	await world.execute([write(CameraInput)], (inputs) => {
		inputs.emit({ action: CameraAction.Click, x, y, aspect, height: 720 });
	});
	await world.tick(1 / 60);

	expect(world.registry.exists(pad)).toBe(false);
	const turrets = query().with(Turret).without(TowerLevel).select(Entity).resolve(world);
	expect([...turrets][0][0]).toBe(1);
});

it('keeps the active camera, impact quads and placement overlay in sync with the current tick', async () => {
	const { builder } = createShowcase();
	await using world = await builder.useThreads(1).build();
	const ids = read(BattlefieldMeshes).resolve(world);
	const grid = query().with(PlacementGrid, Mesh).select(read(Mesh)).resolve(world);
	const cursor = query()
		.with(PlacementCursor, Mesh, Position3, Tint)
		.select(read(Mesh), read(Position3), read(Tint))
		.resolve(world);
	const cameras = query()
		.with(ActiveCamera, PerspectiveCamera3, Rotation3)
		.select(read(PerspectiveCamera3), read(Rotation3))
		.resolve(world);
	const effect = world.registry.createEntity([Impact, Rotation3], (impact) => {
		impact.seconds = 1;
		impact.cosHalfRoll = 1;
	});

	const build = write(BuildResult).resolve(world);
	build.mode = 1;
	const preview = write(BuildPreview).resolve(world);
	Object.assign(preview, { column: 284, row: 114, cell: CellStatus.Open });
	await world.tick(1 / 60);

	const rotation = world.registry.getComponent(effect, Rotation3)!;
	let cameraCount = 0;
	cameras.each((lens, pose) => {
		cameraCount++;
		expect(lens.far).toBeGreaterThan(lens.near);
		expect(Math.hypot(pose.x, pose.y, pose.z, pose.w)).toBeCloseTo(1);
		expect([rotation.x, rotation.y, rotation.z, rotation.w]).toEqual([
			pose.x,
			pose.y,
			pose.z,
			pose.w
		]);
	});
	expect(cameraCount).toBe(1);

	const visible: number[] = [];
	grid.each((mesh) => visible.push(mesh.asset));
	cursor.each((mesh, position, tint) => {
		visible.push(mesh.asset);
		expect(position.x).toBe(cellCenter(preview.column));
		expect(position.y).toBeCloseTo(DEFENSE_HEIGHT + 0.13);
		expect(position.z).toBe(-cellCenter(preview.row));
		expect(tint.g).toBeGreaterThan(tint.r);
	});
	expect(visible).toEqual([ids.buildGrid, ids.buildCursor]);

	preview.cell = CellStatus.Occupied;
	await world.tick(1 / 60);
	cursor.each((_mesh, _position, tint) => {
		expect(tint.r).toBeGreaterThan(tint.g);
	});

	build.mode = 0;
	await world.tick(1 / 60);
	grid.each((mesh) => expect(mesh.asset).toBe(0));
	cursor.each((mesh) => expect(mesh.asset).toBe(0));
});
