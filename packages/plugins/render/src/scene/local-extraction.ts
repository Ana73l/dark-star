import { classifyFrustumBounds, type FrustumPages3 } from '@dark-star/spatial';

import { INSTANCE_POSITION_FLOATS, type ModelBatch } from '../graphics/frame';
import type { InstanceLayout } from '../graphics/instance-layout';
import { ALL_PLANES, OUTSIDE_FRUSTUM } from '../matrix';
import { countMirrored, mirrored, writeAttributes, writePageAttributes } from './instance-attributes';
import { Stat } from './instance-partition';
import { ALL_ATTRIBUTES, Change, type MeshPage, type MeshPages } from './mesh-pages';
import { meshInFrustum } from './mesh-visibility';
import { PageBounds, pageLod } from './page-visibility';

// Below this size the cost of switching layouts can outweigh a shorter row scan.
const MIN_ROWS = 65_536;
const ENTER_DIRTY = 0.5;
const EXIT_DIRTY = 0.25;
const ENTER_CANDIDATES = 0.125;
const EXIT_CANDIDATES = 0.25;
const MIN_PAGE_ROWS = 32;
const MIN_CAPACITY = 16;

/**
 * Compare the cost of touching changed pages with rebuilding a camera's packed rows.
 *
 * A partial index can omit entire archetypes. Count every uncovered row as a
 * candidate, including pages whose membership or mesh padding has changed.
 * Distinct entry and exit thresholds keep small camera movements from repeatedly
 * discarding the incremental slot map.
 */
export const preferLocalPacking = (
	source: MeshPages,
	hits: FrustumPages3,
	refresh: boolean,
	compact: boolean
): boolean => {
	// Projected LOD needs the previous model choice for each visible row.
	if (source.projected) {
		return false;
	}

	const includeFixed = refresh || source.fixed.changed;
	const rebuild = includeFixed ? source.count : source.moving.count;
	const touched = refresh ? rebuild : source.dirtyCount;
	if (rebuild < MIN_ROWS || touched < rebuild * (compact ? EXIT_DIRTY : ENTER_DIRTY)) {
		return false;
	}

	let remaining = touched * (compact ? EXIT_CANDIDATES : ENTER_CANDIDATES);
	for (const page of source.pages.values()) {
		if (page.fixed && !includeFixed) {
			continue;
		}

		const match = hits.findPage(page.tableId, page.pageId, page.count, page.revisions[0], page.maxRadius);
		if (match === -1) {
			continue;
		}

		if (match !== undefined && hits.wholePages[match] && page.uniformAsset >= 0) {
			// A uniform page can resolve distance LOD once. Without LOD, packing
			// pays off when both streams need rewriting. Retained slots let
			// position-only updates skip the attribute upload entirely.
			const rewriteBoth = (page.dirty & Change.Position) && (page.dirty & ALL_ATTRIBUTES);
			if (
				source.selections[page.uniformAsset]?.alternatives.length ||
				(rewriteBoth && !page.layers && page.count >= MIN_PAGE_ROWS)
			) {
				continue;
			}
		}

		remaining -= match === undefined || hits.wholePages[match]
			? page.count
			: hits.offsets[match + 1] - hits.offsets[match];
		if (remaining < 0) {
			return false;
		}
	}

	return true;
};

/**
 * Writes selected rows directly into the camera's model batches on the main thread.
 * Each batch keeps stationary rows first. Moving rows start at the cached prefix
 * length, so they can be replaced without re-uploading unchanged static data.
 *
 * @remarks
 * Only per-model counters persist alongside the normal upload allocations. There
 * is no per-row selection array, temporary copy of the scene or worker dispatch.
 */
export class LocalExtraction {
	public fixed = new Uint32Array(0);
	public moving = new Uint32Array(0);

	readonly #bounds = new PageBounds();
	readonly #batches: (ModelBatch | undefined)[] = [];

	public constructor(private readonly resolve: (index: number) => ModelBatch) {}

	/** Rebuild changed layers in page order, preserving the prefix across buffer growth. */
	public pack(
		source: MeshPages,
		refresh: boolean,
		planes: Float32Array,
		mask: number,
		eye: Float32Array | undefined,
		hits: FrustumPages3
	): void {
		const length = source.models.length * Stat.Size;
		if (this.fixed.length !== length) {
			this.fixed = new Uint32Array(length);
			this.moving = new Uint32Array(length);
		}

		if (refresh) {
			this.fixed.fill(0);
			for (const page of source.fixed.pages) {
				this.#packPage(page, source, this.fixed, planes, mask, eye, hits);
			}
		}

		this.moving.fill(0);
		for (const page of source.moving.pages) {
			this.#packPage(page, source, this.moving, planes, mask, eye, hits);
		}

		// Model indices can be reassigned on unload. Keep the allocated slots only.
		this.#batches.fill(undefined);
	}

	/** Whole pages can share a bounds and distance test. Partial hits need per-mesh bounds. */
	#packPage(
		page: MeshPage,
		source: MeshPages,
		totals: Uint32Array,
		planes: Float32Array,
		mask: number,
		eye: Float32Array | undefined,
		hits: FrustumPages3
	): void {
		const match = hits.findPage(page.tableId, page.pageId, page.count, page.revisions[0], page.maxRadius);
		if (match === -1) {
			return;
		}

		const { position, rotation, scale, tint, layers, ids, uniformAsset } = page;
		const { x, y, z } = position;
		const { selections, layouts } = source;
		const common = uniformAsset >= 0 ? selections[uniformAsset] : undefined;
		if (uniformAsset >= 0 && !common) {
			return;
		}

		const partial = match !== undefined && !hits.wholePages[match];
		const start = partial ? hits.offsets[match] : 0;
		const end = partial ? hits.offsets[match + 1] : page.count;
		const detailed = !!(rotation || scale || tint);
		let model = common && !common.alternatives.length ? common.base : 0;
		let remaining = ALL_PLANES;
		if (!partial && page.count >= MIN_PAGE_ROWS) {
			const bounds = this.#bounds.measure(position, page.count, page.maxRadius, planes, -1);
			if (bounds) {
				remaining = classifyFrustumBounds(planes, bounds);
				if (remaining === OUTSIDE_FRUSTUM) {
					return;
				}

				if (common && !model) {
					const level = pageLod(bounds, eye, common);
					if (level >= 0) {
						model = level ? common.alternatives[level - 1].model : common.base;
					}
				}
			}
		}

		if (model && !remaining && !layers) {
			this.#appendPage(page, model, totals, layouts[model - 1], source);

			return;
		}

		for (let i = start; i < end; i++) {
			const row = partial ? hits.rows[i] : i;
			const selection = common ?? selections[ids[row]];
			if (!selection || (layers && !(layers[row] & mask))) {
				continue;
			}

			const px = x[row];
			const py = y[row];
			const pz = z[row];
			if (remaining) {
				const radius = scale
					? selection.radius * Math.max(Math.abs(scale.x[row]), Math.abs(scale.y[row]), Math.abs(scale.z[row]))
					: selection.radius;
				if (!meshInFrustum(planes, remaining, px, py, pz, radius, selection.bounds, rotation, scale, row)) {
					continue;
				}
			}

			let selected = model || selection.base;
			if (!model && selection.alternatives.length) {
				const dx = px - (eye?.[0] ?? 0);
				const dy = py - (eye?.[1] ?? 0);
				const dz = pz - (eye?.[2] ?? 0);
				const distance = dx * dx + dy * dy + dz * dz;
				for (const level of selection.alternatives) {
					if (distance < level.threshold) {
						break;
					}
					selected = level.model;
				}
			}

			const index = selected - 1;
			const batch = this.#batches[index] ??= this.resolve(selected);
			const layout = layouts[index];
			const base = index * Stat.Size;
			const slot = (page.fixed ? 0 : this.fixed[base]) + totals[base]++;
			const k = slot * INSTANCE_POSITION_FLOATS;
			if (
				k >= batch.positions.data.length ||
				(!slot && (batch.layout !== layout || batch.attributes.data.length < layout.stride))
			) {
				this.#reserve(batch, layout, slot, slot + 1);
			}

			const positions = batch.positions.data;
			positions[k] = px;
			positions[k + 1] = py;
			positions[k + 2] = pz;
			if (layout.stride) {
				writeAttributes(
					batch.attributes.data, slot * layout.stride, layout, rotation, scale, tint, row,
					page.receives, page.animation, ids[row], source.clips, source.now
				);
			}
			if (detailed) {
				totals[base + Stat.Attributes]++;
				totals[base + Stat.Tinted] += Number(!!tint);
				if (scale && mirrored(scale.x[row], scale.y[row], scale.z[row])) {
					totals[base + Stat.Mirrored]++;
				}
			}
		}
	}

	/** Reserve a contiguous run once when the entire page shares a visible model. */
	#appendPage(page: MeshPage, model: number, totals: Uint32Array, layout: InstanceLayout, source: MeshPages): void {
		const index = model - 1;
		const batch = this.#batches[index] ??= this.resolve(model);
		const base = index * Stat.Size;
		const start = (page.fixed ? 0 : this.fixed[base]) + totals[base];
		const { count, position, rotation, scale, tint } = page;
		const end = start + count;
		if (
			end * INSTANCE_POSITION_FLOATS > batch.positions.data.length ||
			(!start && (batch.layout !== layout || batch.attributes.data.length < layout.stride))
		) {
			this.#reserve(batch, layout, start, end);
		}

		totals[base] += count;
		if (rotation || scale || tint) {
			totals[base + Stat.Attributes] += count;
			if (tint) {
				totals[base + Stat.Tinted] += count;
			}
		}

		const { x, y, z } = position;
		const positions = batch.positions.data;
		let k = start * INSTANCE_POSITION_FLOATS;
		for (let row = 0; row < count; row++) {
			positions[k++] = x[row];
			positions[k++] = y[row];
			positions[k++] = z[row];
		}

		if (layout.stride) {
			writePageAttributes(
				batch.attributes.data, start * layout.stride, count, layout, rotation, scale, tint,
				page.receives, page.animation, page.uniformAsset, source.clips, source.now
			);
		}
		if (scale) {
			totals[base + Stat.Mirrored] += countMirrored(scale, count);
		}
	}

	/** The backend takes ownership of replacement streams on its next successful upload. */
	#reserve(batch: ModelBatch, layout: InstanceLayout, used: number, required: number): void {
		const { positions, attributes } = batch;
		let capacity = positions.data.length / INSTANCE_POSITION_FLOATS;
		if (required > capacity) {
			capacity = Math.max(MIN_CAPACITY, 2 ** Math.ceil(Math.log2(required)));
			const next = new Float32Array(capacity * INSTANCE_POSITION_FLOATS);
			next.set(positions.data.subarray(0, used * INSTANCE_POSITION_FLOATS));
			positions.data = next;
		}

		const data = new Float32Array(capacity * layout.stride);
		if (used) {
			data.set(attributes.data.subarray(0, used * layout.stride));
		}
		attributes.data = data;
	}
}
