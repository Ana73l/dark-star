import { prefab } from '@dark-star/ecs';
import { Mesh, ShadowCaster3, ShadowReceiver3, Tint } from '@dark-star/graphics';
import { SpatialStatic } from '@dark-star/spatial';
import { Position3, Rotation3, Scale3 } from '@dark-star/transforms3';

/** The terrain model contains the battlefield in world coordinates. */
export const TerrainPrefab = prefab()
	.with(Position3)
	.with(Mesh)
	.with(SpatialStatic)
	.with(ShadowReceiver3);

export const terrainFields = [Mesh] as const;

/** Ground tiles receive the sun's shadows. Buildings and foliage also cast them. */
export const TilePrefab = TerrainPrefab
	.with(Rotation3)
	.with(Scale3)
	.with(Tint);

export const PropPrefab = TilePrefab.with(ShadowCaster3);

export const sceneryFields = [Position3, Rotation3, Scale3, Mesh, Tint] as const;
