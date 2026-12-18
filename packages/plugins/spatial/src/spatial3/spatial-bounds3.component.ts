import { component, f32 } from '@dark-star/ecs';

/**
 * Stores an entity's world-space axis-aligned bounding box.
 *
 * @remarks
 * The minimum and maximum coordinates on each axis are stored in separate
 * Float32 columns. Each minimum must be less than or equal to its corresponding
 * maximum. Bounds use the same coordinate system and units as spatial queries.
 * Update them when an entity moves, rotates, changes shape, or changes scale.
 * Attach this component to include an entity in the default 3D spatial source.
 */
export const SpatialBounds3 = component({
	minX: f32,
	minY: f32,
	minZ: f32,
	maxX: f32,
	maxY: f32,
	maxZ: f32
}).meta({
	name: '@dark-star/spatial/SpatialBounds3',
	displayName: '3D Spatial Bounds',
	description: 'Stores a world-space axis-aligned bounding box.'
});
