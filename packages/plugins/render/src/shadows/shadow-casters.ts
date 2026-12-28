import type { FrustumPages3 } from '@dark-star/spatial';

import { createBatch, markInstanceRange, type ModelBatch } from '../graphics/frame';
import { animatedLayout, fullLayout } from '../graphics/instance-layout';
import { ALL_PLANES } from '../matrix';
import type { ModelAsset } from '../model';
import type { CameraView } from '../scene/camera-view';
import { mirrored, writeAttributes } from '../scene/instance-attributes';
import type { MeshPage, MeshPages } from '../scene/mesh-pages';
import { meshInFrustum } from '../scene/mesh-visibility';
import { projectedModel } from '../scene/page-visibility';

import type { ShadowCascade } from './directional-shadows';
import type { ReceiverFootprint } from './receiver-footprint';

/** Compact instances for one light-space frustum. Camera visibility never limits this list. */
export class ShadowCasters {
	public readonly batches: ModelBatch[] = [];
	/** First new instance in each batch when extending an existing depth map. */
	public readonly starts: number[] = [];
	readonly #models = new Map<ModelAsset, ModelBatch>();

	public release(model: ModelAsset): void {
		this.#models.delete(model);
	}

	/**
	 * Select detail from the light's sampling density. A projected threshold
	 * compares directly with the caster's diameter in texels. Distance levels
	 * use one equivalent viewing distance for the entire orthographic light map,
	 * so walking past a tree cannot change the shadow it casts onto the path.
	 * When extending fixed coverage, append only casters outside the previous
	 * footprint. Keep the full batch available for a new GPU depth attachment.
	 *
	 * @returns Whether this pass needs to draw new rows or clear an old layer.
	 */
	public collect(
		source: MeshPages,
		pages: MeshPage[],
		cascade: ShadowCascade,
		camera: CameraView,
		size: number,
		hits?: FrustumPages3,
		receivers = cascade.receivers,
		previous?: ReceiverFootprint
	): boolean {
		const hadCasters = this.batches.length > 0;
		if (previous) {
			for (const batch of this.batches) {
				this.starts[batch.activeIndex] = batch.count;
			}
		} else {
			for (const batch of this.batches) {
				batch.count = batch.attributeCount = batch.mirroredCount = batch.tintedCount = 0;
			}
			this.batches.length = 0;
		}

		const pixels = (2 * size) / cascade.diameter;
		const distanceSquared = cascade.lodDistance * cascade.lodDistance;

		for (const page of pages) {
			if (!page.casts) {
				continue;
			}
			const match = hits?.findPage(
				page.tableId,
				page.pageId,
				page.count,
				page.revisions[0],
				page.maxRadius
			);
			if (match === -1) {
				continue;
			}
			const subset = hits && match !== undefined && !hits.wholePages[match];
			const first = subset ? hits.offsets[match] : 0;
			const end = subset ? hits.offsets[match + 1] : page.count;
			const { position, rotation, scale, layers, ids } = page;
			for (let i = first; i < end; i++) {
				const row = subset ? hits.rows[i] : i;
				const selection = source.selections[ids[row]];
				if (!selection || (layers && !(layers[row] & camera.layers)) || !camera.layers) {
					continue;
				}

				const x = position.x[row];
				const y = position.y[row];
				const z = position.z[row];
				const factor = scale
					? Math.max(
							Math.abs(scale.x[row]),
							Math.abs(scale.y[row]),
							Math.abs(scale.z[row])
						)
					: 1;
				const radius = selection.radius * factor;
				if (
					!meshInFrustum(cascade.planes, ALL_PLANES, x, y, z, radius, selection.bounds, rotation, scale, row) ||
					!receivers.intersects(x, y, z, radius, selection.bounds, rotation, scale, row) ||
					previous?.intersects(x, y, z, radius, selection.bounds, rotation, scale, row)
				) {
					continue;
				}

				let model = selection.base;
				if (selection.projected) {
					model = projectedModel(
						selection,
						undefined,
						selection.baseRadius * factor,
						pixels
					);
				} else if (selection.alternatives.length) {
					for (const level of selection.alternatives) {
						if (distanceSquared < level.threshold) {
							break;
						}
						model = level.model;
					}
				}

				this.#append(source, model - 1, page, row, x, y, z);
			}
		}

		let dirty = !previous && hadCasters;
		for (const batch of this.batches) {
			const start = this.starts[batch.activeIndex];
			if (start < batch.count) {
				markInstanceRange(batch.positions, start * 3, batch.count * 3);
				markInstanceRange(batch.attributes, start * batch.layout.stride, batch.count * batch.layout.stride);
				dirty = true;
			}
		}

		return dirty;
	}

	/**
	 * Pack a surviving caster and classify its transform for the depth shader.
	 *
	 * @remarks
	 * Pages with different component sets can contribute to one model batch.
	 * Count mirrored scales after culling so a uniform batch can use hardware
	 * face culling. Only tint alpha can affect a cutout's shadow, so RGB-only
	 * changes leave the untinted shader available.
	 */
	#append(source: MeshPages, model: number, page: MeshPage, row: number, x: number, y: number, z: number): void {
		const asset = source.models[model];
		let batch = this.#models.get(asset);
		if (!batch) {
			batch = createBatch(asset);
			batch.layout = source.layouts[model].animation >= 0 ? animatedLayout : fullLayout;
			this.#models.set(asset, batch);
		}
		if (!batch.count) {
			batch.activeIndex = this.batches.length;
			this.starts[batch.activeIndex] = 0;
			this.batches.push(batch);
		}
		const { rotation, scale, tint } = page;
		const tinted = tint !== undefined && tint.a[row] !== 1;
		if (rotation || scale || tinted) {
			batch.attributeCount++;
		}
		if (scale && mirrored(scale.x[row], scale.y[row], scale.z[row])) {
			batch.mirroredCount++;
		}
		batch.tintedCount += Number(tinted);

		const index = batch.count++;
		const { positions, attributes } = batch;
		const stride = batch.layout.stride;
		if (attributes.data.length <= index * stride) {
			const capacity = Math.max(32, index * 2);
			const next = new Float32Array(capacity * 3);
			next.set(positions.data);
			positions.data = next;
			const values = new Float32Array(capacity * stride);
			values.set(attributes.data);
			attributes.data = values;
		}
		positions.data[index * 3] = x;
		positions.data[index * 3 + 1] = y;
		positions.data[index * 3 + 2] = z;
		writeAttributes(
			attributes.data,
			index * stride,
			batch.layout,
			rotation,
			scale,
			tint,
			row,
			false,
			page.animation,
			page.ids[row],
			source.clips,
			source.now
		);
	}
}
