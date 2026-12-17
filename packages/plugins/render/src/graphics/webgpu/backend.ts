import { assert } from '@dark-star/ecs';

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
import type { BufferStorage } from '../buffer-storage';
import {
	ColorTextureSlot,
	DRAW_FLOATS,
	FLOAT32_BYTES,
	FRAME_CLEAR_COLOR,
	INSTANCE_ATTRIBUTE_FLOATS,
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
	type PreparedPrimitive
} from '../frame';
import { GeometryArena } from '../geometry-arena';
import { GeometryStorage, type SharedGeometry } from '../geometry-storage';
import { InstanceArena, type InstanceAllocation } from '../instance-arena';
import { meshPreparation, type MeshShader, type VertexLayout } from '../mesh-layout';
import { SamplerCache, type SharedSampler } from '../samplers';
import { TextureStorage, type SharedTexture, type TextureCreation } from '../texture-storage';
import {
	BufferUsage,
	TextureUsage,
	type Gpu,
	type GpuBuffer,
	type GpuBundleEncoder,
	type GpuCommandEncoder,
	type GpuContext,
	type GpuDevice,
	type GpuDrawEncoder,
	type GpuPipeline,
	type GpuTexture
} from './device';
import { Occlusion, type OcclusionPacket } from './occlusion';
import { mipShader, webGpuShader } from './shaders';

const ShaderStage = { Vertex: 1, Fragment: 2 } as const;
const DRAW_TEXTURE_COUNT = 5;
const GPU_BUFFER_ALIGNMENT = 4;
const OPAQUE_BATCHES_PER_BUNDLE = 128;
const INDIRECT_WORDS = 5;
const DEPTH_FORMAT = 'depth24plus';
const FALLBACK_VARIANT = (InstanceWinding.Mixed << 1) | 1;

interface GpuTextureView {
	readonly texture: GpuTexture;
	readonly view: object;
	released: boolean;
}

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
}

interface DrawState {
	pipeline?: GpuPipeline;
	bindings?: object;
	vertex?: GpuBuffer;
	index?: GpuBuffer;
	indexFormat?: string;
}

interface GpuModel {
	allocation?: InstanceAllocation<GpuBuffer>;
	unpublishedMaterials?: Map<string, GpuMaterial>;
	variant: number;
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

const bufferStorage = <TData extends Float32Array<ArrayBuffer> | Uint8Array<ArrayBuffer>>(
	device: GpuDevice,
	usage: number
): BufferStorage<GpuBuffer, TData> => ({
	maxBufferSize: device.limits.maxBufferSize,
	create: (size) => device.createBuffer({ size, usage: usage | BufferUsage.CopyDestination }),
	write: device.queue.writeBuffer.bind(device.queue),
	destroy: (buffer) => buffer.destroy()
});

class WebGpuBackend implements GraphicsBackend {
	readonly #models = new Map<ModelAsset, GpuModel>();
	readonly #instances: InstanceArena<GpuBuffer>;
	readonly #vertices: GeometryArena<GpuBuffer>;
	readonly #indices: GeometryArena<GpuBuffer>;
	readonly #geometryStorage: GeometryStorage<GpuBuffer>;
	#geometryScope?: ReturnType<typeof validationGate>;
	readonly #geometryValidation = (create: boolean): Promise<void> | undefined =>
		(create ? (this.#geometryScope ??= validationGate()) : this.#geometryScope)?.promise;
	readonly #drawModels: GpuModel[] = [];
	readonly #chunks: (BundleChunk | undefined)[] = [];
	readonly #bundles: object[] = [];
	readonly #pipelines = new Map<number, MeshPipeline>();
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
	readonly #view: GpuBuffer;
	readonly #viewBindings: object;
	readonly #occlusion?: Occlusion;
	readonly #occlusionPackets: { packet: OcclusionPacket; indirect: GpuBuffer }[] = [];
	#occlusionActive = false;
	#depth?: GpuTexture;
	#depthView?: object;
	#width = 0;
	#height = 0;
	#lost = false;
	#viewRevision = -1;
	#batchRevision = -1;
	#pipelinesChanged = false;
	#orderRevision?: number;

	public constructor(
		public readonly device: GpuDevice,
		public readonly context: GpuContext,
		public readonly viewFormat: string,
		public readonly viewLayout: object,
		occlusion: boolean
	) {
		this.#instances = new InstanceArena(bufferStorage(device, BufferUsage.Vertex));
		this.#vertices = new GeometryArena(bufferStorage(device, BufferUsage.Vertex));
		this.#indices = new GeometryArena(bufferStorage(device, BufferUsage.Index));
		this.#geometryStorage = new GeometryStorage(this.#vertices, this.#indices, true);
		this.#view = device.createBuffer({
			size: VIEW_FLOATS * FLOAT32_BYTES,
			usage: BufferUsage.Uniform | BufferUsage.CopyDestination
		});
		this.#viewBindings = device.createBindGroup({
			layout: viewLayout,
			entries: [{ binding: 0, resource: { buffer: this.#view } }]
		});
		if (occlusion) {
			this.#occlusion = new Occlusion(device, this.#view);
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
			const geometry = this.#geometryScope;
			this.#sharedValidation = undefined;
			this.#geometryScope = undefined;
			const validation = close();

			if (geometry) {
				void validation.then(geometry.resolve, geometry.reject);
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

	public *prepare(asset: ModelAsset): ModelUpload {
		const { primitives } = prepareModel(asset);
		const model: GpuModel = {
			variant: FALLBACK_VARIANT,
			hasOpaque: primitives.some((primitive) => !primitive.blend),
			primitives: [],
			geometries: new Map(),
			textures: new Map()
		};
		this.#models.set(asset, model);
		const required = new Set<Promise<GpuPipeline>>();

		for (const prepared of primitives) {
			const { shaders, vertices, bytes } = meshPreparation(prepared);
			const fallback = this.#pipeline(shaders[FALLBACK_VARIANT], vertices);
			const translation = this.#pipeline(shaders[TRANSLATION_VARIANT], vertices);
			for (const pipeline of [fallback, translation]) {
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
					this.#geometryValidation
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

		const device = this.device;

		if (this.#width !== frame.width || this.#height !== frame.height) {
			this.#depth?.destroy();
			this.#depth = device.createTexture({
				size: [frame.width, frame.height],
				format: DEPTH_FORMAT,
				usage: TextureUsage.Attachment | (this.#occlusion ? TextureUsage.Sampled : 0)
			});
			this.#depthView = this.#depth.createView();
			this.#width = frame.width;
			this.#height = frame.height;
		}

		if (this.#viewRevision !== frame.viewRevision) {
			device.queue.writeBuffer(this.#view, 0, frame.view);
			this.#viewRevision = frame.viewRevision;
		}

		const batchesChanged = this.#batchRevision !== frame.batchRevision;
		const pipelinesChanged = this.#pipelinesChanged;
		const orderChanged = this.#orderRevision !== frame.opaqueOrder?.revision;
		const batches = frame.batches;
		const occluder = this.#occlusion?.select(frame);
		const occlusionActive = occluder !== undefined;
		const occlusionChanged = this.#occlusionActive !== occlusionActive;
		this.#occlusionActive = occlusionActive;
		this.#occlusion?.invalidate(frame.dirtyBatches);

		if (batchesChanged) {
			this.#instances.reserve(batches, frame.instanceCapacityHint);
			this.#drawModels.length = 0;

			for (const batch of batches) {
				this.#drawModels.push(this.#models.get(batch.model)!);
			}
		}

		this.#instances.uploadDirty(frame.dirtyBatches, this.#drawModels);

		if (batchesChanged || pipelinesChanged) {
			for (let index = 0; index < batches.length; index++) {
				const model = this.#drawModels[index];
				model.variant = this.#selectVariant(model, instanceVariant(batches[index]));
			}
			this.#batchRevision = frame.batchRevision;
			this.#pipelinesChanged = false;
		}
		if (batchesChanged || pipelinesChanged || orderChanged || occlusionChanged) {
			this.#prepareOpaqueBundles(frame.opaqueOrder?.batches ?? batches);
			this.#orderRevision = frame.opaqueOrder?.revision;
		}

		const commands = device.createCommandEncoder();
		const color = this.context.getCurrentTexture().createView({ format: this.viewFormat });
		if (occluder) {
			this.#drawOccluder(commands, color, frame, occluder);
		} else if (occlusionChanged) {
			// Indirect buffers may still contain counts from the previous occlusion pass.
			for (const chunk of this.#chunks) {
				if (chunk?.indirect?.packet) {
					device.queue.writeBuffer(chunk.indirect.buffer, 0, chunk.indirect.arguments);
				}
			}
		}

		const pass = commands.beginRenderPass({
			colorAttachments: [
				{
					view: color,
					clearValue: FRAME_CLEAR_COLOR,
					loadOp: occluder ? 'load' : 'clear',
					storeOp: 'store'
				}
			],
			depthStencilAttachment: {
				view: this.#depthView,
				depthClearValue: 1,
				depthLoadOp: occluder ? 'load' : 'clear',
				depthStoreOp: 'discard'
			}
		});

		if (this.#bundles.length !== 0) {
			pass.executeBundles(this.#bundles);
		}

		if (frame.transparent.length > 0) {
			const state: DrawState = {};
			pass.setBindGroup(0, this.#viewBindings);

			for (const draw of frame.transparent) {
				const model = this.#models.get(draw.batch.model)!;
				this.#bindInstances(pass, model.allocation!, draw.row, model.variant);
				this.#drawPrimitive(
					pass,
					state,
					model.primitives[draw.primitive],
					model.variant,
					draw.count
				);
			}
		}

		pass.end();
		device.queue.submit([commands.finish()]);
		return true;
	}

	#drawOccluder(
		commands: GpuCommandEncoder,
		color: object,
		frame: Frame,
		batch: ModelBatch
	): void {
		const model = this.#drawModels[batch.activeIndex];
		const pass = commands.beginRenderPass({
			colorAttachments: [
				{ view: color, clearValue: FRAME_CLEAR_COLOR, loadOp: 'clear', storeOp: 'store' }
			],
			depthStencilAttachment: {
				view: this.#depthView,
				depthClearValue: 1,
				depthLoadOp: 'clear',
				depthStoreOp: 'store'
			}
		});
		pass.setBindGroup(0, this.#viewBindings);
		this.#bindInstances(pass, model.allocation!, 0, model.variant);
		const state: DrawState = {};
		for (const primitive of model.primitives) {
			if (!primitive.prepared.blend) {
				this.#drawPrimitive(pass, state, primitive, model.variant, batch.count);
			}
		}
		pass.end();

		const occlusion = this.#occlusion!;
		occlusion.reduce(commands, this.#depthView!, frame.width, frame.height);
		for (const chunk of this.#chunks) {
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
						draw.batch === batch
					);
				}
			}
		}
		occlusion.cull(commands, this.#occlusionPackets);
	}

	public release(asset: ModelAsset): void {
		const model = this.#models.get(asset);

		if (model === undefined) {
			return;
		}

		this.#models.delete(asset);

		if (model.allocation) {
			for (let index = 0; index < this.#chunks.length; index++) {
				const chunk = this.#chunks[index];
				if (chunk?.draws.some((draw) => draw.model === model)) {
					releaseChunk(chunk);
					this.#chunks[index] = undefined;
					this.#batchRevision = -1;
				}
			}

			this.#instances.release(model.allocation);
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

	public [Symbol.dispose](): void {
		for (const chunk of this.#chunks) {
			releaseChunk(chunk);
		}
		this.#chunks.length = 0;
		this.#drawModels.length = 0;
		this.#bundles.length = 0;
		this.#occlusionPackets.length = 0;

		for (const asset of this.#models.keys()) {
			this.release(asset);
		}

		this.#instances[Symbol.dispose]();
		this.#vertices[Symbol.dispose]();
		this.#indices[Symbol.dispose]();
		this.#pipelines.clear();
		this.#layouts.clear();
		this.#depth?.destroy();
		this.#view.destroy();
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

	#prepareOpaqueBundles(batches: readonly ModelBatch[]): void {
		const count = Math.ceil(batches.length / OPAQUE_BATCHES_PER_BUNDLE);
		for (let index = count; index < this.#chunks.length; index++) {
			releaseChunk(this.#chunks[index]);
		}
		this.#chunks.length = count;
		this.#bundles.length = 0;
		this.#occlusionPackets.length = 0;

		for (let chunkIndex = 0; chunkIndex < count; chunkIndex++) {
			const start = chunkIndex * OPAQUE_BATCHES_PER_BUNDLE;
			const end = Math.min(start + OPAQUE_BATCHES_PER_BUNDLE, batches.length);
			let chunk = this.#chunks[chunkIndex];

			if (
				!chunk ||
				!this.#matchesBundle(chunk, batches, start, end) ||
				(this.#occlusionActive && chunk.bundle && !chunk.indirect?.packet)
			) {
				const previous = chunk;
				chunk = this.#recordBundle(
					batches,
					start,
					end,
					this.#occlusionActive || previous?.indirect !== undefined
				);
				releaseChunk(previous);
				this.#chunks[chunkIndex] = chunk;
			} else if (this.#updateBundleCounts(chunk, batches, start)) {
				chunk = this.#recordBundle(batches, start, end, true);
				this.#chunks[chunkIndex] = chunk;
			}

			if (chunk.bundle) {
				this.#bundles.push(chunk.bundle);
			}
			if (chunk.indirect?.packet) {
				this.#occlusionPackets.push({
					packet: chunk.indirect.packet,
					indirect: chunk.indirect.buffer
				});
			}
		}
	}

	#matchesBundle(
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
			const model = this.#drawModels[batches[index].activeIndex];
			const draw = draws[index - start];

			if (
				draw.model !== model ||
				draw.allocation !== model.allocation ||
				draw.variant !== model.variant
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
				for (const primitive of this.#drawModels[batches[index].activeIndex].primitives) {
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
						(this.#occlusionActive ? BufferUsage.Storage : 0)
				});
				const packet = this.#occlusionActive
					? this.#occlusion!.createPacket(end - start)
					: undefined;
				indirect = { buffer, arguments: args, packet };
			}
		}

		for (let index = start; index < end; index++) {
			const batch = batches[index];
			const model = this.#drawModels[batch.activeIndex];
			const allocation = model.allocation!;
			const count = batch.count;
			const first = offset;

			if (!model.hasOpaque) {
				draws.push({
					batch,
					model,
					allocation,
					count,
					variant: model.variant,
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
				encoder.setBindGroup(0, this.#viewBindings);
			}

			this.#bindInstances(encoder, allocation, 0, model.variant);

			for (const primitive of model.primitives) {
				if (!primitive.prepared.blend) {
					this.#drawPrimitive(
						encoder,
						state,
						primitive,
						model.variant,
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
				allocation,
				count,
				variant: model.variant,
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
		if (variant !== TRANSLATION_VARIANT) {
			encoder.setVertexBuffer(
				2,
				slab.attributes!.buffer,
				first * INSTANCE_ATTRIBUTE_FLOATS * FLOAT32_BYTES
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

	#selectVariant(model: GpuModel, variant: number): number {
		let ready = true;

		for (const primitive of model.primitives) {
			const entry = (primitive.pipelines[variant] ??= this.#pipeline(
				primitive.shaders[variant],
				primitive.geometry.storage.source.layout
			));

			if (!entry.pipeline) {
				ready = false;

				if (!entry.pending && !entry.specializationFailed) {
					void this.#compilePipeline(entry)!.then(
						() => {
							this.#pipelinesChanged = true;
						},
						(error: unknown) => {
							entry.specializationFailed = true;
							console.warn('Could not specialize a render pipeline', error);
						}
					);
				}
			}
		}

		return ready ? variant : FALLBACK_VARIANT;
	}

	#pipeline(shader: MeshShader, vertices: VertexLayout): MeshPipeline {
		const cached = this.#pipelines.get(shader.key);

		if (cached) {
			return cached;
		}

		const device = this.device;
		let layout = this.#layouts.get(shader.textures);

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

			const draw = device.createBindGroupLayout({ entries });
			layout = {
				draw,
				pipeline: device.createPipelineLayout({ bindGroupLayouts: [this.viewLayout, draw] })
			};
			this.#layouts.set(shader.textures, layout);
		}

		const label = 'Dark Star mesh ' + shader.key;
		const module = device.createShaderModule({ label, code: webGpuShader(shader) });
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
			buffers.push({
				arrayStride: INSTANCE_ATTRIBUTE_FLOATS * FLOAT32_BYTES,
				stepMode: 'instance',
				attributes: attributes(shader.tinted ? [4, 3, 4] : [4, 3], 6)
			});
		}
		const descriptor = {
			label,
			layout: layout.pipeline,
			vertex: {
				module,
				entryPoint: 'vertex',
				buffers
			},
			fragment: {
				module,
				entryPoint: 'fragment',
				targets: [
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
		this.#pipelines.set(shader.key, entry);
		return entry;
	}

	#uploadTexture(source: TextureAsset, srgb: boolean): TextureCreation<GpuTextureView> {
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

				if (levels > 1) {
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

	#prepareMipPipeline(format: string): Promise<void> | undefined {
		const cached = this.#mipPipelines.get(format);

		if (cached !== undefined) {
			return cached.pipeline ? undefined : cached.pending;
		}

		const device = this.device;
		const module = device.createShaderModule({ code: mipShader });
		const pipeline = device.createRenderPipelineAsync({
			layout: 'auto',
			vertex: { module, entryPoint: 'vertex' },
			fragment: { module, entryPoint: 'fragment', targets: [{ format }] }
		});
		const pending = pipeline.then(
			(ready) => {
				this.#mipPipelines.get(format)!.pipeline = ready;
			},
			(error: unknown) => {
				this.#mipPipelines.delete(format);
				throw error;
			}
		);
		this.#mipPipelines.set(format, { pending });
		return pending;
	}

	#recordMips(texture: GpuTexture, levels: number, pipeline: GpuPipeline): object {
		const device = this.device;
		const sampler = (this.#mipSampler ??= device.createSampler({
			minFilter: 'linear',
			magFilter: 'linear'
		}));
		const encoder = device.createCommandEncoder();
		const layout = pipeline.getBindGroupLayout(0);
		let source = texture.createView({ baseMipLevel: 0, mipLevelCount: 1 });

		for (let level = 1; level < levels; level++) {
			const view = texture.createView({ baseMipLevel: level, mipLevelCount: 1 });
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

	#texture(model: GpuModel, source: TextureAsset, srgb: boolean): GpuImage {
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
			pipeline.textures === 0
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
						if (!('levels' in source.image) && mipCount(source) > 1) {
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
		const pipeline = primitive.pipelines[variant].pipeline!;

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

const requestDevice = async (gpu: Gpu): Promise<GpuDevice | undefined> => {
	try {
		const adapter = await gpu.requestAdapter();

		return await adapter?.requestDevice({
			requiredLimits: { maxTextureDimension2D: adapter.limits.maxTextureDimension2D },
			requiredFeatures: adapter.features.has(BC_FEATURE) ? [BC_FEATURE] : []
		});
	} catch {
		return undefined;
	}
};

/** @internal Attempts device acquisition before binding the canvas to WebGPU. */
export const createWebGpu = async (
	canvas: HTMLCanvasElement,
	occlusion: boolean
): Promise<GraphicsBackend | undefined> => {
	const gpu = (globalThis.navigator as (Navigator & { gpu?: Gpu }) | undefined)?.gpu;

	if (gpu === undefined) {
		return undefined;
	}

	const device = await requestDevice(gpu);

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
		return new WebGpuBackend(device, context, viewFormat, viewLayout, occlusion);
	} catch (error) {
		context.unconfigure();
		device.destroy();

		throw error;
	}
};
