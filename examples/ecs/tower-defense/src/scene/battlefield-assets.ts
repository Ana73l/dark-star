import { Assets } from '@dark-star/assets/ecs';
import { SystemLocal, read, system, write } from '@dark-star/ecs';
import { mesh, unlit, type GeometryDescriptor } from '@dark-star/graphics';

import { BuildGrid } from '../building/build-grid';
import { Battlefield } from '../config/battlefield.resource';
import { WaveState } from '../enemy-ai/wave-state.component';

import { BattlefieldMeshes } from './battlefield-meshes.singleton';
import { creatureAssets, CreatureModels } from './creature-models.resource';
import {
	createBillboard,
	createBuildCursorMesh,
	createBuildGridMesh,
	createPadMesh,
	createTowerBaseMesh,
	createTurretMesh
} from './geometry';

const paint = unlit({ doubleSided: true });
const model = (geometry: GeometryDescriptor) => mesh().add(geometry, paint).build();

/** Register the roster once, but only fetch and bake the opening formation at startup. */
export const loadBattlefieldMeshes = system(
	[write(Assets), read(BuildGrid), read(Battlefield), write(BattlefieldMeshes), write(CreatureModels)],
	async (assets, grid, battlefield, meshes, models) => {
		const { creatures, ...ids } = assets.register({
			terrain: model(battlefield.terrain()),
			towerBase: model(createTowerBaseMesh()),
			turret: model(createTurretMesh()),
			creatures: creatureAssets,
			projectile: model(createBillboard(1.1, [1, 0.55, 0.13])),
			impact: model(createBillboard(4.4, [1, 0.91, 0.5])),
			...(battlefield.pads.length > 0 && { pad: model(createPadMesh()) }),
			...(grid.enabled && {
				buildGrid: model(createBuildGridMesh(grid.cells)),
				buildCursor: model(createBuildCursorMesh())
			})
		});

		const opening = battlefield.waves[0].creatures;
		await assets.preload([ids, ...new Set(opening.map(id => creatures[id]))]);
		Object.assign(meshes, ids);
		Object.assign(models, creatures);
	}
);

const loadedWave = SystemLocal(() => ({ index: 0 }));

/**
 * Load the next formation when its countdown starts. The world awaits this
 * work between waves, so even a zero-delay wave has its clips before spawning.
 */
export const loadWaveModels = system(
	[read(Battlefield), read(WaveState), read(CreatureModels), write(Assets), loadedWave],
	(battlefield, wave, models, assets, loaded) => {
		if (wave.index === loaded.index) {
			return;
		}

		loaded.index = wave.index;
		const formation = battlefield.waves[wave.index].creatures;
		return assets.preload(formation.map(id => models[id]));
	}
);
