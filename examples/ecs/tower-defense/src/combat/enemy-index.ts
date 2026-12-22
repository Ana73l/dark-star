import { Entity, query, read } from '@dark-star/ecs';
import { Point3 } from '@dark-star/geometry3';
import { integrateVelocity3 } from '@dark-star/kinematics3';
import { PackedGrid3, SpatialStatic, spatialIndex3, withSpatialPages, type Bounds3Columns } from '@dark-star/spatial';
import { Position3 } from '@dark-star/transforms3';

import { BATTLEFIELD_HEIGHT, BATTLEFIELD_WIDTH } from '../enemy-ai/path-data';
import { DEFENSE_HEIGHT } from '../terrain/defense-terrain';

import { Enemy } from './enemy.tag';

// Both ends of a point share the position columns, including elevation.
const points = ({ x, y, z }: { x: Float32Array; y: Float32Array; z: Float32Array }): Bounds3Columns => ({
	minX: x, minY: y, minZ: z,
	maxX: x, maxY: y, maxZ: z
});

const moving = query()
	.with(Enemy, Point3, Position3)
	.without(SpatialStatic)
	.select(Entity, read(Position3));
const stationary = query()
	.with(Enemy, Point3, Position3, SpatialStatic)
	.select(Entity, read(Position3));

/** Turrets and projectiles measure distances to enemy centers, ignoring other spatial entities. */
export const EnemyIndex = spatialIndex3(PackedGrid3, {
	cellSize: 28,
	bounds: {
		minX: 0, minY: 0, minZ: 0,
		maxX: BATTLEFIELD_WIDTH, maxY: BATTLEFIELD_HEIGHT, maxZ: DEFENSE_HEIGHT
	}
}, [withSpatialPages(moving, points), withSpatialPages(stationary, points)]);

EnemyIndex.prepare.after(integrateVelocity3);
