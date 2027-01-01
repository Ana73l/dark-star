import { ParticleShape, type ParticleRange } from '@dark-star/graphics';

import { identity } from '../matrix';

import type { ParticleProgram } from './visual';

/** @internal Three four-word attributes. Tint occupies four normalized bytes in the last word. */
export const PARTICLE_FLOATS = 12;
export const PARTICLE_BYTES = PARTICLE_FLOATS * Float32Array.BYTES_PER_ELEMENT;
export const ALL_LAYERS = 0xffff_ffff;
const FULL_TURN = 2 * Math.PI;
const CHANNEL_MAX = 255;
const MIN_BATCH = 32;
// Equal simulation durations can differ by a few ULPs after many fixed steps.
const CLOCK_TOLERANCE = 1e-9;

const channel = (value: number): number => Math.round(Math.min(1, Math.max(0, value)) * CHANNEL_MAX);
const sample = ({ min, max }: ParticleRange): number =>
	min === max ? min : min + Math.random() * (max - min);

/** @internal A transform snapshot. No registry views survive extraction. */
export class Origin {
	public readonly matrix = identity();
	public angle = 0;
	public scale = 1;
	public mask = ALL_LAYERS;
	public tint = ALL_LAYERS;
	public hidden = false;

	public setTint(r: number, g: number, b: number, a: number): void {
		this.tint = channel(r) | (channel(g) << 8) | (channel(b) << 16) | (channel(a) << 24);
	}
}

/**
 * @internal
 *
 * Contiguous GPU instance range with a small CPU staging area for new births.
 * Consecutive births share a retirement record. Expire cohorts in FIFO order
 * without scanning every GPU record or reading GPU memory back to the CPU.
 * Shorter-lived particles are clipped in the vertex shader until the cohort
 * retires. Time offsets are relative to the first birth in a page.
 */
export class ParticlePage {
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
	) {}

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

	/** Generate independent launch records for one source. Only this prefix is transferred. */
	public append(now: number, count: number, source: Origin): void {
		if (!this.end) {
			this.epoch = now;
		}
		const start = this.end - this.uploaded;
		const required = (start + count) * PARTICLE_FLOATS;
		if (required > this.staging.length) {
			const slots = Math.min(
				this.capacity,
				Math.max(MIN_BATCH, start + count, (this.staging.length * 2) / PARTICLE_FLOATS)
			);
			const staging = new Float32Array(slots * PARTICLE_FLOATS);
			const words = new Uint32Array(staging.buffer);
			words.set(this.#words);
			this.staging = staging;
			this.#words = words;
		}

		const { layer, radius } = this.program;
		const { velocity, shape, lifetime, rotation, angularVelocity, speed } = layer;
		const local = !!this.local;
		const matrix = source.matrix;
		const scale = local ? 1 : source.scale;
		const data = this.staging;
		const tint = this.#words;
		const flat = this.flat;
		const born = now - this.epoch;
		const directional = speed.min !== 0 || speed.max !== 0;
		const coneCosine = Math.cos(shape.x);
		const limit = required;
		for (let k = start * PARTICLE_FLOATS; k < limit; k += PARTICLE_FLOATS) {
			let x = 0,
				y = 0,
				z = 0;
			let vx = sample(velocity[0]);
			let vy = sample(velocity[1]);
			let vz = flat ? 0 : sample(velocity[2]);
			if (shape.kind === ParticleShape.Box) {
				x = (Math.random() - 0.5) * shape.x;
				y = (Math.random() - 0.5) * shape.y;
				z = flat ? 0 : (Math.random() - 0.5) * shape.z;
			}
			if (directional || shape.kind === ParticleShape.Disk || shape.kind === ParticleShape.Sphere) {
				const planar = flat || shape.kind === ParticleShape.Disk;
				const cone = shape.kind === ParticleShape.Cone;
				const angle = planar && cone ? (Math.random() * 2 - 1) * shape.x : Math.random() * FULL_TURN;
				const height = planar ? 0 : 1 - Math.random() * (cone ? 1 - coneCosine : 2);
				const horizontal = Math.sqrt(Math.max(0, 1 - height * height));
				const dx = Math.sin(angle) * horizontal;
				const dy = planar ? Math.cos(angle) : height;
				const dz = planar ? 0 : Math.cos(angle) * horizontal;
				if (shape.kind === ParticleShape.Sphere || shape.kind === ParticleShape.Disk) {
					const r = shape.x * (planar ? Math.sqrt(Math.random()) : Math.cbrt(Math.random()));
					x = dx * r;
					y = dy * r;
					z = dz * r;
				}
				const v = sample(speed);
				vx += dx * v;
				vy += dy * v;
				vz += dz * v;
			}
			data[k] = local ? x : matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12];
			data[k + 1] = local ? y : matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13];
			data[k + 2] = local ? z : matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14];
			data[k + 3] = born;
			data[k + 4] = local ? vx : matrix[0] * vx + matrix[4] * vy + matrix[8] * vz;
			data[k + 5] = local ? vy : matrix[1] * vx + matrix[5] * vy + matrix[9] * vz;
			data[k + 6] = local ? vz : matrix[2] * vx + matrix[6] * vy + matrix[10] * vz;
			data[k + 7] = sample(lifetime);
			data[k + 8] = sample(rotation) + (local ? 0 : source.angle);
			data[k + 9] = sample(angularVelocity);
			data[k + 10] = scale;
			tint[k + 11] = local ? ALL_LAYERS : source.tint;
		}
		this.end += count;
		const deadline = now + lifetime.max;
		const last = this.#expires.length - 1;
		if (this.#expires[last] === deadline) {
			this.#limits[last] = this.end;
		} else {
			this.#expires.push(deadline);
			this.#limits.push(this.end);
		}
		const span = radius * Math.max(1, scale);
		this.minX = Math.min(this.minX, matrix[12] - span);
		this.minY = Math.min(this.minY, matrix[13] - span);
		this.minZ = Math.min(this.minZ, matrix[14] - span);
		this.maxX = Math.max(this.maxX, matrix[12] + span);
		this.maxY = Math.max(this.maxY, matrix[13] + span);
		this.maxZ = Math.max(this.maxZ, matrix[14] + span);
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
