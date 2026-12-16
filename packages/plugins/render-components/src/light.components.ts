import { component, f32, tag, u16 } from '@dark-star/ecs';

/**
 * Stores the color and strength common to 3D lights.
 *
 * @remarks
 * The `r`, `g`, and `b` fields describe the light color in linear RGB. `intensity` controls
 * its strength and can be set to `0` to extinguish the light. Attach one of
 * {@link DirectionalLight3}, {@link PointLight3}, and {@link SpotLight3} to the same entity.
 */
export const Light3 = component({ r: f32, g: f32, b: f32, intensity: f32 }).meta({
	displayName: '3D Light',
	name: '@dark-star/render-components/Light3',
	description: 'Stores linear RGB color and intensity shared by all 3D light kinds.'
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
	name: '@dark-star/render-components/DirectionalLight3',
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
	name: '@dark-star/render-components/PointLight3',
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
	name: '@dark-star/render-components/SpotLight3',
	description: 'Stores a spotlight’s distance cutoff and inner and outer cone half-angles.'
});

/**
 * Makes a renderable eligible to cast shadows.
 *
 * @remarks
 * Attach this tag to a 3D renderable that should appear in shadow passes. The renderer uses
 * the light's shadow settings and visibility to select casters for each pass.
 */
export const ShadowCaster3 = tag().meta({
	displayName: '3D Shadow Caster',
	name: '@dark-star/render-components/ShadowCaster3',
	description: 'Marks a renderable as eligible to appear in shadow passes.'
});

/**
 * Enables shadow mapping for a 3D light and configures its shadow comparison.
 *
 * @remarks
 * Add this component to a light entity. `mapSize` is the requested shadow-map edge length
 * in texels. `depthBias` offsets the depth comparison to help reduce self-shadowing.
 * `normalBias` offsets the shadow lookup position along the surface normal in world units.
 */
export const LightShadow3 = component({ mapSize: u16, depthBias: f32, normalBias: f32 }).meta({
	displayName: '3D Light Shadow',
	name: '@dark-star/render-components/LightShadow3',
	description: 'Stores shadow-map resolution and depth and normal bias for a 3D light.'
});
