import { assert } from '@dark-star/ecs';

import { modelAnimations, TEXEL_FLOATS, type BakedBones } from '../../animation/baked-bones';
import type { SkyImage } from '../../loaders/sky';
import {
	AlphaMode,
	BlockFormat,
	IndexFormat,
	TextureFilter,
	TextureWrap,
	type ModelAsset,
	type ModelPrimitive,
	type TextureAsset
} from '../../model';
import { ShadowPass } from '../../shadows/directional-shadows';
import type { RenderOptions } from '../../render-options';
import type { BufferStorage } from '../buffer-storage';
import {
	ColorTextureSlot,
	DRAW_FLOATS,
	FLOAT32_BYTES,
	frameClearColor,
	INSTANCE_POSITION_FLOATS,
	instanceVariant,
	InstanceWinding,
	mipCount,
	prepareModel,
	textureBytes,
	TRANSLATION_VARIANT,
	validateTextureSize,
	VIEW_FLOATS,
	type Frame,
	type GraphicsBackend,
	type ModelBatch,
	type ModelUpload,
	type PreparedPrimitive,
	type PreparedTexture,
	type ViewFrame
} from '../frame';
import { animatedLayout, fullLayout, type InstanceLayout } from '../instance-layout';
import { GeometryArena } from '../geometry-arena';
import { GeometryStorage, type SharedGeometry } from '../geometry-storage';
import { InstanceArena, InstanceDraws, type InstanceAllocation } from '../instance-arena';
import { takeMaskedMips } from '../masked-mips';
import { MeshAttribute, meshPreparation, type MeshShader, type VertexLayout } from '../mesh-layout';
import { PaletteStorage, type SharedPalette } from '../palette-storage';
import { SamplerCache, type SharedSampler } from '../samplers';
import { TextureStorage, type SharedTexture, type TextureCreation } from '../texture-storage';
import { ViewProfiles, type ViewFeatures } from '../view-features';
import {
	BufferUsage,
	ShaderStage,
	TextureUsage,
	type Gpu,
	type GpuBuffer,
	type GpuBundleEncoder,
	type GpuCommandEncoder,
	type GpuContext,
	type GpuDevice,
	type GpuDrawEncoder,
	type GpuPass,
	type GpuPipeline,
	type GpuTexture,
	type GpuTextureView
} from './device';
import { Occlusion, type OcclusionPacket } from './occlusion';
import { BONE_BINDING, mipShader, webGpuShader } from './shaders';
import { GpuShadowMap } from './shadow-map';
import { GpuSky } from './sky';
import { GpuParticles } from './particles';
import { GpuSprites } from './sprites';
import { GpuTimer } from './timer';

const DRAW_TEXTURE_COUNT = 5;
const GPU_BUFFER_ALIGNMENT = 4;
const OPAQUE_BATCHES_PER_BUNDLE = 128;
const INDIRECT_WORDS = 5;
const DEPTH_FORMAT = 'depth24plus';
// The lower nine bits identify the layout, winding and tint combination.
const RECEIVER_VARIANT = 1 << 9;
const DEPTH_VARIANT = 1 << 10;
const PROFILE_SHIFT = 11;
const BASE_VARIANT_MASK = (1 << PROFILE_SHIFT) - 1;
const SHADER_MASK = 7;
const SHADOW_PASS_SHIFT = 27;
const FALLBACK_VARIANT = (InstanceWinding.Mixed << 1) | 1;
// The low three bits select a shader. Full and translation-only layouts are
// compiled during upload. Other formats are requested only for models using them.
const layoutKey = (layout: InstanceLayout) =>
	layout === fullLayout || layout === animatedLayout ? 0 : layout.mask << 3;

interface MipUpload {
	readonly image: GpuTextureView;
	readonly commands: object;
	readonly validation: Promise<void>;
	readonly submitted: ReturnType<typeof validationGate>;
}

interface GpuImage {
	readonly storage: SharedTexture<GpuTextureView>;
	sampler?: SharedSampler<object>;
}

interface GpuGeometry {
	readonly storage: SharedGeometry<GpuBuffer>;
	readonly firstVertex: number;
	readonly firstIndex: number;
	readonly indexFormat?: string;
}

interface GpuPrimitive {
	readonly prepared: PreparedPrimitive;
	readonly geometry: GpuGeometry;
	material: GpuMaterial;
	readonly shaders: readonly MeshShader[];
	readonly pipelines: MeshPipeline[];
}

interface GpuMaterial {
	readonly uniform: GpuBuffer;
	readonly bindings: object;
	readonly key?: string;
	references: number;
}

interface MeshPipeline {
	readonly descriptor: object;
	readonly drawLayout: object;
	readonly textures: number;
	pipeline?: GpuPipeline;
	pending?: Promise<GpuPipeline>;
	specializationFailed?: boolean;
	profiles?: MeshPipeline[];
}

interface DrawState {
	pipeline?: GpuPipeline;
	bindings?: object;
	vertex?: GpuBuffer;
	index?: GpuBuffer;
	indexFormat?: string;
}

interface GpuModel {
	bones?: SharedPalette<GpuTexture>;
	unpublishedMaterials?: Map<string, GpuMaterial>;
	readonly hasOpaque: boolean;
	readonly primitives: GpuPrimitive[];
	readonly geometries: Map<ModelPrimitive, GpuGeometry>;
	readonly textures: Map<TextureAsset, (GpuImage | undefined)[]>;
}

interface BundleDraw {
	readonly batch: ModelBatch;
	readonly model: GpuModel;
	readonly allocation: InstanceAllocation<GpuBuffer>;
	count: number;
	readonly variant: number;
	readonly start: number;
	readonly end: number;
}

interface IndirectDraws {
	readonly buffer: GpuBuffer;
	readonly arguments: Uint32Array<ArrayBuffer>;
	readonly packet?: OcclusionPacket;
}

interface BundleChunk {
	readonly draws: readonly BundleDraw[];
	readonly bundle?: object;
	readonly indirect?: IndirectDraws;
}

class GpuView {
	public features?: ViewFeatures;
	public shadows?: GpuShadowMap<GpuModel>;
	public readonly draws = new InstanceDraws<GpuBuffer, GpuModel>();
	public readonly chunks: (BundleChunk | undefined)[] = [];
	public readonly bundles: object[] = [];
	public readonly occlusionPackets: { packet: OcclusionPacket; indirect: GpuBuffer }[] = [];
	public readonly uniform: GpuBuffer;
	public readonly bindings: object;
	public occlusionActive = false;
	public viewRevision = -1;
	public batchRevision = -1;
	public pipelineRevision = -1;
	public orderRevision?: number;

	public constructor(device: GpuDevice, layout: object) {
		this.uniform = device.createBuffer({
			size: VIEW_FLOATS * FLOAT32_BYTES,
			usage: BufferUsage.Uniform | BufferUsage.CopyDestination
		});
		this.bindings = device.createBindGroup({
			layout,
			entries: [{ binding: 0, resource: { buffer: this.uniform } }]
		});
	}
}

const releaseChunk = (chunk: BundleChunk | undefined): void => {
	chunk?.indirect?.packet?.buffer.destroy();
	chunk?.indirect?.buffer.destroy();
};

const addressMode = (value: number): string =>
	value === TextureWrap.Repeat
		? 'repeat'
		: value === TextureWrap.MirroredRepeat
			? 'mirror-repeat'
			: 'clamp-to-edge';

const TIMESTAMP_FEATURE = 'timestamp-query';
const BC_FEATURE = 'texture-compression-bc';
const blockFormats = ['bc1-rgba-unorm', 'bc2-rgba-unorm', 'bc3-rgba-unorm'] as const;
const bitmapFormat = (srgb: boolean): string => (srgb ? 'rgba8unorm-srgb' : 'rgba8unorm');

const aligned = (bytes: number): number =>
	Math.ceil(bytes / GPU_BUFFER_ALIGNMENT) * GPU_BUFFER_ALIGNMENT;

const validationGate = () => {
	let resolve!: () => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<void>((complete, fail) => {
		resolve = complete;
		reject = fail;
	});
	void promise.catch(() => undefined);
	return { promise, resolve, reject };
};

const bufferStorage = <TData extends Float32Array | Uint8Array<ArrayBuffer>>(
	device: GpuDevice,
	usage: number
): BufferStorage<GpuBuffer, TData> => ({
	maxBufferSize: device.limits.maxBufferSize,
	create: (size) => device.createBuffer({ size, usage: usage | BufferUsage.CopyDestination }),
	write: device.queue.writeBuffer.bind(device.queue),
	destroy: (buffer) => buffer.destroy()
});

class WebGpuBackend implements GraphicsBackend {
	readonly #clearColor;
	readonly #timer?: GpuTimer;
	#shadowTimer?: GpuTimer;
	#shadowLayout?: object;
	#shadowPasses = 0;

	public layoutRevision = 0;
	readonly #models = new Map<ModelAsset, GpuModel>();
	readonly #instances: InstanceArena<GpuBuffer>;
	readonly #vertices: GeometryArena<GpuBuffer>;
	readonly #indices: GeometryArena<GpuBuffer>;
	readonly #geometryStorage: GeometryStorage<GpuBuffer>;
	#storageScope?: ReturnType<typeof validationGate>;
	readonly #storageValidation = (create: boolean): Promise<void> | undefined =>
		(create ? (this.#storageScope ??= validationGate()) : this.#storageScope)?.promise;
	readonly #palettes = new PaletteStorage(
		(source) => this.#uploadPalette(source),
		(texture) => texture.destroy(),
		this.#storageValidation
	);
	readonly #views = new Map<ViewFrame, GpuView>();
	readonly #pipelines = new Map<number, MeshPipeline>();
	readonly #profiles = new ViewProfiles();
	readonly #layouts = new Map<number, { draw: object; pipeline: object }>();
	readonly #untexturedMaterials = new Map<string, GpuMaterial>();
	#sharedValidation?: Set<Promise<void>>;
	readonly #textureStorage = new TextureStorage(
		(source, srgb) => this.#uploadTexture(source, srgb),
		(value) => {
			value.released = true;
			value.texture.destroy();
		}
	);
	readonly #samplers = new SamplerCache((description) => {
		const validate = this.#validationScope();

		try {
			const value = this.device.createSampler({
				addressModeU: addressMode(description.wrapS),
				addressModeV: addressMode(description.wrapT),
				minFilter: description.minLinear ? 'linear' : 'nearest',
				magFilter: description.magFilter === TextureFilter.Nearest ? 'nearest' : 'linear',
				mipmapFilter: description.mipLinear ? 'linear' : 'nearest',
				lodMaxClamp: description.maxLod
			});
			return { value, pending: validate() };
		} catch (error) {
			void validate().catch(() => undefined);
			throw error;
		}
	});
	readonly #mipPipelines = new Map<string, { pending: Promise<void>; pipeline?: GpuPipeline }>();
	readonly #mipUploads: MipUpload[] = [];
	#mipSampler?: object;
	readonly #occlusion?: Occlusion;
	#viewportClear?: GpuPipeline;
	#depthOccluder?: ModelBatch;
	#depth?: GpuTexture;
	#sky?: GpuSky;
	#sprites?: GpuSprites;
	#particles?: GpuParticles;
	#depthView?: object;
	#sampleDepth = false;
	#width = 0;
	#height = 0;
	#lost = false;
	#pipelineRevision = 0;

	public constructor(
		public readonly device: GpuDevice,
		public readonly context: GpuContext,
		public readonly viewFormat: string,
		public readonly viewLayout: object,
		options: RenderOptions
	) {
		this.#clearColor = frameClearColor(options.clearColor);
		if (options.profile && device.features.has(TIMESTAMP_FEATURE)) {
			this.#timer = new GpuTimer(device);
		}
		this.#instances = new InstanceArena(bufferStorage(device, BufferUsage.Vertex));
		this.#vertices = new GeometryArena(bufferStorage(device, BufferUsage.Vertex));
		this.#indices = new GeometryArena(bufferStorage(device, BufferUsage.Index));
		this.#geometryStorage = new GeometryStorage(this.#vertices, this.#indices, true);
		if (options.webgpuOcclusion) {
			this.#occlusion = new Occlusion(device);
		}
		void device.lost.then(() => {
			this.#lost = true;
		});
	}

	public get needsInstanceCapacityHint(): boolean {
		return this.#instances.empty;
	}

	public get supportsBlockTextures(): boolean {
		return this.device.features.has(BC_FEATURE);
	}

	/** Captures the device errors raised by one synchronous upload slice. */
	public beginUploadScope(): () => Promise<void> {
		const close = this.#validationScope();

		return () => {
			const shared = this.#sharedValidation;
			const storage = this.#storageScope;
			this.#sharedValidation = undefined;
			this.#storageScope = undefined;
			const validation = close();

			if (storage) {
				void validation.then(storage.resolve, storage.reject);
			}

			return shared ? Promise.all([validation, ...shared]).then(() => undefined) : validation;
		};
	}

	#validationScope(): () => Promise<void> {
		const device = this.device;
		device.pushErrorScope('internal');
		device.pushErrorScope('out-of-memory');
		device.pushErrorScope('validation');

		return async () => {
			const errors = await Promise.all([
				device.popErrorScope(),
				device.popErrorScope(),
				device.popErrorScope()
			]);
			const error = errors.find((entry) => entry !== null);

			if (error) {
				throw new Error(error.message);
			}
		};
	}

	public flushUploads(): void {
		if (this.#mipUploads.length !== 0) {
			void this.#submitMips(this.#mipUploads.splice(0));
		}
	}

	async #submitMips(batch: readonly MipUpload[]): Promise<void> {
		const results = await Promise.allSettled(batch.map(({ validation }) => validation));
		const ready: MipUpload[] = [];
		const commands: object[] = [];

		for (const [index, upload] of batch.entries()) {
			const result = results[index];

			if (result.status === 'rejected') {
				upload.submitted.reject(result.reason);
			} else if (upload.image.released || this.#lost) {
				upload.submitted.reject(new Error('Mip upload was canceled'));
			} else {
				ready.push(upload);
				commands.push(upload.commands);
			}
		}

		if (ready.length === 0) {
			return;
		}

		try {
			const validate = this.#validationScope();

			try {
				this.device.queue.submit(commands);
			} finally {
				await validate();
			}

			for (const upload of ready) {
				upload.submitted.resolve();
			}
		} catch (error) {
			for (const upload of ready) {
				upload.submitted.reject(error);
			}
		}
	}

	/**
	 * Keep drawing the previous full-width format while the first compact pipeline
	 * compiles. A fallback must accept the same stride as the specialized pipeline.
	 */
	public instanceLayout(asset: ModelAsset, preferred: InstanceLayout): InstanceLayout {
		if (!preferred.stride || !layoutKey(preferred) || preferred.receiver >= 0) {
			return preferred;
		}
		const model = this.#models.get(asset)!;
		const fallback = model.bones ? animatedLayout : fullLayout;

		return this.#ready(model, FALLBACK_VARIANT, preferred) ? preferred : fallback;
	}

	public *prepare(asset: ModelAsset): ModelUpload {
		const { primitives } = prepareModel(asset);
		const model: GpuModel = {
			hasOpaque: primitives.some((primitive) => !primitive.blend),
			primitives: [],
			geometries: new Map(),
			textures: new Map()
		};
		this.#models.set(asset, model);
		const animation = modelAnimations.get(asset);

		if (animation) {
			model.bones = yield* this.#palettes.acquire(animation);
		}

		const required = new Set<Promise<GpuPipeline>>();

		for (const prepared of primitives) {
			const { shaders, vertices, bytes } = meshPreparation(prepared);
			const fallback = this.#pipeline(
				shaders[FALLBACK_VARIANT],
				vertices,
				animation ? animatedLayout : fullLayout
			);
			const translation = animation
				? fallback
				: this.#pipeline(shaders[TRANSLATION_VARIANT], vertices);

			for (const pipeline of animation ? [fallback] : [fallback, translation]) {
				const pending = this.#compilePipeline(pipeline);
				if (pending) {
					required.add(pending);
				}
			}

			const source = prepared.geometry;
			let geometry = model.geometries.get(source);

			if (!geometry) {
				const storage = yield* this.#geometryStorage.acquire(
					asset,
					source,
					vertices,
					bytes,
					this.#storageValidation
				);
				const narrow = source.indices?.format === IndexFormat.Uint16;
				geometry = {
					storage,
					firstVertex: storage.vertex.offset / vertices.buffer.arrayStride,
					firstIndex: (storage.index?.offset ?? 0) / (narrow ? 2 : 4),
					indexFormat: storage.index ? (narrow ? 'uint16' : 'uint32') : undefined
				};
				model.geometries.set(source, geometry);
			}

			const material = yield* this.#material(model, prepared, fallback);
			const pipelines: MeshPipeline[] = [];
			pipelines[FALLBACK_VARIANT] = fallback;
			pipelines[TRANSLATION_VARIANT] = translation;
			model.primitives.push({ prepared, geometry, material, shaders, pipelines });
		}

		// Geometry and texture uploads can proceed while the first drawable pipelines compile.
		if (required.size !== 0) {
			yield Promise.all(required);
		}
	}

	/** Shares untextured materials after their upload and bindings pass device validation. */
	public publishUpload(asset: ModelAsset): void {
		const model = this.#models.get(asset)!;

		if (!model.unpublishedMaterials) {
			return;
		}

		for (const primitive of model.primitives) {
			const { material } = primitive;
			const { key } = material;

			if (key === undefined) {
				continue;
			}

			const shared = this.#untexturedMaterials.get(key);

			if (shared === undefined) {
				this.#untexturedMaterials.set(key, material);
			} else if (shared !== material) {
				shared.references++;
				primitive.material = shared;
				this.#releaseMaterial(material);
			}
		}

		model.unpublishedMaterials = undefined;
	}

	public draw(frame: Frame): boolean {
		if (this.#lost) {
			return false;
		}

		const commands = this.device.createCommandEncoder();
		if (frame.particles?.pages.length) {
			this.#particles ??= new GpuParticles(
				this.device, this.#textureStorage, this.viewFormat, DEPTH_FORMAT, this.viewLayout
			);
		}
		this.#particles?.prepare(commands, frame.views, frame.particles);

		// Upgrade once on demand. A short-lived burst must not recreate depth on every start and stop.
		const sample = !!this.#occlusion || !!this.#particles?.hasSoft;
		const resized = this.#width !== frame.width || this.#height !== frame.height;
		if (resized || (sample && !this.#sampleDepth)) {
			this.#sampleDepth = sample;
			this.#depth?.destroy();
			this.#depth = this.device.createTexture({
				size: [frame.width, frame.height],
				format: DEPTH_FORMAT,
				usage: TextureUsage.Attachment | (sample ? TextureUsage.Sampled : 0)
			});
			this.#depthView = this.#depth.createView();
			this.#width = frame.width;
			this.#height = frame.height;
		}

		this.#drawShadows(commands, frame);
		const color = this.context.getCurrentTexture().createView({ format: this.viewFormat });
		let occluder: ModelBatch | undefined;
		if (frame.fullscreen) {
			occluder = this.#drawFullscreen(commands, color, frame.views[0], resized, frame.sprites);
		} else {
			this.#drawViewports(commands, color, frame.views, frame.sprites);
		}
		this.#timer?.resolve(commands);
		if (this.#shadowPasses) {
			this.#shadowTimer?.resolve(commands);
		}
		this.device.queue.submit([commands.finish()]);
		this.#timer?.read();
		if (this.#shadowPasses) {
			this.#shadowTimer?.read();
		}
		this.#depthOccluder = occluder;
		return true;
	}

	#drawShadows(commands: GpuCommandEncoder, frame: Frame): void {
		this.#shadowPasses = 0;
		const device = this.device;
		for (const camera of frame.views) {
			const view = this.#getView(camera);
			const shadows = camera.shadows;
			if (view.shadows && (!shadows?.active || !view.shadows.matches(shadows))) {
				view.shadows.clear();
				view.shadows = undefined;
				view.batchRevision = -1;
				for (const chunk of view.chunks) {
					releaseChunk(chunk);
				}
				view.chunks.length = 0;
			}
			if (!shadows?.active) {
				continue;
			}
			if (!view.shadows) {
				const visibility = ShaderStage.Fragment;
				this.#shadowLayout ??= device.createBindGroupLayout({
					entries: [
						{ binding: 0, visibility, buffer: { type: 'uniform' } },
						{ binding: 1, visibility, texture: { sampleType: 'depth', viewDimension: '2d-array' } },
						{ binding: 2, visibility, sampler: { type: 'comparison' } }
					]
				});
				view.shadows = new GpuShadowMap(device, shadows, this.#instances, this.#shadowLayout, this.viewLayout, DEPTH_FORMAT);
				view.batchRevision = -1;
				for (const cascade of shadows.cascades) {
					cascade.dirty = true;
					cascade.retainDepth = false;
				}
			}
			device.queue.writeBuffer(view.shadows.uniform, 0, shadows.uniforms);
			for (const cascade of shadows.cascades) {
				if (cascade.dirty) {
					this.#shadowPasses++;
				}
			}
		}

		if (!this.#shadowPasses) {
			return;
		}
		if (this.#timer) {
			this.#shadowTimer ??= new GpuTimer(device);
		}
		let recorded = 0;
		const timestamps = this.#shadowTimer?.writes;
		for (const camera of frame.views) {
			const map = this.#getView(camera).shadows;
			if (!map) {
				continue;
			}
			for (let i = 0; i < map.count; i++) {
				const cascade = camera.shadows!.cascades[i];
				if (!cascade.dirty) {
					continue;
				}
				const slice = map.slices[i];
				device.queue.writeBuffer(slice.uniform, 0, cascade.matrix);
				const first = recorded === 0;
				const last = ++recorded === this.#shadowPasses;
				const reuse = cascade.retainDepth || (cascade.cacheFixed && slice.valid);
				const drawFixed = !reuse || cascade.extendFixed;
				const store = cascade.cacheFixed && drawFixed;

				if (reuse && !cascade.retainDepth) {
					map.copyDepth(commands, i, false);
				} else if (cascade.cacheFixed && !drawFixed) {
					// The first moving caster can use the existing static-only
					// attachment without opening an empty static render pass.
					map.copyDepth(commands, i, true);
				} else {
					slice.valid = false;
				}

				let pass = commands.beginRenderPass({
					colorAttachments: [],
					depthStencilAttachment: reuse ? slice.load : slice.attachment,
					timestampWrites: timestamps && (first || (last && !store)) ? {
						querySet: timestamps.querySet,
						beginningOfPassWriteIndex: first ? 0 : undefined,
						endOfPassWriteIndex: last && !store ? 1 : undefined
					} : undefined
				});
				let state: DrawState = {};
				pass.setBindGroup(0, slice.bindings);
				for (let layer = drawFixed ? 0 : 1; layer < 2; layer++) {
					const batches = (layer ? cascade.moving : cascade.fixed).batches;
					const draws = map.layers[i * 2 + layer];
					draws.update(batches, this.#models);
					this.#instances.uploadDirty(batches, draws.active);
					for (const batch of batches) {
						const start = !layer && reuse ? cascade.fixed.starts[batch.activeIndex] : 0;
						if (start === batch.count) {
							continue;
						}

						const draw = draws.active[batch.activeIndex];
						const variant = instanceVariant(batch);
						this.#bindInstances(pass, draw.allocation!, start, variant);
						for (const primitive of draw.model.primitives) {
							if (!primitive.prepared.blend) {
								const pipeline = this.#shadowVariant(primitive, variant, batch.layout, ShadowPass.Depth);
								this.#drawPrimitive(pass, state, primitive, pipeline, batch.count - start);
							}
						}
					}
					if (!layer && store) {
						pass.end();
						map.copyDepth(commands, i, true);
						pass = commands.beginRenderPass({
							colorAttachments: [],
							depthStencilAttachment: slice.load,
							timestampWrites: timestamps && last ? {
								querySet: timestamps.querySet, endOfPassWriteIndex: 1
							} : undefined
						});
						state = {};
						pass.setBindGroup(0, slice.bindings);
					}
				}
				pass.end();
			}
		}
	}

	#getView(frame: ViewFrame): GpuView {
		let view = this.#views.get(frame);
		if (view === undefined) {
			view = new GpuView(this.device, this.viewLayout);
			this.#views.set(frame, view);
		}
		return view;
	}

	#prepareView(frame: ViewFrame, view: GpuView, occlusionActive: boolean): boolean {
		const { queue } = this.device;
		if (view.viewRevision !== frame.viewRevision) {
			queue.writeBuffer(view.uniform, 0, frame.view, 0, frame.viewFloats);
			view.viewRevision = frame.viewRevision;
		}

		const batchesChanged = view.batchRevision !== frame.batchRevision;
		const features = this.#profiles.resolve(frame);
		const pipelinesChanged =
			view.pipelineRevision !== this.#pipelineRevision || view.features !== features;
		view.features = features;
		const orderChanged = view.orderRevision !== frame.opaqueOrder?.revision;
		const occlusionChanged = view.occlusionActive !== occlusionActive;
		view.occlusionActive = occlusionActive;
		this.#occlusion?.invalidate(frame.dirtyBatches);

		const { batches } = frame;
		if (batchesChanged) {
			this.#instances.reserve(batches, frame.instanceCapacityHint);
			view.draws.update(batches, this.#models);
		}
		this.#instances.uploadDirty(frame.dirtyBatches, view.draws.active);

		if (batchesChanged || pipelinesChanged) {
			for (let index = 0; index < batches.length; index++) {
				const draw = view.draws.active[index];
				const batch = batches[index];
				const variant = instanceVariant(batch);
				if (batch.layout.receiver >= 0) {
					for (const primitive of draw.model.primitives) {
						const mode = view.shadows && !primitive.shaders[variant].unlit ? ShadowPass.Receive : ShadowPass.Off;
						draw.variant = this.#shadowVariant(primitive, variant, batch.layout, mode, !!view.shadows);
					}
				} else {
					draw.variant = variant === TRANSLATION_VARIANT
						? variant
						: this.#selectVariant(draw.model, variant, batch.layout);
				}
				if (features) {
					draw.variant = this.#viewVariant(draw.model, draw.variant, batch.layout, features);
				}
			}
			view.batchRevision = frame.batchRevision;
			view.pipelineRevision = this.#pipelineRevision;
		}

		const drawsChanged = batchesChanged || pipelinesChanged || orderChanged || occlusionChanged;
		if (drawsChanged) {
			this.#prepareOpaqueBundles(view, frame.opaqueOrder?.batches ?? batches);
			view.orderRevision = frame.opaqueOrder?.revision;
		}
		if (!occlusionActive && occlusionChanged) {
			// Restore counts written by the previous occlusion pass before using these bundles.
			for (const chunk of view.chunks) {
				if (chunk?.indirect?.packet) {
					queue.writeBuffer(chunk.indirect.buffer, 0, chunk.indirect.arguments);
				}
			}
		}
		return drawsChanged;
	}

	#drawFullscreen(
		commands: GpuCommandEncoder,
		color: object,
		frame: ViewFrame,
		resized: boolean,
		sprites: Frame['sprites']
	): ModelBatch | undefined {
		const view = this.#getView(frame);
		const occluder = this.#occlusion?.select(frame);
		const refreshDepth =
			occluder !== undefined &&
			(this.#depthOccluder !== occluder ||
				resized ||
				view.viewRevision !== frame.viewRevision ||
				view.pipelineRevision !== this.#pipelineRevision ||
				frame.dirtyBatches.includes(occluder));

		const drawsChanged = this.#prepareView(frame, view, occluder !== undefined);
		if (occluder && (refreshDepth || drawsChanged || frame.dirtyBatches.length !== 0)) {
			this.#depthOccluder = undefined;
			if (refreshDepth) {
				this.#reduceOccluder(commands, color, frame, view, occluder);
			}
			this.#cullOccluded(commands, view, occluder);
		}

		let pass = this.#beginPass(commands, color, refreshDepth);
		if (occluder && !refreshDepth) {
			// The cached tiles are used only for culling. Draw the occluder into the new frame.
			this.#drawOccluder(pass, view, occluder);
		}
		this.#drawView(pass, frame, view);
		pass = this.#drawParticles(commands, color, pass, frame, true);
		this.#drawSprites(pass, sprites);
		pass.end();
		return occluder;
	}

	#drawViewports(
		commands: GpuCommandEncoder,
		color: object,
		frames: readonly ViewFrame[],
		sprites: Frame['sprites']
	): void {
		this.#depthOccluder = undefined;
		for (const frame of frames) {
			this.#prepareView(frame, this.#getView(frame), false);
		}

		const split = !!this.#particles?.hasSoft && frames.length > 0;
		let pass = this.#beginPass(commands, color, false, split);
		for (let i = 0, count = frames.length; i < count; i++) {
			if (split && i > 0) {
				pass.end();
				pass = this.#beginPass(commands, color, true, true, true);
			}
			const frame = frames[i];
			const { x, y, width, height } = frame;
			pass.setViewport(x, y, width, height, 0, 1);
			pass.setScissorRect(x, y, width, height);
			if (frame.clearRegion) {
				this.#clearViewport(pass);
			}
			this.#drawView(pass, frame, this.#views.get(frame)!);
			pass = this.#drawParticles(commands, color, pass, frame, i === count - 1);
		}
		this.#drawSprites(pass, sprites);
		pass.end();
	}

	#drawSprites(pass: GpuPass, sprites: Frame['sprites']): void {
		if (sprites?.count) {
			this.#sprites ??= new GpuSprites(this.device, this.#textureStorage, this.viewFormat, DEPTH_FORMAT);
			this.#sprites.draw(pass, sprites);
		}
		if (this.#particles?.hasFlat && sprites) {
			for (const view of sprites.views) {
				pass.setViewport(view.x, view.y, view.width, view.height, 0, 1);
				pass.setScissorRect(view.x, view.y, view.width, view.height);
				this.#particles.draw(pass, view);
			}
		}
	}

	/** Reuse the scene depth attachment for both hardware testing and sampling in a read-only pass. */
	#drawParticles(
		commands: GpuCommandEncoder,
		color: object,
		pass: GpuPass,
		frame: ViewFrame,
		last: boolean
	): GpuPass {
		const particles = this.#particles;
		if (!particles?.hasSpatial) {
			return pass;
		}

		if (particles.hasSoft) {
			pass.end();
			const writes = last && this.#timer?.writes;
			pass = commands.beginRenderPass({
				timestampWrites: writes
					? { querySet: writes.querySet, endOfPassWriteIndex: writes.endOfPassWriteIndex }
					: undefined,
				colorAttachments: [{ view: color, loadOp: 'load', storeOp: 'store' }],
				depthStencilAttachment: { view: this.#depthView, depthReadOnly: true }
			});
			pass.setViewport(frame.x, frame.y, frame.width, frame.height, 0, 1);
			pass.setScissorRect(frame.x, frame.y, frame.width, frame.height);
			particles.depth = this.#depthView;
		}

		const view = this.#views.get(frame)!;
		particles.viewBindings = view.bindings;
		particles.shadowBindings = view.shadows?.bindings;
		particles.shadowLayout = this.#shadowLayout;
		particles.draw(pass, frame);
		return pass;
	}

	#beginPass(
		commands: GpuCommandEncoder,
		color: object,
		load: boolean,
		split = !!this.#particles?.hasSoft,
		resume = false
	): GpuPass {
		const loadOp = load ? 'load' : 'clear';
		const writes = resume ? undefined : this.#timer?.writes;
		return commands.beginRenderPass({
			timestampWrites: split && writes
				? { querySet: writes.querySet, beginningOfPassWriteIndex: writes.beginningOfPassWriteIndex }
				: writes,
			colorAttachments: [
				{ view: color, clearValue: this.#clearColor, loadOp, storeOp: 'store' }
			],
			depthStencilAttachment: {
				view: this.#depthView,
				depthClearValue: 1,
				depthLoadOp: loadOp,
				depthStoreOp: split ? 'store' : 'discard'
			}
		});
	}

	#clearViewport(pass: GpuPass): void {
		if (!this.#viewportClear) {
			const { r, g, b, a } = this.#clearColor;
			const module = this.device.createShaderModule({
				label: 'Dark Star viewport clear',
				code: `@vertex fn vertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
					let corner = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
					return vec4f(corner * 2.0 - 1.0, 1.0, 1.0);
				}
				@fragment fn fragment() -> @location(0) vec4f {
					return vec4f(${r}, ${g}, ${b}, ${a});
				}`
			});
			this.#viewportClear = this.device.createRenderPipeline({
				label: 'Dark Star viewport clear',
				layout: 'auto',
				vertex: { module, entryPoint: 'vertex' },
				fragment: { module, entryPoint: 'fragment', targets: [{ format: this.viewFormat }] },
				depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'always' }
			});
		}
		pass.setPipeline(this.#viewportClear);
		pass.draw(3, 1, 0);
	}

	#drawView(pass: GpuPass, frame: ViewFrame, view: GpuView): void {
		if (view.bundles.length !== 0) {
			pass.executeBundles(view.bundles);
		}

		if (frame.sky?.count) {
			this.#sky ??= new GpuSky(
				this.device,
				this.viewFormat,
				DEPTH_FORMAT,
				(texture, levels, face) => this.#recordSkyMips(texture, levels, face)
			);
			this.#sky.draw(pass, frame.sky);
		}

		if (frame.transparent.length !== 0) {
			const state: DrawState = {};
			pass.setBindGroup(0, view.bindings);
			if (view.shadows) {
				pass.setBindGroup(2, view.shadows.bindings);
			}

			for (const draw of frame.transparent) {
				const { model, allocation, variant } = view.draws.active[draw.batch.activeIndex];
				this.#bindInstances(pass, allocation!, draw.row, variant);
				this.#drawPrimitive(
					pass,
					state,
					model.primitives[draw.primitive],
					variant,
					draw.count
				);
			}
		}
	}

	#reduceOccluder(
		commands: GpuCommandEncoder,
		color: object,
		frame: ViewFrame,
		view: GpuView,
		batch: ModelBatch
	): void {
		const pass = commands.beginRenderPass({
			colorAttachments: [
				{ view: color, clearValue: this.#clearColor, loadOp: 'clear', storeOp: 'store' }
			],
			depthStencilAttachment: {
				view: this.#depthView,
				depthClearValue: 1,
				depthLoadOp: 'clear',
				depthStoreOp: 'store'
			}
		});
		this.#drawOccluder(pass, view, batch);
		pass.end();
		this.#occlusion!.reduce(commands, this.#depthView!, frame.width, frame.height);
	}

	#drawOccluder(pass: GpuDrawEncoder, view: GpuView, batch: ModelBatch): void {
		const { model, allocation, variant } = view.draws.active[batch.activeIndex];
		pass.setBindGroup(0, view.bindings);
		if (view.shadows) {
			pass.setBindGroup(2, view.shadows.bindings);
		}
		this.#bindInstances(pass, allocation!, 0, variant);
		const state: DrawState = {};
		for (const primitive of model.primitives) {
			if (!primitive.prepared.blend) {
				this.#drawPrimitive(pass, state, primitive, variant, batch.count);
			}
		}
	}

	#cullOccluded(commands: GpuCommandEncoder, view: GpuView, occluder: ModelBatch): void {
		const occlusion = this.#occlusion!;
		for (const chunk of view.chunks) {
			const packet = chunk?.indirect?.packet;
			if (packet) {
				const draws = chunk!.draws;
				for (let index = 0; index < draws.length; index++) {
					const draw = draws[index];
					occlusion.writeTarget(
						packet,
						index,
						draw.batch,
						draw.start,
						draw.end,
						draw.batch === occluder
					);
				}
			}
		}
		occlusion.cull(commands, view.occlusionPackets, view.uniform);
	}

	public releaseSky(image: SkyImage): void {
		this.#sky?.release(image);
	}

	public releaseSpriteTexture(texture: TextureAsset): void {
		this.#particles?.textures.release(texture);
		this.#sprites?.textures.release(texture);
	}

	public releaseView(frame: ViewFrame): void {
		const view = this.#views.get(frame);
		if (view === undefined) {
			return;
		}
		for (const chunk of view.chunks) {
			releaseChunk(chunk);
		}
		if (frame.sky) {
			this.#sky?.releaseView(frame.sky);
		}
		view.shadows?.clear();
		view.draws.clear(this.#instances);
		view.uniform.destroy();
		this.#views.delete(frame);
		this.#depthOccluder = undefined;
	}

	public release(asset: ModelAsset): void {
		if (this.#particles) {
			for (const texture of asset.textures) {
				this.#particles.textures.release(texture);
			}
		}
		const model = this.#models.get(asset);

		if (model === undefined) {
			return;
		}

		this.#models.delete(asset);
		if (model.bones) {
			this.#palettes.release(model.bones);
		}

		for (const view of this.#views.values()) {
			view.shadows?.release(asset);
			if (!view.draws.release(asset, this.#instances)) {
				continue;
			}
			view.batchRevision = -1;
			for (let index = 0; index < view.chunks.length; index++) {
				const chunk = view.chunks[index];
				if (chunk?.draws.some((draw) => draw.model === model)) {
					releaseChunk(chunk);
					view.chunks[index] = undefined;
				}
			}
		}

		for (const primitive of model.primitives) {
			this.#releaseMaterial(primitive.material);
		}

		for (const geometry of model.geometries.values()) {
			this.#geometryStorage.release(geometry.storage);
		}

		for (const variants of model.textures.values()) {
			for (const image of variants) {
				if (image) {
					this.#textureStorage.release(image.storage);

					if (image.sampler) {
						this.#samplers.release(image.sampler);
					}
				}
			}
		}
	}

	public get maxShadowMapSize(): number {
		return this.device.limits.maxTextureDimension2D;
	}

	public get shadowGpuMilliseconds(): number | undefined {
		return this.#shadowPasses ? this.#shadowTimer?.milliseconds : 0;
	}

	public get gpuMilliseconds(): number | undefined {
		return this.#timer?.milliseconds;
	}

	public [Symbol.dispose](): void {
		this.#sky?.[Symbol.dispose]();
		this.#sprites?.[Symbol.dispose]();
		this.#particles?.[Symbol.dispose]();
		this.#timer?.[Symbol.dispose]();
		this.#shadowTimer?.[Symbol.dispose]();
		for (const frame of this.#views.keys()) {
			this.releaseView(frame);
		}

		for (const asset of this.#models.keys()) {
			this.release(asset);
		}

		this.#instances[Symbol.dispose]();
		this.#vertices[Symbol.dispose]();
		this.#indices[Symbol.dispose]();
		this.#pipelines.clear();
		this.#layouts.clear();
		this.#viewportClear = undefined;
		this.#depth?.destroy();
		this.#occlusion?.dispose();
		this.context.unconfigure();
		this.device.destroy();
	}

	#upload(data: Uint8Array<ArrayBuffer>, usage: number): GpuBuffer {
		const buffer = this.device.createBuffer({
			size: aligned(data.byteLength),
			usage,
			mappedAtCreation: true
		});
		try {
			new Uint8Array(buffer.getMappedRange()).set(data);
			buffer.unmap();

			return buffer;
		} catch (error) {
			buffer.destroy();
			throw error;
		}
	}

	#prepareOpaqueBundles(view: GpuView, batches: readonly ModelBatch[]): void {
		const count = Math.ceil(batches.length / OPAQUE_BATCHES_PER_BUNDLE);
		for (let index = count; index < view.chunks.length; index++) {
			releaseChunk(view.chunks[index]);
		}
		view.chunks.length = count;
		view.bundles.length = 0;
		view.occlusionPackets.length = 0;

		for (let chunkIndex = 0; chunkIndex < count; chunkIndex++) {
			const start = chunkIndex * OPAQUE_BATCHES_PER_BUNDLE;
			const end = Math.min(start + OPAQUE_BATCHES_PER_BUNDLE, batches.length);
			let chunk = view.chunks[chunkIndex];

			if (
				!chunk ||
				!this.#matchesBundle(view, chunk, batches, start, end) ||
				(view.occlusionActive && chunk.bundle && !chunk.indirect?.packet)
			) {
				const previous = chunk;
				chunk = this.#recordBundle(
					view,
					batches,
					start,
					end,
					view.occlusionActive || previous?.indirect !== undefined
				);
				releaseChunk(previous);
				view.chunks[chunkIndex] = chunk;
			} else if (this.#updateBundleCounts(chunk, batches, start)) {
				chunk = this.#recordBundle(view, batches, start, end, true);
				view.chunks[chunkIndex] = chunk;
			}

			if (chunk.bundle) {
				view.bundles.push(chunk.bundle);
			}
			if (chunk.indirect?.packet) {
				view.occlusionPackets.push({
					packet: chunk.indirect.packet,
					indirect: chunk.indirect.buffer
				});
			}
		}
	}

	#matchesBundle(
		view: GpuView,
		chunk: BundleChunk,
		batches: readonly ModelBatch[],
		start: number,
		end: number
	): boolean {
		const draws = chunk.draws;

		if (draws.length !== end - start) {
			return false;
		}

		for (let index = start; index < end; index++) {
			const { model, allocation, variant } = view.draws.active[batches[index].activeIndex];
			const draw = draws[index - start];

			if (
				draw.model !== model ||
				draw.allocation !== allocation ||
				draw.variant !== variant
			) {
				return false;
			}
		}

		return true;
	}

	/** Promotes a stable chunk to indirect draws only when its visible counts change. */
	#updateBundleCounts(
		chunk: BundleChunk,
		batches: readonly ModelBatch[],
		start: number
	): boolean {
		let dirty = false;
		for (const draw of chunk.draws) {
			const count = batches[start++].count;
			if (draw.count === count || draw.start === draw.end) {
				continue;
			}
			if (!chunk.indirect) {
				return true;
			}
			draw.count = count;
			for (let offset = draw.start; offset < draw.end; offset += INDIRECT_WORDS) {
				chunk.indirect.arguments[offset + 1] = count;
			}
			dirty = true;
		}
		if (dirty && chunk.indirect) {
			this.device.queue.writeBuffer(chunk.indirect.buffer, 0, chunk.indirect.arguments);
		}
		return false;
	}

	#recordBundle(
		view: GpuView,
		batches: readonly ModelBatch[],
		start: number,
		end: number,
		useIndirect: boolean
	): BundleChunk {
		const draws: BundleDraw[] = [];
		const state: DrawState = {};
		let indirect: IndirectDraws | undefined;
		let offset = 0;
		let encoder: GpuBundleEncoder | undefined;

		if (useIndirect) {
			let commands = 0;
			for (let index = start; index < end; index++) {
				for (const primitive of view.draws.active[batches[index].activeIndex].model.primitives) {
					commands += Number(!primitive.prepared.blend);
				}
			}
			if (commands !== 0) {
				const args = new Uint32Array(commands * INDIRECT_WORDS);
				const buffer = this.device.createBuffer({
					size: args.byteLength,
					usage:
						BufferUsage.Indirect |
						BufferUsage.CopyDestination |
						(view.occlusionActive ? BufferUsage.Storage : 0)
				});
				const packet = view.occlusionActive
					? this.#occlusion!.createPacket(end - start)
					: undefined;
				indirect = { buffer, arguments: args, packet };
			}
		}

		for (let index = start; index < end; index++) {
			const batch = batches[index];
			const { model, allocation, variant } = view.draws.active[batch.activeIndex];
			const count = batch.count;
			const first = offset;

			if (!model.hasOpaque) {
				draws.push({
					batch,
					model,
					allocation: allocation!,
					count,
					variant,
					start: first,
					end: first
				});
				continue;
			}

			if (!encoder) {
				encoder = this.device.createRenderBundleEncoder({
					colorFormats: [this.viewFormat],
					depthStencilFormat: DEPTH_FORMAT
				});
				encoder.setBindGroup(0, view.bindings);
				if (view.shadows) {
					encoder.setBindGroup(2, view.shadows.bindings);
				}
			}

			this.#bindInstances(encoder, allocation!, 0, variant);

			for (const primitive of model.primitives) {
				if (!primitive.prepared.blend) {
					this.#drawPrimitive(
						encoder,
						state,
						primitive,
						variant,
						count,
						indirect,
						offset
					);
					offset += INDIRECT_WORDS;
				}
			}
			draws.push({
				batch,
				model,
				allocation: allocation!,
				count,
				variant,
				start: first,
				end: offset
			});
		}

		if (indirect) {
			this.device.queue.writeBuffer(indirect.buffer, 0, indirect.arguments);
		}
		return { draws, bundle: encoder?.finish(), indirect };
	}

	#bindInstances(
		encoder: GpuDrawEncoder,
		allocation: InstanceAllocation<GpuBuffer>,
		row: number,
		variant: number
	): void {
		const { slab, start } = allocation;
		const first = start + row;
		encoder.setVertexBuffer(
			1,
			slab.positions.buffer,
			first * INSTANCE_POSITION_FLOATS * FLOAT32_BYTES
		);
		if ((variant & BASE_VARIANT_MASK) !== TRANSLATION_VARIANT) {
			encoder.setVertexBuffer(
				2,
				slab.attributes!.buffer,
				first * slab.layout.stride * FLOAT32_BYTES
			);
		}
	}

	#compilePipeline(entry: MeshPipeline): Promise<GpuPipeline> | undefined {
		if (entry.pipeline) {
			return undefined;
		}
		if (!entry.pending) {
			entry.pending = this.device.createRenderPipelineAsync(entry.descriptor).then(
				(pipeline) => {
					entry.pending = undefined;
					entry.pipeline = pipeline;
					return pipeline;
				},
				(error: unknown) => {
					entry.pending = undefined;
					throw error;
				}
			);
			// An upload can be canceled before its generator reaches this promise.
			void entry.pending.catch(() => undefined);
		}
		return entry.pending;
	}

	#selectVariant(model: GpuModel, variant: number, layout: InstanceLayout): number {
		return layoutKey(layout) | (this.#ready(model, variant, layout) ? variant : FALLBACK_VARIANT);
	}

	#ready(model: GpuModel, variant: number, layout: InstanceLayout): boolean {
		let ready = true;
		const key = layoutKey(layout) | variant;
		for (const primitive of model.primitives) {
			const entry = (primitive.pipelines[key] ??= this.#pipeline(
				primitive.shaders[variant],
				primitive.geometry.storage.source.layout,
				layout
			));

			ready = this.#requestPipeline(entry, true) && ready;
		}
		return ready;
	}

	/**
	 * Keep the generic variant until every primitive in the model has a matching
	 * pipeline. The upper bits select a per-pipeline profile so render bundles
	 * also change when the same meshes are viewed under different lighting.
	 */
	#viewVariant(
		model: GpuModel,
		base: number,
		layout: InstanceLayout,
		features: ViewFeatures
	): number {
		let ready = true;
		for (const primitive of model.primitives) {
			const profiles = (primitive.pipelines[base].profiles ??= []);
			let entry = profiles[features.id];
			if (!entry) {
				const shader = primitive.shaders[base & SHADER_MASK];
				const receive = (base & RECEIVER_VARIANT) !== 0 && !shader.unlit;
				entry = this.#pipeline(
					shader,
					primitive.geometry.storage.source.layout,
					layout,
					receive ? ShadowPass.Receive : ShadowPass.Off,
					features
				);
				profiles[features.id] = entry;
			}
			ready = this.#requestPipeline(entry, false) && ready;
		}

		return ready ? base | (features.id << PROFILE_SHIFT) : base;
	}

	/** Only changes in the instance layout require extraction to reconsider its packed data. */
	#requestPipeline(entry: MeshPipeline, affectsLayout: boolean): boolean {
		if (entry.pipeline) {
			return true;
		}
		if (!entry.pending && !entry.specializationFailed) {
			void this.#compilePipeline(entry)!.then(
				() => {
					this.#pipelineRevision++;
					if (affectsLayout) {
						this.layoutRevision++;
					}
				},
				(error: unknown) => {
					entry.specializationFailed = true;
					console.warn('Could not specialize a render pipeline', error);
				}
			);
		}
		return false;
	}

	/** All primitives of a batch use one variant index, including any unlit parts. */
	#shadowVariant(
		primitive: GpuPrimitive, variant: number, layout: InstanceLayout, pass: ShadowPass, enabled = true
	): number {
		const key = (pass === ShadowPass.Depth ? DEPTH_VARIANT : enabled ? RECEIVER_VARIANT : 0) | layoutKey(layout) | variant;
		let entry = primitive.pipelines[key];
		if (!entry) {
			entry = this.#pipeline(primitive.shaders[variant], primitive.geometry.storage.source.layout, layout, pass);
			primitive.pipelines[key] = entry;
		}
		entry.pipeline ??= this.device.createRenderPipeline(entry.descriptor);
		return key;
	}

	#pipeline(
		shader: MeshShader,
		vertices: VertexLayout,
		instances = fullLayout,
		pass: ShadowPass = ShadowPass.Off,
		features?: ViewFeatures
	): MeshPipeline {
		const key = shader.key | (layoutKey(instances) << 18) | (pass << SHADOW_PASS_SHIFT);
		const cached = features ? undefined : this.#pipelines.get(key);

		if (cached) {
			return cached;
		}

		const device = this.device;
		const bindingKey = shader.textures | (Number(!!shader.animated) << DRAW_TEXTURE_COUNT);
		let layout = this.#layouts.get(bindingKey);

		if (!layout) {
			const entries: object[] = [
				{
					binding: 0,
					visibility: ShaderStage.Vertex | ShaderStage.Fragment,
					buffer: { type: 'uniform' }
				}
			];

			for (let slot = 0; slot < DRAW_TEXTURE_COUNT; slot++) {
				if ((shader.textures & (1 << slot)) !== 0) {
					entries.push(
						{ binding: slot * 2 + 1, visibility: ShaderStage.Fragment, texture: {} },
						{ binding: slot * 2 + 2, visibility: ShaderStage.Fragment, sampler: {} }
					);
				}
			}

			if (shader.animated) {
				entries.push({
					binding: BONE_BINDING,
					visibility: ShaderStage.Vertex,
					texture: { sampleType: 'unfilterable-float' }
				});
			}

			const draw = device.createBindGroupLayout({ entries });
			layout = {
				draw,
				pipeline: device.createPipelineLayout({ bindGroupLayouts: [this.viewLayout, draw] })
			};
			this.#layouts.set(bindingKey, layout);
		}

		const label = 'Dark Star mesh ' + key;
		const module = device.createShaderModule({ label, code: webGpuShader(shader, instances, pass, features) });
		const transparent = shader.alpha === AlphaMode.Blend;
		const buffers = [
			vertices.buffer,
			{
				arrayStride: INSTANCE_POSITION_FLOATS * FLOAT32_BYTES,
				stepMode: 'instance',
				attributes: attributes([3], 5)
			}
		];
		if (!shader.translationOnly) {
			const inputs: ReturnType<typeof attributes> = [];
			if (instances.rotation >= 0) {
				inputs.push({ shaderLocation: 6, offset: 0, format: 'float32x4' });
			}
			if (instances.scale >= 0) {
				inputs.push({ shaderLocation: 7, offset: instances.scale * FLOAT32_BYTES, format: 'float32x3' });
			}
			if (shader.tinted && instances.tint >= 0) {
				inputs.push({
					shaderLocation: 8,
					offset: instances.tint * FLOAT32_BYTES,
					format: 'float32x' + instances.tintWidth
				});
			}
			if (pass === ShadowPass.Receive) {
				inputs.push({ shaderLocation: 9, offset: instances.receiver * FLOAT32_BYTES, format: 'float32' });
			}
			if (shader.animated) {
				inputs.push({
					shaderLocation: MeshAttribute.Animation,
					offset: instances.animation * FLOAT32_BYTES,
					format: 'float32x3'
				});
			}

			buffers.push({
				arrayStride: instances.stride * FLOAT32_BYTES,
				stepMode: 'instance',
				attributes: inputs
			});
		}
		const descriptor = {
			label,
			layout: pass === ShadowPass.Receive
				? device.createPipelineLayout({ bindGroupLayouts: [this.viewLayout, layout.draw, this.#shadowLayout] })
				: layout.pipeline,
			vertex: {
				module,
				entryPoint: 'vertex',
				buffers
			},
			fragment: {
				module,
				entryPoint: 'fragment',
				targets: pass === ShadowPass.Depth ? [] : [
					{
						format: this.viewFormat,
						blend: transparent
							? {
									color: {
										srcFactor: 'src-alpha',
										dstFactor: 'one-minus-src-alpha'
									},
									alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }
								}
							: undefined
					}
				]
			},
			primitive: {
				topology: 'triangle-list',
				frontFace: shader.flipFrontFace ? 'cw' : 'ccw',
				cullMode: shader.doubleSided || shader.varyingWinding ? 'none' : 'back'
			},
			depthStencil: {
				format: DEPTH_FORMAT,
				depthWriteEnabled: !transparent,
				depthCompare: 'less'
			}
		};
		const entry = { descriptor, drawLayout: layout.draw, textures: shader.textures };
		if (!features) {
			this.#pipelines.set(key, entry);
		}
		return entry;
	}

	#uploadPalette({ width, height, samples }: BakedBones): GpuTexture {
		const limit = this.device.limits.maxTextureDimension2D;
		assert(width <= limit && height <= limit, 'Animation exceeds WebGPU texture dimensions');

		const size = [width, height];
		const texture = this.device.createTexture({
			label: 'Dark Star animation palettes',
			size,
			format: 'rgba32float',
			usage: TextureUsage.CopyDestination | TextureUsage.Sampled
		});

		try {
			this.device.queue.writeTexture(
				{ texture },
				samples,
				{ bytesPerRow: width * TEXEL_FLOATS * FLOAT32_BYTES },
				size
			);

			return texture;
		} catch (error) {
			texture.destroy();
			throw error;
		}
	}

	#uploadTexture(source: PreparedTexture, srgb: boolean): TextureCreation<GpuTextureView> {
		const device = this.device;
		const { image } = source;
		const { width, height } = image;
		const levels = mipCount(source);
		const compressed = 'levels' in image;
		const format = compressed
			? blockFormats[image.format] + (srgb ? '-srgb' : '')
			: bitmapFormat(srgb);
		// Other models can acquire this image while the upload is being validated.
		const validate = this.#validationScope();
		let texture: GpuTexture | undefined;
		let commands: object | undefined;

		try {
			texture = device.createTexture({
				size: [width, height],
				mipLevelCount: levels,
				format,
				usage:
					TextureUsage.CopyDestination |
					TextureUsage.Sampled |
					(compressed ? 0 : TextureUsage.Attachment)
			});
			if (compressed) {
				const blockBytes = image.format === BlockFormat.BC1 ? 8 : 16;
				let w = width;
				let h = height;

				for (let mipLevel = 0; mipLevel < levels; mipLevel++) {
					const blocks = Math.ceil(w / 4);
					device.queue.writeTexture(
						{ texture, mipLevel },
						image.levels[mipLevel],
						{ bytesPerRow: blocks * blockBytes },
						[blocks * 4, Math.ceil(h / 4) * 4]
					);
					w = Math.max(1, Math.floor(w / 2));
					h = Math.max(1, Math.floor(h / 2));
				}
			} else {
				device.queue.copyExternalImageToTexture({ source: image }, { texture }, [
					width,
					height
				]);

				if (source.maskCutoff) {
					const mips = takeMaskedMips(image, source.maskCutoff);
					for (let mipLevel = 1; mipLevel < levels; mipLevel++) {
						const { width, height, pixels } = mips[mipLevel - 1];
						device.queue.writeTexture(
							{ texture, mipLevel },
							pixels,
							{ bytesPerRow: width * 4 },
							[width, height]
						);
					}
				} else if (levels > 1) {
					commands = this.#recordMips(
						texture,
						levels,
						this.#mipPipelines.get(format)!.pipeline!
					);
				}
			}

			const value = { texture, view: texture.createView(), released: false };
			const validation = validate();

			if (commands) {
				const submitted = validationGate();
				this.#mipUploads.push({ image: value, commands, validation, submitted });
				return { value, pending: submitted.promise };
			}

			return { value, pending: validation };
		} catch (error) {
			texture?.destroy();
			void validate().catch(() => undefined);
			throw error;
		}
	}

	#mipDescriptor(format: string): object {
		const module = this.device.createShaderModule({ code: mipShader });

		return {
			layout: 'auto',
			vertex: { module, entryPoint: 'vertex' },
			fragment: { module, entryPoint: 'fragment', targets: [{ format }] }
		};
	}

	#prepareMipPipeline(format: string): Promise<void> | undefined {
		const cached = this.#mipPipelines.get(format);

		if (cached !== undefined) {
			return cached.pipeline ? undefined : cached.pending;
		}

		const pipeline = this.device.createRenderPipelineAsync(this.#mipDescriptor(format));
		const pending = pipeline.then(
			(ready) => {
				this.#mipPipelines.get(format)!.pipeline ??= ready;
			},
			(error: unknown) => {
				if (!this.#mipPipelines.get(format)?.pipeline) {
					this.#mipPipelines.delete(format);
				}
				throw error;
			}
		);
		this.#mipPipelines.set(format, { pending });
		return pending;
	}

	/** Sky textures can be visible on the first frame, before any streamed model. */
	#recordSkyMips(texture: GpuTexture, levels: number, face: number): object {
		const format = bitmapFormat(true);
		let entry = this.#mipPipelines.get(format);
		if (!entry) {
			entry = { pending: Promise.resolve() };
			this.#mipPipelines.set(format, entry);
		}
		entry.pipeline ??= this.device.createRenderPipeline(this.#mipDescriptor(format));

		return this.#recordMips(texture, levels, entry.pipeline, face);
	}

	#recordMips(texture: GpuTexture, levels: number, pipeline: GpuPipeline, layer = 0): object {
		const device = this.device;
		const sampler = (this.#mipSampler ??= device.createSampler({
			minFilter: 'linear',
			magFilter: 'linear'
		}));
		const encoder = device.createCommandEncoder();
		const layout = pipeline.getBindGroupLayout(0);
		const slice = { dimension: '2d', baseArrayLayer: layer, arrayLayerCount: 1, mipLevelCount: 1 };
		let source = texture.createView(slice);

		for (let level = 1; level < levels; level++) {
			const view = texture.createView({ ...slice, baseMipLevel: level });
			const group = device.createBindGroup({
				layout,
				entries: [
					{ binding: 0, resource: source },
					{ binding: 1, resource: sampler }
				]
			});
			const pass = encoder.beginRenderPass({
				colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store' }]
			});
			pass.setPipeline(pipeline);
			pass.setBindGroup(0, group);
			pass.draw(3, 1, 0);
			pass.end();
			source = view;
		}

		return encoder.finish();
	}

	#texture(model: GpuModel, source: PreparedTexture, srgb: boolean): GpuImage {
		let variants = model.textures.get(source);

		if (variants === undefined) {
			variants = [];
			model.textures.set(source, variants);
		}

		const index = Number(srgb);
		return (variants[index] ??= { storage: this.#textureStorage.acquire(source, srgb) });
	}

	*#material(
		model: GpuModel,
		primitive: PreparedPrimitive,
		pipeline: MeshPipeline
	): Generator<number | Promise<void>, GpuMaterial> {
		const { uniforms } = primitive;
		const key =
			pipeline.textures === 0 && !model.bones
				? new Uint32Array(uniforms.buffer, uniforms.byteOffset, uniforms.length).join(',')
				: undefined;
		const cached =
			key === undefined
				? undefined
				: (this.#untexturedMaterials.get(key) ?? model.unpublishedMaterials?.get(key));

		if (cached) {
			cached.references++;
			return cached;
		}

		const textures: { slot: number; source: TextureAsset; image: GpuImage }[] = [];

		for (let slot = 0; slot < primitive.textures.length; slot++) {
			if ((pipeline.textures & (1 << slot)) !== 0) {
				const source = primitive.textures[slot]!;
				const srgb =
					slot === ColorTextureSlot.BaseColor || slot === ColorTextureSlot.Emissive;
				let image = model.textures.get(source)?.[Number(srgb)];

				if (!image) {
					if (!this.#textureStorage.find(source, srgb)) {
						validateTextureSize(source, this.device.limits.maxTextureDimension2D);
						if (!source.maskCutoff && !('levels' in source.image) && mipCount(source) > 1) {
							const pending = this.#prepareMipPipeline(bitmapFormat(srgb));

							if (pending) {
								yield pending;
							}
						}

						if (!this.#textureStorage.find(source, srgb)) {
							yield textureBytes(source);
						}
					}
					image = this.#texture(model, source, srgb);
				}

				textures.push({ slot, source, image });
			}
		}

		const bytes = new Uint8Array(uniforms.buffer, uniforms.byteOffset, uniforms.byteLength);
		assert(bytes.length === DRAW_FLOATS * FLOAT32_BYTES, 'Invalid draw uniform size');
		yield bytes.length;
		const uniform = this.#upload(bytes, BufferUsage.Uniform);

		try {
			const entries: { binding: number; resource: object }[] = [
				{ binding: 0, resource: { buffer: uniform } }
			];

			for (const { slot, source, image } of textures) {
				const sampler = (image.sampler ??= this.#samplers.acquire(source));

				if (image.storage.pending) {
					(this.#sharedValidation ??= new Set()).add(image.storage.pending);
				}

				if (sampler.pending) {
					(this.#sharedValidation ??= new Set()).add(sampler.pending);
				}
				entries.push(
					{ binding: slot * 2 + 1, resource: image.storage.value.view },
					{ binding: slot * 2 + 2, resource: sampler.value }
				);
			}
			if (model.bones) {
				entries.push({ binding: BONE_BINDING, resource: model.bones.texture.createView() });
			}

			const bindings = this.device.createBindGroup({ layout: pipeline.drawLayout, entries });
			const material = { uniform, bindings, key, references: 1 };

			if (key !== undefined) {
				(model.unpublishedMaterials ??= new Map()).set(key, material);
			}

			return material;
		} catch (error) {
			uniform.destroy();
			throw error;
		}
	}

	#releaseMaterial(material: GpuMaterial): void {
		if (--material.references === 0) {
			material.uniform.destroy();

			if (
				material.key !== undefined &&
				this.#untexturedMaterials.get(material.key) === material
			) {
				this.#untexturedMaterials.delete(material.key);
			}
		}
	}

	#drawPrimitive(
		pass: GpuDrawEncoder,
		state: DrawState,
		primitive: GpuPrimitive,
		variant: number,
		count: number,
		indirect?: IndirectDraws,
		offset = 0
	): void {
		const base = primitive.pipelines[variant & BASE_VARIANT_MASK];
		const profile = variant >>> PROFILE_SHIFT;
		const pipeline = (profile ? base.profiles![profile] : base).pipeline!;

		if (state.pipeline !== pipeline) {
			pass.setPipeline(pipeline);
			state.pipeline = pipeline;
		}

		if (state.bindings !== primitive.material.bindings) {
			pass.setBindGroup(1, primitive.material.bindings);
			state.bindings = primitive.material.bindings;
		}

		const {
			storage: { vertex, index },
			firstVertex,
			firstIndex,
			indexFormat
		} = primitive.geometry;
		const vertexBuffer = vertex.slab.buffer;
		if (state.vertex !== vertexBuffer) {
			pass.setVertexBuffer(0, vertexBuffer);
			state.vertex = vertexBuffer;
		}
		const geometry = primitive.prepared.geometry;

		if (index && geometry.indices) {
			const indexBuffer = index.slab.buffer;
			if (state.index !== indexBuffer || state.indexFormat !== indexFormat) {
				pass.setIndexBuffer(indexBuffer, indexFormat!);
				state.index = indexBuffer;
				state.indexFormat = indexFormat;
			}
			if (indirect) {
				const args = indirect.arguments;
				args[offset] = geometry.indices.count;
				args[offset + 1] = count;
				args[offset + 2] = firstIndex;
				args[offset + 3] = firstVertex;
				pass.drawIndexedIndirect(indirect.buffer, offset * GPU_BUFFER_ALIGNMENT);
			} else {
				pass.drawIndexed(geometry.indices.count, count, firstIndex, firstVertex);
			}
		} else if (indirect) {
			const args = indirect.arguments;
			args[offset] = geometry.vertexCount;
			args[offset + 1] = count;
			args[offset + 2] = firstVertex;
			pass.drawIndirect(indirect.buffer, offset * GPU_BUFFER_ALIGNMENT);
		} else {
			pass.draw(geometry.vertexCount, count, firstVertex);
		}
	}
}

const attributes = (widths: readonly number[], start: number) => {
	let offset = 0;

	return widths.map((width, index) => {
		const entry = { shaderLocation: start + index, offset, format: 'float32x' + width };
		offset += width * FLOAT32_BYTES;

		return entry;
	});
};

const requestDevice = async (gpu: Gpu, profile?: boolean): Promise<GpuDevice | undefined> => {
	try {
		const adapter = await gpu.requestAdapter();

		if (!adapter) {
			return undefined;
		}

		const requiredFeatures = adapter.features.has(BC_FEATURE) ? [BC_FEATURE] : [];
		if (profile && adapter.features.has(TIMESTAMP_FEATURE)) {
			requiredFeatures.push(TIMESTAMP_FEATURE);
		}

		return await adapter.requestDevice({
			requiredLimits: { maxTextureDimension2D: adapter.limits.maxTextureDimension2D },
			requiredFeatures
		});
	} catch {
		return undefined;
	}
};

/** @internal Attempts device acquisition before binding the canvas to WebGPU. */
export const createWebGpu = async (
	canvas: HTMLCanvasElement,
	options: RenderOptions
): Promise<GraphicsBackend | undefined> => {
	const gpu = (globalThis.navigator as (Navigator & { gpu?: Gpu }) | undefined)?.gpu;

	if (gpu === undefined) {
		return undefined;
	}

	const device = await requestDevice(gpu, options.profile);

	if (device === undefined) {
		return undefined;
	}

	const context = canvas.getContext('webgpu') as GpuContext | null;

	if (!context) {
		device.destroy();

		return undefined;
	}

	try {
		const format = gpu.getPreferredCanvasFormat();
		const viewFormat = format + '-srgb';
		context.configure({ device, format, viewFormats: [viewFormat], alphaMode: 'opaque' });
		const uniformVisibility = ShaderStage.Vertex | ShaderStage.Fragment;
		const viewLayout = device.createBindGroupLayout({
			entries: [{ binding: 0, visibility: uniformVisibility, buffer: { type: 'uniform' } }]
		});
		return new WebGpuBackend(device, context, viewFormat, viewLayout, options);
	} catch (error) {
		context.unconfigure();
		device.destroy();

		throw error;
	}
};
