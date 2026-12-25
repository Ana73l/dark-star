import { component, f32, i32, u32 } from '@dark-star/ecs';

/**
 * Groups the sky, lighting and fog settings that contribute to a camera's environment.
 *
 * @remarks
 * Attach effects such as {@link AmbientLight3} and {@link Fog3} to the same entity.
 * The environment applies across the world unless it also has {@link EnvironmentVolume3}.
 * An environment can supply just one effect, leaving other settings to the surrounding
 * environment. For example, a weather system can fade in fog without changing the light.
 *
 * Higher `priority` values take precedence where environments specify the same effect.
 * Set `weight` to `1` for full influence or `0` to disable the contribution. Intermediate
 * values let a system fade an environment in or out without changing the entity's components.
 */
export const Environment3 = component({ priority: i32, weight: f32 }).meta({
	displayName: '3D Environment',
	name: '@dark-star/graphics/Environment3',
	description: 'Stores the priority and weight of the environmental effects on an entity.'
});

/**
 * Restricts an {@link Environment3} to cameras in or near a region.
 *
 * @remarks
 * Describe the region on the same entity with a world-space `Aabb3`, or pair `Position3`
 * with `Sphere3` or `Box3`. Add `Rotation3` to orient a box. The geometry and transform
 * plugins register these descriptors separately. A regional environment needs a boundary
 * even when its blend distance is zero.
 *
 * Inside the region the full environment weight applies. Outside, the contribution fades
 * to zero over `blendDistance` world units. Use a nonnegative distance, with `0` for an
 * immediate transition at the boundary. For mist visible from outside a region, use
 * {@link FogVolume3}.
 */
export const EnvironmentVolume3 = component({ blendDistance: f32 }).meta({
	displayName: '3D Environment Volume',
	name: '@dark-star/graphics/EnvironmentVolume3',
	description: 'Sets the distance over which an environment fades outside its boundary.'
});

/**
 * Draws a distant background from a {@link panorama} or {@link cubemap} asset.
 *
 * @remarks
 * Assign the loaded asset ID to `asset`. Set `intensity` to `1` for the
 * original brightness or `0` for black. The multiplier acts on linear RGB
 * and does not change the illumination of surfaces.
 *
 * A standalone sky applies to the whole world. Add `Rotation3` to orient
 * it, {@link RenderLayers} to restrict its cameras, or {@link Environment3}
 * to control priority and blending. A sky on a camera overrides its background
 * without inheriting the camera's rotation. Attaching {@link Hidden} removes
 * only the sky contribution from the environment.
 */
export const Skybox3 = component({ asset: u32, intensity: f32 }).meta({
	displayName: '3D Skybox',
	name: '@dark-star/graphics/Skybox3',
	description: 'Displays a panorama or cubemap behind the scene at a chosen brightness.'
});
