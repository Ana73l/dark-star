import { component, i32, u32 } from '@dark-star/ecs';

/**
 * References a sprite drawn using an entity's 2D transform.
 *
 * @remarks
 * The `asset` field references a sprite or a frame from a sprite sheet. It
 * defines the texture region, natural dimensions and pivot. For a sheet with
 * named clips, assign the group's base asset ID and select the clip through
 * {@link Animation}. Add {@link Tint} to vary the color or opacity per entity
 * and {@link DrawOrder2} to control overlapping draws within the view.
 */
export const Sprite2 = component({ asset: u32 }).meta({
	displayName: '2D Sprite',
	name: '@dark-star/graphics/Sprite2',
	description: 'References a sprite asset for an entity with a 2D transform.'
});

/**
 * Controls the order of overlapping 2D renderables.
 *
 * @remarks
 * The `order` field is a signed integer. Draw lower values before higher values within the
 * same 2D view and pass so higher values can appear in front. Entities may share a value
 * when their relative draw order does not matter.
 */
export const DrawOrder2 = component({ order: i32 }).meta({
	displayName: '2D Draw Order',
	name: '@dark-star/graphics/DrawOrder2',
	description: 'Stores the relative draw order of a 2D renderable within a view.'
});

/**
 * References a tile map drawn using an entity's 2D transform.
 *
 * @remarks
 * The `map` field references map data in a renderer resource. That data holds the tile grid,
 * layer data, and tileset references. The entity transform places the map and its tiles in
 * the world as a group.
 */
export const TileMap2 = component({ map: u32 }).meta({
	displayName: '2D Tile Map',
	name: '@dark-star/graphics/TileMap2',
	description: 'References a tile map and places it through the entity’s 2D transform.'
});

/**
 * References laid-out text drawn using an entity's 2D transform.
 *
 * @remarks
 * The `layout` field references text layout data in a renderer resource. The layout describes
 * the positioned glyphs and font references. The entity transform positions the layout as a
 * whole. Update the layout when the text, font, or wrapping settings change.
 */
export const Text2 = component({ layout: u32 }).meta({
	displayName: '2D Text',
	name: '@dark-star/graphics/Text2',
	description: 'References text layout data for an entity with a 2D transform.'
});
