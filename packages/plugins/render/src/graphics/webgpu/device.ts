/** @internal Visibility flags used by render pipeline bindings. */
export const ShaderStage = { Vertex: 1, Fragment: 2, Compute: 4 } as const;

// Browser TypeScript libraries can omit WebGPU. These interfaces describe the
// portion the backend uses without imposing an ambient type on consumers.
export type GpuBuffer = {
	mapAsync(mode: number): Promise<void>;
	getMappedRange(): ArrayBuffer;
	unmap(): void;
	destroy(): void;
};

export type GpuTexture = {
	createView(descriptor?: object): object;
	destroy(): void;
};

export interface GpuTextureView {
	readonly texture: GpuTexture;
	readonly view: object;
	released: boolean;
}

export type GpuPipeline = { getBindGroupLayout(index: number): object };

export type GpuDrawEncoder = {
	setPipeline(pipeline: GpuPipeline): void;
	setBindGroup(index: number, group: object): void;
	setVertexBuffer(index: number, buffer: GpuBuffer, offset?: number): void;
	setIndexBuffer(buffer: GpuBuffer, format: string): void;
	draw(vertices: number, instances: number, firstVertex: number): void;
	drawIndexed(indices: number, instances: number, firstIndex: number, baseVertex: number): void;
	drawIndirect(buffer: GpuBuffer, offset: number): void;
	drawIndexedIndirect(buffer: GpuBuffer, offset: number): void;
};

export type GpuPass = GpuDrawEncoder & {
	setViewport(
		x: number,
		y: number,
		width: number,
		height: number,
		minDepth: number,
		maxDepth: number
	): void;
	setScissorRect(x: number, y: number, width: number, height: number): void;
	executeBundles(bundles: readonly object[]): void;
	end(): void;
};
export type GpuBundleEncoder = GpuDrawEncoder & { finish(): object };

export type GpuDevice = {
	lost: Promise<unknown>;
	features: ReadonlySet<string>;
	limits: {
		readonly maxBufferSize: number;
		readonly maxTextureDimension2D: number;
		readonly maxStorageBufferBindingSize: number;
	};
	queue: {
		writeBuffer(
			buffer: GpuBuffer,
			offset: number,
			data: Float32Array | Uint8Array<ArrayBuffer> | Uint32Array<ArrayBuffer>,
			start?: number,
			count?: number
		): void;
		copyExternalImageToTexture(source: object, destination: object, size: object): void;
		writeTexture(
			destination: object,
			data: Uint8Array<ArrayBuffer> | Float32Array<ArrayBuffer>,
			layout: object,
			size: object
		): void;
		submit(commands: readonly object[]): void;
	};
	createQuerySet(descriptor: object): { destroy(): void };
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
	createCommandEncoder(): GpuCommandEncoder;
	createComputePipeline(descriptor: object): GpuPipeline;
	createComputePipelineAsync(descriptor: object): Promise<GpuPipeline>;
	pushErrorScope(filter: 'validation' | 'out-of-memory' | 'internal'): void;
	popErrorScope(): Promise<{ readonly message: string } | null>;
	destroy(): void;
};

export type GpuContext = {
	configure(descriptor: object): void;
	getCurrentTexture(): GpuTexture;
	unconfigure(): void;
};

export type Gpu = {
	requestAdapter(): Promise<{
		readonly limits: { readonly maxTextureDimension2D: number };
		readonly features: ReadonlySet<string>;
		requestDevice(descriptor: {
			requiredLimits: { maxTextureDimension2D: number };
			requiredFeatures: readonly string[];
		}): Promise<GpuDevice>;
	} | null>;
	getPreferredCanvasFormat(): string;
};

export const BufferUsage = {
	MapRead: 1,
	CopySource: 4,
	QueryResolve: 512,
	CopyDestination: 8,
	Index: 16,
	Vertex: 32,
	Uniform: 64,
	Storage: 128,
	Indirect: 256
} as const;
export const TextureUsage = { CopySource: 1, CopyDestination: 2, Sampled: 4, Attachment: 16 } as const;
export interface GpuCommandEncoder {
	copyTextureToTexture(source: object, destination: object, size: object): void;
	resolveQuerySet(set: object, first: number, count: number, target: GpuBuffer, offset: number): void;
	copyBufferToBuffer(source: GpuBuffer, start: number, target: GpuBuffer, offset: number, size: number): void;
	beginRenderPass(descriptor: object): GpuPass;
	beginComputePass(): {
		setPipeline(pipeline: GpuPipeline): void;
		setBindGroup(index: number, group: object): void;
		dispatchWorkgroups(x: number, y?: number): void;
		end(): void;
	};
	finish(): object;
}
