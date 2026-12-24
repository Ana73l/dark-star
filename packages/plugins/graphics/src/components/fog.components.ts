import { component, f32, u8 } from '@dark-star/ecs';

/** Distance falloff models for {@link Fog3}. */
export const FogMode = {
    /** Clear the distance fog contribution, including an inherited fog setting. */
    Disabled: 0,
    /** Increase fog uniformly from `start` to `end`. */
    Linear: 1,
    /** Reduce visibility exponentially with distance beyond `start`. */
    Exponential: 2,
    /** Square the product of density and distance before applying exponential falloff. */
    ExponentialSquared: 3
} as const;
/** A numeric falloff mode stored in the `mode` field of {@link Fog3}. */
export type FogMode = (typeof FogMode)[keyof typeof FogMode];

/**
 * Describes how distant surfaces fade toward a fog color.
 *
 * @remarks
 * Attach to an {@link Environment3} for shared settings or to a camera for a view-specific
 * override. Store the color in linear RGB and set `mode` to a {@link FogMode} value.
 * Use `Disabled` on a camera that needs a clear view, such as a minimap.
 *
 * `start` is the distance from the camera before fog begins, in world units. Linear fog
 * reaches full opacity at `end`, which must exceed `start`. The two exponential modes use
 * nonnegative `density` in inverse world units and ignore `end`. For distance `d` beyond
 * the start, the fraction of light transmitted is `exp(-density * d)` or
 * `exp(-(density * d)²)`, respectively. Add {@link HeightFog3} for a density gradient.
 */
export const Fog3 = component({
    mode: u8,
    r: f32,
    g: f32,
    b: f32,
    start: f32,
    end: f32,
    density: f32
}).meta({
    displayName: '3D Fog',
    name: '@dark-star/graphics/Fog3',
    description: 'Stores the color, distance range and falloff of atmospheric fog.'
});

/**
 * Varies the density of exponential {@link Fog3} with world elevation.
 *
 * @remarks
 * Attach to the same entity as the fog. At `baseHeight` the density equals the value
 * in `Fog3`. A positive `falloff` makes the air clearer as elevation increases, allowing
 * mist to collect in valleys. Measure `baseHeight` in world units and `falloff` in inverse
 * world units. A falloff of `0` keeps density uniform at every elevation.
 */
export const HeightFog3 = component({ baseHeight: f32, falloff: f32 }).meta({
    displayName: '3D Height Fog',
    name: '@dark-star/graphics/HeightFog3',
    description: 'Sets the reference elevation and density falloff for atmospheric fog.'
});

/**
 * Describes a bounded patch of mist that a camera can see from outside its boundary.
 *
 * @remarks
 * Supply a world-space `Aabb3` or pair `Position3` with `Sphere3` or `Box3` on the same
 * entity. A box can also have `Rotation3`. The shape determines which part of each
 * viewing ray passes through fog. A longer path through the shape obscures more of
 * the surface behind it.
 *
 * Store the mist color in linear RGB and its nonnegative `density` in inverse world
 * units. A density of `0` leaves the view clear. This component is independent of
 * {@link Fog3} and {@link EnvironmentVolume3}, which describe camera settings.
 */
export const FogVolume3 = component({ r: f32, g: f32, b: f32, density: f32 }).meta({
    displayName: '3D Fog Volume',
    name: '@dark-star/graphics/FogVolume3',
    description: 'Stores the color and density of mist confined to a geometric shape.'
});
