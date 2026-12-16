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
	INSTANCE_POSITION_FLOATS,
	VIEW_FLOATS,
	ViewUniformOffset,
	type GraphicsBackend,
	type TransparentDraw
} from './graphics/frame';
import { createWebGl2 } from './graphics/webgl2';
import { createWebGpu } from './graphics/webgpu';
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
import { SceneBatches } from './scene-batches';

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

export type MeshRows = Rows<typeof meshes>;

/** @internal Owns presentation and all GPU resources created for a world. */
export class Renderer implements Disposable {
	readonly #scene: SceneBatches;
	readonly #canvas: HTMLCanvasElement | undefined;
	readonly #backendChoice: RenderBackend;

	readonly #transparent: TransparentDraw[] = [];
	#drawPool: TransparentDraw[] = [];

	readonly #view = new Float32Array(VIEW_FLOATS);
	readonly #cameraInputs = new Float64Array(CAMERA_INPUTS).fill(NaN);
	readonly #lightInputs = new Float64Array(LIGHT_INPUTS).fill(NaN);
	#viewRevision = 0;
	readonly #camera = identity();
	readonly #eye = this.#camera.subarray(12, 15);
	readonly #viewMatrix = identity();
	readonly #projection = identity();
	readonly #viewProjection = identity();
	readonly #planes = new Float32Array(FRUSTUM_PLANE_FLOATS);
	#viewLayers = ALL_RENDER_LAYERS;

	#backend?: GraphicsBackend;

	public constructor(
		assets: AssetManager,
		options: RenderOptions,
		public readonly world: World
	) {
		this.#canvas = options.canvas;
		this.#backendChoice = options.backend ?? RenderBackend.Auto;

		const gltf = new GltfLoader(
			(model) => this.#release(model),
			(model) => this.#backend?.prepare?.(model)
		);
		this.#scene = new SceneBatches(
			assets.addLoaders({ glb: gltf, gltf }),
			world.registry,
			options.lods && registerModelLods(assets, options.lods)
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
			this.#backend = await createWebGpu(canvas);

			if (this.#backend !== undefined) {
				return;
			}

			assert(
				this.#backendChoice !== RenderBackend.WebGPU,
				'WebGPU is unavailable for this canvas'
			);
		}

		this.#backend = createWebGl2(canvas);
	}

	public draw(
		cameraRows: Rows<typeof cameras>,
		meshRows: Rows<typeof meshes>,
		lightRows: Rows<typeof lights>
	): void {
		const backend = this.#backend;
		const canvas = this.#canvas;

		if (!backend || !canvas || canvas.width === 0 || canvas.height === 0) {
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

		const changed = this.#scene.update(
			meshRows,
			this.#planes,
			this.#viewLayers,
			viewChanged,
			this.#eye
		);

		if (changed) {
			this.#sortTransparent();
		}

		backend.draw({
			view: this.#view,
			viewRevision: this.#viewRevision,
			batches: this.#scene.active,
			transparent: this.#transparent,
			width: canvas.width,
			height: canvas.height
		});
	}

	public [Symbol.dispose](): void {
		const backend = this.#backend;
		this.#backend = undefined;
		this.#scene.clear();
		this.#transparent.length = 0;
		this.#drawPool.length = 0;
		backend?.[Symbol.dispose]();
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

	#sortTransparent(): void {
		const draws = this.#transparent;
		draws.length = 0;
		const view = this.#viewMatrix;

		for (const batch of this.#scene.blended) {
			for (let primitive = 0; primitive < batch.primitives.length; primitive++) {
				if (!batch.primitives[primitive].blend) {
					continue;
				}

				for (let row = 0; row < batch.count; row++) {
					const offset = row * INSTANCE_POSITION_FLOATS;
					const data = batch.positions.data;
					const distance = -(
						view[2] * data[offset] +
						view[6] * data[offset + 1] +
						view[10] * data[offset + 2]
					);
					const draw = (this.#drawPool[draws.length] ??= {
						batch,
						primitive,
						row,
						distance
					});
					draw.batch = batch;
					draw.primitive = primitive;
					draw.row = row;
					draw.distance = distance;
					draws.push(draw);
				}
			}
		}

		draws.sort((a, b) => b.distance - a.distance);
	}

	#release(model: ModelAsset): void {
		const batch = this.#scene.release(model);

		if (batch !== undefined) {
			this.#drawPool.length = 0;
			this.#transparent.length = 0;
			this.#backend?.release(batch);
		}
	}
}
