import { AssetStatus, type AssetId } from '@dark-star/assets';
import { Assets } from '@dark-star/assets/ecs';
import { EntityCommands, read, system, write, type BulkSpawnInitializer, type EntityCommandBuffer } from '@dark-star/ecs';
import { mesh, unlit, type GeometryDescriptor } from '@dark-star/graphics';

import { BuildGrid } from '../building/build-grid';
import type { SceneryBatch } from '../config/battlefield';
import { Battlefield } from '../config/battlefield.resource';
import { WaveState } from '../enemy-ai/wave-state.component';
import { rotationFromAngles } from '../math/rotation';
import { PropPrefab, TilePrefab, sceneryFields } from '../prefabs/terrain.prefab';

import { BattlefieldMeshes } from './battlefield-meshes.singleton';
import { creatureAssets, CreatureModels } from './creature-models.resource';
import {
	createBillboard,
	createBuildCursorMesh,
	createBuildGridMesh,
	createPadMesh
} from './geometry';
import { WaveLoad } from './wave-load.resource';

const towerModel = (name: string) => new URL(`../../assets/towers/${name}.glb`, import.meta.url).href;
const paint = unlit({ doubleSided: true });
const unlitModel = (geometry: GeometryDescriptor) => mesh().add(geometry, paint).build();

/** Initialize one batch per model. The placements can be released after the startup commit. */
const spawnScenery = (
	commands: EntityCommandBuffer,
	{ instances, ground }: SceneryBatch,
	asset: AssetId
): void => {
	const initialize: BulkSpawnInitializer<typeof sceneryFields> = (
		position, rotation, scale, mesh, tint, index
	) => {
		const item = instances[index];
		position.x = item.x;
		position.y = item.y;
		position.z = item.z;
		rotationFromAngles(item.yaw, 0, rotation);
		scale.x = scale.y = scale.z = item.scale;
		mesh.asset = asset;
		tint.r = tint.g = tint.b = item.brightness;
		tint.a = 1;
	};

	if (ground) {
		commands.spawn(instances.length, TilePrefab, sceneryFields, initialize);
	} else {
		commands.spawn(instances.length, PropPrefab, sceneryFields, initialize);
	}
};

/** Register the roster once, but only fetch and bake the opening formation at startup. */
export const loadBattlefieldMeshes = system(
	[
		EntityCommands,
		write(Assets),
		read(BuildGrid),
		read(Battlefield),
		write(BattlefieldMeshes),
		write(CreatureModels)
	],
	async (commands, assets, grid, battlefield, meshes, models) => {
		const scenery = battlefield.scenery();
		const landscape = scenery.map(({ source }) => assets.register({ model: source }).model);
		const { creatures, ...ids } = assets.register({
			terrain: battlefield.terrain(),
			towerBase: towerModel('cannon-base'),
			turret: towerModel('cannon-1'),
			creatures: creatureAssets,
			projectile: unlitModel(createBillboard(1.1, [1, 0.55, 0.13])),
			impact: unlitModel(createBillboard(4.4, [1, 0.91, 0.5])),
			...(battlefield.pads.length > 0 && { pad: unlitModel(createPadMesh()) }),
			...(grid.enabled && {
				reinforcedTurret: towerModel('cannon-2'),
				heavyTurret: towerModel('cannon-3'),
				buildGrid: unlitModel(createBuildGridMesh(grid.cells)),
				buildCursor: unlitModel(createBuildCursorMesh())
			})
		});

		const opening = battlefield.waves[0].creatures;
		await assets.preload([ids, landscape, ...new Set(opening.map(id => creatures[id]))]);
		Object.assign(meshes, ids);
		Object.assign(models, creatures);

		for (const [index, batch] of scenery.entries()) {
			spawnScenery(commands, batch, landscape[index]);
		}
	}
);

/**
 * Start one load when the countdown begins or the player requests a retry.
 * Returning the promise would stall the frame loop. Only the world-local
 * resource survives into the callbacks, so they never retain a component view.
 */
export const loadWaveModels = system(
	[read(Battlefield), read(WaveState), read(CreatureModels), write(Assets), write(WaveLoad)],
	(battlefield, wave, models, assets, load) => {
		const { index } = wave;
		if (index === load.index && load.status !== AssetStatus.Unloaded) {
			return;
		}

		load.index = index;
		load.status = AssetStatus.Loading;
		const formation = battlefield.waves[index].creatures;
		void assets.preload(formation.map(id => models[id])).then(
			() => {
				if (load.index === index) {
					load.status = AssetStatus.Ready;
				}
			},
			() => {
				if (load.index === index) {
					load.status = AssetStatus.Failed;
				}
			}
		);
	}
);
