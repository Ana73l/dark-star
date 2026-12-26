import { assert } from '@dark-star/ecs';
import { classifyFrustumBounds } from '@dark-star/spatial';

import type { ClipStorage } from '../animation/animation-clips.resource';
import { INSTANCE_POSITION_FLOATS } from '../graphics/frame';
import type { InstanceLayout } from '../graphics/instance-layout';
import { ALL_PLANES, OUTSIDE_FRUSTUM } from '../matrix';
import type { MeshRows } from '../renderer.resource';
import { countMirrored, mirrored, writeAttributes, writePageAttributes } from './instance-attributes';
import type { ModelSelection } from './mesh-pages';
import { meshInFrustum } from './mesh-visibility';
import { PageBounds, pageLod, projectedModel } from './page-visibility';

/** Each page describes a contiguous slice of candidate rows, or the whole ECS page. */
export const Range = {
	Table: 0,
	Page: 1,
	Start: 2,
	End: 3,
	RowStart: 4,
	Membership: 5,
	Source: 6,
	Asset: 7,
	Radius: 8,
	/** Selection result. -1 rejects the page, 0 uses chosen per row, positive values draw a single model. */
	Model: 9,
	Receiver: 10,
	Size: 11
} as const;
export const Stat = { Count: 0, Attributes: 1, Tinted: 2, Mirrored: 3, Size: 4 } as const;
export const State = { Changed: 0, Pages: 1, Layers: 2, Capture: 3, Size: 4 } as const;

/** View-space depth coefficients followed by the viewport's projection scale. */
export const Projection = { X: 0, Y: 1, Z: 2, Offset: 3, Pixels: 4, Perspective: 5, Size: 6 } as const;

/** Shared columns for one camera and one mobility class. */
export interface InstanceLayer {
	state: Uint32Array;
	planes: Float32Array;
	eye: Float32Array;
	projection: Float64Array;
	ranges: Float64Array;
	/** Only partially visible pages need an explicit list of row indices. */
	rows: Uint32Array;
	/** Dense model index per candidate, with zero reserved for rejected rows. */
	chosen: Uint8Array | Uint16Array | Uint32Array;
	/** On transition only, model offsets followed by (source page, ECS row) per packed slot. */
	owners?: Uint32Array;
	counts: Uint32Array;
	/** First instance for each model in the position stream. */
	offsets: Uint32Array;
	/** Float offsets into the variable-width attribute stream for each model. */
	attributeOffsets: Uint32Array;
	totals: Uint32Array;
	/** Index of the position/attribute pair for each model. Pair zero is staging. */
	targets: Uint32Array;
	streams: Float32Array[];
}

/** Only replaced buffers and numeric model selections are published to workers. */
export interface InstanceWork {
	parts: Uint32Array;
	selections: ModelSelection[];
	layouts: InstanceLayout[];
	layers: InstanceLayer[];
}

/**
 * Owns disjoint page ranges during selection and disjoint model ranges during packing.
 * The two passes resolve the same read-only mesh query on the executing thread.
 * A prefix sum between passes turns each private count into a write cursor.
 */
export class InstancePartition {
	readonly #bounds = new PageBounds();

	public constructor(
		private readonly work: InstanceWork,
		private readonly index: number
	) {}

	/** Test oriented mesh bounds and render layers after broad-phase rejection. */
	public count(meshes: MeshRows): void {
		const { layers, selections, parts } = this.work;
		this.#bounds.begin();
		for (let index = 0; index < layers.length; index++) {
			const layer = layers[index];
			const { state, planes, eye, projection, counts, chosen, rows, ranges } = layer;
			if (!state[State.Changed]) {
				continue;
			}

			const base = this.index * layer.totals.length;
			const mask = state[State.Layers];
			counts.fill(0, base, base + layer.totals.length);
			const pages = state[State.Pages];
			const first = Math.floor(pages * this.index / parts[0]);
			const limit = Math.floor(pages * (this.index + 1) / parts[0]);
			for (let p = first * Range.Size; p < limit * Range.Size; p += Range.Size) {
				const page = meshes.getPage(
					ranges[p + Range.Table],
					ranges[p + Range.Page],
					ranges[p + Range.Membership]
				);
				assert(page, 'Mesh page changed during instance selection');
				const [, mesh, position, rotation, scale, tint, masks] = page;
				const { x, y, z } = position;
				const ids = mesh.asset;
				const rowStart = ranges[p + Range.RowStart];
				const start = ranges[p + Range.Start];
				const end = ranges[p + Range.End];
				const attributes = !!(rotation || scale || tint);
				const asset = ranges[p + Range.Asset];
				const common = asset >= 0 ? selections[asset] : undefined;
				ranges[p + Range.Model] = -1;
				if (asset >= 0 && !common) {
					continue;
				}

				// A sparse spatial result already identifies individual candidates.
				// Only scan contiguous pages, where one box can replace many tests.
				const length = end - start;
				let planesLeft = ALL_PLANES;
				let model = common && !common.alternatives.length ? common.base : 0;
				if (rowStart < 0 && length >= 32) {
					const key = layers.length > 2 ? ranges[p + Range.Source] * 2 + (index & 1) : -1;
					const bounds = this.#bounds.measure(position, length, ranges[p + Range.Radius], planes, key);
					if (bounds) {
						planesLeft = classifyFrustumBounds(planes, bounds);
						if (planesLeft === OUTSIDE_FRUSTUM) {
							continue;
						}
						if (common && !model) {
							const level = pageLod(bounds, eye, common);
							if (level >= 0) {
								model = level ? common.alternatives[level - 1].model : common.base;
							}
						}
					}
				}

				if (model && !planesLeft && !masks) {
					ranges[p + Range.Model] = model;
					const slot = base + (model - 1) * Stat.Size;
					counts[slot + Stat.Count] += length;
					if (attributes) {
						counts[slot + Stat.Attributes] += length;
						if (tint) {
							counts[slot + Stat.Tinted] += length;
						}
						if (scale) {
							counts[slot + Stat.Mirrored] += countMirrored(scale, length);
						}
					}
					continue;
				}

				ranges[p + Range.Model] = 0;
				for (let i = start; i < end; i++) {
					const row = rowStart < 0 ? i - start : rows[rowStart + i - start];
					const selection = common ?? selections[ids[row]];
					if (!selection || (masks && !(masks.mask[row] & mask))) {
						chosen[i] = 0;
						continue;
					}

					const px = x[row];
					const py = y[row];
					const pz = z[row];
					const size = scale && (planesLeft || selection.projected)
						? Math.max(Math.abs(scale.x[row]), Math.abs(scale.y[row]), Math.abs(scale.z[row]))
						: 1;
					if (planesLeft && !meshInFrustum(
						planes, planesLeft, px, py, pz, selection.radius * size,
						selection.bounds, rotation, scale, row
					)) {
						chosen[i] = 0;
						continue;
					}

					let selected = model || selection.base;
					if (selection.projected) {
						const depth = projection[Projection.Perspective]
							? projection[Projection.X] * px + projection[Projection.Y] * py +
								projection[Projection.Z] * pz + projection[Projection.Offset]
							: undefined;
						selected = projectedModel(
							selection, chosen[i] || undefined, selection.baseRadius * size,
							projection[Projection.Pixels], depth
						);
					} else if (!model && selection.alternatives.length) {
						const dx = px - eye[0];
						const dy = py - eye[1];
						const dz = pz - eye[2];
						const distance = dx * dx + dy * dy + dz * dz;
						for (const level of selection.alternatives) {
							if (distance < level.threshold) {
								break;
							}
							selected = level.model;
						}
					}

					chosen[i] = selected;
					const slot = base + (selected - 1) * Stat.Size;
					counts[slot + Stat.Count]++;
					if (attributes) {
						counts[slot + Stat.Attributes]++;
						counts[slot + Stat.Tinted] += Number(!!tint);
						if (scale && mirrored(scale.x[row], scale.y[row], scale.z[row])) {
							counts[slot + Stat.Mirrored]++;
						}
					}
				}
			}
		}
	}

	/** Pack each accepted instance once, in page order within its model. */
	public pack(meshes: MeshRows, clips?: ClipStorage, now = 0): void {
		const { layers, parts, layouts } = this.work;
		for (const layer of layers) {
			const { state, ranges, rows, chosen, counts, offsets, attributeOffsets, targets, streams } = layer;
			if (!state[State.Changed]) {
				continue;
			}

			const owners = state[State.Capture] ? layer.owners : undefined;
			const pages = state[State.Pages];
			const base = this.index * layer.totals.length;
			const first = Math.floor(pages * this.index / parts[0]);
			const limit = Math.floor(pages * (this.index + 1) / parts[0]);
			for (let p = first * Range.Size; p < limit * Range.Size; p += Range.Size) {
				const page = meshes.getPage(
					ranges[p + Range.Table],
					ranges[p + Range.Page],
					ranges[p + Range.Membership]
				);
				assert(page, 'Mesh page changed during instance packing');
				const common = ranges[p + Range.Model];
				if (common < 0) {
					continue;
				}
				const { x, y, z } = page[2];
				const rotation = page[3];
				const scale = page[4];
				const tint = page[5];
				const receives = !!ranges[p + Range.Receiver];
				const rowStart = ranges[p + Range.RowStart];
				const start = ranges[p + Range.Start];
				const end = ranges[p + Range.End];
				if (common > 0) {
					const index = common - 1;
					const cursor = base + index * Stat.Size;
					const slot = counts[cursor];
					const length = end - start;
					counts[cursor] += length;
					const target = targets[index];
					const positions = streams[target];
					let k = (offsets[index] + slot) * INSTANCE_POSITION_FLOATS;
					for (let row = 0; row < length; row++) {
						positions[k++] = x[row];
						positions[k++] = y[row];
						positions[k++] = z[row];
					}

					if (owners) {
						let owner = owners[index] + slot * 2;
						const source = ranges[p + Range.Source];
						for (let row = 0; row < length; row++) {
							owners[owner++] = source;
							owners[owner++] = row;
						}
					}
					const layout = layouts[index];
					if (layout.stride) {
						const offset = attributeOffsets[index] + slot * layout.stride;
						writePageAttributes(
							streams[target + 1], offset, length, layout, rotation, scale, tint, receives,
							page[7], ranges[p + Range.Asset], clips, now
						);
					}
					continue;
				}

				for (let i = start; i < end; i++) {
					const model = chosen[i];
					if (!model) {
						continue;
					}
					const row = rowStart < 0 ? i - start : rows[rowStart + i - start];
					const target = targets[model - 1];
					const positions = streams[target];
					const attributes = streams[target + 1];
					const slot = counts[base + (model - 1) * Stat.Size + Stat.Count]++;
					if (owners) {
						const owner = owners[model - 1] + slot * 2;
						owners[owner] = ranges[p + Range.Source];
						owners[owner + 1] = row;
					}

					const destination = offsets[model - 1] + slot;
					const k = destination * INSTANCE_POSITION_FLOATS;
					positions[k] = x[row];
					positions[k + 1] = y[row];
					positions[k + 2] = z[row];

					const layout = layouts[model - 1];
					const a = attributeOffsets[model - 1] + slot * layout.stride;
					if (layout.stride) {
						writeAttributes(
							attributes, a, layout, rotation, scale, tint, row, receives,
							page[7], page[1].asset[row], clips, now
						);
					}
				}
			}
		}
	}
}
