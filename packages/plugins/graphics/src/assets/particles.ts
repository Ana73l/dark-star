import { assetType, isAssetDescriptor, type AssetId, type AssetIds } from '@dark-star/assets';
import { assert } from '@dark-star/ecs';

import type { Vector3 } from '../geometry/transform';

import { SpriteClipType } from './clips';
import { ModelType, type ModelDescriptor } from './files';
import { linearColor, type Color, type Color4 } from './material';
import { MeshType, type MeshDescriptor } from './mesh';
import { SpriteType, type SpriteDescriptor } from './sprite';

/** Alpha composites in submission order. Additive accumulates emitted light. */
export const ParticleBlend = { Alpha: 0, Additive: 1 } as const;
export type ParticleBlend = (typeof ParticleBlend)[keyof typeof ParticleBlend];

/** World particles detach at birth. Local particles follow their emitter's pose. */
export const ParticleSpace = { World: 0, Local: 1 } as const;
export type ParticleSpace = (typeof ParticleSpace)[keyof typeof ParticleSpace];

/** The sampling distribution used for an emitter's initial positions and directions. */
export const ParticleShape = { Point: 0, Sphere: 1, Box: 2, Disk: 3, Cone: 4 } as const;
export type ParticleShape = (typeof ParticleShape)[keyof typeof ParticleShape];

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

const finite = (value: number): number => {
	assert(Number.isFinite(Math.fround(value)), 'Expected a finite particle field');
	return value;
};

const positive = (value: number): number => {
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

/** Local dimensions in scene units. The cone's half-angle is in radians. */
export interface ParticleVolume {
	readonly kind: ParticleShape;
	readonly x: number;
	readonly y: number;
	readonly z: number;
}

const volume = (kind: ParticleShape, x = 0, y = 0, z = 0): ParticleVolume => Object.freeze({ kind, x, y, z });

/** Emit uniformly inside a sphere, with radial speed directed away from its center. */
export const particleSphere = (radius: number): ParticleVolume =>
	volume(ParticleShape.Sphere, positive(radius));

/** Sample a centered box with full side lengths. A zero depth gives a 2D rectangle. */
export const particleBox = (width: number, height: number, depth = 0): ParticleVolume => {
	assert(finite(depth) >= 0, 'Expected nonnegative box depth');
	return volume(ParticleShape.Box, positive(width), positive(height), depth);
};

/** Distribute particles uniformly by area on a local XY disk. */
export const particleDisk = (radius: number): ParticleVolume => volume(ParticleShape.Disk, positive(radius));

/** Launch from one point within a cone about local +Y, or a fan in 2D. */
export const particleCone = (halfAngle: number): ParticleVolume => {
	assert(finite(halfAngle) >= 0 && halfAngle <= Math.PI, 'Invalid particle cone angle');
	return volume(ParticleShape.Cone, halfAngle);
};

type Sample = number | ParticleRange;
type LifeValue = number | ParticleCurve;
type Clip = ReturnType<typeof SpriteClipType>;
type Visual = SpriteDescriptor | Clip | MeshDescriptor | ModelDescriptor;

/** Continuous forces that require the previous position or velocity of a particle. */
export interface ParticleForces {
	/** Linear damping coefficient per second. Zero preserves speed. */
	readonly drag?: number;
	/** Spatially varying acceleration. Frequency and speed are radians per unit and per second. */
	readonly turbulence?: { readonly strength: number; readonly frequency: number; readonly speed: number };
	/** Pull toward a point in simulation space. Negative strength repels. Softening limits near-field acceleration. */
	readonly attractor?: {
		readonly position: Vector3;
		readonly strength: number;
		readonly softening: number;
	};
}

/**
 * Appearance and motion of one layer. Supply exactly one sprite, sprite-sheet
 * clip or mesh. A sprite faces the camera. A mesh uses its static geometry,
 * vertex colors and base color texture, with no scene lighting.
 */
export type ParticleOptions = ParticleMotion &
	(
		| { readonly sprite: SpriteDescriptor; readonly clip?: never; readonly mesh?: never }
		| { readonly clip: Clip; readonly sprite?: never; readonly mesh?: never }
		| { readonly mesh: MeshDescriptor | ModelDescriptor; readonly sprite?: never; readonly clip?: never }
	);

/** Sampling, movement and appearance controls shared by every particle visual. */
export interface ParticleMotion extends ParticleForces {
	/** Seconds from birth until the particle expires. */
	readonly lifetime: Sample;
	/** Initial position distribution. Defaults to a point. */
	readonly shape?: ParticleVolume;
	/** Velocity along the sampled direction in units per second. */
	readonly speed?: Sample;
	/** Additional local velocity per axis, sampled independently at birth. */
	readonly velocity?: { readonly x?: Sample; readonly y?: Sample; readonly z?: Sample };
	/** Constant acceleration in simulation space, in units per second squared. */
	readonly acceleration?: Vector3;
	/** Initial angle in radians about the image normal or mesh Z axis. */
	readonly rotation?: Sample;
	/** Rotation rate in radians per second. */
	readonly angularVelocity?: Sample;
	/** Sprite width in scene units or mesh scale over normalized lifetime. */
	readonly size?: LifeValue;
	/** Multiplier in [0, 1] applied to sprite, layer and emitter alpha. */
	readonly opacity?: LifeValue;
	/** Packed sRGB or linear RGB(A), multiplied by the emitter tint. */
	readonly color?: Color;
	/** Defaults to source-over alpha blending. */
	readonly blend?: ParticleBlend;
	/** Defaults to world space. A burst event has a fixed origin in either space. */
	readonly space?: ParticleSpace;
}

/** Normalized, immutable parameters used by the renderer for a single emission layer. */
export interface ParticleLayer extends Required<ParticleForces> {
	readonly rate: number;
	readonly count: number;
	readonly lifetime: ParticleRange;
	readonly speed: ParticleRange;
	readonly shape: ParticleVolume;
	readonly velocity: readonly ParticleRange[];
	readonly acceleration: Vector3;
	readonly rotation: ParticleRange;
	readonly angularVelocity: ParticleRange;
	readonly size: ParticleCurve;
	readonly opacity: ParticleCurve;
	readonly color: Color4;
	readonly blend: ParticleBlend;
	readonly space: ParticleSpace;
}

/** Asset dependencies in declaration order. Repeated visuals share an asset ID. */
export type ParticleInputs = { readonly visuals: readonly Visual[] };

/** Asset type for an effect with one or more continuous or burst layers. */
export const ParticleEffectType = assetType<readonly ParticleLayer[], ParticleInputs>(
	'@dark-star/graphics/particle-effect'
);
export type ParticleEffectDescriptor = ReturnType<typeof ParticleEffectType>;

/** Resolved visual handles and emission instructions belonging to one asset manager. */
export interface ParticleEffectAsset {
	readonly layers: readonly ParticleLayer[];
	readonly visuals: readonly AssetId[];
}

/** Resolve the handles without loading images or creating device resources. */
export const loadParticleEffect = (
	layers: readonly ParticleLayer[],
	{ visuals }: AssetIds<ParticleInputs>
): ParticleEffectAsset => {
	assert(layers.length === visuals.length, 'Particle visual count mismatch');
	return Object.freeze({ layers, visuals: Object.freeze([...visuals]) });
};

const sample = (value: Sample = 0): ParticleRange =>
	typeof value === 'number' ? range(value, value) : range(value.min, value.max);

const vector = ([x, y, z]: Vector3 = [0, 0, 0]): Vector3 =>
	Object.freeze([finite(x), finite(y), finite(z)] as const);

const track = (value: LifeValue, limit: number): ParticleCurve => {
	const keys = typeof value === 'number' ? overLifetime(value, value) : curve(...value);
	for (const key of keys) {
		assert(key.value >= 0 && key.value <= limit, 'Particle curve value out of bounds');
	}
	return keys;
};

/** Normalize structurally supplied shapes through the same checks as the public factories. */
const normalizeShape = (shape?: ParticleVolume): ParticleVolume => {
	switch (shape?.kind) {
		case undefined:
		case ParticleShape.Point:
			return volume(ParticleShape.Point);
		case ParticleShape.Box:
			return particleBox(shape.x, shape.y, shape.z);
		case ParticleShape.Disk:
			return particleDisk(shape.x);
		case ParticleShape.Sphere:
			return particleSphere(shape.x);
		case ParticleShape.Cone:
			return particleCone(shape.x);
		default:
			assert(false, 'Invalid particle shape');
	}
};

const layer = (options: ParticleOptions, rate: number, count: number): ParticleLayer => {
	const {
		velocity,
		turbulence,
		attractor,
		blend = ParticleBlend.Alpha,
		space = ParticleSpace.World
	} = options;
	const lifetime = sample(options.lifetime);
	positive(lifetime.min);
	const drag = finite(options.drag ?? 0);
	assert(drag >= 0, 'Expected nonnegative drag');
	assert(blend === ParticleBlend.Alpha || blend === ParticleBlend.Additive, 'Invalid particle blend');
	assert(space === ParticleSpace.World || space === ParticleSpace.Local, 'Invalid particle space');
	return Object.freeze({
		rate,
		count,
		lifetime,
		drag,
		blend,
		space,
		shape: normalizeShape(options.shape),
		speed: sample(options.speed),
		velocity: Object.freeze([sample(velocity?.x), sample(velocity?.y), sample(velocity?.z)]),
		acceleration: vector(options.acceleration),
		rotation: sample(options.rotation),
		angularVelocity: sample(options.angularVelocity),
		size: track(options.size ?? 1, Infinity),
		opacity: track(options.opacity ?? 1, 1),
		color: linearColor(options.color ?? 0xffffff),
		turbulence: Object.freeze({
			strength: finite(turbulence?.strength ?? 0),
			frequency: finite(turbulence?.frequency ?? 1),
			speed: finite(turbulence?.speed ?? 1)
		}),
		attractor: Object.freeze({
			position: vector(attractor?.position),
			strength: finite(attractor?.strength ?? 0),
			softening: positive(attractor?.softening ?? 1)
		})
	});
};

/**
 * Composes independently rendered layers into one reusable asset.
 * Each method returns this builder. Calling build captures a snapshot and
 * leaves the builder available for authoring another variant.
 */
export class ParticleEffectBuilder {
	readonly #layers: ParticleLayer[] = [];
	readonly #visuals: Visual[] = [];

	/** Emit a sustained number of particles per simulation second while enabled. */
	public continuous(rate: number, options: ParticleOptions): this {
		return this.#add(positive(rate), 0, options);
	}

	/** Emit a fixed number on a burst event or when an emitter starts. */
	public burst(count: number, options: ParticleOptions): this {
		assert(Number.isSafeInteger(count) && count > 0, 'Expected a positive integer burst count');
		return this.#add(0, count, options);
	}

	/** Finish a descriptor that can be passed directly to assets.preload(). */
	public build(): ParticleEffectDescriptor {
		assert(this.#layers.length > 0, 'Expected at least one particle layer');
		return ParticleEffectType(Object.freeze(this.#layers.slice()), {
			visuals: Object.freeze(this.#visuals.slice())
		});
	}

	#add(rate: number, count: number, options: ParticleOptions): this {
		const { sprite, clip, mesh } = options;
		const visual = sprite ?? clip ?? mesh;
		assert(
			visual && isAssetDescriptor(visual) && Number(!!sprite) + Number(!!clip) + Number(!!mesh) === 1,
			'Expected exactly one particle visual'
		);
		assert(
			sprite
				? sprite.type === SpriteType.type
				: clip
					? clip.type === SpriteClipType.type
					: mesh?.type === MeshType.type || mesh?.type === ModelType.type,
			'Invalid particle visual'
		);
		this.#layers.push(layer(options, rate, count));
		this.#visuals.push(visual);
		return this;
	}
}

/** Start a layered particle asset without allocating world or GPU state. */
export const particleEffect = (): ParticleEffectBuilder => new ParticleEffectBuilder();
