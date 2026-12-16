import { bool, component, f32, u32 } from '@dark-star/ecs';

/**
 * Selects which render views can see an entity.
 *
 * @remarks
 * The `mask` field is an unsigned 32-bit bitmask. A view includes the entity when its own
 * visibility mask has at least one bit in common with this mask. A mask of `0` matches no view.
 * Use the same bit assignments for 2D and 3D entities that share a view.
 */
export const RenderLayers = component({ mask: u32 }).meta({
	displayName: 'Render Layers',
	name: '@dark-star/render-components/RenderLayers',
	description: 'Stores the visibility mask used to select an entity for render views.'
});

/**
 * Multiplies the source color and opacity for an individual renderable entity.
 *
 * @remarks
 * The `r`, `g`, and `b` fields multiply the red, green, and blue channels in linear color
 * space. The `a` field multiplies opacity. Use `(1, 1, 1, 1)` to preserve all four channels.
 * Renderers can supply these values as per-instance data for sprites, billboards, and meshes
 * that share a material.
 */
export const Tint = component({ r: f32, g: f32, b: f32, a: f32 }).meta({
	displayName: 'Tint',
	name: '@dark-star/render-components/Tint',
	description: 'Stores per-entity linear RGB and opacity multipliers.'
});

/**
 * Controls particle emission from an entity in a 2D or 3D scene.
 *
 * @remarks
 * The `effect` field references a particle effect in the renderer's asset registry.
 * The effect defines the particle appearance, lifetime, and base emission rate.
 * The `rateScale` field multiplies the base rate. Use `1` for the authored rate and `0` for
 * zero continuous emission. The `emitting` field controls the creation of new particles.
 * Existing particles can continue through their lifetime after emission stops.
 */
export const ParticleEmitter = component({ effect: u32, rateScale: f32, emitting: bool }).meta({
	displayName: 'Particle Emitter',
	name: '@dark-star/render-components/ParticleEmitter',
	description: 'References a particle effect and controls its emission rate and active state.'
});
