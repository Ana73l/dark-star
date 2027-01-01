import { ParticleBlend } from '@dark-star/graphics';

import { PARTICLE_BYTES, PARTICLE_FLOATS, type ParticlePage } from '../../particles/page';
import { PageStorage, ParticlePass, type ParticleGeometry } from '../../particles/pass';
import type { ParticleRuntime } from '../../particles/runtime';
import { UNIFORM_BYTES } from '../../particles/uniforms';
import { PARTICLE_VERTEX_FLOATS, type ParticleSurface } from '../../particles/visual';
import { SpriteTextures, type TextureStorage } from '../texture-storage';

import {
	BufferUsage,
	type GpuBuffer,
	type GpuCommandEncoder,
	type GpuDevice,
	type GpuPass,
	type GpuPipeline,
	type GpuTextureView
} from './device';
import { particleShader, simulateParticles, WORKGROUP_SIZE } from './particle-shaders';

const PipelineBit = { Flat: 1, Mesh: 2, Texture: 4, Additive: 8 } as const;
const INSTANCE_LAYOUT = {
	arrayStride: PARTICLE_BYTES,
	stepMode: 'instance',
	attributes: [
		{ shaderLocation: 0, offset: 0, format: 'float32x4' },
		{ shaderLocation: 1, offset: 16, format: 'float32x4' },
		{ shaderLocation: 2, offset: 32, format: 'float32x3' },
		{ shaderLocation: 3, offset: 44, format: 'unorm8x4' }
	]
};
const MESH_LAYOUT = {
	arrayStride: PARTICLE_VERTEX_FLOATS * Float32Array.BYTES_PER_ELEMENT,
	attributes: [
		{ shaderLocation: 4, offset: 0, format: 'float32x3' },
		{ shaderLocation: 5, offset: 12, format: 'float32x2' },
		{ shaderLocation: 6, offset: 20, format: 'float32x4' }
	]
};

interface DrawBinding {
	buffer: GpuBuffer;
	pipeline?: GpuPipeline;
	texture?: object;
	group?: object;
}

interface Simulation {
	buffer: GpuBuffer;
	group: object;
}

/**
 * Instanced particle rendering and persistent simulation on the same buffers.
 * Storage usage is enabled only on force-driven pages. Existing position and
 * velocity records remain on the device across frames, including culled views.
 */
export class GpuParticles extends ParticlePass<GpuBuffer, GpuPass> implements Disposable {
	public readonly textures: SpriteTextures<GpuTextureView>;

	readonly #device: GpuDevice;
	readonly #format: string;
	readonly #depthFormat: string;
	readonly #sampler: object;
	readonly #pipelines: GpuPipeline[] = [];
	readonly #draws: DrawBinding[] = [];
	readonly #simulations = new WeakMap<ParticlePage, Simulation>();
	#compute?: GpuPipeline;
	#cursor = 0;

	public constructor(
		device: GpuDevice,
		storage: TextureStorage<GpuTextureView>,
		format: string,
		depthFormat: string
	) {
		super();
		this.#device = device;
		this.#format = format;
		this.#depthFormat = depthFormat;
		this.textures = new SpriteTextures(storage, device.limits.maxTextureDimension2D);
		this.#sampler = device.createSampler({ minFilter: 'linear', magFilter: 'linear', lodMaxClamp: 0 });
	}

	/** Queue only the new instance suffix, then integrate the previous live interval in a single compute pass. */
	public prepare(commands: GpuCommandEncoder, runtime?: ParticleRuntime): void {
		this.#cursor = 0;
		this.hasFlat = this.hasSpatial = false;
		this.runtime = runtime;
		if (!runtime) {
			return;
		}
		const device = this.#device;
		let pass: ReturnType<GpuCommandEncoder['beginComputePass']> | undefined;
		for (const page of runtime.pages) {
			this.hasFlat ||= page.flat;
			this.hasSpatial ||= !page.flat;
			const { stateful } = page.program;
			if (!page.storage) {
				const instances = device.createBuffer({
					size: PARTICLE_BYTES * page.capacity,
					usage:
						BufferUsage.CopyDestination |
						BufferUsage.Vertex |
						(stateful ? BufferUsage.Storage : 0)
				});
				const simulation = stateful ? this.#simulation(instances) : undefined;
				if (simulation) {
					this.#simulations.set(page, simulation);
				}
				page.storage = new PageStorage(instances, this.geometry, page.program.surfaces, (buffer) => {
					buffer.destroy();
					simulation?.buffer.destroy();
				});
			}
			const storage = page.storage as PageStorage<GpuBuffer>;
			const pending = page.end - page.uploaded;
			if (pending) {
				device.queue.writeBuffer(
					storage.instances,
					page.uploaded * PARTICLE_BYTES,
					page.staging,
					0,
					pending * PARTICLE_FLOATS
				);
			}
			const existing = page.uploaded - page.first;
			if (stateful && existing > 0 && runtime.delta > 0) {
				if (!pass) {
					pass = commands.beginComputePass();
					pass.setPipeline(this.#compute!);
				}
				const simulation = this.#simulations.get(page)!;
				this.uniforms.motion(page, runtime);
				device.queue.writeBuffer(simulation.buffer, 0, this.uniforms.data);
				pass.setBindGroup(0, simulation.group);
				pass.dispatchWorkgroups(Math.ceil(existing / WORKGROUP_SIZE));
			}
			page.uploaded = page.end;
		}
		pass?.end();
	}

	public [Symbol.dispose](): void {
		this.textures[Symbol.dispose]();
		for (const draw of this.#draws) {
			draw.buffer.destroy();
		}
		this.#draws.length = 0;
	}

	protected createGeometry(
		points: Float32Array<ArrayBuffer>,
		elements?: Uint32Array<ArrayBuffer>
	): ParticleGeometry<GpuBuffer> {
		const device = this.#device;
		const vertices = device.createBuffer({
			size: points.byteLength,
			usage: BufferUsage.Vertex | BufferUsage.CopyDestination
		});
		device.queue.writeBuffer(vertices, 0, points);
		let indices: GpuBuffer | undefined;
		if (elements) {
			indices = device.createBuffer({
				size: elements.byteLength,
				usage: BufferUsage.Index | BufferUsage.CopyDestination
			});
			device.queue.writeBuffer(indices, 0, elements);
		}
		return {
			vertices,
			indices,
			refs: 0,
			[Symbol.dispose]() {
				vertices.destroy();
				indices?.destroy();
			}
		};
	}

	protected submit(
		pass: GpuPass,
		page: ParticlePage,
		instances: GpuBuffer,
		surface: ParticleSurface,
		mesh?: ParticleGeometry<GpuBuffer>
	): void {
		const texture = surface.texture && this.textures.get(surface.texture)?.view;
		if (surface.texture && !texture) {
			return;
		}
		const additive = page.program.layer.blend === ParticleBlend.Additive;
		const key =
			(page.flat ? PipelineBit.Flat : 0) |
			(mesh ? PipelineBit.Mesh : 0) |
			(texture ? PipelineBit.Texture : 0) |
			(additive ? PipelineBit.Additive : 0);
		const pipeline = (this.#pipelines[key] ??= this.#pipeline(page.flat, !!mesh, !!texture, additive));
		const device = this.#device;
		const slot = this.#cursor++;
		// Different views in one command buffer must never observe the last camera's uniforms.
		const draw: DrawBinding = (this.#draws[slot] ??= { buffer: this.#uniformBuffer() });
		if (pipeline !== draw.pipeline || texture !== draw.texture) {
			const uniform = { binding: 0, resource: { buffer: draw.buffer } };
			draw.pipeline = pipeline;
			draw.texture = texture;
			draw.group = device.createBindGroup({
				layout: pipeline.getBindGroupLayout(0),
				entries: texture
					? [uniform, { binding: 1, resource: texture }, { binding: 2, resource: this.#sampler }]
					: [uniform]
			});
		}
		device.queue.writeBuffer(draw.buffer, 0, this.uniforms.data);
		pass.setPipeline(pipeline);
		pass.setBindGroup(0, draw.group!);
		pass.setVertexBuffer(0, instances, page.first * PARTICLE_BYTES);
		const count = page.end - page.first;
		if (!mesh) {
			pass.draw(4, count, 0);
			return;
		}
		pass.setVertexBuffer(1, mesh.vertices);
		if (mesh.indices) {
			pass.setIndexBuffer(mesh.indices, 'uint32');
			pass.drawIndexed(surface.indices!.length, count, 0, 0);
		} else {
			pass.draw(surface.vertices!.length / PARTICLE_VERTEX_FLOATS, count, 0);
		}
	}

	#uniformBuffer(): GpuBuffer {
		return this.#device.createBuffer({
			size: UNIFORM_BYTES,
			usage: BufferUsage.Uniform | BufferUsage.CopyDestination
		});
	}

	#simulation(instances: GpuBuffer): Simulation {
		const device = this.#device;
		this.#compute ??= device.createComputePipeline({
			label: 'Dark Star particle motion',
			layout: 'auto',
			compute: {
				module: device.createShaderModule({ code: simulateParticles }),
				entryPoint: 'simulate'
			}
		});
		const buffer = this.#uniformBuffer();
		const group = device.createBindGroup({
			layout: this.#compute.getBindGroupLayout(0),
			entries: [
				{ binding: 0, resource: { buffer } },
				{ binding: 1, resource: { buffer: instances } }
			]
		});
		return { buffer, group };
	}

	#pipeline(flat: boolean, mesh: boolean, textured: boolean, additive: boolean): GpuPipeline {
		const module = this.#device.createShaderModule({ code: particleShader(mesh, textured) });
		const blend = {
			color: { srcFactor: 'src-alpha', dstFactor: additive ? 'one' : 'one-minus-src-alpha' },
			alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }
		};
		return this.#device.createRenderPipeline({
			label: 'Dark Star particles',
			layout: 'auto',
			vertex: {
				module,
				entryPoint: 'vertex',
				buffers: mesh ? [INSTANCE_LAYOUT, MESH_LAYOUT] : [INSTANCE_LAYOUT]
			},
			primitive: { topology: mesh ? 'triangle-list' : 'triangle-strip' },
			fragment: { module, entryPoint: 'fragment', targets: [{ format: this.#format, blend }] },
			depthStencil: {
				format: this.#depthFormat,
				depthWriteEnabled: false,
				depthCompare: flat ? 'always' : 'less-equal'
			}
		});
	}
}
