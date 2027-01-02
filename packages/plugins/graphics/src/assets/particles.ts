import { assetType, isAssetDescriptor, type AssetId, type AssetIds } from '@dark-star/assets';
import { assert } from '@dark-star/ecs';

import type { Vector3 } from '../geometry/transform';

import { SpriteClipType } from './clips';
import { ModelType, type ModelDescriptor } from './files';
import { linearColor, type Color, type Color4 } from './material';
import { MeshType, type MeshDescriptor } from './mesh';
import {
	colorRange,
	curve,
	finite,
	gradient,
	overLifetime,
	positive,
	range,
	type ParticleColorRange,
	type ParticleCurve,
	type ParticleGradient,
	type ParticleRange
} from './particle-values';
import { SpriteType, type SpriteDescriptor } from './sprite';

/** Alpha composites in submission order. Additive accumulates emitted light. */
export const ParticleBlend = { Alpha: 0, Additive: 1 } as const;
export type ParticleBlend = (typeof ParticleBlend)[keyof typeof ParticleBlend];

/**
 * Choose how the renderer orders translucent 3D particles for each camera.
 * Submission keeps the original GPU streaming path. BackToFront sorts
 * particle centers by view depth within one alpha layer. World-space emitters
 * of that layer share an order across pages. Local emitters sort separately.
 */
export const ParticleSort = { Submission: 0, BackToFront: 1 } as const;
export type ParticleSort = (typeof ParticleSort)[keyof typeof ParticleSort];

/** World particles detach at birth. Local particles follow their emitter's pose. */
export const ParticleSpace = { World: 0, Local: 1 } as const;
export type ParticleSpace = (typeof ParticleSpace)[keyof typeof ParticleSpace];

/** The sampling distribution used for an emitter's initial positions and directions. */
export const ParticleShape = { Point: 0, Sphere: 1, Box: 2, Disk: 3, Cone: 4 } as const;
export type ParticleShape = (typeof ParticleShape)[keyof typeof ParticleShape];

/** Face the camera in the authored orientation, or point local +Y along projected velocity. */
export const ParticleAlignment = { Camera: 0, Velocity: 1 } as const;
export type ParticleAlignment = (typeof ParticleAlignment)[keyof typeof ParticleAlignment];

/** Local dimensions in scene units. The cone's half-angle is in radians. */
export interface ParticleVolume {
	readonly kind: ParticleShape;
	readonly x: number;
	readonly y: number;
	readonly z: number;
}

const volume = (kind: ParticleShape, x = 0, y = 0, z = 0): ParticleVolume =>
	Object.freeze({ kind, x, y, z });

/** Emit uniformly inside a sphere, with radial speed directed away from its center. */
export const particleSphere = (radius: number): ParticleVolume =>
	volume(ParticleShape.Sphere, positive(radius));

/** Sample a centered box with full side lengths. A zero depth gives a 2D rectangle. */
export const particleBox = (width: number, height: number, depth = 0): ParticleVolume => {
	assert(finite(depth) >= 0, 'Expected nonnegative box depth');
	return volume(ParticleShape.Box, positive(width), positive(height), depth);
};

/** Distribute particles uniformly by area on a local XY disk. */
export const particleDisk = (radius: number): ParticleVolume =>
	volume(ParticleShape.Disk, positive(radius));

/** Launch from one point within a cone about local +Y, or a fan in 2D. */
export const particleCone = (halfAngle: number): ParticleVolume => {
	assert(finite(halfAngle) >= 0 && halfAngle <= Math.PI, 'Invalid particle cone angle');
	return volume(ParticleShape.Cone, halfAngle);
};

type Sample = number | ParticleRange;
type LifeValue = number | ParticleCurve;
type Clip = ReturnType<typeof SpriteClipType>;
type Visual = SpriteDescriptor | Clip | MeshDescriptor | ModelDescriptor;
const DEFAULT_RIBBON_SPACING = 0.1;

/**
 * A continuous, camera-facing strip following a moving emitter in world space.
 * The sprite's horizontal axis runs from the newest point to the oldest, and
 * its vertical axis spans the width. Each camera expands the same path into
 * a strip, even when two cameras face the path from opposite sides.
 */
export interface RibbonOptions {
	/** Image or atlas frame sampled along the entire trail. */
	readonly sprite: SpriteDescriptor;
	/** Seconds a point remains visible after the emitter passes it. */
	readonly lifetime: number;
	/** Full width in scene units, or a curve from the head to the tail. Defaults to one. */
	readonly width?: number | ParticleCurve;
	/**
	 * Distance between saved points at unit emission rate. Defaults to 0.1 scene
	 * units. Smaller values preserve tighter bends at the cost of more segments.
	 * The leading edge follows the emitter even between samples.
	 */
	readonly minDistance?: number;
	/** Tint the strip uniformly or change its color with the age of each point. */
	readonly color?: Color | ParticleGradient;
	/** Opacity in [0, 1] over the lifetime of each point. */
	readonly opacity?: number | ParticleCurve;
	/** Defaults to source-over alpha blending. */
	readonly blend?: ParticleBlend;
	/** Fade into opaque geometry over this distance in 3D camera space. */
	readonly softDistance?: number;
	/** Apply the active 3D camera's fog to the strip. */
	readonly fog?: boolean;
	/** Modulate the strip by the active directional shadow map in 3D. */
	readonly receiveShadows?: boolean;
}

/** Continuous forces that require the previous position or velocity of a particle. */
export interface ParticleForces {
	/** Linear damping coefficient per second. Zero preserves speed. */
	readonly drag?: number;
	/** Spatially varying acceleration. Frequency and speed are radians per unit and per second. */
	readonly turbulence?: {
		readonly strength: number;
		readonly frequency: number;
		readonly speed: number;
	};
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
		| {
				readonly mesh: MeshDescriptor | ModelDescriptor;
				readonly sprite?: never;
				readonly clip?: never;
		  }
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
	/** Sprite width in scene units or mesh scale. A range samples once at birth, while a curve follows normalized age. */
	readonly size?: LifeValue | ParticleRange;
	/** Independent nonnegative multiplier sampled once for the entire size curve. */
	readonly sizeScale?: Sample;
	/** Orient the long axis along motion. Defaults to the authored camera-facing angle. */
	readonly alignment?: ParticleAlignment;
	/** Seconds of projected motion to add to a sprite's length. Zero disables stretching. */
	readonly stretch?: number;
	/** Multiplier in [0, 1] applied to sprite, layer and emitter alpha. */
	readonly opacity?: LifeValue;
	/**
	 * Use a constant color, a {@link colorRange} sampled once at birth or a
	 * {@link gradient} evaluated over normalized lifetime. All multiply the
	 * emitter tint and the color of the selected visual.
	 */
	readonly color?: Color | ParticleColorRange | ParticleGradient;
	/** Seconds from the start of each cycle until this layer can emit. Defaults to zero. */
	readonly delay?: number;
	/** Length of a time or distance emission window, in seconds. Defaults to the remaining cycle. */
	readonly duration?: number;
	/**
	 * Fade intersections with opaque surfaces across this many scene units
	 * of camera depth. Zero (the default) keeps the ordinary depth test.
	 * This setting applies to 3D particles only.
	 */
	readonly softDistance?: number;
	/** Apply the active camera's atmospheric and local fog to the 3D layer. Defaults to false. */
	readonly fog?: boolean;
	/** Attenuate 3D particle color by the camera's directional shadow map when available. */
	readonly receiveShadows?: boolean;
	/**
	 * Optional camera-depth ordering for 3D alpha particles. WebGPU sorts
	 * indices into shared particle storage. WebGL2 orders records on the CPU
	 * and uploads the visible sequence for each camera. Both backends advance
	 * motion once per tick. Additive layers require submission order and 2D
	 * layers retain painter order.
	 */
	readonly sort?: ParticleSort;
	/** Defaults to source-over alpha blending. */
	readonly blend?: ParticleBlend;
	/** Defaults to world space. A burst event has a fixed origin in either space. */
	readonly space?: ParticleSpace;
}

/** Normalized, immutable parameters used by the renderer for a single emission layer. */
export interface ParticleLayer extends Required<ParticleForces> {
	/** A positive spacing identifies a connected world-space ribbon. */
	readonly minDistance: number;
	readonly rate: number;
	readonly count: number;
	readonly perDistance: boolean;
	readonly softDistance: number;
	readonly fog: boolean;
	readonly receiveShadows: boolean;
	readonly sort: ParticleSort;
	readonly delay: number;
	readonly duration: number;
	readonly alignment: ParticleAlignment;
	readonly stretch: number;
	readonly sizeRange: ParticleRange;
	readonly sizeScale: ParticleRange;
	readonly colorRange?: ParticleColorRange;
	readonly gradient?: ParticleGradient;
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

/** A positive period repeats scheduled emissions. Ribbons follow movement across cycle boundaries. */
export interface ParticleTimeline {
	readonly period: number;
	readonly layers: readonly ParticleLayer[];
}

/** Asset type for a combination of timed particles, distance emissions, bursts and connected trails. */
export const ParticleEffectType = assetType<ParticleTimeline, ParticleInputs>(
	'@dark-star/graphics/particle-effect'
);
export type ParticleEffectDescriptor = ReturnType<typeof ParticleEffectType>;

/** Resolved visual handles and emission instructions belonging to one asset manager. */
export interface ParticleEffectAsset extends ParticleTimeline {
	readonly visuals: readonly AssetId[];
}

/** Resolve the handles without loading images or creating device resources. */
export const loadParticleEffect = (
	{ layers, period }: ParticleTimeline,
	{ visuals }: AssetIds<ParticleInputs>
): ParticleEffectAsset => {
	assert(layers.length === visuals.length, 'Particle visual count mismatch');
	return Object.freeze({ layers, period, visuals: Object.freeze([...visuals]) });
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

const layer = (
	options: ParticleOptions,
	rate: number,
	count: number,
	perDistance: boolean,
	minDistance: number
): ParticleLayer => {
	const {
		velocity,
		turbulence,
		attractor,
		blend = ParticleBlend.Alpha,
		space = ParticleSpace.World
	} = options;
	const lifetime = sample(options.lifetime);
	positive(lifetime.min);
	const softDistance = finite(options.softDistance ?? 0);
	assert(softDistance >= 0, 'Expected a nonnegative particle fade distance');
	const sort = options.sort ?? ParticleSort.Submission;
	assert(
		sort === ParticleSort.Submission || sort === ParticleSort.BackToFront,
		'Invalid particle sorting'
	);
	assert(
		sort === ParticleSort.Submission || blend === ParticleBlend.Alpha,
		'Sorting requires alpha blending'
	);
	const delay = finite(options.delay ?? 0);
	assert(delay >= 0, 'Expected nonnegative emission delay');
	assert(!count || options.duration === undefined, 'Bursts have an instant, not a duration');
	const duration = options.duration === undefined ? Infinity : positive(options.duration);
	const alignment = options.alignment ?? ParticleAlignment.Camera;
	assert(
		alignment === ParticleAlignment.Camera || alignment === ParticleAlignment.Velocity,
		'Invalid particle alignment'
	);
	const stretch = finite(options.stretch ?? 0);
	assert(stretch >= 0, 'Expected nonnegative stretch');
	assert(
		!options.mesh || (!stretch && alignment === ParticleAlignment.Camera),
		'Velocity alignment and stretching require a sprite or clip'
	);

	const size = options.size ?? 1;
	const randomSize = typeof size === 'object' && 'min' in size;
	const sizeRange = sample(randomSize ? size : 1);
	const sizeScale = sample(options.sizeScale ?? 1);
	assert(sizeRange.min >= 0 && sizeScale.min >= 0, 'Expected nonnegative particle sizes');
	const color = options.color ?? 0xffffff;
	const span = typeof color === 'object' && 'from' in color;
	const ramp = typeof color === 'object' && 'stops' in color;
	const drag = finite(options.drag ?? 0);
	assert(drag >= 0, 'Expected nonnegative drag');
	assert(
		blend === ParticleBlend.Alpha || blend === ParticleBlend.Additive,
		'Invalid particle blend'
	);
	assert(
		space === ParticleSpace.World || space === ParticleSpace.Local,
		'Invalid particle space'
	);
	return Object.freeze({
		rate,
		count,
		perDistance,
		minDistance,
		softDistance,
		sort,
		fog: options.fog ?? false,
		receiveShadows: options.receiveShadows ?? false,
		delay,
		duration,
		alignment,
		stretch,
		sizeRange,
		sizeScale,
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
		size: track(randomSize ? 1 : size, Infinity),
		opacity: track(options.opacity ?? 1, 1),
		color: linearColor(span || ramp ? 0xffffff : color),
		colorRange: span ? colorRange(color.from, color.to) : undefined,
		gradient: ramp ? gradient(...color.stops) : undefined,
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
	#period = 0;

	/** Emit a sustained number of particles per simulation second while enabled. */
	public continuous(rate: number, options: ParticleOptions): this {
		return this.#add(positive(rate), 0, options);
	}

	/**
	 * Emit along the path between successive positions. Fractional distances
	 * carry over between ticks. A stationary source produces no births.
	 */
	public perDistance(rate: number, options: ParticleOptions): this {
		return this.#add(positive(rate), 0, options, true);
	}

	/**
	 * Follow each moving ParticleEmitter with an independent connected trail.
	 *
	 * @remarks
	 * Attach the effect to a 2D or 3D entity. Stopping emission or destroying
	 * that entity leaves the existing trail to fade in place. Increment the
	 * emitter's motionRevision when teleporting to begin a separate strip.
	 * One-shot burst events have no moving source and skip ribbon layers.
	 */
	public ribbon(options: RibbonOptions): this {
		const {
			sprite,
			lifetime,
			width = 1,
			color,
			opacity,
			blend,
			softDistance,
			fog,
			receiveShadows
		} = options;
		const spacing = positive(options.minDistance ?? DEFAULT_RIBBON_SPACING);
		assert(
			typeof width === 'number' || Array.isArray(width),
			'Expected a ribbon width or curve'
		);
		assert(
			!color || typeof color !== 'object' || !('from' in color),
			'Expected a ribbon color or gradient'
		);
		return this.#add(
			0,
			0,
			{
				sprite,
				lifetime: positive(lifetime),
				size: width,
				color,
				opacity,
				blend,
				softDistance,
				fog,
				receiveShadows
			},
			false,
			spacing
		);
	}

	/**
	 * Restart the shared timeline every `period` seconds while the emitter runs.
	 * The cycle boundary ends each layer's emission window. Particles already
	 * alive keep their own lifetimes. Event bursts always play just one cycle.
	 */
	public loop(period: number): this {
		this.#period = positive(period);
		return this;
	}

	/**
	 * Schedule a fixed number of particles at the layer's delay. Persistent
	 * emitters repeat this burst each cycle. Events play it only once.
	 */
	public burst(count: number, options: ParticleOptions): this {
		assert(Number.isSafeInteger(count) && count > 0, 'Expected a positive integer burst count');
		return this.#add(0, count, options);
	}

	/** Finish a descriptor that can be passed directly to assets.preload(). */
	public build(): ParticleEffectDescriptor {
		assert(this.#layers.length > 0, 'Expected at least one particle layer');
		const period = this.#period;
		if (period) {
			for (const entry of this.#layers) {
				assert(entry.delay < period, 'Layer delay must fall within the loop period');
			}
		}

		return ParticleEffectType(
			Object.freeze({ layers: Object.freeze(this.#layers.slice()), period }),
			{
				visuals: Object.freeze(this.#visuals.slice())
			}
		);
	}

	#add(
		rate: number,
		count: number,
		options: ParticleOptions,
		perDistance = false,
		minDistance = 0
	): this {
		const { sprite, clip, mesh } = options;
		const visual = sprite ?? clip ?? mesh;
		assert(
			visual &&
				isAssetDescriptor(visual) &&
				Number(!!sprite) + Number(!!clip) + Number(!!mesh) === 1,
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
		this.#layers.push(layer(options, rate, count, perDistance, minDistance));
		this.#visuals.push(visual);
		return this;
	}
}

/** Start a layered particle asset without allocating world or GPU state. */
export const particleEffect = (): ParticleEffectBuilder => new ParticleEffectBuilder();
