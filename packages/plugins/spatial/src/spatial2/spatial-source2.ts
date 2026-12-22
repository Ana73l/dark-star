import type { ReadonlyTablePage } from '@dark-star/ecs';
import { Aabb2, Box2, Circle2, Point2 } from '@dark-star/geometry2';
import { Position2, Rotation2, Scale2 } from '@dark-star/transforms2';

import { geometrySource } from '../index-sources/geometry-source';

import type { Bounds2Columns } from './bounds2';
import { ShapeBounds2 } from './shape-bounds2';

type Vector = { x: Float32Array; y: Float32Array };

/** Shares the center columns between both endpoints of a point. */
function points(page: ReadonlyTablePage, position: number): Bounds2Columns {
	const { x, y } = page.columns[position].getBatch(true) as Vector;
	return { minX: x, minY: y, maxX: x, maxY: y };
}

/**
 * Indexes explicit world-space AABBs and positioned points, rectangles and circles.
 * Register Geometry2 and any transforms in use. SpatialStatic selects the stationary layer.
 */
export const DefaultSpatialSource2 = geometrySource<Bounds2Columns>({
	aabb: Aabb2,
	point: Point2,
	box: Box2,
	round: Circle2,
	position: Position2,
	rotation: Rotation2,
	scale: Scale2,
	points,
	project: (page, columns) => new ShapeBounds2(page, columns)
});
