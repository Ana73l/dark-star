import { assetType, isAssetDescriptor, type AssetId, type AssetIds } from '@dark-star/assets';
import { assert } from '@dark-star/ecs';

import type { Vector3 } from '../geometry/transform';

import { SpriteClipType } from './clips';
import { ModelType, type ModelDescriptor } from './files';
import { linearColor, type Color4 } from './material';
import { MeshType, type MeshDescriptor } from './mesh';
import {
	ParticleAlignment,
	ParticleBlend,
	ParticleSort,
	ParticleSpace,
	normalizeShape,
	type ParticleForces,
	type ParticleOptions,
	type ParticleVolume,
	type RibbonOptions
} from './particle-options';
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

type Visual = ParticleInputs['visuals'][number];

const DEFAULT_RIBBON_SPACING = 0.1;
const WHITE = 0xff_ffff;

/**
 * Immutable layer settings produced by {@link ParticleEffectBuilder.build}.
 *
 * @remarks
 * Continuous and distance layers use `rate`, bursts use `count` and ribbons use `minDistance`.
 * Normalization expands constant values into ranges or curves so the renderer can prepare one
 * program per layer.
 */
export interface ParticleLayer extends Required<ParticleForces> {
	/** A positive spacing identifies a connected world-space ribbon. */
	readonly minDistance: number;

	/** Births per second or per scene unit before rate and quality scaling. */
	readonly rate: number;

	/** Particles per burst before quality scaling. Zero for sustained layers and ribbons. */
	readonly count: number;

	/** Measure the rate against travel distance instead of elapsed time. */
	readonly perDistance: boolean;

	/** Camera-space distance over which an opaque surface fades a 3D particle. */
	readonly softDistance: number;

	/** Apply atmospheric and local fog in 3D views. */
	readonly fog: boolean;

	/** Sample the active directional shadow map when available. */
	readonly receiveShadows: boolean;

	/** Draw order within a 3D alpha layer for each camera. */
	readonly sort: ParticleSort;

	/** Seconds from the start of a cycle to the first emission window. */
	readonly delay: number;

	/** Window length in seconds. Infinity leaves it open until the cycle ends. */
	readonly duration: number;

	/** How the renderer orients a billboard in each camera. */
	readonly alignment: ParticleAlignment;

	/** Seconds of projected travel added to a billboard's length. */
	readonly stretch: number;

	/** Base size sampled once at birth when the layer specifies a range. */
	readonly sizeRange: ParticleRange;

	/** Independent multiplier sampled at birth and applied to the size curve. */
	readonly sizeScale: ParticleRange;

	/** Color interval sampled at birth, before multiplication by the emitter tint. */
	readonly colorRange?: ParticleColorRange;

	/** Linear RGBA stops interpolated over normalized age. */
	readonly gradient?: ParticleGradient;

	/** Minimum and maximum lifetime in seconds. */
	readonly lifetime: ParticleRange;

	/** Initial speed along the direction sampled from the shape. */
	readonly speed: ParticleRange;

	/** Local distribution of starting positions and launch directions. */
	readonly shape: ParticleVolume;

	/** Independent local velocity ranges in X, Y, Z order. */
	readonly velocity: readonly ParticleRange[];

	/** Constant acceleration in simulation space, in scene units per second squared. */
	readonly acceleration: Vector3;

	/** Initial rotation in radians. */
	readonly rotation: ParticleRange;

	/** Rotation rate in radians per second. */
	readonly angularVelocity: ParticleRange;

	/** Width or mesh scale over normalized age, before size multipliers. */
	readonly size: ParticleCurve;

	/** Alpha multiplier over normalized age. */
	readonly opacity: ParticleCurve;

	/** Linear RGBA multiplier shared by the layer. */
	readonly color: Color4;

	/** How overlapping fragments contribute to the output color. */
	readonly blend: ParticleBlend;

	/** Coordinate space used for motion after launch. */
	readonly space: ParticleSpace;
}

/** Asset dependencies in declaration order. Repeated visuals share an asset ID. */
export type ParticleInputs = {
	readonly visuals: readonly (
		| SpriteDescriptor
		| ReturnType<typeof SpriteClipType>
		| MeshDescriptor
		| ModelDescriptor
	)[];
};

/**
 * Scheduled emissions share one clock for each activation of an emitter.
 *
 * @remarks
 * Positive periods restart the emission windows while previously emitted particles continue to
 * age. Ribbon sampling follows movement across cycle boundaries.
 */
export interface ParticleTimeline {
	/** Seconds per cycle. Zero runs the timeline once. */
	readonly period: number;

	/** Layers in declaration order, sharing the same activation time. */
	readonly layers: readonly ParticleLayer[];
}

/** Asset type for a combination of timed particles, distance emissions, bursts and connected trails. */
export const ParticleEffectType = assetType<ParticleTimeline, ParticleInputs>(
	'@dark-star/graphics/particle-effect'
);

/** Reusable effect definition that an asset manager resolves to a world-local ID. */
export type ParticleEffectDescriptor = ReturnType<typeof ParticleEffectType>;

/**
 * A loaded timeline paired with the visual ID for each layer.
 *
 * @remarks
 * The visual and layer arrays use the same indices. Repeated visuals can share an ID, and the
 * IDs belong to the asset manager that resolved them.
 */
export interface ParticleEffectAsset extends ParticleTimeline {
	/** World-local sprite, clip or model IDs in layer order. */
	readonly visuals: readonly AssetId[];
}

/**
 * Pair a normalized timeline with its resolved visual dependencies.
 *
 * @remarks
 * The asset manager calls this after loading all visuals. It copies the ID list so that
 * subsequent edits to the dependency array cannot change the loaded effect.
 */
export const loadParticleEffect = (
	{ layers, period }: ParticleTimeline,
	{ visuals }: AssetIds<ParticleInputs>
): ParticleEffectAsset => {
	assert(layers.length === visuals.length, 'Particle visual count mismatch');

	return Object.freeze({ layers, period, visuals: Object.freeze([...visuals]) });
};

const sample = (value: number | ParticleRange = 0): ParticleRange =>
	typeof value === 'number' ? range(value, value) : range(value.min, value.max);

const vector = ([x, y, z]: Vector3 = [0, 0, 0]): Vector3 =>
	Object.freeze([finite(x), finite(y), finite(z)] as const);

const track = (value: number | ParticleCurve, limit: number): ParticleCurve => {
	const keys = typeof value === 'number' ? overLifetime(value, value) : curve(...value);

	for (const key of keys) {
		assert(key.value >= 0 && key.value <= limit, 'Particle curve value out of bounds');
	}

	return keys;
};

/** Convert authored options to immutable ranges, curves and force settings once per layer. */
const normalizeLayer = (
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

	const color = options.color ?? WHITE;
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
		color: linearColor(span || ramp ? WHITE : color),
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
 * Compose independently rendered layers that share an emitter and timeline.
 *
 * @remarks
 * Layer and timing methods return the same builder. Calling {@link ParticleEffectBuilder.build}
 * captures an immutable snapshot, so additional layers can be added to create a variant
 * without changing a previously built effect.
 */
export class ParticleEffectBuilder {
	readonly #layers: ParticleLayer[] = [];
	readonly #visuals: Visual[] = [];

	#period = 0;

	/**
	 * Emit particles at a sustained rate while the layer's emission window is open.
	 *
	 * @remarks
	 * Fractional births carry over between ticks. An emitter can therefore produce one
	 * particle every two seconds at a rate of 0.5.
	 *
	 * @param rate - Positive number of particles per simulation second before scaling.
	 */
	public continuous(rate: number, options: ParticleOptions): this {
		return this.#add(positive(rate), 0, options);
	}

	/**
	 * Emit particles along the line between successive source positions.
	 *
	 * @remarks
	 * The renderer carries fractional distances across ticks and interpolates each birth
	 * position and age. Stationary emitters produce no particles. Increment the emitter's
	 * motionRevision when teleporting to skip the jump.
	 *
	 * @param rate - Positive number of particles per scene unit before scaling.
	 */
	public perDistance(rate: number, options: ParticleOptions): this {
		return this.#add(positive(rate), 0, options, true);
	}

	/**
	 * Follow each moving `ParticleEmitter` with an independent connected trail.
	 *
	 * @remarks
	 * Attach the effect to a 2D or 3D entity. Stopping emission or destroying
	 * that entity leaves the existing trail to fade in place. Increment the
	 * emitter's `motionRevision` when teleporting to begin a separate strip.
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
	 * Repeat the scheduled layers on a shared simulation clock.
	 *
	 * @remarks
	 * Each cycle closes open emission windows and starts the delays again. Existing particles
	 * keep their lifetimes. One-shot events play the burst layers once, regardless of the
	 * period.
	 *
	 * @param period - Cycle length in seconds, greater than every layer delay.
	 */
	public loop(period: number): this {
		this.#period = positive(period);

		return this;
	}

	/**
	 * Emit a group of particles together after the layer's delay.
	 *
	 * @remarks
	 * An active emitter triggers the layer once per cycle. A burst event triggers it once at
	 * the supplied position, even for an effect that normally loops. The emitter's `rateScale`
	 * does not change the burst size.
	 *
	 * @param count - Positive integer number of births before world quality scaling.
	 */
	public burst(count: number, options: ParticleOptions): this {
		assert(Number.isSafeInteger(count) && count > 0, 'Expected a positive integer burst count');

		return this.#add(0, count, options);
	}

	/**
	 * Capture the current layers and their visual dependencies for use with the asset manager.
	 *
	 * @remarks
	 * Preload the descriptor once per world, then assign its ID to emitters or use it in burst
	 * events. The descriptor can be shared across worlds.
	 *
	 * @throws If the effect has no layers or a delay falls outside the loop period.
	 */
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

	/**
	 * Validates the single visual dependency and appends it at the same index as its layer.
	 *
	 * @remarks
	 * Normalize the options before appending either entry so a rejected declaration leaves the
	 * builder ready for another layer.
	 */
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

		this.#layers.push(normalizeLayer(options, rate, count, perDistance, minDistance));
		this.#visuals.push(visual);

		return this;
	}
}

/**
 * Start a reusable particle effect without loading textures or allocating GPU resources.
 *
 * @remarks
 * Chain layers on the returned builder and call {@link ParticleEffectBuilder.build} to obtain
 * the descriptor. Each emitter tracks its own activation time and random sequence.
 */
export const particleEffect = (): ParticleEffectBuilder => new ParticleEffectBuilder();
