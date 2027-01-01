import type { EntityId } from '@dark-star/ecs';
import type { FrustumPages3, FrustumView3 } from '@dark-star/spatial';

import {
	INSTANCE_POSITION_FLOATS,
	VIEW_FLOATS,
	ViewUniformOffset,
	type TransparentDraw,
	type ViewFrame
} from '../graphics/frame';
import {
	cameraView,
	compose,
	containsFrustum,
	frustumPlanes,
	FRUSTUM_PLANE_FLOATS,
	identity,
	multiply,
	orthographic,
	perspective
} from '../matrix';
import type { ModelAsset } from '../model';
import type { CameraPage } from '../renderer.resource';
import type { DirectionalShadows } from '../shadows/directional-shadows';
import type { InstanceLayer } from './instance-partition';
import { OpaqueDepthOrder } from './opaque-depth-order';
import { SceneBatches, type LodProjection } from './scene-batches';
import { ViewSky } from './view-sky';

const ALL_RENDER_LAYERS = 0xffff_ffff;
const CAMERA_INPUTS = 14;
const QUERY_MARGIN = 0.02;

/** Stores the projection, visibility, and draw state for one active camera. */
export class CameraView implements ViewFrame, FrustumView3 {
	public shadows?: DirectionalShadows;
	public readonly sky: ViewSky;

	public readonly planes = new Float32Array(FRUSTUM_PLANE_FLOATS);
	public readonly view = new Float32Array(VIEW_FLOATS);
	public environmentFloats: number = ViewUniformOffset.FogLayers;
	public lightFloats = 0;
	public viewRevision = 0;
	public readonly transparent: TransparentDraw[] = [];
	public readonly opaqueOrder?: OpaqueDepthOrder;
	public x = 0;
	public y = 0;
	public width = 0;
	public height = 0;
	public order = 0;
	public clearRegion = false;
	public seen = 0;
	public instanceCapacityHint = 0;

	readonly #drawPool: TransparentDraw[] = [];
	#transparentRevision = -1;
	readonly #transparentAxis = new Float64Array(3).fill(NaN);
	readonly #cameraInputs = new Float64Array(CAMERA_INPUTS).fill(NaN);
	readonly #nextCameraInputs = new Float64Array(CAMERA_INPUTS);
	#cameraChanged = false;
	readonly #query = { planes: new Float64Array(FRUSTUM_PLANE_FLOATS), padding: -1 };
	readonly #camera = identity();
	readonly #eye = this.#camera.subarray(12, 15);
	readonly #viewMatrix = identity();
	readonly #lodProjection: LodProjection = {
		view: this.#viewMatrix,
		pixelsPerUnit: 0,
		perspective: false
	};
	readonly #projection = identity();
	readonly #viewProjection = identity();
	#viewLayers = ALL_RENDER_LAYERS;

	public constructor(
		public readonly entity: EntityId,
		public readonly scene: SceneBatches,
		depthOrder: boolean
	) {
		this.sky = new ViewSky(this.#camera, this.#projection);

		if (depthOrder) {
			this.opaqueOrder = new OpaqueDepthOrder();
		}
	}

	/** Skip the unused tail of the shared view buffer on both graphics backends. */
	public get viewFloats(): number {
		return Math.max(this.environmentFloats, this.lightFloats);
	}

	public get near(): number {
		return this.#cameraInputs[9];
	}

	public get far(): number {
		return this.#cameraInputs[10];
	}

	public get projection(): Float32Array {
		return this.#projection;
	}

	/** Expand the query by the largest indexed mesh radius from the previous frame. */
	public get padding(): number {
		return this.scene.padding;
	}

	public get particleCamera(): Float32Array {
		return this.#camera;
	}

	public get layers(): number {
		return this.#viewLayers;
	}

	public get changed(): boolean {
		return this.#cameraChanged;
	}

	/** Available before worker selection, including on viewport-only resizes. */
	public get lodProjection(): Readonly<LodProjection> {
		return this.#lodProjection;
	}

	public get batches(): SceneBatches['active'] {
		return this.scene.active;
	}

	public get dirtyBatches(): SceneBatches['dirty'] {
		return this.scene.dirty;
	}

	public get batchRevision(): number {
		return this.scene.batchRevision;
	}

	public updateCamera(page: CameraPage, row: number): void {
		const [, , positions, rotations, lens, ortho, layers] = page;
		const aspect = this.width / this.height;
		const x = positions.x[row];
		const y = positions.y[row];
		const z = positions.z[row];
		const layersMask = layers?.mask[row] ?? ALL_RENDER_LAYERS;
		const inputs = this.#nextCameraInputs;
		inputs[0] = aspect;
		inputs[1] = x;
		inputs[2] = y;
		inputs[3] = z;
		inputs[4] = rotations.x[row];
		inputs[5] = rotations.y[row];
		inputs[6] = rotations.z[row];
		inputs[7] = rotations.w[row];
		inputs[8] = lens?.fovY[row] ?? ortho!.height[row];
		inputs[9] = lens?.near[row] ?? ortho!.near[row];
		inputs[10] = lens?.far[row] ?? ortho!.far[row];
		inputs[11] = lens ? 1 : 0;
		inputs[12] = layersMask;
		inputs[13] = this.height;

		this.#cameraChanged = !this.#cameraInputs.every((value, index) => value === inputs[index]);
		if (!this.#cameraChanged) {
			return;
		}

		// Zooming in can leave a much wider query valid indefinitely. Start
		// with a tight candidate set whenever the projection changes.
		const previous = this.#cameraInputs;
		if (
			aspect !== previous[0] || inputs[8] !== previous[8] ||
			inputs[9] !== previous[9] || inputs[10] !== previous[10] || inputs[11] !== previous[11]
		) {
			this.#query.padding = -1;
		}

		compose(
			this.#camera,
			x,
			y,
			z,
			rotations.x[row],
			rotations.y[row],
			rotations.z[row],
			rotations.w[row]
		);
		cameraView(this.#viewMatrix, this.#camera);

		if (lens) {
			perspective(this.#projection, aspect, lens.fovY[row], lens.near[row], lens.far[row]);
		} else if (ortho) {
			orthographic(
				this.#projection,
				aspect,
				ortho.height[row],
				ortho.near[row],
				ortho.far[row]
			);
		}

		multiply(this.#viewProjection, this.#projection, this.#viewMatrix);
		this.#lodProjection.perspective = !!lens;
		this.#lodProjection.pixelsPerUnit = this.#projection[5] * this.height;
		frustumPlanes(this.planes, this.#viewProjection);
		this.view.set(this.#viewProjection);
		this.view[ViewUniformOffset.Eye] = x;
		this.view[ViewUniformOffset.Eye + 1] = y;
		this.view[ViewUniformOffset.Eye + 2] = z;
		// Orthographic rays start at different positions on the camera plane.
		this.view[ViewUniformOffset.Eye + 3] = lens ? 0 : 1;
		this.view[ViewUniformOffset.Ray] = -this.#viewMatrix[2];
		this.view[ViewUniformOffset.Ray + 1] = -this.#viewMatrix[6];
		this.view[ViewUniformOffset.Ray + 2] = -this.#viewMatrix[10];
		this.#viewLayers = layersMask;
		this.#cameraInputs.set(inputs);
	}

	/**
	 * Keeps the same broad-phase planes across small camera motions so the
	 * spatial batch can reuse its results. Only the candidate set is wider.
	 * Extraction, LODs, shadows and drawing still use the current camera.
	 */
	public spatialQuery(): FrustumView3 {
		const { planes, padding } = this;
		const query = this.#query;
		if (query.padding === padding && containsFrustum(query.planes, planes, padding)) {
			return query;
		}

		// Limit expansion by the smaller view dimension for narrow lenses
		// and orthographic cameras with a long clipping range.
		const scale = this.#lodProjection.perspective ? this.far : 1;
		const span = 2 * scale / Math.max(this.#projection[0], this.#projection[5]);
		const margin = QUERY_MARGIN * Math.min(this.far - this.near, span);
		query.padding = padding;
		query.planes.set(planes);
		for (let i = 3; i < planes.length; i += 4) {
			query.planes[i] += margin;
		}

		return query;
	}

	/** Run incremental extraction when no compact work is pending. */
	public prepareScene(
		candidates?: FrustumPages3,
		compact = false
	): void {
		if (this.#cameraChanged) {
			this.viewRevision++;
		}

		if (!compact) {
			this.scene.update(
				this.planes,
				this.#viewLayers,
				this.#cameraChanged,
				this.#eye,
				this.#lodProjection,
				candidates
			);
		}
	}

	/** Sort the completed per-camera batches only after all packing jobs finish. */
	public finishScene(needsCapacityHint: boolean, layers?: readonly InstanceLayer[], index = 0): void {
		const revision = this.batchRevision;
		if (layers) {
			this.scene.publish(layers[index * 2], layers[index * 2 + 1]);
		}

		const transparentRevision = this.scene.transparentRevision;
		const axis = this.#transparentAxis;
		const view = this.#viewMatrix;
		if (
			transparentRevision !== this.#transparentRevision ||
			(this.scene.blended.size > 0 &&
				(axis[0] !== view[2] || axis[1] !== view[6] || axis[2] !== view[10]))
		) {
			this.#sortTransparent(-view[2], -view[6], -view[10]);
			this.#transparentRevision = transparentRevision;
			axis[0] = view[2];
			axis[1] = view[6];
			axis[2] = view[10];
		}

		const { opaqueOrder, batches } = this;
		if (
			opaqueOrder &&
			(this.#cameraChanged || revision !== this.batchRevision ||
				this.dirtyBatches.length !== 0 ||
				opaqueOrder.batches.length !== batches.length)
		) {
			opaqueOrder.update(batches, view);
		}
		this.instanceCapacityHint =
			needsCapacityHint && batches.length > 0 ? this.scene.estimateVisibleInstances() : 0;
	}

	public release(model: ModelAsset): void {
		if (this.scene.release(model)?.transparentPrimitives) {
			this.#drawPool.length = 0;
			this.transparent.length = 0;
			this.#transparentRevision = -1;
		}
	}

	#sortTransparent(viewX: number, viewY: number, viewZ: number): void {
		const draws = this.transparent;
		draws.length = 0;
		const blended = this.scene.blended;

		if (blended.size === 0) {
			return;
		}

		for (const batch of blended) {
			const positions = batch.positions.data;
			const attributes = batch.attributes.data;
			const primitives = batch.transparentPrimitives!;
			const { stride, rotation, scale } = batch.layout;

			for (let row = 0; row < batch.count; row++) {
				const position = row * INSTANCE_POSITION_FLOATS;
				const attribute = row * stride;
				const size = attribute + scale;
				const originDepth =
					viewX * positions[position] +
					viewY * positions[position + 1] +
					viewZ * positions[position + 2];
				const qx = rotation < 0 ? 0 : attributes[attribute];
				const qy = rotation < 0 ? 0 : attributes[attribute + 1];
				const qz = rotation < 0 ? 0 : attributes[attribute + 2];
				const qw = rotation < 0 ? 1 : attributes[attribute + 3];

				// Rotate the depth axis by the conjugate, then scale it in model space.
				const tx = 2 * (qz * viewY - qy * viewZ);
				const ty = 2 * (qx * viewZ - qz * viewX);
				const tz = 2 * (qy * viewX - qx * viewY);
				const depthX = (viewX + qw * tx + qz * ty - qy * tz) * (scale < 0 ? 1 : attributes[size]);
				const depthY = (viewY + qw * ty + qx * tz - qz * tx) * (scale < 0 ? 1 : attributes[size + 1]);
				const depthZ = (viewZ + qw * tz + qy * tx - qx * ty) * (scale < 0 ? 1 : attributes[size + 2]);

				for (const { primitive, x, y, z } of primitives) {
					const distance = originDepth + depthX * x + depthY * y + depthZ * z;
					const draw = (this.#drawPool[draws.length] ??= {
						batch,
						primitive,
						row,
						count: 1,
						distance
					});
					draw.batch = batch;
					draw.primitive = primitive;
					draw.row = row;
					draw.count = 1;
					draw.distance = distance;
					draws.push(draw);
				}
			}
		}

		draws.sort((a, b) => b.distance - a.distance);
		let count = 0;

		for (const draw of draws) {
			const previous = draws[count - 1];

			if (
				previous &&
				previous.batch === draw.batch &&
				previous.primitive === draw.primitive &&
				previous.row + previous.count === draw.row
			) {
				previous.count++;
			} else {
				draws[count++] = draw;
			}
		}

		draws.length = count;
	}

}
