import type { ReadonlyTablePage } from '@dark-star/ecs';
import { Aabb3, Box3, Point3, Sphere3 } from '@dark-star/geometry3';
import { Position3, Rotation3, Scale3 } from '@dark-star/transforms3';

import { geometrySource } from '../index-sources/geometry-source';

import type { Bounds3Columns } from './bounds3';
import { ShapeBounds3 } from './shape-bounds3';

type Vector = { x: Float32Array; y: Float32Array; z: Float32Array };

/** Binds the center to both ends of each axis, preserving compact point storage. */
function points(page: ReadonlyTablePage, position: number): Bounds3Columns {
	const { x, y, z } = page.columns[position].getBatch(true) as Vector;
	return { minX: x, minY: y, minZ: z, maxX: x, maxY: y, maxZ: z };
}

/**
 * Indexes explicit world-space AABBs and positioned points, boxes and spheres.
 * Register Geometry3 and any transforms in use. SpatialStatic selects the stationary layer.
 */
export const DefaultSpatialSource3 = geometrySource<Bounds3Columns>({
	aabb: Aabb3,
	point: Point3,
	box: Box3,
	round: Sphere3,
	position: Position3,
	rotation: Rotation3,
	scale: Scale3,
	points,
	project: (page, columns) => new ShapeBounds3(page, columns)
});
