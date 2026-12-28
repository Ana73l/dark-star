import { prefab } from '@dark-star/ecs';
import { Mesh } from '@dark-star/graphics';
import { Position3 } from '@dark-star/transforms3';

/** The terrain model contains the battlefield in world coordinates. */
export const TerrainPrefab = prefab()
	.with(Position3)
	.with(Mesh);

export const terrainFields = [Mesh] as const;
