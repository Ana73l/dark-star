import { assert } from '@dark-star/ecs';

import { linearColor, type Color, type Color4 } from './material';

/** A scalar interval sampled independently at each birth. */
export interface ParticleRange {
	/** Lowest permitted value. */
	readonly min: number;

	/** Upper bound. Setting both bounds to the same value gives a constant. */
	readonly max: number;
}

/** One value at a normalized age, from birth (0) to expiration (1). */
export interface ParticleKey {
	/** Fraction of the lifetime that has elapsed. */
	readonly at: number;

	/** Value of the scalar property at this age. */
	readonly value: number;
}

/** Linear segments shared by all particles in a layer. */
export type ParticleCurve = readonly ParticleKey[];

/** Maximum number of exact breakpoints in one GPU lifetime curve. */
export const MAX_PARTICLE_KEYS = 16;

const MIN_PARTICLE_KEYS = 2;

/**
 * @internal
 *
 * Check that a particle field remains finite when converted to a GPU float.
 */
export const finite = (value: number): number => {
	assert(Number.isFinite(Math.fround(value)), 'Expected a finite particle field');

	return value;
};

/**
 * @internal
 *
 * Reject nonpositive values, including those that round to zero in a GPU buffer.
 */
export const positive = (value: number): number => {
	assert(Math.fround(finite(value)) > 0, 'Expected a positive particle field');

	return value;
};

/**
 * Define the bounds for a scalar sampled when each particle is born.
 *
 * @remarks
 * For example, a lifetime of `range(1, 2)` gives each particle its own duration in seconds.
 * Use {@link overLifetime} for a property that changes as the particle ages.
 *
 * @throws If the bounds are reversed or cannot be represented as finite GPU floats.
 */
export const range = (min: number, max: number): ParticleRange => {
	assert(finite(min) <= finite(max), 'Particle range is reversed');

	return Object.freeze({ min, max });
};

/**
 * Interpolate a scalar property between ordered keys as the particle ages.
 *
 * @remarks
 * Include two to sixteen keys, starting at age zero and ending at age one. Times must remain
 * strictly increasing after conversion to single precision. The returned curve owns a frozen
 * copy of every key.
 */
export const curve = (...keys: ParticleKey[]): ParticleCurve => {
	assert(
		keys.length >= MIN_PARTICLE_KEYS && keys.length <= MAX_PARTICLE_KEYS,
		'Invalid particle key count'
	);
	assert(keys[0].at === 0 && keys[keys.length - 1].at === 1, 'Expected keys at birth and expiry');

	let last = -1;

	return Object.freeze(
		keys.map(({ at, value }) => {
			assert(Math.fround(finite(at)) > last, 'Expected increasing particle key times');
			last = Math.fround(at);

			return Object.freeze({ at, value: finite(value) });
		})
	);
};

/**
 * Create a two-key linear curve from the value at birth to the value at expiration.
 *
 * @remarks
 * For example, `overLifetime(1, 0)` as the opacity fades a particle throughout its life,
 * regardless of the duration chosen at birth.
 */
export const overLifetime = (start: number, end: number): ParticleCurve =>
	curve({ at: 0, value: start }, { at: 1, value: end });

/** Two linear RGBA endpoints. A single random fraction samples all four channels at birth. */
export interface ParticleColorRange {
	/** Linear RGBA color at the start of the interval. */
	readonly from: Color4;

	/** Linear RGBA color at the end of the interval. */
	readonly to: Color4;
}

/** One color stop, expressed at a normalized age from 0 to 1. */
export interface ParticleColorKey {
	/** Fraction of the lifetime that has elapsed. */
	readonly at: number;

	/** Packed RGB or linear color at this age. */
	readonly value: Color;
}

/** Immutable gradient with linear RGBA colors, sampled by the vertex shader. */
export interface ParticleGradient {
	/** Ordered linear colors, including both endpoints of the lifetime. */
	readonly stops: readonly { readonly at: number; readonly value: Color4 }[];
}

/**
 * Choose a single tint for each new particle along the line between two colors.
 *
 * @remarks
 * One random fraction interpolates all four channels in linear space. The resulting color
 * stays with the particle throughout its lifetime. Use {@link gradient} to change the tint
 * with age.
 */
export const colorRange = (from: Color, to: Color): ParticleColorRange =>
	Object.freeze({ from: linearColor(from), to: linearColor(to) });

/**
 * Interpolate a layer's tint over normalized lifetime.
 *
 * @remarks
 * Supply two to sixteen ordered stops, including birth and expiration. Packed RGB colors are
 * converted to linear space before interpolation. Alpha multiplies the opacity curve.
 */
export const gradient = (...keys: ParticleColorKey[]): ParticleGradient => {
	assert(
		keys.length >= MIN_PARTICLE_KEYS && keys.length <= MAX_PARTICLE_KEYS,
		'Invalid gradient stop count'
	);
	assert(
		keys[0].at === 0 && keys[keys.length - 1].at === 1,
		'Expected colors at birth and expiry'
	);

	let last = -1;
	const stops = keys.map(({ at, value }) => {
		const time = Math.fround(finite(at));
		assert(time > last, 'Expected increasing gradient times');
		last = time;

		return Object.freeze({ at, value: linearColor(value) });
	});

	return Object.freeze({ stops: Object.freeze(stops) });
};
