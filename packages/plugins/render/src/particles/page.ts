import {
	ParticleAlignment,
	ParticleShape,
	ParticleSort,
	type ParticleColorRange,
	type ParticleRange
} from '@dark-star/graphics';

import { ALL_LAYERS, CHANNEL_MAX, mix, UINT_RANGE, WHITE_TINT, type Origin } from './emission';
import type { ParticleProgram } from './visual';

/**
 * @internal
 *
 * Size of one launch record in 32-bit words.
 *
 * @remarks
 * The first two groups store position with birth time and velocity with lifetime. The last
 * group stores angle, spin, size and four packed tint bytes. Ribbons reuse the same stride for
 * their segment endpoints.
 */
export const PARTICLE_FLOATS = 12;
export const PARTICLE_BYTES = PARTICLE_FLOATS * Float32Array.BYTES_PER_ELEMENT;

// Both vertex layouts read the same interleaved record, including the packed tint.
export const VELOCITY_OFFSET = 4 * Float32Array.BYTES_PER_ELEMENT;
export const APPEARANCE_OFFSET = 8 * Float32Array.BYTES_PER_ELEMENT;
export const TINT_OFFSET = 11 * Float32Array.BYTES_PER_ELEMENT;

/**
 * @internal
 *
 * Number of low bits reserved for the row in a WebGPU sort key reference.
 */
export const PARTICLE_ROW_BITS = 16;
export const MAX_PAGE_CAPACITY = 1 << PARTICLE_ROW_BITS;

// Equal simulation durations can differ by a few ULPs after many fixed steps.
export const CLOCK_TOLERANCE = 1e-9;

const FULL_TURN = 2 * Math.PI;
const MIN_BATCH = 32;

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
 * Stores a contiguous range of particles that share a program and coordinate space.
 *
 * @remarks
 * The active range is `[first, end)`. Birth times are relative to the page epoch to retain
 * subsecond precision in the shaders. The CPU stages rows from `uploaded` onward, so a device
 * can upload new rows without copying older ones. WebGL2 keeps all rows for layers that
 * require CPU sorting.
 */
export class ParticlePage {
	public readonly sorted: boolean;

	public mask = ALL_LAYERS;

	/** First row still reserved by a birth group. Rows before it have retired. */
	public first = 0;

	/** Exclusive end of the occupied rows, including births waiting for upload. */
	public end = 0;

	/** First row in the staging window. CPU-sorted pages keep this at zero. */
	public uploaded = 0;

	/** Simulation time in seconds used as the origin of the stored timestamps. */
	public epoch = 0;

	public staging = new Float32Array(0);
	public storage?: Disposable;

	public minX = Infinity;
	public minY = Infinity;
	public minZ = Infinity;
	public maxX = -Infinity;
	public maxY = -Infinity;
	public maxZ = -Infinity;

	readonly #expires: number[] = [];
	readonly #limits: number[] = [];

	#words = new Uint32Array(0);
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

	/**
	 * Reclaims consecutive groups of particles once their latest possible lifetime has
	 * elapsed.
	 *
	 * @remarks
	 * The shader hides particles that expire earlier than their group. Once the entire page
	 * drains, the next emission can reuse its buffers and start a fresh epoch.
	 *
	 * @returns The number of slots released from the world budget.
	 */
	public retire(now: number): number {
		const previous = this.first;
		const length = this.#expires.length;

		while (this.#next < length && this.#expires[this.#next] <= now + CLOCK_TOLERANCE) {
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

	/**
	 * Writes launch records for part of an emission and expands the bounds used for culling.
	 *
	 * @remarks
	 * The offset counts particles already written for this emission, even on earlier pages. It
	 * keeps birth times and seeded values independent of page boundaries. Local particles
	 * retain their emitter transform for drawing, while world particles bake it into each
	 * record.
	 */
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
		const velocityX = velocity[0];
		const velocityY = velocity[1];
		const velocityZ = velocity[2];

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
		const baseTint = local ? WHITE_TINT : source.tint;
		const angleOffset =
			local || layer.alignment === ParticleAlignment.Velocity ? 0 : source.angle;

		for (
			let k = start * PARTICLE_FLOATS, index = offset;
			k < required;
			k += PARTICLE_FLOATS, index++
		) {
			const key = mix(firstKey + index);
			const age = uniformSpacing
				? Math.max(0, firstAge - index * spacing)
				: source.ageAt(index);

			let x = 0;
			let y = 0;
			let z = 0;
			let vx = sample(velocityX, key, Field.VX);
			let vy = sample(velocityY, key, Field.VY);
			let vz = flat ? 0 : sample(velocityZ, key, Field.VZ);

			if (shape.kind === ParticleShape.Box) {
				x = (random(key, Field.X) - 0.5) * shape.x;
				y = (random(key, Field.Y) - 0.5) * shape.y;
				z = flat ? 0 : (random(key, Field.Z) - 0.5) * shape.z;
			}

			if (
				directional ||
				shape.kind === ParticleShape.Disk ||
				shape.kind === ParticleShape.Sphere
			) {
				const planar = flat || shape.kind === ParticleShape.Disk;
				const cone = shape.kind === ParticleShape.Cone;
				const angle =
					planar && cone
						? (random(key, Field.Angle) * 2 - 1) * shape.x
						: random(key, Field.Angle) * FULL_TURN;
				const height = planar
					? 0
					: 1 - random(key, Field.Height) * (cone ? 1 - coneCosine : 2);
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
				: matrix[2] * x +
					matrix[6] * y +
					matrix[10] * z +
					matrix[14] -
					age * source.motionZ;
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
			data[k + 10] =
				scale * sample(sizeRange, key, Field.Size) * sample(sizeScale, key, Field.Scale);
			tint[k + 11] = colorRange ? sampleTint(colorRange, key, baseTint) : baseTint;
		}

		this.end += count;
		this.record(now + lifetime.max - source.ageAt(offset + count - 1));

		const travel = Math.max(
			Math.abs(source.motionX),
			Math.abs(source.motionY),
			Math.abs(source.motionZ)
		);
		const span = radius * Math.max(1, scale) + travel * source.ageAt(offset);
		this.minX = Math.min(this.minX, matrix[12] - span);
		this.minY = Math.min(this.minY, matrix[13] - span);
		this.minZ = Math.min(this.minZ, matrix[14] - span);
		this.maxX = Math.max(this.maxX, matrix[12] + span);
		this.maxY = Math.max(this.maxY, matrix[13] + span);
		this.maxZ = Math.max(this.maxZ, matrix[14] + span);
	}

	/**
	 * Associates the current end of the page with a retirement deadline in simulation seconds.
	 *
	 * @remarks
	 * A group that expires before its predecessor can share the previous deadline because the
	 * page only retires rows from the front.
	 */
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

	/**
	 * Tests the whole page against the camera frustum.
	 *
	 * @remarks
	 * A local page follows the current emitter transform. A world-space page uses the
	 * accumulated bounds of every emission since the page was last empty.
	 */
	public visible(planes: Float32Array): boolean {
		const local = this.local;
		const m = local?.matrix;
		const radius = local ? this.program.radius * local.scale : 0;

		for (let i = 0, length = planes.length; i < length; i += 4) {
			const a = planes[i];
			const b = planes[i + 1];
			const c = planes[i + 2];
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
