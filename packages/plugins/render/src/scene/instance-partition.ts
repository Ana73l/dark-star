import { assert } from '@dark-star/ecs';
import { classifyFrustumBounds, sphereInFrustum } from '@dark-star/spatial';

import { INSTANCE_POSITION_FLOATS } from '../graphics/frame';
import type { InstanceLayout } from '../graphics/instance-layout';
import { ALL_PLANES, OUTSIDE_FRUSTUM } from '../matrix';
import type { MeshRows } from '../renderer.resource';
import type { ModelSelection } from './mesh-pages';
import { PageBounds, pageLod } from './page-visibility';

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
	Size: 10
} as const;
export const Stat = { Count: 0, Attributes: 1, Tinted: 2, Mirrored: 3, Size: 4 } as const;
export const State = { Changed: 0, Pages: 1, Layers: 2, Capture: 3, Size: 4 } as const;

/** Shared columns for one camera and one mobility class. */
export interface InstanceLayer {
	state: Uint32Array;
	planes: Float32Array;
	eye: Float32Array;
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

export const mirrored = (x: number, y: number, z: number): boolean => (x < 0 !== y < 0) !== z < 0;
export const ZERO_SCALE_FALLBACK = 1e-8;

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

	/** Test exact mesh spheres and render layers after broad-phase rejection. */
	public count(meshes: MeshRows): void {
		const { layers, selections, parts } = this.work;
		this.#bounds.begin();
		for (let index = 0; index < layers.length; index++) {
			const layer = layers[index];
			const { state, planes, eye, counts, chosen, rows, ranges } = layer;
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
							let flipped = 0;
							for (let row = 0; row < length; row++) {
								flipped += Number(mirrored(scale.x[row], scale.y[row], scale.z[row]));
							}
							counts[slot + Stat.Mirrored] += flipped;
						}
					}
					continue;
				}

				ranges[p + Range.Model] = 0;
				for (let i = start; i < end; i++) {
					const row = rowStart < 0 ? i - start : rows[rowStart + i - start];
					const selection = common ?? selections[ids[row]];
					chosen[i] = 0;
					if (!selection || (masks && !(masks.mask[row] & mask))) {
						continue;
					}

					const px = x[row];
					const py = y[row];
					const pz = z[row];
					if (planesLeft) {
						const radius = scale
							? selection.radius * Math.max(Math.abs(scale.x[row]), Math.abs(scale.y[row]), Math.abs(scale.z[row]))
							: selection.radius;
						if (!sphereInFrustum(planes, planesLeft, px, py, pz, radius)) {
							continue;
						}
					}

					let selected = model || selection.base;
					if (!model && selection.alternatives.length) {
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
	public pack(meshes: MeshRows): void {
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
				const position = page[2];
				const { x, y, z } = position;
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
						const attributes = streams[target + 1];
						let a = attributeOffsets[index] + slot * layout.stride;
						for (let row = 0; row < length; row++) {
							writeAttributes(attributes, a, layout, page, row);
							a += layout.stride;
						}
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
						writeAttributes(attributes, a, layout, page, row);
					}
				}
			}
		}
	}
}

/** A model shared by different archetypes can require defaults for missing columns. */
function writeAttributes(
	attributes: Float32Array,
	a: number,
	layout: InstanceLayout,
	page: NonNullable<ReturnType<MeshRows['getPage']>>,
	row: number
): void {
	const rotation = page[3];
	const scale = page[4];
	const tint = page[5];
	if (layout.rotation >= 0) {
		attributes[a] = rotation?.x[row] ?? 0;
		attributes[a + 1] = rotation?.y[row] ?? 0;
		attributes[a + 2] = rotation?.z[row] ?? 0;
		attributes[a + 3] = rotation?.w[row] ?? 1;
	}
	if (layout.scale >= 0) {
		const offset = a + layout.scale;
		attributes[offset] = scale ? scale.x[row] || ZERO_SCALE_FALLBACK : 1;
		attributes[offset + 1] = scale ? scale.y[row] || ZERO_SCALE_FALLBACK : 1;
		attributes[offset + 2] = scale ? scale.z[row] || ZERO_SCALE_FALLBACK : 1;
	}
	if (layout.tint >= 0) {
		const offset = a + layout.tint;
		attributes[offset] = tint?.r[row] ?? 1;
		attributes[offset + 1] = tint?.g[row] ?? 1;
		attributes[offset + 2] = tint?.b[row] ?? 1;
		if (layout.tintWidth === 4) {
			attributes[offset + 3] = tint?.a[row] ?? 1;
		}
	}
}
