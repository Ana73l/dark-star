import { VERTEX_FLOATS } from '../../model';

const AXES = 3;

/** Three gradient terms and a constant describe the prediction for one channel. */
const COEFFICIENTS = 4;

/** Offset of the accumulated face weight after the ten symmetric matrix entries. */
const MASS = 10;

/** Fixed record width before adding the coefficients for varying channels. */
const QUADRIC_SIZE = MASS + 1;

/**
 * @internal
 *
 * Describes the vertex data used to estimate changes in shading and animation.
 *
 * @remarks
 * Each source vertex has one row. The first `appearance` entries describe the
 * surface, followed by three displacement values per sampled pose. A rigid
 * primitive can reuse its packed vertex buffer by assigning zero weight to
 * the position channels, which the geometric quadric already measures.
 */
export interface Attributes {
	/** Interleaved values in the same row order as the primitive's vertices. */
	readonly values: Float32Array;

	/** Distance in floats between the starts of consecutive rows. */
	readonly stride: number;

	/** Scale applied to each channel before squaring its error. Zero skips the channel. */
	readonly weights: readonly number[];

	/** First motion channel, or `stride` when the primitive has no motion samples. */
	readonly appearance: number;
}

/**
 * @internal
 *
 * Expresses vertex positions relative to the bounds of the indexed surface.
 *
 * @remarks
 * Several glTF primitives can share a vertex buffer. Only referenced rows set
 * the minimum corner and longest extent, so an unrelated vertex cannot loosen
 * the error budget. All axes use the same scale to preserve angles and aspect
 * ratios. Coincident positions map to the origin when the extent is zero.
 *
 * @param vertices - Interleaved model vertices in local coordinates.
 * @param indices - Source rows referenced by this primitive's triangles.
 * @returns Packed XYZ triples indexed by the original vertex row.
 */
export const normalizedPositions = (vertices: Float32Array, indices: Uint32Array): Float64Array => {
	const min = [Infinity, Infinity, Infinity];
	const max = [-Infinity, -Infinity, -Infinity];

	for (const row of indices) {
		const start = row * VERTEX_FLOATS;
		for (let k = 0; k < AXES; k++) {
			min[k] = Math.min(min[k], vertices[start + k]);
			max[k] = Math.max(max[k], vertices[start + k]);
		}
	}

	const extent = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
	const scale = extent > 0 ? 1 / extent : 0;
	const positions = new Float64Array((vertices.length / VERTEX_FLOATS) * AXES);
	for (let i = 0, j = 0, length = vertices.length; i < length; i += VERTEX_FLOATS, j += AXES) {
		positions[j] = (vertices[i] - min[0]) * scale;
		positions[j + 1] = (vertices[i + 1] - min[1]) * scale;
		positions[j + 2] = (vertices[i + 2] - min[2]) * scale;
	}

	return positions;
};

/**
 * Adds the coefficients of `weight × (xX + yY + zZ + d)²` to a face quadric.
 *
 * @remarks
 * The first ten entries store the independent terms of a symmetric quadratic
 * form in homogeneous coordinates. Evaluation doubles the off-diagonal terms.
 *
 * @param q - Accumulator for the current face.
 * @param x - Coefficient of the X coordinate.
 * @param y - Coefficient of the Y coordinate.
 * @param z - Coefficient of the Z coordinate.
 * @param d - Constant term of the linear function.
 * @param weight - Contribution of the squared function to the accumulated error.
 */
const addSquare = (
	q: Float64Array,
	x: number,
	y: number,
	z: number,
	d: number,
	weight: number
): void => {
	q[0] += weight * x * x;
	q[1] += weight * y * y;
	q[2] += weight * z * z;
	q[3] += weight * x * y;
	q[4] += weight * x * z;
	q[5] += weight * y * z;
	q[6] += weight * x * d;
	q[7] += weight * y * d;
	q[8] += weight * z * d;
	q[9] += weight * d * d;
};

/**
 * @internal
 *
 * Accumulates the cost of moving a vertex to an existing edge endpoint.
 *
 * @remarks
 * A geometric quadric measures squared distance to the original face planes.
 * An attribute quadric predicts each channel from its gradient on a face and
 * compares that prediction with the retained vertex's value. This lets a
 * planar color gradient survive simplification while a bend visible only in
 * an animated pose can still prevent a collapse.
 *
 * Each record stores the spatial coefficients once. Every varying channel
 * adds four coefficients for its interaction with the retained value. Merging
 * records carries the original constraints through successive LODs.
 */
export class Quadrics {
	/**
	 * @private
	 *
	 * Contiguous coefficient records for the referenced points or attribute rows.
	 */
	readonly #data: Float64Array;

	/**
	 * @private
	 *
	 * Record length in doubles, including the face weight and per-channel terms.
	 */
	readonly #width: number;

	/**
	 * @private
	 *
	 * Exclusive end of each record in `#data`. Zero marks an unreferenced key.
	 */
	readonly #offsets: Uint32Array;

	/**
	 * @private
	 *
	 * Offsets of weighted channels that vary across the referenced vertices.
	 */
	readonly #channels: number[] = [];

	/**
	 * @private
	 *
	 * Scratch record accumulated once per triangle and added to its three endpoints.
	 */
	readonly #face: Float64Array;

	/**
	 * @private
	 *
	 * Normalized XYZ triples used to evaluate a candidate in the source coordinate frame.
	 */
	readonly #positions: Float64Array;

	/**
	 * @private
	 *
	 * Maps coincident rows to a common key for surface and motion constraints.
	 * Appearance constraints keep a separate record on each side of a seam.
	 */
	readonly #points?: Uint32Array;

	/**
	 * @private
	 *
	 * Source values used to predict channel error. Omitted for face-plane distances.
	 */
	readonly #attributes?: Attributes;

	/**
	 * Allocates a coefficient record for each distinct key in the triangle list.
	 *
	 * @remarks
	 * Only referenced rows need storage. Constant channels and channels with
	 * zero weight contribute no error, so they require no coefficients.
	 *
	 * @param positions - Normalized XYZ triples in source vertex order.
	 * @param indices - Active triangle corners before the first collapse.
	 * @param points - Shared position keys, or `undefined` to key by source row.
	 * @param attributes - Channels to fit, or `undefined` for geometric error.
	 * @param start - First channel to consider in each attribute row.
	 * @param end - Exclusive channel limit, defaulting to the row stride.
	 */
	public constructor(
		positions: Float64Array,
		indices: Uint32Array,
		points: Uint32Array | undefined,
		attributes?: Attributes,
		start = 0,
		end = attributes?.stride ?? 0
	) {
		this.#positions = positions;
		this.#points = points;
		this.#attributes = attributes;
		if (attributes) {
			for (let k = start; k < end; k++) {
				if (!attributes.weights[k]) {
					continue;
				}
				const { values, stride } = attributes;
				const first = values[indices[0] * stride + k];
				for (const row of indices) {
					if (values[row * stride + k] !== first) {
						this.#channels.push(k);
						break;
					}
				}
			}
		}

		this.#width = QUADRIC_SIZE + COEFFICIENTS * this.#channels.length;
		const offsets = new Uint32Array(positions.length / AXES);
		let size = 0;
		for (const i of indices) {
			const key = points ? points[i] : i;
			if (!offsets[key]) {
				size += this.#width;
				offsets[key] = size;
			}
		}

		this.#offsets = offsets;
		this.#data = new Float64Array(size);
		this.#face = new Float64Array(this.#width);
	}

	/**
	 * Adds a source triangle's constraints to all three endpoint records.
	 *
	 * @remarks
	 * The face weight is the square root of the cross product's magnitude.
	 * Zero-area faces contribute nothing. Sampling the original rows before
	 * mapping to shared points preserves the values on each side of a seam.
	 *
	 * @param a - First source vertex row.
	 * @param b - Second source vertex row.
	 * @param c - Third source vertex row.
	 */
	public addFace(a: number, b: number, c: number): void {
		const p = this.#positions;
		const x = p[a * AXES];
		const y = p[a * AXES + 1];
		const z = p[a * AXES + 2];
		const ux = p[b * AXES] - x;
		const uy = p[b * AXES + 1] - y;
		const uz = p[b * AXES + 2] - z;
		const vx = p[c * AXES] - x;
		const vy = p[c * AXES + 1] - y;
		const vz = p[c * AXES + 2] - z;
		const nx = uy * vz - uz * vy;
		const ny = uz * vx - ux * vz;
		const nz = ux * vy - uy * vx;
		const area = Math.sqrt(nx * nx + ny * ny + nz * nz);
		if (!area) {
			return;
		}

		const q = this.#face.fill(0);
		const weight = Math.sqrt(area);
		q[MASS] = weight;
		if (!this.#attributes) {
			addSquare(q, nx, ny, nz, -(nx * x + ny * y + nz * z), weight / (area * area));
		} else {
			// The two dual vectors convert differences along AB and AC into
			// the gradient of an attribute within the plane of the triangle.
			const inv = 1 / (area * area);
			const bx = (vy * nz - vz * ny) * inv;
			const by = (vz * nx - vx * nz) * inv;
			const bz = (vx * ny - vy * nx) * inv;
			const cx = (ny * uz - nz * uy) * inv;
			const cy = (nz * ux - nx * uz) * inv;
			const cz = (nx * uy - ny * ux) * inv;
			const { values, stride, weights } = this.#attributes;
			let lane = QUADRIC_SIZE;

			for (const k of this.#channels) {
				const origin = values[a * stride + k];
				const db = values[b * stride + k] - origin;
				const dc = values[c * stride + k] - origin;
				const gx = (db * bx + dc * cx) * weights[k];
				const gy = (db * by + dc * cy) * weights[k];
				const gz = (db * bz + dc * cz) * weights[k];
				const d = origin * weights[k] - (gx * x + gy * y + gz * z);

				addSquare(q, gx, gy, gz, d, weight);
				q[lane++] = weight * gx;
				q[lane++] = weight * gy;
				q[lane++] = weight * gz;
				q[lane++] = weight * d;
			}
		}

		const width = this.#width;
		const data = this.#data;
		const points = this.#points;
		const first = this.#offsets[points ? points[a] : a] - width;
		const second = this.#offsets[points ? points[b] : b] - width;
		const third = this.#offsets[points ? points[c] : c] - width;
		for (let i = 0; i < width; i++) {
			data[first + i] += q[i];
			data[second + i] += q[i];
			data[third + i] += q[i];
		}
	}

	/**
	 * Evaluates the accumulated constraints at a candidate destination.
	 *
	 * @remarks
	 * The source identifies a coefficient record. The destination always
	 * identifies a vertex row so its original attribute values remain available
	 * even when several rows share the same position. Small negative values
	 * from floating-point cancellation are clamped to zero.
	 *
	 * @param from - Source point key or attribute row, as configured at construction.
	 * @param to - Destination vertex row supplying the position and any channels.
	 * @returns Weighted sum of squared residuals before normalization by face weight.
	 */
	public error(from: number, to: number): number {
		const p = this.#positions;
		const x = p[to * AXES];
		const y = p[to * AXES + 1];
		const z = p[to * AXES + 2];
		const q = this.#data;
		const i = this.#offsets[from] - this.#width;
		const mass = q[i + MASS];
		if (!mass) {
			return 0;
		}

		let sum =
			q[i] * x * x +
			q[i + 1] * y * y +
			q[i + 2] * z * z +
			q[i + 9] +
			2 *
				(x * (q[i + 3] * y + q[i + 4] * z + q[i + 6]) +
					y * (q[i + 5] * z + q[i + 7]) +
					z * q[i + 8]);

		if (this.#attributes) {
			const { values, stride, weights } = this.#attributes;
			const at = to * stride;
			let lane = i + QUADRIC_SIZE;
			for (let j = 0, count = this.#channels.length; j < count; j++) {
				const k = this.#channels[j];
				const value = values[at + k] * weights[k];
				const prediction = q[lane] * x + q[lane + 1] * y + q[lane + 2] * z + q[lane + 3];
				sum += value * (mass * value - 2 * prediction);
				lane += COEFFICIENTS;
			}
		}

		return Math.max(0, sum);
	}

	/**
	 * Transfers the removed endpoint's constraints to the surviving endpoint.
	 *
	 * @remarks
	 * The source record remains allocated. The caller retires its key when
	 * compacting the triangle list and must apply each transfer only once.
	 *
	 * @param from - Record key of the endpoint being removed.
	 * @param to - Record key that will receive its accumulated coefficients.
	 */
	public merge(from: number, to: number): void {
		const width = this.#width;
		const data = this.#data;
		const source = this.#offsets[from] - width;
		const target = this.#offsets[to] - width;
		for (let k = 0; k < width; k++) {
			data[target + k] += data[source + k];
		}
	}

	/**
	 * Returns the accumulated face weight used to normalize geometric error.
	 *
	 * @param row - Referenced point or attribute key, including any earlier merges.
	 * @returns Sum of face weights, or zero when all contributing faces are degenerate.
	 */
	public mass(row: number): number {
		return this.#data[this.#offsets[row] - this.#width + MASS];
	}
}
