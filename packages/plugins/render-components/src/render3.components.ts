import { component, relationship, u8, u32 } from '@dark-star/ecs';

/**
 * References a mesh or model drawn from an entity's 3D transform.
 *
 * @remarks
 * The `asset` field can reference a single mesh or a model containing multiple mesh nodes.
 * The entity supplies the root transform. The renderer composes each node's local transform
 * beneath that root, and compatible primitives can share instanced draws across entities.
 * Add {@link MaterialOverride3} to override the asset's material slots. Use
 * {@link TransformParent3} for parts that application systems control as separate entities.
 */
export const Mesh = component({ asset: u32 }).meta({
	displayName: 'Mesh',
	name: '@dark-star/render-components/Mesh',
	description: 'References a single mesh or a multi-part model rooted at the entity’s 3D transform.'
});

/**
 * Assigns a set of replacement materials to a mesh or model entity.
 *
 * @remarks
 * The `materialSet` field is a handle to a registry entry that maps the asset's material slots
 * to material handles. Slots without an override use the asset's default material. Entities
 * can share a material set and its draw bindings. Textures, shader settings, and surface
 * values such as roughness or shininess are part of the referenced materials.
 */
export const MaterialOverride3 = component({ materialSet: u32 }).meta({
	displayName: '3D Material Override',
	name: '@dark-star/render-components/MaterialOverride3',
	description: 'References material slot overrides for a mesh or model entity.'
});

/**
 * Links a 3D entity to the parent whose transform it inherits.
 *
 * @remarks
 * Add `TransformParent3(parent)` to the child using the parent entity's registered ID.
 * The child's transform is local to the parent when resolving the world transform. Use one
 * transform parent per child and keep transform hierarchies acyclic.
 */
export const TransformParent3 = relationship().meta({
	displayName: '3D Transform Parent',
	name: '@dark-star/render-components/TransformParent3',
	description: 'Links a child entity to its parent for 3D transform inheritance.'
});

/** Facing modes supported by {@link Billboard3}. */
export const BillboardFacing = {
	/** Turns the sprite to face the camera without preserving a world up axis. */
	Camera: 0,
	/** Turns the sprite toward the camera around the scene's up axis. */
	Upright: 1
} as const;

/**
 * References a camera-facing sprite placed in a 3D scene.
 *
 * @remarks
 * The `sprite` field uses the same sprite assets as {@link Sprite2}. The entity's 3D transform
 * supplies its placement and scale. The `facing` field selects a {@link BillboardFacing} mode
 * for each view. Use `Camera` for a freely camera-facing sprite or `Upright` for one that
 * preserves the scene's vertical direction.
 */
export const Billboard3 = component({ sprite: u32, facing: u8 }).meta({
	displayName: '3D Billboard',
	name: '@dark-star/render-components/Billboard3',
	description: 'References a sprite and facing mode for a billboard in a 3D scene.'
});
