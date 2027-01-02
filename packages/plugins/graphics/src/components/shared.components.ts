import { bool, component, event, f32, tag, u32 } from '@dark-star/ecs';

/**
 * Hides an entity's {@link Sprite2}, {@link Mesh} or {@link Skybox3} from every camera.
 *
 * @remarks
 * Attach this tag to hide a renderable and suppress its shadow. Detach it to
 * restore rendering with the same {@link RenderLayers} mask. The change takes
 * effect when the world commits the command.
 *
 * Animation and gameplay systems continue to run while the entity is hidden.
 * Use {@link RenderLayers} to restrict visibility to specific cameras.
 */
export const Hidden = tag().meta({
	displayName: 'Hidden',
	name: '@dark-star/graphics/Hidden',
	description: 'Hides skies, sprites, meshes and their shadows from all cameras.'
});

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
	name: '@dark-star/graphics/RenderLayers',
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
	name: '@dark-star/graphics/Tint',
	description: 'Stores per-entity linear RGB and opacity multipliers.'
});

/**
 * Controls particle emission from an entity in a 2D or 3D scene.
 *
 * @remarks
 * The `effect` field references a particle effect in the renderer's asset registry.
 * The effect defines the particle appearance, lifetime, and base emission rate.
 * The `rateScale` field multiplies time and distance rates and the density of ribbon samples.
 * Use `1` for the authored rate and `0` to suppress sampling while still allowing bursts.
 * The `emitting` field controls the creation of new particles and trail segments.
 * Existing particles continue through their lifetime after emission stops.
 * Starting emission resets the shared timeline. Each burst fires at its delay
 * once per cycle. Attach Position2 or Position3 to choose the camera space.
 *
 * A nonzero `seed` repeats the sequence of random samples on each activation.
 * Zero chooses a seed automatically. Increment `motionRevision` when teleporting
 * to start a new movement segment without changing the timeline or random sequence.
 */
export const ParticleEmitter = component({
	effect: u32,
	rateScale: f32,
	emitting: bool,
	seed: u32,
	motionRevision: u32
}).meta({
	displayName: 'Particle Emitter',
	name: '@dark-star/graphics/ParticleEmitter',
	description: 'References a particle effect and controls its emission rate and active state.'
});

/**
 * Plays all burst layers of an effect once at a 2D scene position.
 * Emit before RenderPhase. The renderer clears the stream after consuming it.
 */
export const ParticleBurst2 = event({ effect: u32, x: f32, y: f32 });

/**
 * Plays all burst layers of an effect once at a 3D world position.
 * Each event carries a world-local effect ID and requires no temporary entity.
 * The renderer consumes the stream once per tick across all cameras.
 */
export const ParticleBurst3 = event({ effect: u32, x: f32, y: f32, z: f32 });

/**
 * Plays a 2D burst with the emitter's local +Y axis aligned to a direction.
 *
 * The renderer normalizes the vector and rotates the emission shape and
 * initial velocity. A zero direction preserves the authored orientation.
 */
export const DirectionalParticleBurst2 = event({
	effect: u32,
	x: f32,
	y: f32,
	directionX: f32,
	directionY: f32
});

/**
 * Plays a 3D burst oriented along a surface normal or travel direction.
 *
 * The renderer rotates local +Y onto the supplied vector, leaving gravity
 * and other world-space forces unchanged. A zero direction preserves +Y.
 */
export const DirectionalParticleBurst3 = event({
	effect: u32,
	x: f32,
	y: f32,
	z: f32,
	directionX: f32,
	directionY: f32,
	directionZ: f32
});
