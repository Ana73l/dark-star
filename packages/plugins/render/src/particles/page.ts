import {
	ParticleAlignment,
	ParticleShape,
	ParticleSort,
	type ParticleColorRange,
	type ParticleRange
} from '@dark-star/graphics';

import { ALL_LAYERS, mix, type Origin } from './emission';
import type { ParticleProgram } from './visual';

/** @internal Three four-word attributes. Tint occupies four normalized bytes in the last word. */
export const PARTICLE_FLOATS = 12;
export const PARTICLE_BYTES = PARTICLE_FLOATS * Float32Array.BYTES_PER_ELEMENT;
/** @internal WebGPU packs the row and its page range into one unsigned word. */
export const PARTICLE_ROW_BITS = 16;
export const MAX_PAGE_CAPACITY = 1 << PARTICLE_ROW_BITS;
const FULL_TURN = 2 * Math.PI;
const CHANNEL_MAX = 255;
const MIN_BATCH = 32;
// Equal simulation durations can differ by a few ULPs after many fixed steps.
const CLOCK_TOLERANCE = 1e-9;

// Stable streams keep an unrelated authoring change (such as a color range)
// from re-rolling every position, lifetime and direction in a seeded effect.
const Field = {
	X: 1,
	Y: 2,
	Z: 3,
	VX: 4,
	VY: 5,
	VZ: 6,
	Angle: 7,
	Height: 8,
	Radius: 9,
	Speed: 10,
	Lifetime: 11,
	Rotation: 12,
	Spin: 13,
	Size: 14,
	Scale: 15,
	Color: 16
} as const;
type Field = (typeof Field)[keyof typeof Field];

const UINT_RANGE = 0x1_0000_0000;
const random = (key: number, field: Field): number => mix(key ^ field) / UINT_RANGE;

const sample = ({ min, max }: ParticleRange, key: number, field: Field): number =>
	min === max ? min : min + random(key, field) * (max - min);

const sampleTint = ({ from, to }: ParticleColorRange, key: number, tint: number): number => {
	const t = random(key, Field.Color);
	let result = 0;
	for (let shift = 0, i = 0; i < 4; i++, shift += 8) {
		const value = from[i] + (to[i] - from[i]) * t;
		result |= Math.round(value * ((tint >>> shift) & CHANNEL_MAX)) << shift;
	}
	return result;
};

/**
 * @internal
 *
 * Contiguous instance range. WebGL2 retains births for CPU-sorted layers.
 * Consecutive births share a retirement record. Expire cohorts in FIFO order
 * without scanning every GPU record or reading GPU memory back to the CPU.
 * Shorter-lived particles are clipped in the vertex shader until the cohort
 * retires. Time offsets are relative to the first birth in a page.
 */
export class ParticlePage {
	public readonly sorted: boolean;
	public mask = ALL_LAYERS;
	public first = 0;
	public end = 0;
	public uploaded = 0;
	public epoch = 0;
	public staging = new Float32Array(0);
	public storage?: Disposable;
	public minX = Infinity;
	public minY = Infinity;
	public minZ = Infinity;
	public maxX = -Infinity;
	public maxY = -Infinity;
	public maxZ = -Infinity;

	#words = new Uint32Array(0);
	readonly #expires: number[] = [];
	readonly #limits: number[] = [];
	#next = 0;

	public constructor(
		public readonly program: ParticleProgram,
		public readonly capacity: number,
		public readonly flat: boolean,
		public readonly local?: Origin
	) {
		this.sorted = !flat && program.layer.sort === ParticleSort.BackToFront;
	}

	/** Copy packed colors bit-for-bit even when the float interpretation is NaN. */
	public get words(): Uint32Array {
		return this.#words;
	}

	/** Advance the live range and recycle drained pages without clearing their buffers. */
	public retire(now: number): number {
		const previous = this.first;
		while (this.#next < this.#expires.length && this.#expires[this.#next] <= now + CLOCK_TOLERANCE) {
			this.first = this.#limits[this.#next++];
		}
		const removed = this.first - previous;
		if (this.first === this.end) {
			this.#next = this.first = this.end = this.uploaded = 0;
			this.#expires.length = this.#limits.length = 0;
			this.minX = this.minY = this.minZ = Infinity;
			this.maxX = this.maxY = this.maxZ = -Infinity;
		}
		return removed;
	}

	/** Grow the reusable upload window without converting packed colors through floating point. */
	public reserve(records: number): void {
		if (records * PARTICLE_FLOATS > this.staging.length) {
			const slots = Math.min(
				this.capacity,
				Math.max(MIN_BATCH, records, (this.staging.length * 2) / PARTICLE_FLOATS)
			);
			const staging = new Float32Array(slots * PARTICLE_FLOATS);
			const words = new Uint32Array(staging.buffer);
			words.set(this.#words);
			this.staging = staging;
			this.#words = words;
		}
	}

	/** Generate independent launch records for one source. Only this prefix is transferred. */
	public append(now: number, count: number, source: Origin, offset: number): void {
		if (!this.end) {
			this.epoch = now;
		}
		const start = this.end - this.uploaded;
		const required = (start + count) * PARTICLE_FLOATS;
		this.reserve(start + count);

		const { layer, radius } = this.program;
		const {
			velocity,
			shape,
			lifetime,
			rotation,
			angularVelocity,
			speed,
			sizeRange,
			sizeScale,
			colorRange
		} = layer;
		const local = !!this.local;
		const matrix = source.matrix;
		const scale = local ? 1 : source.scale;
		const data = this.staging;
		const tint = this.#words;
		const flat = this.flat;
		const born = now - this.epoch;
		const directional = speed.min !== 0 || speed.max !== 0;
		const coneCosine = Math.cos(shape.x);
		const velocityX = velocity[0],
			velocityY = velocity[1],
			velocityZ = velocity[2];
		const vary =
			colorRange ||
			lifetime.min !== lifetime.max ||
			rotation.min !== rotation.max ||
			angularVelocity.min !== angularVelocity.max ||
			sizeRange.min !== sizeRange.max ||
			sizeScale.min !== sizeScale.max;
		const baseSize = scale * sizeRange.min * sizeScale.min;
		const uniformSpacing = !(source.gap || source.burstSize);
		const firstAge = source.age;
		const spacing = source.spacing;
		const firstKey = (source.seed + source.ordinal) | 0;
		const baseTint = local ? ALL_LAYERS : source.tint;
		const angleOffset = local || layer.alignment === ParticleAlignment.Velocity ? 0 : source.angle;
		for (let k = start * PARTICLE_FLOATS, index = offset; k < required; k += PARTICLE_FLOATS, index++) {
			const key = mix(firstKey + index);
			const age = uniformSpacing ? Math.max(0, firstAge - index * spacing) : source.ageAt(index);
			let x = 0,
				y = 0,
				z = 0;
			let vx = sample(velocityX, key, Field.VX);
			let vy = sample(velocityY, key, Field.VY);
			let vz = flat ? 0 : sample(velocityZ, key, Field.VZ);
			if (shape.kind === ParticleShape.Box) {
				x = (random(key, Field.X) - 0.5) * shape.x;
				y = (random(key, Field.Y) - 0.5) * shape.y;
				z = flat ? 0 : (random(key, Field.Z) - 0.5) * shape.z;
			}
			if (directional || shape.kind === ParticleShape.Disk || shape.kind === ParticleShape.Sphere) {
				const planar = flat || shape.kind === ParticleShape.Disk;
				const cone = shape.kind === ParticleShape.Cone;
				const angle =
					planar && cone
						? (random(key, Field.Angle) * 2 - 1) * shape.x
						: random(key, Field.Angle) * FULL_TURN;
				const height = planar ? 0 : 1 - random(key, Field.Height) * (cone ? 1 - coneCosine : 2);
				const horizontal = Math.sqrt(Math.max(0, 1 - height * height));
				const dx = Math.sin(angle) * horizontal;
				const dy = planar ? Math.cos(angle) : height;
				const dz = planar ? 0 : Math.cos(angle) * horizontal;
				if (shape.kind === ParticleShape.Sphere || shape.kind === ParticleShape.Disk) {
					const r =
						shape.x *
						(planar
							? Math.sqrt(random(key, Field.Radius))
							: Math.cbrt(random(key, Field.Radius)));
					x = dx * r;
					y = dy * r;
					z = dz * r;
				}
				const v = sample(speed, key, Field.Speed);
				vx += dx * v;
				vy += dy * v;
				vz += dz * v;
			}
			data[k] = local
				? x
				: matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12] - age * source.motionX;
			data[k + 1] = local
				? y
				: matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13] - age * source.motionY;
			data[k + 2] = local
				? z
				: matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14] - age * source.motionZ;
			data[k + 3] = born - age;
			data[k + 4] = local ? vx : matrix[0] * vx + matrix[4] * vy + matrix[8] * vz;
			data[k + 5] = local ? vy : matrix[1] * vx + matrix[5] * vy + matrix[9] * vz;
			data[k + 6] = local ? vz : matrix[2] * vx + matrix[6] * vy + matrix[10] * vz;
			if (!vary) {
				data[k + 7] = lifetime.min;
				data[k + 8] = rotation.min + angleOffset;
				data[k + 9] = angularVelocity.min;
				data[k + 10] = baseSize;
				tint[k + 11] = baseTint;
				continue;
			}
			data[k + 7] = sample(lifetime, key, Field.Lifetime);
			data[k + 8] = sample(rotation, key, Field.Rotation) + angleOffset;
			data[k + 9] = sample(angularVelocity, key, Field.Spin);
			data[k + 10] = scale * sample(sizeRange, key, Field.Size) * sample(sizeScale, key, Field.Scale);
			tint[k + 11] = colorRange ? sampleTint(colorRange, key, baseTint) : baseTint;
		}
		this.end += count;
		this.record(now + lifetime.max - source.ageAt(offset + count - 1));
		const travel = Math.max(Math.abs(source.motionX), Math.abs(source.motionY), Math.abs(source.motionZ));
		const span = radius * Math.max(1, scale) + travel * source.ageAt(offset);
		this.minX = Math.min(this.minX, matrix[12] - span);
		this.minY = Math.min(this.minY, matrix[13] - span);
		this.minZ = Math.min(this.minZ, matrix[14] - span);
		this.maxX = Math.max(this.maxX, matrix[12] + span);
		this.maxY = Math.max(this.maxY, matrix[13] + span);
		this.maxZ = Math.max(this.maxZ, matrix[14] + span);
	}

	/** Release a cohort only once its last live segment or particle has expired. */
	public record(deadline: number): void {
		const last = this.#expires.length - 1;
		if (last >= this.#next && this.#expires[last] >= deadline) {
			this.#limits[last] = this.end;
		} else {
			this.#expires.push(deadline);
			this.#limits.push(this.end);
		}
	}

	/** Project the swept rectangle onto both axes of a rotated orthographic camera. */
	public visible2(projection: Float32Array): boolean {
		const local = this.local;
		const radius = local ? this.program.radius * local.scale : 0;
		const x = local ? local.matrix[12] : (this.minX + this.maxX) * 0.5;
		const y = local ? local.matrix[13] : (this.minY + this.maxY) * 0.5;
		const halfWidth = local ? radius : (this.maxX - this.minX) * 0.5;
		const halfHeight = local ? radius : (this.maxY - this.minY) * 0.5;
		for (let axis = 0; axis < 2; axis++) {
			const a = projection[axis];
			const b = projection[axis + 4];
			const center = a * x + b * y + projection[axis + 12];
			if (Math.abs(center) > 1 + Math.abs(a) * halfWidth + Math.abs(b) * halfHeight) {
				return false;
			}
		}
		return true;
	}

	/** Reject only when the entire swept volume is outside a view plane. */
	public visible(planes: Float32Array): boolean {
		const local = this.local;
		const m = local?.matrix;
		const radius = local ? this.program.radius * local.scale : 0;
		for (let i = 0, length = planes.length; i < length; i += 4) {
			const a = planes[i],
				b = planes[i + 1],
				c = planes[i + 2];
			const distance = m
				? a * m[12] + b * m[13] + c * m[14] + radius
				: a * (a < 0 ? this.minX : this.maxX) +
					b * (b < 0 ? this.minY : this.maxY) +
					c * (c < 0 ? this.minZ : this.maxZ);
			if (distance + planes[i + 3] < 0) {
				return false;
			}
		}
		return true;
	}
}
