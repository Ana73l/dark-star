import { assert } from '@dark-star/ecs';

import {
	IndexFormat,
	modelBytes,
	TextureFilter,
	TextureWrap,
	VERTEX_FLOATS,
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
	VIEW_FLOATS,
	type Frame,
	type GraphicsBackend,
	type ModelBatch,
	type PreparedPrimitive
} from './frame';
import { wgsl } from './shaders';
import { InstanceArena, type InstanceAllocation } from './webgpu-instance-arena';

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
	draw(vertices: number, instances: number): void;
	drawIndexed(indices: number, instances: number): void;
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
			data: Float32Array<ArrayBuffer>,
			start?: number,
			count?: number
		): void;
		writeTexture(
			destination: object,
			data: Uint8Array<ArrayBuffer>,
			layout: object,
			size: object
		): void;
		copyExternalImageToTexture(source: object, destination: object, size: object): void;
		submit(commands: readonly object[]): void;
	};
	createBuffer(descriptor: object): GpuBuffer;
	createTexture(descriptor: object): GpuTexture;
	createSampler(descriptor: object): object;
	createShaderModule(descriptor: object): {
		getCompilationInfo(): Promise<{ messages: readonly { type: string; message: string }[] }>;
	};
	createBindGroupLayout(descriptor: object): object;
	createPipelineLayout(descriptor: object): object;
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
	readonly vertex: GpuBuffer;
	readonly index?: GpuBuffer;
}

interface GpuPrimitive {
	readonly prepared: PreparedPrimitive;
	readonly geometry: GpuGeometry;
	readonly uniform: GpuBuffer;
	readonly bindings: object;
}

interface GpuModel {
	allocation?: InstanceAllocation<GpuBuffer>;
	readonly hasOpaque: boolean;
	readonly primitives: GpuPrimitive[];
	readonly geometries: Map<ModelPrimitive, GpuGeometry>;
	readonly textures: Map<TextureAsset, (GpuImage | undefined)[]>;
}

interface BundleDraw {
	readonly model: GpuModel;
	readonly allocation: InstanceAllocation<GpuBuffer>;
	readonly count: number;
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
	readonly #drawModels: GpuModel[] = [];
	readonly #chunks: (BundleChunk | undefined)[] = [];
	readonly #bundles: object[] = [];
	readonly #view: GpuBuffer;
	readonly #viewBindings: object;
	readonly #fallback: GpuImage;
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
		public readonly drawLayout: object,
		viewLayout: object,
		public readonly opaque: GpuPipeline,
		public readonly blend: GpuPipeline
	) {
		this.#instances = new InstanceArena(device);
		this.#view = device.createBuffer({
			size: VIEW_FLOATS * FLOAT32_BYTES,
			usage: BufferUsage.Uniform | BufferUsage.CopyDestination
		});
		this.#viewBindings = device.createBindGroup({
			layout: viewLayout,
			entries: [{ binding: 0, resource: { buffer: this.#view } }]
		});
		this.#fallback = this.#image();
		void device.lost.then(() => {
			this.#lost = true;
		});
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
			pass.setPipeline(this.blend);
			pass.setBindGroup(0, this.#viewBindings);

			for (const draw of frame.transparent) {
				const model = this.#models.get(draw.batch)!;
				this.#bindInstances(pass, model.allocation!, draw.row);
				this.#drawPrimitive(pass, model.primitives[draw.primitive], 1);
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
			primitive.uniform.destroy();
		}

		for (const geometry of model.geometries.values()) {
			geometry.vertex.destroy();
			geometry.index?.destroy();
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
		this.#depth?.destroy();
		this.#view.destroy();
		this.#fallback.texture.destroy();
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
				draw.count !== batches[index].count
			) {
				return false;
			}
		}

		return true;
	}

	#recordBundle(batches: readonly ModelBatch[], start: number, end: number): BundleChunk {
		const draws: BundleDraw[] = [];
		let encoder: GpuBundleEncoder | undefined;

		for (let index = start; index < end; index++) {
			const model = this.#drawModels[index];
			const allocation = model.allocation!;
			const count = batches[index].count;
			draws.push({ model, allocation, count });

			if (!model.hasOpaque) {
				continue;
			}

			if (!encoder) {
				encoder = this.device.createRenderBundleEncoder({
					colorFormats: [this.viewFormat],
					depthStencilFormat: DEPTH_FORMAT
				});
				encoder.setPipeline(this.opaque);
				encoder.setBindGroup(0, this.#viewBindings);
			}

			this.#bindInstances(encoder, allocation, 0);

			for (const primitive of model.primitives) {
				if (!primitive.prepared.blend) {
					this.#drawPrimitive(encoder, primitive, count);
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

	#image(source?: TextureAsset, srgb = false): GpuImage {
		const device = this.device;
		const width = source?.image.width ?? 1;
		const height = source?.image.height ?? 1;
		const texture = device.createTexture({
			size: [width, height],
			format: srgb ? 'rgba8unorm-srgb' : 'rgba8unorm',
			usage: TextureUsage.CopyDestination | TextureUsage.Sampled | TextureUsage.Attachment
		});

		try {
			if (source) {
				device.queue.copyExternalImageToTexture({ source: source.image }, { texture }, [
					width,
					height
				]);
			} else {
				device.queue.writeTexture(
					{ texture },
					new Uint8Array([255, 255, 255, 255]),
					{},
					[1, 1]
				);
			}

			const sampler = device.createSampler({
				addressModeU: addressMode(source?.wrapS ?? TextureWrap.ClampToEdge),
				addressModeV: addressMode(source?.wrapT ?? TextureWrap.ClampToEdge),
				minFilter: minFilter(source?.minFilter ?? TextureFilter.Linear),
				magFilter: source?.magFilter === TextureFilter.Nearest ? 'nearest' : 'linear'
			});

			return { texture, view: texture.createView(), sampler };
		} catch (error) {
			texture.destroy();

			throw error;
		}
	}

	#texture(model: GpuModel, source: TextureAsset | undefined, srgb: boolean): GpuImage {
		if (!source) {
			return this.#fallback;
		}

		let variants = model.textures.get(source);

		if (variants === undefined) {
			variants = [];
			model.textures.set(source, variants);
		}

		const index = Number(srgb);

		return (variants[index] ??= this.#image(source, srgb));
	}

	#geometry(model: GpuModel, asset: ModelAsset, source: ModelPrimitive): GpuGeometry {
		const existing = model.geometries.get(source);

		if (existing) {
			return existing;
		}

		const vertex = this.#upload(modelBytes(asset, source.vertices), BufferUsage.Vertex);

		try {
			const index =
				source.indices === undefined
					? undefined
					: this.#upload(modelBytes(asset, source.indices.data), BufferUsage.Index);
			const geometry = { vertex, index };
			model.geometries.set(source, geometry);

			return geometry;
		} catch (error) {
			vertex.destroy();

			throw error;
		}
	}

	#model(batch: ModelBatch): GpuModel {
		const existing = this.#models.get(batch);

		if (existing) {
			return existing;
		}

		const device = this.device;
		const model: GpuModel = {
			hasOpaque: batch.primitives.some((primitive) => !primitive.blend),
			primitives: [],
			geometries: new Map(),
			textures: new Map()
		};
		this.#models.set(batch, model);

		try {
			for (const prepared of batch.primitives) {
				const geometry = this.#geometry(model, batch.model, prepared.geometry);
				const uniformBytes = new Uint8Array(prepared.uniforms.buffer);
				assert(
					uniformBytes.length === DRAW_FLOATS * FLOAT32_BYTES,
					'Invalid draw uniform size'
				);
				const entries: { binding: number; resource: object }[] = [];

				for (let slot = 0; slot < prepared.textures.length; slot++) {
					const image = this.#texture(
						model,
						prepared.textures[slot],
						slot === ColorTextureSlot.BaseColor || slot === ColorTextureSlot.Emissive
					);
					entries.push(
						{ binding: slot * 2 + 1, resource: image.view },
						{ binding: slot * 2 + 2, resource: image.sampler }
					);
				}

				const uniform = this.#upload(uniformBytes, BufferUsage.Uniform);

				try {
					entries.push({ binding: 0, resource: { buffer: uniform } });
					const bindings = device.createBindGroup({ layout: this.drawLayout, entries });
					model.primitives.push({ prepared, geometry, uniform, bindings });
				} catch (error) {
					uniform.destroy();

					throw error;
				}
			}
		} catch (error) {
			this.release(batch);

			throw error;
		}

		return model;
	}

	#drawPrimitive(pass: GpuDrawEncoder, primitive: GpuPrimitive, count: number): void {
		const { vertex, index } = primitive.geometry;
		pass.setBindGroup(1, primitive.bindings);
		pass.setVertexBuffer(0, vertex);
		const geometry = primitive.prepared.geometry;

		if (index && geometry.indices) {
			pass.setIndexBuffer(
				index,
				geometry.indices.format === IndexFormat.Uint16 ? 'uint16' : 'uint32'
			);
			pass.drawIndexed(geometry.indices.count, count);
		} else {
			pass.draw(geometry.vertexCount, count);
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
		const module = device.createShaderModule({ code: wgsl });
		const info = await module.getCompilationInfo();
		const errors = info.messages.filter((entry) => entry.type === 'error');
		assert(errors.length === 0, errors.map((entry) => entry.message).join('\n'));
		const uniformVisibility = ShaderStage.Vertex | ShaderStage.Fragment;
		const viewLayout = device.createBindGroupLayout({
			entries: [{ binding: 0, visibility: uniformVisibility, buffer: { type: 'uniform' } }]
		});
		const drawLayout = device.createBindGroupLayout({
			entries: [
				{ binding: 0, visibility: uniformVisibility, buffer: { type: 'uniform' } },
				...Array.from({ length: DRAW_TEXTURE_COUNT }, (_, slot) => [
					{ binding: slot * 2 + 1, visibility: ShaderStage.Fragment, texture: {} },
					{ binding: slot * 2 + 2, visibility: ShaderStage.Fragment, sampler: {} }
				]).flat()
			]
		});
		const layout = device.createPipelineLayout({ bindGroupLayouts: [viewLayout, drawLayout] });
		const vertex = {
			module,
			entryPoint: 'vertex',
			buffers: [
				{
					arrayStride: VERTEX_FLOATS * FLOAT32_BYTES,
					attributes: attributes([3, 3, 2, 2, 4], 0)
				},
				{
					arrayStride: INSTANCE_POSITION_FLOATS * FLOAT32_BYTES,
					stepMode: 'instance',
					attributes: attributes([3], 5)
				},
				{
					arrayStride: INSTANCE_ATTRIBUTE_FLOATS * FLOAT32_BYTES,
					stepMode: 'instance',
					attributes: attributes([4, 3, 4], 6)
				}
			]
		};
		const [opaque, blend] = await Promise.all(
			[false, true].map((transparent) =>
				device.createRenderPipelineAsync({
					layout,
					vertex,
					fragment: {
						module,
						entryPoint: 'fragment',
						targets: [
							{
								format: viewFormat,
								blend: transparent
									? {
											color: {
												srcFactor: 'src-alpha',
												dstFactor: 'one-minus-src-alpha'
											},
											alpha: {
												srcFactor: 'one',
												dstFactor: 'one-minus-src-alpha'
											}
										}
									: undefined
							}
						]
					},
					primitive: { topology: 'triangle-list' },
					depthStencil: {
						format: DEPTH_FORMAT,
						depthWriteEnabled: !transparent,
						depthCompare: 'less'
					}
				})
			)
		);

		return new WebGpuBackend(
			device,
			context,
			viewFormat,
			drawLayout,
			viewLayout,
			opaque,
			blend
		);
	} catch (error) {
		context.unconfigure();
		device.destroy();

		throw error;
	}
};
