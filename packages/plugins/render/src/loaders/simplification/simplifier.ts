import type { Bounds3 } from '../../model';

import { CutoutCoverage } from './cutout-coverage';
import { normalizedPositions, Quadrics, type Attributes } from './quadrics';
import { following, preceding, segmentError, Topology } from './topology';

const TRIANGLE_SIZE = 3;

/** Each accepted interior edge belongs to two triangles that disappear together. */
const INTERIOR_INDICES = 2 * TRIANGLE_SIZE;

/** Bias toward short edges when face-plane errors are nearly equal on a flat patch. */
const EDGE_PENALTY = 0.00005;

/** Contribution of appearance residuals before applying the level's seam policy. */
const APPEARANCE_PENALTY = 0.05;

/** Contribution of sampled displacement error alongside the rest-pose surface error. */
const MOTION_PENALTY = 0.08;

/**
 * @internal
 *
 * Controls how far one primitive can be simplified for a single LOD.
 *
 * @remarks
 * The target count and error budget are relative to the original primitive.
 * A collapse removes one or two faces, so the closest legal result can
 * differ from the requested count even when the surface is smooth.
 */
export interface Reduction {
	/** Desired number of triangle indices, with three indices per face. */
	readonly target: number;

	/**
	 * Linear error budget relative to the longest extent of the original
	 * primitive. The reducer squares this value before comparing residuals.
	 */
	readonly error: number;

	/**
	 * Allows a distant level to merge incompatible attribute seams. Boundary,
	 * skinning and face-orientation checks still apply.
	 */
	readonly permissive: boolean;

	/** Multiplier for normal, texture and color differences before squaring. */
	readonly appearanceWeight: number;
}

/**
 * @internal
 *
 * Builds progressively coarser triangle lists for a single model primitive.
 *
 * @remarks
 * Every collapse moves a point to an existing neighbor, so surviving vertices
 * retain their original attributes and bone influences. A batch contains only
 * moves whose affected neighborhoods can be updated independently. After each
 * batch the reducer rebuilds adjacency and ranks the remaining edges again.
 *
 * Construct one reducer per primitive and call {@link Simplifier.reduce} from
 * the most detailed target to the coarsest. The reducer retains the original
 * face constraints as it goes, allowing each level to account for error
 * introduced by earlier collapses.
 */
export class Simplifier {
	/** @internal Area compensation applied to compacted cutout vertices at each level. */
	public readonly coverage?: CutoutCoverage;

	/**
	 * @private
	 *
	 * Current triangle list and adjacency, shared across all levels of this primitive.
	 */
	readonly #mesh: Topology;

	/**
	 * @private
	 *
	 * Normalized XYZ triples used for edge lengths and deviations along seams.
	 */
	readonly #positions: Float64Array;

	/**
	 * @private
	 *
	 * Original face-plane constraints accumulated at each surviving geometric point.
	 */
	readonly #surface: Quadrics;

	/**
	 * @private
	 *
	 * Normal, UV and color constraints kept separately for each side of a seam.
	 */
	readonly #appearance: Quadrics;

	/**
	 * @private
	 *
	 * Pose displacement constraints shared by coincident rows when motion was sampled.
	 */
	readonly #motion?: Quadrics;

	/**
	 * @private
	 *
	 * Cost of the best legal move for each point in the current candidate list.
	 */
	readonly #cost: Float64Array;

	/**
	 * @private
	 *
	 * Source corner of an interior move, or the destination row for a border
	 * move. Border points have a single row and can move in either direction.
	 */
	readonly #edge: Int32Array;

	/**
	 * @private
	 *
	 * Reusable list of candidate point keys. Only the prefix returned by `#rank`
	 * participates in the next sort and collapse pass.
	 */
	readonly #order: Uint32Array;

	/**
	 * @private
	 *
	 * Marks the removed points and their neighbors so another move in the same
	 * batch cannot change a face that was already evaluated.
	 */
	readonly #blocked: Uint8Array;

	/**
	 * @private
	 *
	 * Destination row plus one for each removed row. Zero keeps the source row
	 * unchanged, leaving row zero available as a valid destination.
	 */
	readonly #replacement: Uint32Array;

	/**
	 * @private
	 *
	 * Number of active indices at the front of the mutable triangle list.
	 */
	#length: number;

	/**
	 * Prepares adjacency and the original face constraints for all requested levels.
	 *
	 * @remarks
	 * The reducer takes ownership of the index buffer. Position and attribute
	 * data remain in source order so the caller can use each result to build
	 * independent vertex and skin buffers.
	 *
	 * @param vertices - Interleaved source geometry in the renderer's packed layout.
	 * @param indices - Writable triangle list after welding matching vertex rows.
	 * @param points - Shared position key for each original vertex row.
	 * @param locks - Skinning conflicts that must stay fixed, or `null` when absent.
	 * @param attributes - Appearance channels and optional sampled pose displacements.
	 * @param cutout - Fixed bounds for rigid, alpha-tested surfaces with open outlines.
	 */
	public constructor(
		vertices: Float32Array,
		indices: Uint32Array,
		points: Uint32Array,
		locks: Uint8Array | null,
		attributes: Attributes,
		cutout?: Bounds3
	) {
		const positions = normalizedPositions(vertices, indices);
		const count = points.length;
		this.#mesh = new Topology(points, indices, positions, locks, !!cutout);
		if (cutout) {
			this.coverage = new CutoutCoverage(this.#mesh, vertices, cutout);
		}
		this.#positions = positions;
		this.#length = indices.length;
		this.#cost = new Float64Array(count);
		this.#edge = new Int32Array(count);
		this.#order = new Uint32Array(count);
		this.#blocked = new Uint8Array(count);
		this.#replacement = new Uint32Array(count);
		this.#surface = new Quadrics(positions, indices, points);
		this.#appearance = new Quadrics(
			positions,
			indices,
			undefined,
			attributes,
			0,
			attributes.appearance
		);
		if (attributes.appearance < attributes.stride) {
			this.#motion = new Quadrics(
				positions,
				indices,
				points,
				attributes,
				attributes.appearance
			);
		}

		for (let i = 0, length = indices.length; i < length; i += TRIANGLE_SIZE) {
			const a = indices[i];
			const b = indices[i + 1];
			const c = indices[i + 2];
			this.#surface.addFace(a, b, c);
			this.#appearance.addFace(a, b, c);
			this.#motion?.addFace(a, b, c);
		}
	}

	/**
	 * Continues simplifying from the last successful level.
	 *
	 * @remarks
	 * A pass selects independent edges, applies their row replacements and
	 * rebuilds the adjacency lists. Reduction stops when the target is reached
	 * or no eligible move remains. A level can retain more detail than requested
	 * when further collapses would violate a seam, lock or error limit.
	 *
	 * @param level - Target index count and constraints for this level.
	 * @returns A snapshot in source vertex numbering that remains valid across
	 * later calls, or `undefined` if the triangle list did not shrink.
	 */
	public reduce(level: Reduction): Uint32Array<ArrayBuffer> | undefined {
		const before = this.#length;
		const { indices } = this.#mesh;

		while (this.#length > level.target && this.#length > TRIANGLE_SIZE) {
			const count = this.#rank(level);
			if (!count) {
				break;
			}

			const order = this.#order.subarray(0, count);
			const costs = this.#cost;
			order.sort((a, b) => costs[a] - costs[b]);
			this.#collapse(order, level.target);
			this.#compact();
			this.#mesh.rebuild(this.#length);
		}

		if (this.coverage) {
			const length = this.coverage.reduce(indices, this.#length, level.target, level.error);
			if (length < this.#length) {
				this.#length = length;
				this.#mesh.rebuild(length);
			}
		}

		return this.#length < before ? indices.slice(0, this.#length) : undefined;
	}

	/**
	 * @private
	 *
	 * Finds the lowest-cost legal outgoing edge for every unlocked point.
	 *
	 * @remarks
	 * Surface and sampled motion errors share the accumulated face weight.
	 * Appearance error accounts for each side of a seam. The short-edge penalty
	 * only influences ranking, so it cannot exhaust the geometric error budget
	 * on an otherwise flat patch.
	 *
	 * @param level - Error budget and seam policy for this reduction.
	 * @returns Number of candidate point keys written to the start of `#order`.
	 */
	#rank(level: Reduction): number {
		const { indices, points, head, next, locked, border } = this.#mesh;
		const limit = level.error * level.error;
		const weight = APPEARANCE_PENALTY * level.appearanceWeight * level.appearanceWeight;
		const p = this.#positions;
		let count = 0;

		for (let from = 0, length = head.length; from < length; from++) {
			if (head[from] < 0 || locked[from]) {
				continue;
			}

			const mass = this.#surface.mass(from);
			if (!mass) {
				continue;
			}

			if (border?.[from]) {
				if (this.#rankBorder(from, border[from] - 1, mass, weight, limit)) {
					this.#order[count++] = from;
				}
				continue;
			}

			let best = Infinity;
			let edge = -1;
			for (let i = head[from]; i >= 0; i = next[i]) {
				const b = indices[following(i)];
				const to = points[b];
				const surface = this.#surface.error(from, to);
				if (surface > limit * mass || surface >= best) {
					continue;
				}

				const motion = MOTION_PENALTY * (this.#motion?.error(from, b) ?? 0);
				const residual = surface + motion;
				if (residual > limit * mass || residual >= best) {
					continue;
				}

				const dx = p[from * 3] - p[to * 3];
				const dy = p[from * 3 + 1] - p[to * 3 + 1];
				const dz = p[from * 3 + 2] - p[to * 3 + 2];
				const appearance = this.#appearanceError(i, weight, level.permissive);
				const edgeLength = dx * dx + dy * dy + dz * dz;
				const cost = residual + mass * (EDGE_PENALTY * edgeLength + appearance);
				if (!(cost < best) || residual + appearance * mass > limit * mass) {
					continue;
				}
				if (this.#mesh.permits(from, to, limit)) {
					edge = i;
					best = cost;
				}
			}

			if (edge >= 0) {
				this.#order[count++] = from;
				this.#cost[from] = best;
				this.#edge[from] = edge;
			}
		}

		return count;
	}

	/**
	 * @private
	 *
	 * Ranks the two ways to shorten an open outline without cutting across it.
	 *
	 * @remarks
	 * Face planes cannot detect silhouette loss on a flat strip. Measure the
	 * removed point against the new boundary segment and preserve sharp corners
	 * whose incident edges form a right or acute angle. A single incident face
	 * has no surviving surface on which to evaluate the replacement.
	 *
	 * @param from - Point being considered for removal.
	 * @param first - Corner next to the unmatched incoming edge.
	 * @param mass - Accumulated weight of the source point's face planes.
	 * @param weight - Penalty for changes to appearance attributes.
	 * @param limit - Maximum squared error in normalized coordinates.
	 * @returns Whether a legal move was recorded for this point.
	 */
	#rankBorder(from: number, first: number, mass: number, weight: number, limit: number): boolean {
		const { indices, points, reverse } = this.#mesh;
		if (reverse[first] < 0) {
			return false;
		}

		let last = first;
		while (reverse[last] >= 0) {
			last = reverse[last];
		}
		const left = indices[preceding(first)];
		const right = indices[following(last)];
		const p = this.#positions;
		const a = points[left] * 3;
		const b = points[right] * 3;
		const v = from * 3;
		const dot =
			(p[a] - p[v]) * (p[b] - p[v]) +
			(p[a + 1] - p[v + 1]) * (p[b + 1] - p[v + 1]) +
			(p[a + 2] - p[v + 2]) * (p[b + 2] - p[v + 2]);
		if (dot >= 0) {
			return false;
		}

		const outline = segmentError(p, v, a, b);
		if (outline > limit) {
			return false;
		}

		let best = Infinity;
		for (let side = 0; side < 2; side++) {
			const row = side ? right : left;
			const to = points[row];
			const appearance = weight * this.#appearance.error(indices[first], row);
			const cost = this.#surface.error(from, to) + mass * (appearance + outline);
			if (cost < best && cost <= mass * limit && this.#mesh.permits(from, to, limit)) {
				this.#edge[from] = row;
				this.#cost[from] = best = cost;
			}
		}

		return best < Infinity;
	}

	/**
	 * @private
	 *
	 * Evaluates how a collapse would change the surface attributes across an edge.
	 *
	 * @remarks
	 * At detailed levels, the rows on either side of a seam must map to their
	 * respective sides at the destination. A seam also has to continue through
	 * the source point without branching. Its distance from the replacement
	 * segment penalizes changes to the outline of a texture island.
	 *
	 * @param edge - Source corner of the proposed directed edge.
	 * @param weight - Squared appearance scale including the level's penalty.
	 * @param permissive - Whether additional seam rows may map to the closest match.
	 * @returns Weighted channel and seam error, or `Infinity` for a forbidden merge.
	 */
	#appearanceError(edge: number, weight: number, permissive: boolean): number {
		const { indices, points, head, next, split, reverse } = this.#mesh;
		const a = indices[edge];
		const b = indices[following(edge)];
		const from = points[a];
		const other = indices[reverse[edge]];
		const dest = indices[preceding(reverse[edge])];

		if (!permissive && (a === other) !== (b === dest)) {
			return Infinity;
		}

		let error = this.#appearance.error(a, b);
		if (!split[from]) {
			return weight * error;
		}

		if (other !== a) {
			error += this.#appearance.error(other, dest);
		}
		let continuation = -1;
		for (let i = head[from]; i >= 0; i = next[i]) {
			const row = indices[i];
			if (!permissive && i !== edge && row !== indices[reverse[i]]) {
				if (continuation >= 0) {
					return Infinity;
				}
				continuation = points[indices[following(i)]];
			}
			if (row !== a && row !== other) {
				if (!permissive) {
					return Infinity;
				}

				error += this.#appearance.error(row, this.#closestRow(row, b));
			}
		}

		// Collapsing a kink changes the outline of both UV islands even if
		// all the positions are coplanar and their shading fields are linear.
		const seam =
			continuation < 0
				? 0
				: segmentError(this.#positions, from * 3, points[b] * 3, continuation * 3);

		return seam + weight * error;
	}

	/**
	 * @private
	 *
	 * Chooses a destination row for a source attribute set at a seam junction.
	 *
	 * @remarks
	 * All candidates share the same position. Comparing their attribute residuals
	 * keeps the best available normal, UV and color combination. An unlocked
	 * destination with a single row needs no search.
	 *
	 * @param row - Source row whose accumulated constraints are evaluated.
	 * @param target - Starting row at the destination point.
	 * @returns The destination row with the smallest appearance error.
	 */
	#closestRow(row: number, target: number): number {
		const { indices, points, head, next } = this.#mesh;
		if (!this.#mesh.split[points[target]] && !this.#mesh.locked[points[target]]) {
			return target;
		}

		let best = Infinity;
		let result = target;
		for (let i = head[points[target]]; i >= 0; i = next[i]) {
			const cost = this.#appearance.error(row, indices[i]);
			if (cost < best) {
				best = cost;
				result = indices[i];
			}
		}

		return result;
	}

	/**
	 * @private
	 *
	 * Selects independent moves and transfers their accumulated constraints.
	 *
	 * @remarks
	 * Candidates are considered in increasing cost order. The pass defers more
	 * expensive moves until adjacency has been rebuilt, because a cheaper edge
	 * can become available nearby. Each accepted point blocks its neighborhood,
	 * and each source attribute row contributes to its destination only once.
	 *
	 * @param order - Candidate point keys sorted by collapse cost.
	 * @param target - Desired number of surviving triangle indices.
	 */
	#collapse(order: Uint32Array, target: number): void {
		const { head, next, indices, points, border } = this.#mesh;
		const blocked = this.#blocked.fill(0);
		const replacement = this.#replacement.fill(0);
		let remaining = this.#length;
		// Defer the costliest moves until we know what remains available after
		// rebuilding adjacency. This avoids spending the error budget up front.
		const needed = Math.ceil((remaining - target) / INTERIOR_INDICES);
		const cut = this.#cost[order[Math.min(order.length >>> 1, needed)]];
		for (const from of order) {
			if (this.#cost[from] > cut) {
				break;
			}
			const edge = this.#edge[from];
			const first = border?.[from];
			const b = first ? edge : indices[following(edge)];
			const to = points[b];
			if (blocked[from] || blocked[to]) {
				continue;
			}

			const reverse = first ? -1 : this.#mesh.reverse[edge];
			if (first) {
				blocked[points[indices[preceding(first - 1)]]] = 1;
			}
			for (let i = head[from]; i >= 0; i = next[i]) {
				blocked[points[indices[following(i)]]] = 1;
			}

			blocked[from] = 1;
			this.#surface.merge(from, to);
			this.#motion?.merge(from, to);
			for (let i = head[from]; i >= 0; i = next[i]) {
				const row = indices[i];
				if (replacement[row]) {
					continue;
				}

				const dest =
					first || row === indices[edge]
						? b
						: row === indices[reverse]
							? indices[preceding(reverse)]
							: this.#closestRow(row, b);
				replacement[row] = dest + 1;
				this.#appearance.merge(row, dest);
			}

			remaining -= first ? TRIANGLE_SIZE : INTERIOR_INDICES;
			if (remaining <= target || remaining <= TRIANGLE_SIZE) {
				break;
			}
		}
	}

	/**
	 * @private
	 *
	 * Rewrites the active triangle list in place using the batch's row replacements.
	 *
	 * @remarks
	 * Faces with two corners at the same geometric point disappear even when
	 * those corners have different attribute rows. Surviving faces keep their
	 * relative order and winding. The new active length bounds the next rebuild.
	 */
	#compact(): void {
		const { indices, points } = this.#mesh;
		const move = this.#replacement;
		let length = 0;
		for (let i = 0, end = this.#length; i < end; i += TRIANGLE_SIZE) {
			const a = indices[i];
			const b = indices[i + 1];
			const c = indices[i + 2];
			const x = move[a] ? move[a] - 1 : a;
			const y = move[b] ? move[b] - 1 : b;
			const z = move[c] ? move[c] - 1 : c;

			if (points[x] !== points[y] && points[y] !== points[z] && points[z] !== points[x]) {
				indices[length++] = x;
				indices[length++] = y;
				indices[length++] = z;
			}
		}

		this.#length = length;
	}
}
