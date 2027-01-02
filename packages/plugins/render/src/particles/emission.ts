import type { EntityId } from '@dark-star/ecs';

import { identity } from '../matrix';

import type { ParticleEffect } from './visual';

/**
 * @internal
 *
 * Camera mask for emitters without a render layer override.
 */
export const ALL_LAYERS = 0xffff_ffff;

/**
 * @internal
 *
 * Opaque white leaves all four color channels unchanged.
 */
export const WHITE_TINT = 0xffff_ffff;

/**
 * @internal
 *
 * Highest value of a single normalized color channel in the packed tint.
 */
export const CHANNEL_MAX = 0xff;

/**
 * @internal
 *
 * Number of distinct unsigned 32-bit values used to map seeds to the unit interval.
 */
export const UINT_RANGE = 0x1_0000_0000;

const MIX_A = 0x7feb352d;
const MIX_B = 0x846ca68b;
const LAYER_STRIDE = 0x9e3779b9;
const ROUNDING = 1e-10;

/**
 * @internal
 *
 * Hash independent counters using only operations available on a 32-bit device.
 */
export const mix = (value: number): number => {
	value = Math.imul(value ^ (value >>> 16), MIX_A);
	value = Math.imul(value ^ (value >>> 15), MIX_B);

	return (value ^ (value >>> 16)) >>> 0;
};

/**
 * @internal
 *
 * A seed is acquired once per automatic activation, never once per sample.
 */
export const autoSeed = (): number => Math.floor(Math.random() * UINT_RANGE);

/**
 * @internal
 *
 * Layers use independent sequences even when their emission windows coincide.
 */
export const layerSeed = (seed: number, index: number): number =>
	mix(seed + Math.imul(index, LAYER_STRIDE));

const channel = (value: number): number =>
	Math.round(Math.min(1, Math.max(0, value)) * CHANNEL_MAX);

/**
 * @internal
 *
 * Supplies the transform, tint and timing shared by a batch of births.
 *
 * @remarks
 * A launch can span multiple storage pages. The ordinal and time offsets refer to the full
 * launch so page boundaries never change a particle's age or random samples.
 */
export class Origin {
	public readonly matrix = identity();

	public angle = 0;
	public scale = 1;
	public mask = ALL_LAYERS;
	public tint = WHITE_TINT;

	public hidden = false;
	public seed = 0;
	public ordinal = 0;

	public motionX = 0;
	public motionY = 0;
	public motionZ = 0;

	public age = 0;
	public spacing = 0;
	public burstSize = 0;
	public window = 0;
	public gap = 0;
	public offset = 0;

	/**
	 * Clamp linear RGBA channels to the four normalized bytes carried by each instance.
	 */
	public setTint(r: number, g: number, b: number, a: number): void {
		this.tint = channel(r) | (channel(g) << 8) | (channel(b) << 16) | (channel(a) << 24);
	}

	/**
	 * Return the age in seconds of a birth at a launch-relative index.
	 *
	 * @remarks
	 * Births in the same burst share a timestamp. For continuous layers, subtract any inactive
	 * gaps crossed between the first birth and the requested index.
	 */
	public ageAt(index: number): number {
		if (this.burstSize) {
			return Math.max(0, this.age - Math.floor(index / this.burstSize) * this.spacing);
		}

		const elapsed = index * this.spacing;
		const gaps = this.gap ? Math.ceil((this.offset + elapsed) / this.window - ROUNDING) - 1 : 0;

		return Math.max(0, this.age - elapsed - Math.max(0, gaps) * this.gap);
	}
}

/** Time spent emitting since activation, excluding delay and inactive parts of each cycle. */
const activeTime = (time: number, delay: number, duration: number, period: number): number => {
	const cycles = period ? Math.floor(time / period) : 0;

	return (
		cycles * (period ? duration : 0) +
		Math.max(0, Math.min(duration, time - cycles * period - delay))
	);
};

/**
 * @internal
 *
 * Tracks a source by its full entity ID. Fractional births carry across ticks
 * and active windows. Skipping a long interval uses arithmetic on the timeline
 * instead of replaying every cycle, including cycles outside the budget.
 */
export class Emitter extends Origin {
	public seen = 0;

	/** True when the previous and current poses belong to the same uninterrupted path. */
	public connected = false;

	readonly #carry: Float64Array;
	readonly #ordinals: Uint32Array;

	#active = false;
	#revision = 0;
	#configuredSeed = 0;
	#seed = 0;
	#elapsed = 0;
	#start = 0;
	#distanceRate = 0;
	#previousX = 0;
	#previousY = 0;
	#previousZ = 0;
	#starting = false;

	public constructor(
		public readonly id: EntityId,
		public readonly effect: ParticleEffect,
		public readonly flat: boolean
	) {
		super();
		this.#carry = new Float64Array(effect.programs.length);
		this.#ordinals = new Uint32Array(effect.programs.length);
	}

	/**
	 * Capture the current transform and advance the source clock when emission is active.
	 *
	 * @remarks
	 * A changed seed starts a fresh sequence. A teleport invalidates the motion segment
	 * without resetting the schedule. Hidden or paused movement never contributes to a resumed
	 * distance trail.
	 *
	 * @returns Whether the runtime should schedule this source's layers for this tick.
	 */
	public advance(
		active: boolean,
		seed: number,
		revision: number,
		delta: number,
		paused: boolean
	): boolean {
		const matrix = this.matrix;
		const x = matrix[12];
		const y = matrix[13];
		const z = matrix[14];
		this.#starting = !this.#active || this.#configuredSeed !== seed;

		const moving = !this.#starting && !this.hidden && revision === this.#revision && delta > 0;
		this.connected = moving;
		this.motionX = moving ? (x - this.#previousX) / delta : 0;
		this.motionY = moving ? (y - this.#previousY) / delta : 0;
		this.motionZ = moving ? (z - this.#previousZ) / delta : 0;
		this.#previousX = x;
		this.#previousY = y;
		this.#previousZ = z;
		this.#revision = revision;
		this.hidden = false;

		if (paused) {
			return false;
		}

		this.#active = active;

		if (!active) {
			return false;
		}

		if (this.#starting) {
			this.#elapsed = 0;
			this.#carry.fill(0);
			this.#ordinals.fill(0);
			this.#configuredSeed = seed;
			this.#seed = seed || autoSeed();
		}

		this.#start = this.#elapsed;
		this.#elapsed += delta;
		this.#distanceRate = this.effect.distance
			? Math.hypot(this.motionX, this.motionY, this.motionZ)
			: 0;

		return true;
	}

	/**
	 * Count births in the current window and prepare their ages for page writes.
	 *
	 * @remarks
	 * Carry partial births across ticks. Advance sample ordinals for the entire interval, even
	 * when some births have already expired or the world later limits the launch. This keeps
	 * future seeded samples independent of page capacity and budget.
	 *
	 * @returns Number of births that may still be alive before the world budget is applied.
	 */
	public schedule(index: number, rateScale: number, quality: number): number {
		const { layer } = this.effect.programs[index];
		const { delay, lifetime } = layer;
		const { period } = this.effect;
		const end = this.#elapsed;
		const start = this.#start;
		const cutoff = end - lifetime.max;
		this.burstSize = this.gap = 0;
		this.ordinal = this.#ordinals[index];

		let count: number;
		let skipped = 0;

		if (layer.count) {
			const first =
				this.#starting || start < delay
					? 0
					: period
						? Math.floor((start - delay) / period + ROUNDING) + 1
						: 1;
			const last =
				end < delay ? -1 : period ? Math.floor((end - delay) / period + ROUNDING) : 0;

			if (last < first) {
				return 0;
			}

			const size = Math.round(layer.count * quality);
			count = (last - first + 1) * size;

			if (cutoff >= delay) {
				const expired = period ? Math.floor((cutoff - delay) / period + ROUNDING) + 1 : 1;
				skipped = Math.max(0, expired - first) * size;
			}

			this.burstSize = size;
			this.spacing = period;
			this.age = end - delay - first * period;
		} else {
			const rate =
				layer.rate * rateScale * quality * (layer.perDistance ? this.#distanceRate : 1);

			if (!(rate > 0) || !Number.isFinite(rate)) {
				return 0;
			}

			const duration = period ? Math.min(layer.duration, period - delay) : layer.duration;
			const from = activeTime(start, delay, duration, period);
			const to = activeTime(end, delay, duration, period);
			const carry = this.#carry[index];
			const total = carry + (to - from) * rate;
			count = Math.floor(total + ROUNDING);
			this.#carry[index] = Math.max(0, total - count);

			if (!count) {
				return 0;
			}

			if (cutoff > start) {
				const expired = activeTime(cutoff, delay, duration, period);
				skipped = Math.floor(carry + (expired - from) * rate + ROUNDING);
			}

			this.spacing = 1 / rate;

			const first = from + (1 - carry) * this.spacing;
			this.age = end - delay - first;

			if (period && duration < period) {
				// A birth exactly at the end of a window still belongs to that window.
				const cycle = Math.max(0, Math.ceil(first / duration - ROUNDING) - 1);
				this.window = duration;
				this.offset = first - cycle * duration;
				this.gap = period - duration;
				this.age -= cycle * this.gap;
			}
		}

		// Very small periods combined with large multipliers can exceed
		// the precision required to distinguish individual birth ordinals.
		if (!Number.isSafeInteger(count)) {
			return 0;
		}

		this.#ordinals[index] += count;

		if (skipped >= count) {
			return 0;
		}

		this.seed = layerSeed(this.#seed, index);
		this.ordinal += skipped;

		if (skipped) {
			this.age = this.ageAt(skipped);

			if (this.gap) {
				const offset = this.offset + skipped * this.spacing;
				this.offset =
					offset - (Math.ceil(offset / this.window - ROUNDING) - 1) * this.window;
			}
		}

		return count - skipped;
	}
}
