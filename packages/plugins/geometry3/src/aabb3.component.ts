import { component, f32 } from '@dark-star/ecs';

/**
 * Stores the world-space minimum and maximum corners of a 3D axis-aligned bounding box.
 *
 * @remarks
 * Each minimum should be less than or equal to its corresponding maximum.
 * Equal values give the box zero extent along that axis. For example, an
 * X range from `-3` to `5` spans `8` units and has its center at `1`.
 *
 * The corners fully locate the box without a separate position component.
 * When the bounds enclose a moving {@link Box3}, the application is
 * responsible for updating the corners as the shape moves or rotates.
 */
export const Aabb3 = component({
	minX: f32,
	minY: f32,
	minZ: f32,
	maxX: f32,
	maxY: f32,
	maxZ: f32
}).meta({
	displayName: 'Aabb3',
	name: '@dark-star/geometry3/Aabb3',
	description: 'Stores the world-space corners of a 3D axis-aligned bounding box.'
});
