import { sphereInFrustum, type FrustumPages3 } from '@dark-star/spatial';

import {
	createBatch,
	markInstanceRange,
	ViewUniformOffset,
	type ModelBatch
} from '../graphics/frame';
import { animatedLayout, fullLayout } from '../graphics/instance-layout';
import { ALL_PLANES } from '../matrix';
import type { ModelAsset } from '../model';
import type { CameraView } from '../scene/camera-view';
import { writeAttributes } from '../scene/instance-attributes';
import type { MeshPage, MeshPages } from '../scene/mesh-pages';
import { projectedModel } from '../scene/page-visibility';

import type { ShadowCascade } from './directional-shadows';

/** Compact instances for one light-space frustum. Camera visibility never limits this list. */
export class ShadowCasters {
	public readonly batches: ModelBatch[] = [];
	readonly #models = new Map<ModelAsset, ModelBatch>();

	public release(model: ModelAsset): void {
		this.#models.delete(model);
	}

	/**
	 * Use the same conservative fallback as camera extraction for unindexed
	 * pages and stale coverage. Projected LODs depend on the diameter in map
	 * texels, while explicit distance levels retain their authored thresholds.
	 */
	public collect(
		source: MeshPages,
		pages: MeshPage[],
		cascade: ShadowCascade,
		camera: CameraView,
		size: number,
		hits?: FrustumPages3
	): void {
		for (const batch of this.batches) {
			batch.count = 0;
		}
		this.batches.length = 0;
		const eye = ViewUniformOffset.Eye;
		const pixels = (2 * size) / cascade.diameter;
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
			const { position, scale, layers, ids } = page;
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
					!sphereInFrustum(cascade.planes, ALL_PLANES, x, y, z, radius) ||
					!cascade.receivers.intersects(x, y, z, radius)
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
					const dx = x - camera.view[eye];
					const dy = y - camera.view[eye + 1];
					const dz = z - camera.view[eye + 2];
					const distance = dx * dx + dy * dy + dz * dz;
					for (const level of selection.alternatives) {
						if (distance < level.threshold) {
							break;
						}
						model = level.model;
					}
				}

				this.#append(source, model - 1, page, row, x, y, z);
			}
		}

		for (const batch of this.batches) {
			markInstanceRange(batch.positions, 0, batch.count * 3);
			markInstanceRange(batch.attributes, 0, batch.count * batch.layout.stride);
		}
	}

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
			this.batches.push(batch);
		}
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
			page.rotation,
			page.scale,
			page.tint,
			row,
			false,
			page.animation,
			page.ids[row],
			source.clips,
			source.now
		);
	}
}
