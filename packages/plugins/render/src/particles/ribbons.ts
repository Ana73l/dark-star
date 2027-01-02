import type { Emitter } from './emission';
import { CLOCK_TOLERANCE, MAX_PAGE_CAPACITY, PARTICLE_FLOATS, ParticlePage } from './page';
import type { ParticleBatch } from './runtime';

// Two mutable spans need three points. A power-of-two ring avoids shifting them.
const TIP_POINTS = 3;
const RING_CAPACITY = 4;
const MASK = RING_CAPACITY - 1;
const POINT_WORDS = 5;
const TIME = 3;
const TANGENT = 4;
const MIN_PAGE = 256;

/**
 * @internal
 *
 * Three signed direction bytes fit exactly in a single float32 vertex attribute.
 */
export const DIRECTION_CENTER = 127;

/**
 * @internal
 *
 * Base of the packed direction bytes, shared by both shader generators.
 */
export const DIRECTION_RADIX = 256;

// A symmetric encoding keeps the zero axes exact, including on an XY path.
const direction = (x: number, y: number, z: number): number => {
	const length = Math.sqrt(x * x + y * y + z * z);
	const scale = length ? DIRECTION_CENTER / length : 0;

	return (
		Math.round(x * scale) +
		DIRECTION_CENTER +
		(Math.round(y * scale) + DIRECTION_CENTER) * DIRECTION_RADIX +
		(Math.round(z * scale) + DIRECTION_CENTER) * DIRECTION_RADIX * DIRECTION_RADIX
	);
};

/**
 * A circular path for one uninterrupted stretch of movement. Keep the newest
 * endpoint provisional until the next distance crossing. Only that endpoint
 * and its neighbor change when the source turns. Adjacent segments read the
 * same tangent at a joint, including across a storage page boundary.
 */
class RibbonPath {
	public source?: Emitter;
	public tick = 0;
	public count = 0;

	readonly #history: ParticleBatch;
	readonly #points = new Float64Array(RING_CAPACITY * POINT_WORDS);

	#tint = 0;
	#scale = 1;
	#first = 0;
	#remaining = 0;

	public constructor(history: ParticleBatch) {
		this.#history = history;
	}

	/** Whether the next motion can replace the provisional head without another allocation. */
	public get hasTip(): boolean {
		return this.#remaining > 0;
	}

	/** Save the previous pose so even a short first step has two endpoints. */
	public start(source: Emitter, now: number, delta: number): void {
		this.source = source;
		this.#tint = source.tint;
		this.#scale = source.scale;
		this.#first = this.count = this.#remaining = 0;

		const pose = source.matrix;
		this.#push(
			pose[12] - delta * source.motionX,
			pose[13] - delta * source.motionY,
			pose[14] - delta * source.motionZ,
			now - delta
		);
	}

	/** Release a segment when both ends expire. The shader clips the partially expired last span. */
	public retire(cutoff: number): number {
		const previous = this.count;

		while (this.count > 1) {
			const next = (this.#first + 1) & MASK;

			if (this.#points[next * POINT_WORDS + TIME] > cutoff) {
				break;
			}

			this.#first = next;
			this.count--;
		}

		return previous - this.count;
	}

	/**
	 * Interpolate fixed-distance samples along this tick's motion. A provisional
	 * endpoint consumes one ordinary slot, so a full budget can still move it.
	 * If a step would exhaust the budget, coarsen that step without accumulating
	 * missed samples for a later tick.
	 */
	public move(
		now: number,
		delta: number,
		distance: number,
		spacing: number,
		available: number
	): number {
		const source = this.source!;
		const pose = source.matrix;
		const x = pose[12];
		const y = pose[13];
		const z = pose[14];
		const carry = this.#remaining;

		if (carry) {
			this.count--;
			available++;
		}

		const total = distance + carry;
		const full = Math.floor(total / spacing);

		// Ignore rounding noise at a crossing so a zero-length tip cannot twist the joint.
		const remainder = total - full * spacing;
		const partial = remainder > total * Number.EPSILON;
		const requested = full + Number(partial);

		if (requested > available || !Number.isSafeInteger(requested) || carry >= spacing) {
			this.#remaining = 0;
			this.#push(x, y, z, now);

			return carry ? 0 : 1;
		}

		const secondsPerUnit = delta / distance;

		for (let i = 1; i <= full; i++) {
			const age = Math.max(0, total - i * spacing) * secondsPerUnit;
			this.#push(
				x - age * source.motionX,
				y - age * source.motionY,
				z - age * source.motionZ,
				now - age
			);
		}

		this.#remaining = partial ? remainder : 0;

		if (partial) {
			this.#push(x, y, z, now);
		}

		return requested - Number(carry > 0);
	}

	/**
	 * Stream world-space centerlines once for all views. Keep timestamps in
	 * double precision until subtraction so long sessions retain sub-tick detail.
	 * Two position/time pairs, two packed tangents, scale and tint fit the same
	 * instance layout as ordinary sprites.
	 */
	public write(page: ParticlePage, offset: number, count: number): void {
		const points = this.#points;
		const data = page.staging;
		const words = page.words;
		const radius = page.program.radius * this.#scale;
		let a = ((this.#first + offset) & MASK) * POINT_WORDS;
		let minX = points[a];
		let minY = points[a + 1];
		let minZ = points[a + 2];
		let maxX = minX;
		let maxY = minY;
		let maxZ = minZ;
		let k = (page.end - page.uploaded) * PARTICLE_FLOATS;

		for (let i = 0; i < count; i++, k += PARTICLE_FLOATS) {
			const b = ((this.#first + offset + i + 1) & MASK) * POINT_WORDS;
			const x = points[b];
			const y = points[b + 1];
			const z = points[b + 2];
			minX = Math.min(minX, x);
			maxX = Math.max(maxX, x);
			minY = Math.min(minY, y);
			maxY = Math.max(maxY, y);
			minZ = Math.min(minZ, z);
			maxZ = Math.max(maxZ, z);
			data[k] = points[a];
			data[k + 1] = points[a + 1];
			data[k + 2] = points[a + 2];
			data[k + 3] = points[a + TIME] - page.epoch;
			data[k + 4] = x;
			data[k + 5] = y;
			data[k + 6] = z;
			data[k + 7] = points[b + TIME] - page.epoch;
			data[k + 8] = points[a + TANGENT];
			data[k + 9] = points[b + TANGENT];
			data[k + 10] = this.#scale;
			words[k + 11] = this.#tint;
			a = b;
		}

		page.end += count;
		page.minX = Math.min(page.minX, minX - radius);
		page.maxX = Math.max(page.maxX, maxX + radius);
		page.minY = Math.min(page.minY, minY - radius);
		page.maxY = Math.max(page.maxY, maxY + radius);
		page.minZ = Math.min(page.minZ, minZ - radius);
		page.maxZ = Math.max(page.maxZ, maxZ + radius);
	}

	/**
	 * Append a point and finalize the preceding tangent.
	 *
	 * @remarks
	 * Once three points are fixed, both tangents of the oldest span are known. Move that span
	 * into the persistent batch and retain the shared endpoint for the next join.
	 */
	#push(x: number, y: number, z: number, time: number): void {
		const points = this.#points;

		if (this.count === TIP_POINTS) {
			const page = this.#history.acquire(1, this.source!.mask);

			if (!page.end) {
				page.epoch = time;
			}

			page.reserve(page.end - page.uploaded + 1);
			this.write(page, 0, 1);
			this.#first = (this.#first + 1) & MASK;
			this.count--;
			page.record(points[this.#first * POINT_WORDS + TIME] + page.program.layer.lifetime.max);
		}

		const head = this.#first + this.count;
		const k = (head & MASK) * POINT_WORDS;
		points[k] = x;
		points[k + 1] = y;
		points[k + 2] = z;
		points[k + TIME] = time;

		if (this.count) {
			const prev = ((head - 1) & MASK) * POINT_WORDS;
			const tangent = direction(x - points[prev], y - points[prev + 1], z - points[prev + 2]);
			points[k + TANGENT] = tangent;

			const back = ((head - 2) & MASK) * POINT_WORDS;
			points[prev + TANGENT] =
				this.count === 1
					? tangent
					: direction(x - points[back], y - points[back + 1], z - points[back + 2]);
		}

		this.count++;
	}
}

/**
 * @internal
 *
 * Pool paths by layer, dimension and camera mask. Removing an emitter breaks
 * its connection to the newest endpoint while its saved world positions
 * remain renderable until their lifetime elapses.
 */
export class RibbonBatch implements Disposable {
	public readonly pages: ParticlePage[] = [];

	public count = 0;

	readonly #history: ParticleBatch;
	readonly #mask: number;
	readonly #paths: RibbonPath[] = [];
	readonly #tips = new Map<Emitter, RibbonPath>();
	readonly #pool: RibbonPath[] = [];

	#dirty = false;

	public constructor(history: ParticleBatch, mask: number) {
		this.#history = history;
		this.#mask = mask;
	}

	/** Expire old segments and compact the active list in submission order. */
	public retire(now: number): number {
		const cutoff = now - this.#history.program.layer.lifetime.max + CLOCK_TOLERANCE;
		const previous = this.count;
		let active = 0;

		for (const path of this.#paths) {
			this.count -= path.retire(cutoff);

			if (path.count > 1) {
				this.#paths[active++] = path;
			} else {
				if (path.source && this.#tips.get(path.source) === path) {
					this.#tips.delete(path.source);
				}

				path.source = undefined;
				this.#pool.push(path);
			}
		}

		this.#paths.length = active;
		this.#dirty ||= this.count !== previous;

		return previous - this.count;
	}

	/**
	 * Extend an uninterrupted path, or start a separate strip after a gap.
	 *
	 * @remarks
	 * Movement shorter than the sample spacing still updates the provisional tip. A stationary
	 * source keeps its connection until the last segment expires.
	 *
	 * @returns Number of new segments charged to the world budget, including completed spans.
	 */
	public trace(
		source: Emitter,
		now: number,
		delta: number,
		spacing: number,
		available: number
	): number {
		let path = this.#tips.get(source);

		if (path?.tick !== source.seen - 1) {
			path = undefined;
		}

		const x = source.motionX;
		const y = source.motionY;
		const z = source.motionZ;
		const elapsed = Math.min(delta, this.#history.program.layer.lifetime.max);
		const distance = Math.sqrt(x * x + y * y + z * z) * elapsed;

		if (!distance) {
			if (path) {
				path.tick = source.seen;
			}

			return 0;
		}

		if (available < 0 || (!available && !path?.hasTip)) {
			return 0;
		}

		if (!path) {
			path = this.#pool.pop() ?? new RibbonPath(this.#history);
			path.start(source, now, elapsed);
			this.#tips.set(source, path);
			this.#paths.push(path);
		}

		path.tick = source.seen;
		this.#dirty = true;

		const previous = path.count;
		const added = path.move(now, elapsed, distance, spacing, available);
		this.count += path.count - previous;

		return added;
	}

	/**
	 * Update just the two leading segments of each path when a tip has changed.
	 *
	 * @remarks
	 * Completed spans remain in the history batch. Both ends of a mutable segment use the same
	 * page clock so that multiple cameras can draw the data without resampling the path.
	 */
	public pack(now: number): void {
		if (!this.#dirty) {
			return;
		}

		this.#dirty = false;

		const pages = this.pages;

		for (const page of pages) {
			page.uploaded = page.end = 0;
			page.minX = page.minY = page.minZ = Infinity;
			page.maxX = page.maxY = page.maxZ = -Infinity;
		}

		let remaining = this.count;
		let index = 0;

		for (const path of this.#paths) {
			let offset = 0;
			const segments = path.count - 1;

			while (offset < segments) {
				let page = pages[index];

				if (!page || (remaining > page.capacity && page.capacity < MAX_PAGE_CAPACITY)) {
					const capacity = Math.min(
						MAX_PAGE_CAPACITY,
						Math.max(MIN_PAGE, remaining, (page?.capacity ?? 0) * 2)
					);
					page?.storage?.[Symbol.dispose]();
					page = pages[index] = new ParticlePage(
						this.#history.program,
						capacity,
						this.#history.flat
					);
					page.mask = this.#mask;
					page.reserve(capacity);
				}

				const count = Math.min(page.capacity - page.end, segments - offset);
				page.epoch = now;
				path.write(page, offset, count);
				offset += count;
				remaining -= count;

				if (page.end === page.capacity) {
					index++;
				}
			}
		}
	}

	public [Symbol.dispose](): void {
		for (const page of this.pages) {
			page.storage?.[Symbol.dispose]();
		}
	}
}
