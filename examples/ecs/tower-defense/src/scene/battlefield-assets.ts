import { Assets } from '@dark-star/assets/ecs';
import { read, system, write } from '@dark-star/ecs';
import { mesh, unlit, type GeometryDescriptor } from '@dark-star/graphics';

import { BuildGrid } from '../building/build-grid';
import { MatchPhase, MatchState } from '../core/match-state.component';

import { BattlefieldMeshes } from './battlefield-meshes.singleton';
import {
	createBillboard,
	createBuildCursorMesh,
	createBuildGridMesh,
	createCampaignTerrainMesh,
	createDistantEnemyMesh,
	createEnemyMesh,
	createPadMesh,
	createStressTerrainMesh,
	createTowerBaseMesh,
	createTurretMesh
} from './geometry';

const ENEMY_LOD_DISTANCE = 285;
const paint = unlit({ doubleSided: true });
const model = (geometry: GeometryDescriptor) => mesh().add(geometry, paint).build();

/** Preload only the selected battlefield and publish its model IDs before any spawns. */
export const loadBattlefieldMeshes = system(
	[write(Assets), read(BuildGrid), read(MatchState), write(BattlefieldMeshes)],
	async (assets, grid, match, meshes) => {
		const stress = match.phase === MatchPhase.Stress;
		const distantEnemy = model(createDistantEnemyMesh());
		const common = {
			terrain: model(stress ? createStressTerrainMesh() : createCampaignTerrainMesh()),
			towerBase: model(createTowerBaseMesh()),
			turret: model(createTurretMesh()),
			enemy: mesh()
				.add(createEnemyMesh(), paint)
				.lods({ distance: ENEMY_LOD_DISTANCE, model: distantEnemy })
				.build(),
			distantEnemy,
			projectile: model(createBillboard(1.1, [1, 0.55, 0.13])),
			impact: model(createBillboard(4.4, [1, 0.91, 0.5]))
		};

		const ids = stress
			? await assets.preload({ ...common, pad: model(createPadMesh()) })
			: await assets.preload({
					...common,
					buildGrid: model(createBuildGridMesh(grid.cells)),
					buildCursor: model(createBuildCursorMesh())
				});

		Object.assign(meshes, ids);
	}
);
