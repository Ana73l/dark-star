import { prefab } from '@dark-star/ecs';
import { Mesh, Tint } from '@dark-star/graphics';
import { Position3 } from '@dark-star/transforms3';

import { PlacementCursor, PlacementGrid } from '../scene/placement.tag';

/** Keep both overlays alive so the placement system can show or hide them by changing the mesh. */
export const PlacementGridPrefab = prefab()
	.with(PlacementGrid)
	.with(Position3)
	.with(Mesh);

export const PlacementCursorPrefab = prefab()
	.with(PlacementCursor)
	.with(Position3)
	.with(Mesh)
	.with(Tint);
