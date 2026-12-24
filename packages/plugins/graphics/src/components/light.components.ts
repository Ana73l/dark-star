import { component, f32, tag, u16 } from '@dark-star/ecs';

/**
 * Stores the color and strength common to 3D lights.
 *
 * @remarks
 * The `r`, `g`, and `b` fields describe the light color in linear RGB. `intensity` controls
 * its strength and can be set to `0` to extinguish the light. Attach one of
 * {@link AmbientLight3}, {@link DirectionalLight3}, {@link PointLight3}, or {@link SpotLight3}
 * to the same entity.
 */
export const Light3 = component({ r: f32, g: f32, b: f32, intensity: f32 }).meta({
    displayName: '3D Light',
    name: '@dark-star/graphics/Light3',
    description: 'Stores linear RGB color and intensity shared by all 3D light kinds.'
});

/**
 * Identifies a {@link Light3} as the ambient illumination of an environment or camera.
 *
 * @remarks
 * Pair this tag with `Light3` on an {@link Environment3} entity or a camera. On its own,
 * the pair describes uniform illumination for surfaces of every orientation. It requires
 * no position or rotation. Add {@link HemisphereLight3} to give skylight and light
 * reflected by the ground different colors.
 */
export const AmbientLight3 = tag().meta({
    displayName: '3D Ambient Light',
    name: '@dark-star/graphics/AmbientLight3',
    description: 'Marks a light as ambient illumination for an environment or camera.'
});

/**
 * Adds a ground color to an {@link AmbientLight3} for lighting based on surface orientation.
 *
 * @remarks
 * Upward-facing surfaces use the sky color from {@link Light3}. Downward-facing surfaces
 * use `groundR`, `groundG` and `groundB` in linear RGB. Other orientations interpolate
 * between these colors according to the surface normal. The intensity in `Light3` scales
 * both colors. Add {@link AmbientHorizon3} to give vertical surfaces a distinct color.
 */
export const HemisphereLight3 = component({ groundR: f32, groundG: f32, groundB: f32 }).meta({
    displayName: '3D Hemisphere Light',
    name: '@dark-star/graphics/HemisphereLight3',
    description: 'Stores the ground color for hemisphere ambient lighting.'
});

/**
 * Sets the middle color of a three-color ambient lighting gradient.
 *
 * @remarks
 * Add to a light with {@link AmbientLight3} and {@link HemisphereLight3}. The linear
 * RGB fields describe the light on a vertical surface whose normal points toward the
 * horizon. For example, a sunset can give walls a warm tint while upward-facing
 * surfaces still receive blue skylight. Omit this component to use the midpoint
 * between the sky and ground colors.
 */
export const AmbientHorizon3 = component({ r: f32, g: f32, b: f32 }).meta({
    displayName: '3D Ambient Horizon',
    name: '@dark-star/graphics/AmbientHorizon3',
    description: 'Stores the horizon color between the sky and ground in ambient lighting.'
});

/**
 * Identifies a light that illuminates the scene along a single direction.
 *
 * @remarks
 * Use this tag with {@link Light3}. The entity's 3D orientation sets the direction of the
 * light. Directional lighting is useful for sources such as sunlight.
 */
export const DirectionalLight3 = tag().meta({
    displayName: '3D Directional Light',
    name: '@dark-star/graphics/DirectionalLight3',
    description: 'Marks a light that casts parallel rays along its entity’s orientation.'
});

/**
 * Defines a light that radiates from a position in every direction.
 *
 * @remarks
 * Use this component with {@link Light3}. The entity's 3D position sets the light's origin.
 * The `range` field is the maximum distance in world units over which the light contributes.
 */
export const PointLight3 = component({ range: f32 }).meta({
    displayName: '3D Point Light',
    name: '@dark-star/graphics/PointLight3',
    description: 'Stores the distance cutoff of a light that radiates from a 3D position.'
});

/**
 * Defines a light that shines in a cone from a 3D position.
 *
 * @remarks
 * Use this component with {@link Light3}. The entity's position sets the cone origin and its
 * rotation sets the cone axis. The `range` field is the distance cutoff in world units.
 * The `innerCone` and `outerCone` fields are half-angles in radians measured from the axis.
 * Light falls off between the two angles. Use `0 <= innerCone <= outerCone`.
 */
export const SpotLight3 = component({ range: f32, innerCone: f32, outerCone: f32 }).meta({
    displayName: '3D Spot Light',
    name: '@dark-star/graphics/SpotLight3',
    description: 'Stores a spotlight’s distance cutoff and inner and outer cone half-angles.'
});

/**
 * Makes a renderable eligible to cast shadows.
 *
 * @remarks
 * Attach this tag to a mesh that can block light. A tree can cast a shadow on the
 * ground even when the tree itself is outside the camera's view. Add {@link ShadowReceiver3}
 * to the same entity if its surfaces should also receive shadows.
 */
export const ShadowCaster3 = tag().meta({
    displayName: '3D Shadow Caster',
    name: '@dark-star/graphics/ShadowCaster3',
    description: 'Marks a renderable as eligible to appear in shadow passes.'
});

/**
 * Marks a lit 3D mesh as eligible to receive shadows.
 *
 * @remarks
 * Attach this tag to a surface such as terrain to let nearby objects shade it.
 * Receiving and casting are independent. Add {@link ShadowCaster3} as well for
 * objects such as buildings that both block light and receive shadows.
 * The tag applies to the entity, so instances can share a mesh asset while
 * participating in shadows differently.
 */
export const ShadowReceiver3 = tag().meta({
    displayName: '3D Shadow Receiver',
    name: '@dark-star/graphics/ShadowReceiver3',
    description: 'Marks a renderable as eligible to receive shadows on its lit surfaces.'
});

/**
 * Enables shadow mapping for a 3D light and configures its shadow comparison.
 *
 * @remarks
 * Add this component to a light entity. A positive `mapSize` limits the shadow-map edge
 * length in texels for this light. Zero inherits the world's resolution setting.
 * `depthBias` offsets the depth comparison to help reduce self-shadowing.
 * `normalBias` offsets the shadow lookup position along the surface normal in world units.
 */
export const LightShadow3 = component({ mapSize: u16, depthBias: f32, normalBias: f32 }).meta({
    displayName: '3D Light Shadow',
    name: '@dark-star/graphics/LightShadow3',
    description: 'Stores shadow-map resolution and depth and normal bias for a 3D light.'
});
