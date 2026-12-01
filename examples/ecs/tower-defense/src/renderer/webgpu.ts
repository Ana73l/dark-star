import { assert } from '@dark-star/ecs';

import { INSTANCE_FIELDS, INSTANCE_ROTATION_OFFSET, INSTANCE_TINT_OFFSET } from './backend';
import type { DrawBatch, GraphicsBackend } from './backend';

// The structural subset used here keeps the backend independent of ambient GPU declarations.
type GpuBuffer = {
	mapAsync(mode: number): Promise<void>;
	getMappedRange(): ArrayBuffer;
	unmap(): void;
	destroy(): void;
};
type GpuQuery = { destroy(): void };
type GpuTexture = { createView(): object; destroy(): void };
type GpuPipeline = { getBindGroupLayout(index: number): object };
type GpuPass = {
	setPipeline(pipeline: GpuPipeline): void;
	setBindGroup(index: number, group: object): void;
	setVertexBuffer(index: number, buffer: GpuBuffer): void;
	draw(vertices: number, instances: number): void;
	end(): void;
};
type GpuDevice = {
	queue: {
		writeBuffer(buffer: GpuBuffer, offset: number, data: Float32Array, start?: number, count?: number): void;
		submit(commands: readonly object[]): void;
	};
	createBuffer(descriptor: object): GpuBuffer;
	createTexture(descriptor: object): GpuTexture;
	createShaderModule(descriptor: object): object;
	createBindGroupLayout(descriptor: object): object;
	createPipelineLayout(descriptor: object): object;
	createRenderPipeline(descriptor: object): GpuPipeline;
	createBindGroup(descriptor: object): object;
	createQuerySet(descriptor: object): GpuQuery;
	createCommandEncoder(): {
		beginRenderPass(descriptor: object): GpuPass;
		resolveQuerySet(query: GpuQuery, first: number, count: number, output: GpuBuffer, offset: number): void;
		copyBufferToBuffer(source: GpuBuffer, sourceOffset: number, target: GpuBuffer, targetOffset: number, size: number): void;
		finish(): object;
	};
	destroy(): void;
};
type GpuContext = {
	configure(descriptor: object): void;
	getCurrentTexture(): GpuTexture;
	unconfigure(): void;
};

const BufferUsage = { MapRead: 1, CopySource: 4, CopyDestination: 8, Vertex: 32, Uniform: 64, QueryResolve: 512 } as const;
const RenderAttachment = 16;

const shader = `
	struct View {
		eye: vec4f, right: vec4f, up: vec4f, forward: vec4f, projection: vec4f,
	};
	struct Varying {
		@builtin(position) position: vec4f,
		@location(0) color: vec3f,
	};
	@group(0) @binding(0) var<uniform> view: View;
	override billboard: bool = false;
	@vertex fn vertex(
		@location(0) position: vec3f, @location(1) color: vec3f,
		@location(2) translation: vec3f, @location(3) rotation: vec4f, @location(4) tint: vec3f
	) -> Varying {
		let t = 2.0 * cross(rotation.xyz, position);
		var local = position + rotation.w * t + cross(rotation.xyz, t);
		if (billboard) { local = view.right.xyz * position.x + view.up.xyz * position.y; }
		let relative = translation + local - view.eye.xyz;
		let depth = dot(relative, view.forward.xyz);
		let scale = view.projection;
		return Varying(vec4f(dot(relative, view.right.xyz)*scale.x, dot(relative, view.up.xyz)*scale.y,
			depth*scale.z - scale.w, depth), color * tint);
	}
	@fragment fn fragment(input: Varying) -> @location(0) vec4f { return vec4f(input.color, 1); }
`;

type MeshBuffers = { vertices: GpuBuffer; instances: GpuBuffer; capacity: number };

/** Requests an adapter and creates the WebGPU backend for the same draws as WebGL2. */
export const createWebGpu = async (canvas: HTMLCanvasElement, profile = false): Promise<GraphicsBackend> => {
	const gpu = (navigator as Navigator & { gpu?: {
		requestAdapter(): Promise<{ features: ReadonlySet<string>; requestDevice(options?: object): Promise<GpuDevice> } | null>;
		getPreferredCanvasFormat(): string;
	} }).gpu;
	assert(gpu, 'WebGPU is unavailable in this browser');
	const adapter = await gpu.requestAdapter();
	assert(adapter, 'WebGPU could not find a graphics adapter');
	const trackGpu = profile && adapter.features.has('timestamp-query');
	const device = await adapter.requestDevice(trackGpu ? { requiredFeatures: ['timestamp-query'] } : undefined);
	const context = canvas.getContext('webgpu') as unknown as GpuContext | null;
	if (!context) {
		device.destroy();
		throw new Error('Could not create a WebGPU canvas');
	}
	const format = gpu.getPreferredCanvasFormat();
	context.configure({ device, format, alphaMode: 'opaque' });

	const module = device.createShaderModule({ code: shader });
	const layout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: 1, buffer: { type: 'uniform' } }] });
	const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
	const makePipeline = (billboard: boolean): GpuPipeline => device.createRenderPipeline({
		layout: pipelineLayout,
		vertex: {
			module, entryPoint: 'vertex', constants: { billboard: Number(billboard) },
			buffers: [
				{ arrayStride: 24, attributes: [
					{ shaderLocation: 0, offset: 0, format: 'float32x3' },
					{ shaderLocation: 1, offset: 12, format: 'float32x3' }
				] },
				{ arrayStride: INSTANCE_FIELDS * 4, stepMode: 'instance', attributes: [
					{ shaderLocation: 2, offset: 0, format: 'float32x3' },
					{ shaderLocation: 3, offset: INSTANCE_ROTATION_OFFSET * 4, format: 'float32x4' },
					{ shaderLocation: 4, offset: INSTANCE_TINT_OFFSET * 4, format: 'float32x3' }
				] }
			]
		},
		fragment: { module, entryPoint: 'fragment', targets: [{ format }] },
		primitive: { topology: 'triangle-list' },
		depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' }
	});
	const meshes: MeshBuffers[] = [];
	const solids = makePipeline(false);
	const billboards = makePipeline(true);
	const view = device.createBuffer({ size: 80, usage: BufferUsage.Uniform | BufferUsage.CopyDestination });
	const group = device.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer: view } }] });
	const vertexBuffer = (size: number): GpuBuffer =>
		device.createBuffer({ size, usage: BufferUsage.Vertex | BufferUsage.CopyDestination });
	let depth: GpuTexture | undefined;
	let width = 0;
	let height = 0;
	const queries = trackGpu ? device.createQuerySet({ type: 'timestamp', count: 2 }) : undefined;
	const timestamps = trackGpu ? device.createBuffer({ size: 16, usage: BufferUsage.QueryResolve | BufferUsage.CopySource }) : undefined;
	const readback = trackGpu ? device.createBuffer({ size: 16, usage: BufferUsage.MapRead | BufferUsage.CopyDestination }) : undefined;
	let pending = false;
	let gpuMilliseconds: number | undefined;

	return {
		name: 'WebGPU',
		get gpuMilliseconds() {
			return gpuMilliseconds;
		},
		draw(frame, batches) {
			if (!depth || width !== canvas.width || height !== canvas.height) {
				depth?.destroy();
				width = canvas.width;
				height = canvas.height;
				depth = device.createTexture({ size: [width, height], format: 'depth24plus', usage: RenderAttachment });
			}
			device.queue.writeBuffer(view, 0, frame);
			const encoder = device.createCommandEncoder();
			const measure = queries && timestamps && readback && !pending;
			const pass = encoder.beginRenderPass({
				timestampWrites: measure ? { querySet: queries, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } : undefined,
				colorAttachments: [{
					view: context.getCurrentTexture().createView(),
					clearValue: { r: 0.045, g: 0.066, b: 0.092, a: 1 }, loadOp: 'clear', storeOp: 'store'
				}],
				depthStencilAttachment: {
					view: depth.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard'
				}
			});
			for (let index = 0; index < batches.length; index++) {
				const batch = batches[index];
				if (batch.count === 0) {
					continue;
				}
				let buffers = meshes[index];
				if (!buffers) {
					const vertices = vertexBuffer(batch.vertices.byteLength);
					device.queue.writeBuffer(vertices, 0, batch.vertices);
					const capacity = batch.instances.byteLength;
					buffers = meshes[index] = { vertices, instances: vertexBuffer(capacity), capacity };
				}
				if (buffers.capacity < batch.instances.byteLength) {
					buffers.instances.destroy();
					buffers.capacity = batch.instances.byteLength;
					buffers.instances = vertexBuffer(buffers.capacity);
				}
				device.queue.writeBuffer(buffers.instances, 0, batch.instances, 0, batch.count * INSTANCE_FIELDS);
				pass.setPipeline(batch.billboard ? billboards : solids);
				pass.setBindGroup(0, group);
				pass.setVertexBuffer(0, buffers.vertices);
				pass.setVertexBuffer(1, buffers.instances);
				pass.draw(batch.vertices.length / 6, batch.count);
			}
			pass.end();
			if (measure) {
				encoder.resolveQuerySet(queries, 0, 2, timestamps, 0);
				encoder.copyBufferToBuffer(timestamps, 0, readback, 0, 16);
			}
			device.queue.submit([encoder.finish()]);
			if (measure) {
				pending = true;
				void readback.mapAsync(1).then(() => {
					const times = new BigUint64Array(readback.getMappedRange());
					gpuMilliseconds = Number(times[1] - times[0]) / 1_000_000;
					readback.unmap();
				}).catch(() => {}).finally(() => { pending = false; });
			}
		},
		dispose() {
			context.unconfigure();
			depth?.destroy();
			view.destroy();
			queries?.destroy();
			timestamps?.destroy();
			readback?.destroy();
			for (const buffers of meshes) {
				if (buffers) {
					buffers.vertices.destroy();
					buffers.instances.destroy();
				}
			}
			device.destroy();
		}
	};
};
