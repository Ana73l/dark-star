import { Entity, query, read } from '@dark-star/ecs';
import { Mesh } from '@dark-star/graphics';
import {
	SpatialStatic,
	withSpatialPages,
	type Bounds3Columns,
	type SpatialSource
} from '@dark-star/spatial';
import { Position3 } from '@dark-star/transforms3';

type PositionColumns = {
	x: ArrayLike<number>;
	y: ArrayLike<number>;
	z: ArrayLike<number>;
};

/** Bind each axis to both ends of a point with no per-entity bounds storage. */
const points = ({ x, y, z }: PositionColumns): Bounds3Columns => ({
	minX: x,
	minY: y,
	minZ: z,
	maxX: x,
	maxY: y,
	maxZ: z
});

/**
 * Indexes mesh origins directly from the three position columns.
 *
 * @remarks
 * Pass this source to `spatialIndex3()` for a dedicated visibility index. Moving
 * and stationary pages follow the `SpatialStatic` tag. The renderer expands each
 * camera's search to cover scaled model radii. When a sphere crosses a frustum
 * plane, the renderer checks the mesh's oriented box against that plane.
 * Other queries against this source see points, independent of model extents.
 */
export const MeshSpatialSource: SpatialSource<Bounds3Columns> = [
	withSpatialPages(
		query()
			.with(Mesh, Position3)
			.without(SpatialStatic)
			.select(Entity, read(Position3)),
		points
	),
	withSpatialPages(
		query()
			.with(Mesh, Position3, SpatialStatic)
			.select(Entity, read(Position3)),
		points
	)
];
