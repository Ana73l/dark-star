import type { AssetManager } from '@dark-star/assets';
import { assert, query, read, type ParametersOf, type World } from '@dark-star/ecs';
import {
	ActiveCamera,
	DirectionalLight3,
	Light3,
	Mesh,
	OrthographicCamera3,
	PerspectiveCamera3,
	RenderLayers,
	Tint
} from '@dark-star/render-components';
import { Position3, Rotation3, Scale3 } from '@dark-star/transforms3';

import {
	INSTANCE_ATTRIBUTE_FLOATS,
	INSTANCE_POSITION_FLOATS,
	VIEW_FLOATS,
	ViewUniformOffset,
	type TransparentDraw
} from './graphics/frame';
import { ModelUploads } from './graphics/model-uploads';
import { createWebGl2 } from './graphics/webgl2/backend';
import { createWebGpu } from './graphics/webgpu/backend';
import { GltfLoader } from './loaders/gltf/gltf-loader';
import {
	cameraView,
	compose,
	frustumPlanes,
	FRUSTUM_PLANE_FLOATS,
	identity,
	multiply,
	orthographic,
	perspective
} from './matrix';
import type { ModelAsset } from './model';
import { registerModelLods } from './model-lods';
import { RenderBackend, type RenderOptions } from './render-options';
import { OpaqueDepthOrder } from './scene/opaque-depth-order';
import { SceneBatches, type LodProjection } from './scene/scene-batches';

/** @internal */
export const cameras = query()
	.with(ActiveCamera, Position3, Rotation3)
	.withAny(PerspectiveCamera3, OrthographicCamera3, RenderLayers)
	.select(
		read(Position3),
		read(Rotation3),
		read(PerspectiveCamera3),
		read(OrthographicCamera3),
		read(RenderLayers)
	);

/** @internal */
export const meshes = query()
	.with(Mesh, Position3)
	.withAny(Position3, Rotation3, Scale3, Tint, RenderLayers)
	.select(
		read(Mesh),
		read(Position3),
		read(Rotation3),
		read(Scale3),
		read(Tint),
		read(RenderLayers)
	);

/** @internal */
export const lights = query()
	.with(DirectionalLight3, Light3, Rotation3)
	.select(read(Light3), read(Rotation3));

type Rows<T> = ParametersOf<[T]>[0];

const ALL_RENDER_LAYERS = 0xffff_ffff;
const CAMERA_INPUTS = 13;
const LIGHT_INPUTS = 6;
const INSTANCE_SCALE_OFFSET = 4;

export type MeshRows = Rows<typeof meshes>;

/** @internal Owns presentation and all GPU resources created for a world. */
export class Renderer implements Disposable {
	readonly #scene: SceneBatches;
	readonly #canvas: HTMLCanvasElement | undefined;
	readonly #backendChoice: RenderBackend;
	readonly #webglMultiDraw: boolean;
	readonly #webgpuOcclusion: boolean;
	readonly #opaqueOrder?: OpaqueDepthOrder;

	readonly #transparent: TransparentDraw[] = [];
	#drawPool: TransparentDraw[] = [];
	#transparentRevision = -1;
	readonly #transparentAxis = new Float64Array(3).fill(NaN);

	readonly #view = new Float32Array(VIEW_FLOATS);
	readonly #cameraInputs = new Float64Array(CAMERA_INPUTS).fill(NaN);
	readonly #lightInputs = new Float64Array(LIGHT_INPUTS).fill(NaN);
	#viewRevision = 0;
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
	readonly #planes = new Float32Array(FRUSTUM_PLANE_FLOATS);
	#viewLayers = ALL_RENDER_LAYERS;

	#uploads?: ModelUploads;

	public constructor(
		assets: AssetManager,
		options: RenderOptions,
		public readonly world: World
	) {
		this.#canvas = options.canvas;
		this.#backendChoice = options.backend ?? RenderBackend.Auto;
		this.#webglMultiDraw = options.webglMultiDraw ?? false;
		this.#webgpuOcclusion = options.webgpuOcclusion ?? false;
		if (options.opaqueDepthOrder) {
			this.#opaqueOrder = new OpaqueDepthOrder();
		}

		const gltf = new GltfLoader(
			(model) => this.#release(model),
			undefined,
			() => this.#uploads?.backend.supportsBlockTextures === true
		);
		this.#scene = new SceneBatches(
			assets.addLoaders({ glb: gltf, gltf }),
			world.registry,
			options.lods && registerModelLods(assets, options.lods),
			(model) => this.#uploads?.ready(model) === true
		);
	}

	/** Acquires graphics resources after the main world creates its resources. */
	public async init(): Promise<void> {
		const canvas = this.#canvas;

		if (canvas === undefined) {
			return;
		}

		this.world.revisions.enable();

		if (this.#backendChoice !== RenderBackend.WebGL2) {
			const backend = await createWebGpu(canvas, this.#webgpuOcclusion);

			if (backend !== undefined) {
				this.#uploads = new ModelUploads(backend);
				return;
			}

			assert(
				this.#backendChoice !== RenderBackend.WebGPU,
				'WebGPU is unavailable for this canvas'
			);
		}

		this.#uploads = new ModelUploads(createWebGl2(canvas, this.#webglMultiDraw));
	}

	public draw(
		cameraRows: Rows<typeof cameras>,
		meshRows: Rows<typeof meshes>,
		lightRows: Rows<typeof lights>
	): void {
		const uploads = this.#uploads;
		const canvas = this.#canvas;

		if (!uploads || !canvas || canvas.width === 0 || canvas.height === 0) {
			return;
		}

		const viewChanged = this.#prepareCamera(cameraRows, canvas.width / canvas.height);

		if (viewChanged === undefined) {
			return;
		}

		const lightChanged = this.#prepareLight(lightRows);

		if (viewChanged || lightChanged) {
			this.#viewRevision++;
		}

		const pixelsPerUnit = this.#projection[5] * canvas.height;
		const projectionChanged = pixelsPerUnit !== this.#lodProjection.pixelsPerUnit;
		this.#lodProjection.pixelsPerUnit = pixelsPerUnit;
		this.#scene.update(
			meshRows,
			this.#planes,
			this.#viewLayers,
			viewChanged || projectionChanged,
			this.#eye,
			uploads.advance(),
			this.#lodProjection
		);

		const transparentRevision = this.#scene.transparentRevision;
		const axis = this.#transparentAxis;
		const view = this.#viewMatrix;

		if (
			transparentRevision !== this.#transparentRevision ||
			(this.#scene.blended.size > 0 &&
				(axis[0] !== view[2] || axis[1] !== view[6] || axis[2] !== view[10]))
		) {
			this.#sortTransparent(-view[2], -view[6], -view[10]);
			this.#transparentRevision = transparentRevision;
			axis[0] = view[2];
			axis[1] = view[6];
			axis[2] = view[10];
		}

		const { backend } = uploads;
		const batches = this.#scene.active;
		const opaqueOrder = this.#opaqueOrder;
		if (
			opaqueOrder &&
			(viewChanged ||
				this.#scene.dirty.length !== 0 ||
				opaqueOrder.batches.length !== batches.length)
		) {
			opaqueOrder.update(batches, view);
		}
		const consumed = backend.draw({
			view: this.#view,
			viewRevision: this.#viewRevision,
			dirtyBatches: this.#scene.dirty,
			batchRevision: this.#scene.batchRevision,
			instanceCapacityHint:
				batches.length > 0 && backend.needsInstanceCapacityHint
					? this.#scene.estimateVisibleInstances()
					: 0,
			batches,
			opaqueOrder,
			transparent: this.#transparent,
			width: canvas.width,
			height: canvas.height
		});
		if (consumed) {
			this.#scene.finishUploads();
		}
	}

	public [Symbol.dispose](): void {
		const uploads = this.#uploads;
		this.#uploads = undefined;
		this.#scene.clear();
		if (this.#opaqueOrder) {
			this.#opaqueOrder.batches.length = 0;
		}
		this.#transparent.length = 0;
		this.#drawPool.length = 0;
		uploads?.clear();
		uploads?.backend[Symbol.dispose]();
	}

	#prepareCamera(rows: Rows<typeof cameras>, aspect: number): boolean | undefined {
		for (const [count, positions, rotations, lens, ortho, layers] of rows) {
			if (count === 0 || (!lens && !ortho)) {
				continue;
			}

			const x = positions.x[0];
			const y = positions.y[0];
			const z = positions.z[0];
			const layersMask = layers?.mask[0] ?? ALL_RENDER_LAYERS;
			const inputs = [
				aspect,
				x,
				y,
				z,
				rotations.x[0],
				rotations.y[0],
				rotations.z[0],
				rotations.w[0],
				lens?.fovY[0] ?? ortho!.height[0],
				lens?.near[0] ?? ortho!.near[0],
				lens?.far[0] ?? ortho!.far[0],
				lens ? 1 : 0,
				layersMask
			];

			if (this.#cameraInputs.every((value, index) => value === inputs[index])) {
				return false;
			}

			compose(
				this.#camera,
				x,
				y,
				z,
				rotations.x[0],
				rotations.y[0],
				rotations.z[0],
				rotations.w[0]
			);
			cameraView(this.#viewMatrix, this.#camera);

			if (lens) {
				assert(
					lens.fovY[0] > 0 &&
						lens.fovY[0] < Math.PI &&
						lens.near[0] > 0 &&
						lens.far[0] > lens.near[0],
					'Invalid perspective camera projection'
				);
				perspective(this.#projection, aspect, lens.fovY[0], lens.near[0], lens.far[0]);
			} else if (ortho) {
				assert(
					ortho.height[0] > 0 && ortho.far[0] > ortho.near[0],
					'Invalid orthographic camera projection'
				);
				orthographic(
					this.#projection,
					aspect,
					ortho.height[0],
					ortho.near[0],
					ortho.far[0]
				);
			}

			multiply(this.#viewProjection, this.#projection, this.#viewMatrix);
			this.#lodProjection.perspective = !!lens;
			frustumPlanes(this.#planes, this.#viewProjection);
			this.#view.set(this.#viewProjection);
			this.#view[ViewUniformOffset.Eye] = x;
			this.#view[ViewUniformOffset.Eye + 1] = y;
			this.#view[ViewUniformOffset.Eye + 2] = z;
			this.#viewLayers = layersMask;
			this.#cameraInputs.set(inputs);

			return true;
		}

		return undefined;
	}

	#prepareLight(rows: Rows<typeof lights>): boolean {
		for (const [count, colors, rotation] of rows) {
			if (count === 0) {
				continue;
			}

			const x = rotation.x[0];
			const y = rotation.y[0];
			const z = rotation.z[0];
			const w = rotation.w[0];
			const intensity = colors.intensity[0];

			return this.#writeLight(
				2 * (x * z + w * y),
				2 * (y * z - w * x),
				1 - 2 * (x * x + y * y),
				colors.r[0] * intensity,
				colors.g[0] * intensity,
				colors.b[0] * intensity
			);
		}

		return this.#writeLight(0, 0, 1, 0, 0, 0);
	}

	#writeLight(x: number, y: number, z: number, r: number, g: number, b: number): boolean {
		const { LightDirection, LightRadiance } = ViewUniformOffset;
		const view = this.#view;
		const inputs = [x, y, z, r, g, b];

		if (this.#lightInputs.every((value, index) => value === inputs[index])) {
			return false;
		}

		this.#lightInputs.set(inputs);
		view[LightDirection] = x;
		view[LightDirection + 1] = y;
		view[LightDirection + 2] = z;
		view[LightRadiance] = r;
		view[LightRadiance + 1] = g;
		view[LightRadiance + 2] = b;

		return true;
	}

	#sortTransparent(viewX: number, viewY: number, viewZ: number): void {
		const draws = this.#transparent;
		draws.length = 0;
		const blended = this.#scene.blended;

		if (blended.size === 0) {
			return;
		}

		for (const batch of blended) {
			const positions = batch.positions.data;
			const attributes = batch.attributes.data;
			const primitives = batch.transparentPrimitives!;

			for (let row = 0; row < batch.count; row++) {
				const position = row * INSTANCE_POSITION_FLOATS;
				const attribute = row * INSTANCE_ATTRIBUTE_FLOATS;
				const scale = attribute + INSTANCE_SCALE_OFFSET;
				const originDepth =
					viewX * positions[position] +
					viewY * positions[position + 1] +
					viewZ * positions[position + 2];
				const qx = attributes[attribute] ?? 0;
				const qy = attributes[attribute + 1] ?? 0;
				const qz = attributes[attribute + 2] ?? 0;
				const qw = attributes[attribute + 3] ?? 1;

				// Rotate the depth axis by the conjugate, then scale it in model space.
				const tx = 2 * (qz * viewY - qy * viewZ);
				const ty = 2 * (qx * viewZ - qz * viewX);
				const tz = 2 * (qy * viewX - qx * viewY);
				const depthX = (viewX + qw * tx + qz * ty - qy * tz) * (attributes[scale] ?? 1);
				const depthY = (viewY + qw * ty + qx * tz - qz * tx) * (attributes[scale + 1] ?? 1);
				const depthZ = (viewZ + qw * tz + qy * tx - qx * ty) * (attributes[scale + 2] ?? 1);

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

	#release(model: ModelAsset): void {
		const batch = this.#scene.release(model);

		if (batch?.transparentPrimitives) {
			this.#drawPool.length = 0;
			this.#transparent.length = 0;
			this.#transparentRevision = -1;
		}

		this.#uploads?.release(model);
	}
}
