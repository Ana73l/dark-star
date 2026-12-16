import { assert } from '@dark-star/ecs';

import {
	AlphaMode,
	IndexFormat,
	modelBytes,
	TextureFilter,
	TextureWrap,
	type ModelAsset,
	type ModelPrimitive,
	type TextureAsset
} from '../model';
import {
	ColorTextureSlot,
	DRAW_FLOATS,
	FLOAT32_BYTES,
	FRAME_CLEAR_COLOR,
	INSTANCE_ATTRIBUTE_FLOATS,
	INSTANCE_POSITION_FLOATS,
	prepareModel,
	VIEW_FLOATS,
	type Frame,
	type GraphicsBackend,
	type ModelBatch,
	type PreparedPrimitive
} from './frame';
import { GeometryArena, type GeometrySpan } from './webgpu-geometry-arena';
import { InstanceArena, type InstanceAllocation } from './webgpu-instance-arena';
import { meshShader, packVertices, vertexLayout, type MeshShader } from './webgpu-mesh';
import { webGpuShader } from './webgpu-shaders';

// Browser TypeScript libraries can omit WebGPU. These interfaces describe the
// portion the backend uses without imposing an ambient type on consumers.
type GpuBuffer = {
	getMappedRange(): ArrayBuffer;
	unmap(): void;
	destroy(): void;
};

type GpuTexture = {
	createView(descriptor?: object): object;
	destroy(): void;
};

type GpuPipeline = object;

type GpuDrawEncoder = {
	setPipeline(pipeline: GpuPipeline): void;
	setBindGroup(index: number, group: object): void;
	setVertexBuffer(index: number, buffer: GpuBuffer, offset?: number): void;
	setIndexBuffer(buffer: GpuBuffer, format: string): void;
	draw(vertices: number, instances: number, firstVertex: number): void;
	drawIndexed(indices: number, instances: number, firstIndex: number, baseVertex: number): void;
};

type GpuPass = GpuDrawEncoder & { executeBundles(bundles: readonly object[]): void; end(): void };
type GpuBundleEncoder = GpuDrawEncoder & { finish(): object };

type GpuDevice = {
	lost: Promise<unknown>;
	limits: { readonly maxBufferSize: number };
	queue: {
		writeBuffer(
			buffer: GpuBuffer,
			offset: number,
			data: Float32Array<ArrayBuffer> | Uint8Array<ArrayBuffer>,
			start?: number,
			count?: number
		): void;
		copyExternalImageToTexture(source: object, destination: object, size: object): void;
		submit(commands: readonly object[]): void;
	};
	createBuffer(descriptor: object): GpuBuffer;
	createTexture(descriptor: object): GpuTexture;
	createSampler(descriptor: object): object;
	createShaderModule(descriptor: object): object;
	createBindGroupLayout(descriptor: object): object;
	createPipelineLayout(descriptor: object): object;
	createRenderPipeline(descriptor: object): GpuPipeline;
	createRenderPipelineAsync(descriptor: object): Promise<GpuPipeline>;
	createBindGroup(descriptor: object): object;
	createRenderBundleEncoder(descriptor: object): GpuBundleEncoder;
	createCommandEncoder(): { beginRenderPass(descriptor: object): GpuPass; finish(): object };
	destroy(): void;
};

type GpuContext = {
	configure(descriptor: object): void;
	getCurrentTexture(): GpuTexture;
	unconfigure(): void;
};

type Gpu = {
	requestAdapter(): Promise<{ requestDevice(): Promise<GpuDevice> } | null>;
	getPreferredCanvasFormat(): string;
};

const BufferUsage = { CopyDestination: 8, Index: 16, Vertex: 32, Uniform: 64 } as const;
const TextureUsage = { CopyDestination: 2, Sampled: 4, Attachment: 16 } as const;
const ShaderStage = { Vertex: 1, Fragment: 2 } as const;
const DRAW_TEXTURE_COUNT = 5;
const GPU_BUFFER_ALIGNMENT = 4;
const OPAQUE_BATCHES_PER_BUNDLE = 128;
const DEPTH_FORMAT = 'depth24plus';

interface GpuImage {
	readonly texture: GpuTexture;
	readonly view: object;
	readonly sampler: object;
}

interface GpuGeometry {
	readonly vertex: GeometrySpan<GpuBuffer>;
	readonly firstVertex: number;
	readonly index?: GeometrySpan<GpuBuffer>;
	readonly firstIndex: number;
	readonly indexFormat?: string;
}

interface GpuPrimitive {
	readonly prepared: PreparedPrimitive;
	readonly geometry: GpuGeometry;
	readonly material: GpuMaterial;
	readonly pipelines: readonly MeshPipeline[];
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
	readonly vertices: ReturnType<typeof vertexLayout>;
	readonly textures: number;
	pipeline?: GpuPipeline;
	pending?: Promise<GpuPipeline>;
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
	variant: number;
	readonly hasOpaque: boolean;
	readonly primitives: GpuPrimitive[];
	readonly geometries: Map<ModelPrimitive, GpuGeometry>;
	readonly textures: Map<TextureAsset, (GpuImage | undefined)[]>;
}

interface BundleDraw {
	readonly model: GpuModel;
	readonly allocation: InstanceAllocation<GpuBuffer>;
	readonly count: number;
	readonly variant: number;
}

interface BundleChunk {
	readonly draws: readonly BundleDraw[];
	readonly bundle?: object;
}

const addressMode = (value: number): string =>
	value === TextureWrap.Repeat
		? 'repeat'
		: value === TextureWrap.MirroredRepeat
			? 'mirror-repeat'
			: 'clamp-to-edge';

const minFilter = (value: number): string =>
	value === TextureFilter.Nearest ||
	value === TextureFilter.NearestMipmapNearest ||
	value === TextureFilter.NearestMipmapLinear
		? 'nearest'
		: 'linear';

const aligned = (bytes: number): number =>
	Math.ceil(bytes / GPU_BUFFER_ALIGNMENT) * GPU_BUFFER_ALIGNMENT;

class WebGpuBackend implements GraphicsBackend {
	readonly #models = new Map<ModelBatch, GpuModel>();
	readonly #instances: InstanceArena<GpuBuffer>;
	readonly #vertices: GeometryArena<GpuBuffer>;
	readonly #indices: GeometryArena<GpuBuffer>;
	readonly #drawModels: GpuModel[] = [];
	readonly #chunks: (BundleChunk | undefined)[] = [];
	readonly #bundles: object[] = [];
	readonly #pipelines = new Map<number, MeshPipeline>();
	readonly #layouts = new Map<number, { draw: object; pipeline: object }>();
	readonly #untexturedMaterials = new Map<string, GpuMaterial>();
	readonly #view: GpuBuffer;
	readonly #viewBindings: object;
	#depth?: GpuTexture;
	#depthView?: object;
	#width = 0;
	#height = 0;
	#lost = false;
	#viewRevision = -1;

	public constructor(
		public readonly device: GpuDevice,
		public readonly context: GpuContext,
		public readonly viewFormat: string,
		public readonly viewLayout: object
	) {
		this.#instances = new InstanceArena(device);
		this.#vertices = new GeometryArena(device, BufferUsage.Vertex);
		this.#indices = new GeometryArena(device, BufferUsage.Index);
		this.#view = device.createBuffer({
			size: VIEW_FLOATS * FLOAT32_BYTES,
			usage: BufferUsage.Uniform | BufferUsage.CopyDestination
		});
		this.#viewBindings = device.createBindGroup({
			layout: viewLayout,
			entries: [{ binding: 0, resource: { buffer: this.#view } }]
		});
		void device.lost.then(() => {
			this.#lost = true;
		});
	}

	public async prepare(model: ModelAsset): Promise<void> {
		const pending = new Set<Promise<GpuPipeline>>();

		for (const primitive of prepareModel(model).primitives) {
			for (const entry of this.#meshPipelines(primitive)) {
				if (entry.pipeline) {
					continue;
				}

				entry.pending ??= this.device.createRenderPipelineAsync(entry.descriptor).then(
					(pipeline) => {
						entry.pending = undefined;
						return (entry.pipeline ??= pipeline);
					},
					(error: unknown) => {
						entry.pending = undefined;
						throw error;
					}
				);
				pending.add(entry.pending);
			}
		}

		await Promise.all(pending);
	}

	public draw(frame: Frame): void {
		if (this.#lost) {
			return;
		}

		const device = this.device;

		if (this.#width !== frame.width || this.#height !== frame.height) {
			this.#depth?.destroy();
			this.#depth = device.createTexture({
				size: [frame.width, frame.height],
				format: DEPTH_FORMAT,
				usage: TextureUsage.Attachment
			});
			this.#depthView = this.#depth.createView();
			this.#width = frame.width;
			this.#height = frame.height;
		}

		if (this.#viewRevision !== frame.viewRevision) {
			device.queue.writeBuffer(this.#view, 0, frame.view);
			this.#viewRevision = frame.viewRevision;
		}

		this.#instances.reserve(frame.batches);
		this.#drawModels.length = 0;

		for (const batch of frame.batches) {
			const model = this.#model(batch);
			model.variant = Number(batch.tintedCount > 0) | (Number(batch.scaledCount > 0) << 1);
			model.allocation = this.#instances.stage(batch, model.allocation);
			this.#drawModels.push(model);
		}

		this.#instances.flush();
		this.#prepareOpaqueBundles(frame.batches);
		const commands = device.createCommandEncoder();
		const pass = commands.beginRenderPass({
			colorAttachments: [
				{
					view: this.context.getCurrentTexture().createView({ format: this.viewFormat }),
					clearValue: FRAME_CLEAR_COLOR,
					loadOp: 'clear',
					storeOp: 'store'
				}
			],
			depthStencilAttachment: {
				view: this.#depthView,
				depthClearValue: 1,
				depthLoadOp: 'clear',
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
				const model = this.#models.get(draw.batch)!;
				this.#bindInstances(pass, model.allocation!, draw.row);
				this.#drawPrimitive(
					pass,
					state,
					model.primitives[draw.primitive],
					model.variant,
					1
				);
			}
		}

		pass.end();
		device.queue.submit([commands.finish()]);
	}

	public release(batch: ModelBatch): void {
		const model = this.#models.get(batch);

		if (model === undefined) {
			return;
		}

		this.#models.delete(batch);

		for (let index = 0; index < this.#chunks.length; index++) {
			if (this.#chunks[index]?.draws.some((draw) => draw.model === model)) {
				this.#chunks[index] = undefined;
			}
		}

		this.#bundles.length = 0;

		if (model.allocation) {
			this.#instances.release(model.allocation);
		}

		for (const primitive of model.primitives) {
			this.#releaseMaterial(primitive.material);
		}

		for (const geometry of model.geometries.values()) {
			this.#vertices.release(geometry.vertex);
			if (geometry.index) {
				this.#indices.release(geometry.index);
			}
		}

		for (const variants of model.textures.values()) {
			for (const image of variants) {
				image?.texture.destroy();
			}
		}
	}

	public [Symbol.dispose](): void {
		this.#chunks.length = 0;
		this.#drawModels.length = 0;
		this.#bundles.length = 0;

		for (const batch of this.#models.keys()) {
			this.release(batch);
		}

		this.#instances[Symbol.dispose]();
		this.#vertices[Symbol.dispose]();
		this.#indices[Symbol.dispose]();
		this.#pipelines.clear();
		this.#layouts.clear();
		this.#depth?.destroy();
		this.#view.destroy();
		this.context.unconfigure();
		this.device.destroy();
	}

	#upload(data: Uint8Array<ArrayBuffer>, usage: number): GpuBuffer {
		const buffer = this.device.createBuffer({
			size: aligned(data.byteLength),
			usage,
			mappedAtCreation: true
		});
		new Uint8Array(buffer.getMappedRange()).set(data);
		buffer.unmap();

		return buffer;
	}

	#prepareOpaqueBundles(batches: readonly ModelBatch[]): void {
		const count = Math.ceil(batches.length / OPAQUE_BATCHES_PER_BUNDLE);
		this.#chunks.length = count;
		this.#bundles.length = 0;

		for (let chunkIndex = 0; chunkIndex < count; chunkIndex++) {
			const start = chunkIndex * OPAQUE_BATCHES_PER_BUNDLE;
			const end = Math.min(start + OPAQUE_BATCHES_PER_BUNDLE, batches.length);
			let chunk = this.#chunks[chunkIndex];

			if (!chunk || !this.#matchesBundle(chunk, batches, start, end)) {
				chunk = this.#recordBundle(batches, start, end);
				this.#chunks[chunkIndex] = chunk;
			}

			if (chunk.bundle) {
				this.#bundles.push(chunk.bundle);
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
			const model = this.#drawModels[index];
			const draw = draws[index - start];

			if (
				draw.model !== model ||
				draw.allocation !== model.allocation ||
				draw.variant !== model.variant ||
				draw.count !== batches[index].count
			) {
				return false;
			}
		}

		return true;
	}

	#recordBundle(batches: readonly ModelBatch[], start: number, end: number): BundleChunk {
		const draws: BundleDraw[] = [];
		const state: DrawState = {};
		let encoder: GpuBundleEncoder | undefined;

		for (let index = start; index < end; index++) {
			const model = this.#drawModels[index];
			const allocation = model.allocation!;
			const count = batches[index].count;
			draws.push({ model, allocation, count, variant: model.variant });

			if (!model.hasOpaque) {
				continue;
			}

			if (!encoder) {
				encoder = this.device.createRenderBundleEncoder({
					colorFormats: [this.viewFormat],
					depthStencilFormat: DEPTH_FORMAT
				});
				encoder.setBindGroup(0, this.#viewBindings);
			}

			this.#bindInstances(encoder, allocation, 0);

			for (const primitive of model.primitives) {
				if (!primitive.prepared.blend) {
					this.#drawPrimitive(encoder, state, primitive, model.variant, count);
				}
			}
		}

		return { draws, bundle: encoder?.finish() };
	}

	#bindInstances(
		encoder: GpuDrawEncoder,
		allocation: InstanceAllocation<GpuBuffer>,
		row: number
	): void {
		const { slab, start } = allocation;
		const first = start + row;
		encoder.setVertexBuffer(
			1,
			slab.positions.buffer,
			first * INSTANCE_POSITION_FLOATS * FLOAT32_BYTES
		);
		encoder.setVertexBuffer(
			2,
			slab.attributes.buffer,
			first * INSTANCE_ATTRIBUTE_FLOATS * FLOAT32_BYTES
		);
	}

	#meshPipelines(primitive: PreparedPrimitive): MeshPipeline[] {
		return [
			this.#pipeline(meshShader(primitive, false, false)),
			this.#pipeline(meshShader(primitive, true, false)),
			this.#pipeline(meshShader(primitive, false, true)),
			this.#pipeline(meshShader(primitive, true, true))
		];
	}

	#pipeline(shader: MeshShader): MeshPipeline {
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
		const vertices = vertexLayout(shader.attributes);
		const transparent = shader.alpha === AlphaMode.Blend;
		const descriptor = {
			label,
			layout: layout.pipeline,
			vertex: {
				module,
				entryPoint: 'vertex',
				buffers: [
					vertices.buffer,
					{
						arrayStride: INSTANCE_POSITION_FLOATS * FLOAT32_BYTES,
						stepMode: 'instance',
						attributes: attributes([3], 5)
					},
					{
						arrayStride: INSTANCE_ATTRIBUTE_FLOATS * FLOAT32_BYTES,
						stepMode: 'instance',
						attributes: attributes(shader.tinted ? [4, 3, 4] : [4, 3], 6)
					}
				]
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
		const entry = { descriptor, drawLayout: layout.draw, vertices, textures: shader.textures };
		this.#pipelines.set(shader.key, entry);
		return entry;
	}

	#image(source: TextureAsset, srgb: boolean): GpuImage {
		const device = this.device;
		const width = source.image.width;
		const height = source.image.height;
		const texture = device.createTexture({
			size: [width, height],
			format: srgb ? 'rgba8unorm-srgb' : 'rgba8unorm',
			usage: TextureUsage.CopyDestination | TextureUsage.Sampled | TextureUsage.Attachment
		});

		try {
			device.queue.copyExternalImageToTexture({ source: source.image }, { texture }, [
				width,
				height
			]);

			const sampler = device.createSampler({
				addressModeU: addressMode(source.wrapS),
				addressModeV: addressMode(source.wrapT),
				minFilter: minFilter(source.minFilter),
				magFilter: source.magFilter === TextureFilter.Nearest ? 'nearest' : 'linear'
			});

			return { texture, view: texture.createView(), sampler };
		} catch (error) {
			texture.destroy();

			throw error;
		}
	}

	#texture(model: GpuModel, source: TextureAsset, srgb: boolean): GpuImage {
		let variants = model.textures.get(source);

		if (variants === undefined) {
			variants = [];
			model.textures.set(source, variants);
		}

		const index = Number(srgb);

		return (variants[index] ??= this.#image(source, srgb));
	}

	#geometry(
		model: GpuModel,
		asset: ModelAsset,
		source: ModelPrimitive,
		pipeline: MeshPipeline
	): GpuGeometry {
		const existing = model.geometries.get(source);

		if (existing) {
			return existing;
		}

		const stride = pipeline.vertices.buffer.arrayStride;
		const vertex = this.#vertices.upload(
			packVertices(asset, source, pipeline.vertices),
			stride
		);

		try {
			const index =
				source.indices === undefined
					? undefined
					: this.#indices.upload(
							modelBytes(asset, source.indices.data),
							GPU_BUFFER_ALIGNMENT
						);
			const narrow = source.indices?.format === IndexFormat.Uint16;
			const geometry = {
				vertex,
				firstVertex: vertex.offset / stride,
				index,
				firstIndex: (index?.offset ?? 0) / (narrow ? 2 : 4),
				indexFormat: index ? (narrow ? 'uint16' : 'uint32') : undefined
			};
			model.geometries.set(source, geometry);

			return geometry;
		} catch (error) {
			this.#vertices.release(vertex);

			throw error;
		}
	}

	#material(model: GpuModel, primitive: PreparedPrimitive, pipeline: MeshPipeline): GpuMaterial {
		const { uniforms } = primitive;
		const key =
			pipeline.textures === 0
				? new Uint32Array(uniforms.buffer, uniforms.byteOffset, uniforms.length).join(',')
				: undefined;
		const cached = key === undefined ? undefined : this.#untexturedMaterials.get(key);

		if (cached) {
			cached.references++;
			return cached;
		}

		const bytes = new Uint8Array(uniforms.buffer, uniforms.byteOffset, uniforms.byteLength);
		assert(bytes.length === DRAW_FLOATS * FLOAT32_BYTES, 'Invalid draw uniform size');
		const uniform = this.#upload(bytes, BufferUsage.Uniform);

		try {
			const entries: { binding: number; resource: object }[] = [
				{ binding: 0, resource: { buffer: uniform } }
			];

			for (let slot = 0; slot < primitive.textures.length; slot++) {
				if ((pipeline.textures & (1 << slot)) !== 0) {
					const image = this.#texture(
						model,
						primitive.textures[slot]!,
						slot === ColorTextureSlot.BaseColor || slot === ColorTextureSlot.Emissive
					);
					entries.push(
						{ binding: slot * 2 + 1, resource: image.view },
						{ binding: slot * 2 + 2, resource: image.sampler }
					);
				}
			}

			const bindings = this.device.createBindGroup({ layout: pipeline.drawLayout, entries });
			const material = { uniform, bindings, key, references: 1 };

			if (key !== undefined) {
				this.#untexturedMaterials.set(key, material);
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

			if (material.key !== undefined) {
				this.#untexturedMaterials.delete(material.key);
			}
		}
	}

	#model(batch: ModelBatch): GpuModel {
		const existing = this.#models.get(batch);

		if (existing) {
			return existing;
		}

		const model: GpuModel = {
			variant: 0,
			hasOpaque: batch.primitives.some((primitive) => !primitive.blend),
			primitives: [],
			geometries: new Map(),
			textures: new Map()
		};
		this.#models.set(batch, model);

		try {
			for (const prepared of batch.primitives) {
				const pipelines = this.#meshPipelines(prepared);
				const geometry = this.#geometry(
					model,
					batch.model,
					prepared.geometry,
					pipelines[0]
				);
				const material = this.#material(model, prepared, pipelines[0]);
				model.primitives.push({ prepared, geometry, material, pipelines });
			}
		} catch (error) {
			this.release(batch);

			throw error;
		}

		return model;
	}

	#drawPrimitive(
		pass: GpuDrawEncoder,
		state: DrawState,
		primitive: GpuPrimitive,
		variant: number,
		count: number
	): void {
		const entry = primitive.pipelines[variant];
		const pipeline = (entry.pipeline ??= this.device.createRenderPipeline(entry.descriptor));

		if (state.pipeline !== pipeline) {
			pass.setPipeline(pipeline);
			state.pipeline = pipeline;
		}

		if (state.bindings !== primitive.material.bindings) {
			pass.setBindGroup(1, primitive.material.bindings);
			state.bindings = primitive.material.bindings;
		}

		const { vertex, firstVertex, index, firstIndex, indexFormat } = primitive.geometry;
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
			pass.drawIndexed(geometry.indices.count, count, firstIndex, firstVertex);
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

		return await adapter?.requestDevice();
	} catch {
		return undefined;
	}
};

/** @internal Attempts device acquisition before binding the canvas to WebGPU. */
export const createWebGpu = async (
	canvas: HTMLCanvasElement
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
		return new WebGpuBackend(device, context, viewFormat, viewLayout);
	} catch (error) {
		context.unconfigure();
		device.destroy();

		throw error;
	}
};
