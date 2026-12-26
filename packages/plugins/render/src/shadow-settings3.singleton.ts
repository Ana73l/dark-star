import { bool, f32, singleton, u8, u16, type ComponentData } from '@dark-star/ecs';

/**
 * Depth comparison filters for {@link ShadowSettings3}.
 *
 * @remarks
 * Percentage-closer filtering (PCF) averages the results of neighboring depth
 * comparisons. Wider kernels soften shadow edges at the cost of more samples.
 */
export const ShadowFilter = {
	/** Use a single depth comparison for a hard edge. */
	Hard: 0,
	/** Filter a 2 × 2 neighborhood of shadow texels. */
	PCF2x2: 1,
	/** Filter a 3 × 3 neighborhood of shadow texels. */
	PCF3x3: 2,
	/** Filter a 5 × 5 neighborhood of shadow texels. */
	PCF5x5: 3
} as const;
export type ShadowFilter = (typeof ShadowFilter)[keyof typeof ShadowFilter];

/**
 * Stores the world's shadow quality settings independently of its lights and meshes.
 *
 * @remarks
 * {@link Render} registers one instance per world with {@link ShadowQuality.Medium}.
 * Read it with `read(ShadowSettings3)` or change it with `write(ShadowSettings3)`.
 * Set `enabled` to false to retain the current quality settings while shadows are off.
 *
 * `mapSize` is the maximum edge length in texels for each shadow map. A light can
 * request a smaller map through `LightShadow3`. For directional lights, `cascades`
 * divides the visible depth range into overlapping sections with separate maps.
 * Adjacent maps blend across each overlap. Shadows fade out as the surface
 * approaches `distance` or the camera's far plane, whichever comes first.
 * Set `filter` to a {@link ShadowFilter} value to control edge softness.
 *
 * @example
 * ```ts
 * await world.execute([write(ShadowSettings3)], (shadows) => {
 * 	Object.assign(shadows, ShadowQuality.High);
 * 	shadows.distance = 100;
 * });
 * ```
 */
export const ShadowSettings3 = singleton({
	enabled: bool,
	mapSize: u16,
	cascades: u8,
	distance: f32,
	filter: u8
}).meta({
	displayName: '3D Shadow Settings',
	name: '@dark-star/render/ShadowSettings3',
	description: 'Stores shadow resolution, cascade count, distance and filtering for one world.'
});

const medium = Object.freeze({
	enabled: true,
	mapSize: 1024,
	cascades: 2,
	distance: 80,
	filter: ShadowFilter.PCF2x2
});

/**
 * Complete, immutable presets for {@link ShadowSettings3}.
 *
 * @remarks
 * Copy a preset into the singleton with `Object.assign` to replace every setting.
 * To choose a starting preset, register the singleton with that preset after
 * adding the render plugin to the world builder.
 */
export const ShadowQuality = Object.freeze({
	/** Start with shadows off and the medium settings ready to enable. */
	Disabled: Object.freeze({ ...medium, enabled: false }),
	/** One short-range map with hard shadow edges. */
	Low: Object.freeze({
		enabled: true,
		mapSize: 512,
		cascades: 1,
		distance: 40,
		filter: ShadowFilter.Hard
	}),
	/** The default for new worlds, with two cascades and 2 × 2 filtering. */
	Medium: medium,
	/** Three cascades with 3 × 3 filtering for longer sight lines. */
	High: Object.freeze({
		enabled: true,
		mapSize: 2048,
		cascades: 3,
		distance: 150,
		filter: ShadowFilter.PCF3x3
	}),
	/** Four high-resolution cascades with the widest filter and longest range. */
	Ultra: Object.freeze({
		enabled: true,
		mapSize: 4096,
		cascades: 4,
		distance: 250,
		filter: ShadowFilter.PCF5x5
	})
} satisfies Record<string, ComponentData<typeof ShadowSettings3> & { filter: ShadowFilter }>);
export type ShadowQuality = (typeof ShadowQuality)[keyof typeof ShadowQuality];
