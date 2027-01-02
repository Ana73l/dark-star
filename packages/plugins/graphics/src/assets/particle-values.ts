import { assert } from '@dark-star/ecs';

import { linearColor, type Color, type Color4 } from './material';

/** An inclusive interval sampled independently for each new particle. */
export interface ParticleRange {
	readonly min: number;
	readonly max: number;
}

/** One value at a normalized age, from birth (0) to expiration (1). */
export interface ParticleKey {
	readonly at: number;
	readonly value: number;
}

/** Linear segments shared by all particles in a layer. */
export type ParticleCurve = readonly ParticleKey[];

/** Maximum number of exact breakpoints in one GPU lifetime curve. */
export const MAX_PARTICLE_KEYS = 16;

export const finite = (value: number): number => {
	assert(Number.isFinite(Math.fround(value)), 'Expected a finite particle field');
	return value;
};

export const positive = (value: number): number => {
	assert(Math.fround(finite(value)) > 0, 'Expected a positive particle field');
	return value;
};

/** Sample a value between two bounds at birth. Equal bounds give a constant. */
export const range = (min: number, max: number): ParticleRange => {
	assert(finite(min) <= finite(max), 'Particle range is reversed');
	return Object.freeze({ min, max });
};

/**
 * Interpolate a scalar property between ordered keys as the particle ages.
 * Include endpoints at 0 and 1. Keys are copied so editing a source array
 * cannot change an effect that has already been registered.
 */
export const curve = (...keys: ParticleKey[]): ParticleCurve => {
	assert(keys.length >= 2 && keys.length <= MAX_PARTICLE_KEYS, 'Invalid particle key count');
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

/** Linearly interpolate from the value at birth to the value at expiration. */
export const overLifetime = (start: number, end: number): ParticleCurve =>
	curve({ at: 0, value: start }, { at: 1, value: end });

/** Two linear RGBA endpoints. A single random fraction samples all four channels at birth. */
export interface ParticleColorRange {
	readonly from: Color4;
	readonly to: Color4;
}

/** One color stop, expressed at a normalized age from 0 to 1. */
export interface ParticleColorKey {
	readonly at: number;
	readonly value: Color;
}

/** Immutable gradient with linear RGBA colors, sampled by the vertex shader. */
export interface ParticleGradient {
	readonly stops: readonly { readonly at: number; readonly value: Color4 }[];
}

/**
 * Choose a color independently for each particle. The renderer interpolates
 * between the endpoints in linear space and keeps the result for its lifetime.
 */
export const colorRange = (from: Color, to: Color): ParticleColorRange =>
	Object.freeze({ from: linearColor(from), to: linearColor(to) });

/**
 * Vary a layer's color over normalized lifetime. Supply two to sixteen strictly
 * ordered stops, including birth and expiration. Packed RGB colors are converted
 * to linear space before interpolation. Alpha multiplies the opacity curve.
 */
export const gradient = (...keys: ParticleColorKey[]): ParticleGradient => {
	assert(keys.length >= 2 && keys.length <= MAX_PARTICLE_KEYS, 'Invalid gradient stop count');
	assert(keys[0].at === 0 && keys[keys.length - 1].at === 1, 'Expected colors at birth and expiry');
	let last = -1;
	const stops = keys.map(({ at, value }) => {
		const time = Math.fround(finite(at));
		assert(time > last, 'Expected increasing gradient times');
		last = time;
		return Object.freeze({ at, value: linearColor(value) });
	});
	return Object.freeze({ stops: Object.freeze(stops) });
};
