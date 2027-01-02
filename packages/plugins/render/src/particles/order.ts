import { ViewUniformOffset, type ViewFrame } from '../graphics/frame';

import { ALL_LAYERS } from './emission';
import { PARTICLE_FLOATS, type ParticlePage } from './page';
import type { ParticleRuntime } from './runtime';

// Tiny layers can compare a handful of keys more cheaply than clearing thousands of bins.
const INSERTION_LIMIT = 48;
// Three stable passes cover all 32 depth bits.
const DIGITS = 3;
const RADIX_BITS = 11;
const RADIX = 1 << RADIX_BITS;
const DIGIT_MASK = RADIX - 1;
const SIGN_BIT = 0x8000_0000;
const KEY_BITS = Uint32Array.BYTES_PER_ELEMENT * 8;

/**
 * @internal
 *
 * Integrate ordered WebGL2 layers once before drawing any cameras. Reading
 * back transform feedback would force a GPU synchronization every frame.
 * Keep the same semi-implicit update as the two device kernels.
 */
export const advanceOrdered = (page: ParticlePage, runtime: ParticleRuntime): void => {
	const { acceleration, drag, turbulence, attractor } = page.program.layer;
	const { strength, frequency } = turbulence;
	const field = attractor.position;
	const softening = attractor.softening ** 2;
	const phase = runtime.now * turbulence.speed;
	const time = runtime.now - page.epoch;
	const data = page.staging;
	const delta = runtime.delta;

	for (
		let k = page.first * PARTICLE_FLOATS, end = page.end * PARTICLE_FLOATS;
		k < end;
		k += PARTICLE_FLOATS
	) {
		const age = time - data[k + 3];

		if (age <= 0 || age >= data[k + 7]) {
			continue;
		}

		const dt = Math.min(delta, age);
		const x = data[k];
		const y = data[k + 1];
		const z = data[k + 2];
		let ax = acceleration[0];
		let ay = acceleration[1];
		let az = acceleration[2];

		if (attractor.strength) {
			const dx = field[0] - x;
			const dy = field[1] - y;
			const dz = field[2] - z;
			const factor = attractor.strength / (dx * dx + dy * dy + dz * dz + softening);
			ax += dx * factor;
			ay += dy * factor;
			az += dz * factor;
		}

		if (strength) {
			ax += strength * Math.sin(y * frequency + phase);
			ay += strength * Math.sin(z * frequency + phase);
			az += strength * Math.sin(x * frequency + phase);
		}

		const decay = 1 / (1 + drag * dt);
		const vx = (data[k + 4] + ax * dt) * decay;
		const vy = (data[k + 5] + ay * dt) * decay;
		const vz = (data[k + 6] + az * dt) * decay;
		data[k + 4] = vx;
		data[k + 5] = vy;
		data[k + 6] = vz;
		data[k] = x + vx * dt;
		data[k + 1] = y + vy * dt;
		data[k + 2] = z + vz * dt;
	}
};

/**
 * @internal
 *
 * Stable per-camera sort across all visible pages sharing a layer and
 * coordinate space. Only the indices move between radix passes. Gather the
 * records once into a reusable upload window, preserving the birth order
 * and lifetime bookkeeping of the original pages.
 */
export class ParticleOrder {
	#counts?: Uint32Array;
	#keys = new Uint32Array(0);
	#depths = new Float32Array(0);
	#source = new Uint32Array(0);
	#offset = new Uint32Array(0);
	#indices = new Uint32Array(0);
	#scratch = new Uint32Array(0);
	#words = new Uint32Array(0);
	#records = new Float32Array(0);

	/**
	 * Orders live particles from far to near for a single camera.
	 *
	 * @remarks
	 * Projection uses the current position for integrated motion and reconstructs it from age
	 * for constant acceleration. Small groups use insertion sort, while larger groups skip
	 * radix digits that are identical across all keys.
	 *
	 * @returns The number of records available to gather for this view.
	 */
	public sort(
		pages: readonly ParticlePage[],
		start: number,
		end: number,
		view: ViewFrame,
		now: number
	): number {
		const { local, program } = pages[start];
		const { stateful, layer } = program;
		const matrix = local?.matrix;
		const ray = ViewUniformOffset.Ray;
		const x = view.view[ray];
		const y = view.view[ray + 1];
		const z = view.view[ray + 2];

		// Eye position and local translation are constant within a batch.
		const dx = matrix ? x * matrix[0] + y * matrix[1] + z * matrix[2] : x;
		const dy = matrix ? x * matrix[4] + y * matrix[5] + z * matrix[6] : y;
		const dz = matrix ? x * matrix[8] + y * matrix[9] + z * matrix[10] : z;
		const a = layer.acceleration;
		const half = 0.5 * (dx * a[0] + dy * a[1] + dz * a[2]);
		let capacity = 0;

		for (let i = start; i < end; i++) {
			capacity += pages[i].end - pages[i].first;
		}

		this.#reserve(capacity);

		const keys = this.#keys;
		const depths = this.#depths;
		const source = this.#source;
		const offset = this.#offset;
		const indices = this.#indices;
		const layers = view.layers ?? ALL_LAYERS;
		let count = 0;
		let varying = 0;
		const bins =
			capacity > INSERTION_LIMIT
				? (this.#counts ??= new Uint32Array(RADIX * DIGITS))
				: undefined;
		bins?.fill(0);

		for (let i = start; i < end; i++) {
			const page = pages[i];

			if (
				!(layers & (local?.mask ?? page.mask)) ||
				(view.planes && !page.visible(view.planes))
			) {
				continue;
			}

			const data = page.staging;
			const time = now - page.epoch;
			const limit = page.end * PARTICLE_FLOATS;

			for (let k = page.first * PARTICLE_FLOATS; k < limit; k += PARTICLE_FLOATS) {
				const age = Math.max(0, time - data[k + 3]);

				if (age >= data[k + 7]) {
					continue;
				}

				let depth = dx * data[k] + dy * data[k + 1] + dz * data[k + 2];

				if (!stateful) {
					const velocity = dx * data[k + 4] + dy * data[k + 5] + dz * data[k + 6];
					depth += age * (velocity + age * half);
				}

				// IEEE-754 magnitudes increase in reverse order for negative depths.
				depths[count] = depth === 0 ? 0 : depth;

				const bits = keys[count];
				keys[count] = bits ^ ((bits >> (KEY_BITS - 1)) | SIGN_BIT);

				const key = keys[count];
				varying |= key ^ keys[0];

				if (bins) {
					bins[key & DIGIT_MASK]++;
					bins[RADIX + ((key >>> RADIX_BITS) & DIGIT_MASK)]++;
					bins[2 * RADIX + (key >>> (2 * RADIX_BITS))]++;
				}

				source[count] = i;
				offset[count] = k;
				indices[count] = count;
				count++;
			}
		}

		if (!varying) {
			return count;
		}

		if (!bins) {
			for (let i = 1; i < count; i++) {
				let j = i;

				while (j > 0 && keys[indices[j - 1]] < keys[i]) {
					indices[j] = indices[j - 1];
					j--;
				}

				indices[j] = i;
			}

			return count;
		}

		for (let shift = 0; shift < KEY_BITS; shift += RADIX_BITS) {
			if ((varying >>> shift) & DIGIT_MASK) {
				this.#pass(bins, count, shift);
			}
		}

		return count;
	}

	/**
	 * Copies a slice of the sorted records into reusable upload storage.
	 *
	 * @remarks
	 * Birth times are rebased to the current frame so one draw can span multiple page epochs.
	 * Copying the other fields as unsigned words preserves all four tint bytes, even when
	 * their bits represent a floating-point NaN.
	 *
	 * @returns A buffer whose first `count` records remain valid until the next gather.
	 */
	public gather(
		pages: readonly ParticlePage[],
		start: number,
		count: number,
		now: number
	): Float32Array<ArrayBuffer> {
		const length = count * PARTICLE_FLOATS;

		if (length > this.#words.length) {
			this.#words = new Uint32Array(Math.max(length, this.#words.length * 2));
			this.#records = new Float32Array(this.#words.buffer);
		}

		const indices = this.#indices;
		const source = this.#source;
		const offset = this.#offset;
		const words = this.#words;
		const records = this.#records;

		for (let k = 0; k < length; k += PARTICLE_FLOATS) {
			const index = indices[start++];
			const page = pages[source[index]];
			const src = page.words;
			const row = offset[index];
			words[k] = src[row];
			words[k + 1] = src[row + 1];
			words[k + 2] = src[row + 2];
			records[k + 3] = page.staging[row + 3] + (page.epoch - now);
			words[k + 4] = src[row + 4];
			words[k + 5] = src[row + 5];
			words[k + 6] = src[row + 6];
			words[k + 7] = src[row + 7];
			words[k + 8] = src[row + 8];
			words[k + 9] = src[row + 9];
			words[k + 10] = src[row + 10];
			words[k + 11] = src[row + 11];
		}

		return records;
	}

	/**
	 * Grows the sort buffers together so each index addresses the same particle in every
	 * array.
	 */
	#reserve(required: number): void {
		if (required > this.#keys.length) {
			const capacity = Math.max(required, this.#keys.length * 2);
			this.#keys = new Uint32Array(capacity);
			this.#depths = new Float32Array(this.#keys.buffer);
			this.#source = new Uint32Array(capacity);
			this.#offset = new Uint32Array(capacity);
			this.#indices = new Uint32Array(capacity);
			this.#scratch = new Uint32Array(capacity);
		}
	}

	/**
	 * Stably distributes the indices by one depth digit and exchanges the input and output
	 * buffers.
	 */
	#pass(bins: Uint32Array, count: number, shift: number): void {
		const keys = this.#keys;
		const indices = this.#indices;
		const scratch = this.#scratch;
		const first = (shift / RADIX_BITS) * RADIX;
		let next = 0;

		for (let i = first + DIGIT_MASK; i >= first; i--) {
			const size = bins[i];
			bins[i] = next;
			next += size;
		}

		for (let i = 0; i < count; i++) {
			const index = indices[i];
			scratch[bins[first + ((keys[index] >>> shift) & DIGIT_MASK)]++] = index;
		}

		this.#indices = scratch;
		this.#scratch = indices;
	}
}
