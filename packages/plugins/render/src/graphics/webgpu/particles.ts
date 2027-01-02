import { ParticleFeature as Feature, particleFeatures } from '../../particles/features';
import {
	APPEARANCE_OFFSET,
	PARTICLE_BYTES,
	PARTICLE_FLOATS,
	TINT_OFFSET,
	VELOCITY_OFFSET,
	type ParticlePage
} from '../../particles/page';
import { orderedEnd, ParticlePass, type ParticleGeometry } from '../../particles/pass';
import type { ParticleRuntime } from '../../particles/runtime';
import { UNIFORM_BYTES } from '../../particles/uniforms';
import {
	PARTICLE_COLOR_OFFSET,
	PARTICLE_UV_OFFSET,
	PARTICLE_VERTEX_BYTES,
	PARTICLE_VERTEX_FLOATS,
	type ParticleSurface
} from '../../particles/visual';
import type { ViewFrame } from '../frame';
import { SpriteTextures, type TextureStorage } from '../texture-storage';

import {
	BufferUsage,
	ShaderStage,
	type GpuBuffer,
	type GpuCommandEncoder,
	type GpuDevice,
	type GpuPass,
	type GpuPipeline,
	type GpuTextureView
} from './device';
import { GpuParticleOrder, ParticleOrderView } from './particle-order';
import { particleShader, simulateParticles, WORKGROUP_SIZE } from './particle-shaders';
import { GpuParticleStorage, ParticleArenas } from './particle-storage';

const INSTANCE_LAYOUT = {
	arrayStride: PARTICLE_BYTES,
	stepMode: 'instance',
	attributes: [
		{ shaderLocation: 0, offset: 0, format: 'float32x4' },
		{ shaderLocation: 1, offset: VELOCITY_OFFSET, format: 'float32x4' },
		{ shaderLocation: 2, offset: APPEARANCE_OFFSET, format: 'float32x3' },
		{ shaderLocation: 3, offset: TINT_OFFSET, format: 'unorm8x4' }
	]
};
const MESH_LAYOUT = {
	arrayStride: PARTICLE_VERTEX_BYTES,
	attributes: [
		{ shaderLocation: 4, offset: 0, format: 'float32x3' },
		{ shaderLocation: 5, offset: PARTICLE_UV_OFFSET, format: 'float32x2' },
		{ shaderLocation: 6, offset: PARTICLE_COLOR_OFFSET, format: 'float32x4' }
	]
};

interface DrawBinding {
	buffer: GpuBuffer;
	pipeline?: GpuPipeline;
	texture?: object;
	depth?: object;
	records?: GpuBuffer;
	pairs?: GpuBuffer;
	parameters?: GpuBuffer;
	group?: object;
}

/**
 * @internal
 *
 * Stream births once and integrate force-driven pages before any camera
 * computes its order. Submission-order draws retain the instance attributes.
 * Alpha layers fetch the same records through a view-specific index buffer.
 */
export class GpuParticles extends ParticlePass<GpuBuffer, GpuPass> implements Disposable {
	public readonly textures: SpriteTextures<GpuTextureView>;

	public depth?: object;
	public viewBindings?: object;
	public shadowBindings?: object;
	public shadowLayout?: object;

	readonly #viewLayout: object;
	readonly #device: GpuDevice;
	readonly #format: string;
	readonly #depthFormat: string;
	readonly #sampler: object;
	readonly #pipelines: GpuPipeline[] = [];
	readonly #draws: DrawBinding[] = [];
	readonly #orders: ParticleOrderView[] = [];

	#arenas?: ParticleArenas;
	#sorter?: GpuParticleOrder;
	#order?: ParticleOrderView;
	#orderCursor = 0;
	#compute?: GpuPipeline;
	#cursor = 0;

	public constructor(
		device: GpuDevice,
		storage: TextureStorage<GpuTextureView>,
		format: string,
		depthFormat: string,
		viewLayout: object
	) {
		super();
		this.#viewLayout = viewLayout;
		this.#device = device;
		this.#format = format;
		this.#depthFormat = depthFormat;
		this.textures = new SpriteTextures(storage, device.limits.maxTextureDimension2D);
		this.#sampler = device.createSampler({
			minFilter: 'linear',
			magFilter: 'linear',
			lodMaxClamp: 0
		});
	}

	/**
	 * Uploads new records, advances stateful layers and computes the order for each camera.
	 *
	 * @remarks
	 * Growing a shared particle buffer can encode copies, so storage must be ready before the
	 * compute pass begins. All cameras then sort the same updated positions without repeating
	 * the simulation.
	 */
	public prepare(
		commands: GpuCommandEncoder,
		views: readonly ViewFrame[],
		runtime?: ParticleRuntime
	): void {
		this.#cursor = 0;
		this.hasFlat = this.hasSpatial = this.hasSoft = false;
		this.#orderCursor = 0;
		this.runtime = runtime;

		if (!runtime) {
			this.#trimOrders(0);
			return;
		}

		const device = this.#device;

		if (runtime.hasSorted) {
			for (const page of runtime.pages) {
				if (page.sorted && !page.storage) {
					(this.#arenas ??= new ParticleArenas()).add(page);
				}
			}
		}

		this.#arenas?.prepare(device, commands, this.geometry);

		let pass: ReturnType<GpuCommandEncoder['beginComputePass']> | undefined;

		for (const page of runtime.pages) {
			this.hasFlat ||= page.flat;
			this.hasSpatial ||= !page.flat;
			this.hasSoft ||= !page.flat && !!page.program.layer.softDistance;

			const stateful = page.program.stateful;

			if (!page.storage) {
				const instances = device.createBuffer({
					size: PARTICLE_BYTES * page.capacity,
					usage:
						BufferUsage.CopyDestination |
						BufferUsage.Vertex |
						(stateful ? BufferUsage.Storage : 0)
				});
				page.storage = new GpuParticleStorage(
					instances,
					this.geometry,
					page.program.surfaces,
					(buffer) => {
						buffer.destroy();
					}
				);
			}

			const storage = page.storage as GpuParticleStorage;
			const pending = page.end - page.uploaded;

			if (pending) {
				device.queue.writeBuffer(
					storage.instances,
					(storage.offset + page.uploaded) * PARTICLE_BYTES,
					page.staging,
					0,
					pending * PARTICLE_FLOATS
				);
			}

			page.uploaded = page.end;

			const existing = page.end - page.first;

			if (stateful && existing > 0 && runtime.delta > 0) {
				if (!storage.group) {
					this.#simulation(storage);
				}

				if (!pass) {
					pass = commands.beginComputePass();
					pass.setPipeline(this.#compute!);
				}

				this.uniforms.motion(page, runtime, storage.offset);
				device.queue.writeBuffer(storage.motion!, 0, this.uniforms.simulation);
				pass.setBindGroup(0, storage.group!);
				pass.dispatchWorkgroups(Math.ceil(existing / WORKGROUP_SIZE));
			}
		}

		if (runtime.hasSorted && views.length) {
			pass ??= commands.beginComputePass();
			this.#prepareOrders(pass, views, runtime);
		} else {
			this.#trimOrders(0);
		}

		pass?.end();
	}

	public [Symbol.dispose](): void {
		this.#trimOrders(0);
		this.#sorter?.[Symbol.dispose]();
		this.#arenas?.[Symbol.dispose]();
		this.textures[Symbol.dispose]();

		for (const draw of this.#draws) {
			draw.buffer.destroy();
		}

		this.#draws.length = 0;
	}

	/**
	 * Consumes the order prepared for this layer and view without rearranging the particle
	 * records.
	 */
	protected drawOrdered(
		pass: GpuPass,
		_view: ViewFrame,
		runtime: ParticleRuntime,
		start: number
	): void {
		const order = this.#orders[this.#orderCursor++];

		if (order.count) {
			const page = runtime.pages[start];
			this.uniforms.layer(page, runtime);
			this.#order = order;
			this.submitPage(pass, page, order.records, 0, order.count);
			this.#order = undefined;
		}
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

	/**
	 * Encodes one surface draw using a shader variant selected by the active layer and camera
	 * features.
	 */
	protected submit(
		pass: GpuPass,
		page: ParticlePage,
		instances: GpuBuffer,
		first: number,
		count: number,
		surface: ParticleSurface,
		mesh?: ParticleGeometry<GpuBuffer>
	): void {
		const texture = surface.texture && this.textures.get(surface.texture)?.view;

		if (surface.texture && !texture) {
			return;
		}

		const order = this.#order;
		const key =
			particleFeatures(page, this.camera, !!mesh, !!texture) | (order ? Feature.Ordered : 0);
		const depth = key & Feature.Soft ? this.depth : undefined;
		const pipeline = (this.#pipelines[key] ??= this.#pipeline(key));
		const device = this.#device;
		const slot = this.#cursor++;

		// Different views in one command buffer must never observe the last camera's uniforms.
		const draw: DrawBinding = (this.#draws[slot] ??= { buffer: this.#uniformBuffer() });

		if (
			pipeline !== draw.pipeline ||
			texture !== draw.texture ||
			depth !== draw.depth ||
			order?.records !== draw.records ||
			order?.pairs !== draw.pairs ||
			order?.parameters !== draw.parameters
		) {
			const entries: object[] = [{ binding: 0, resource: { buffer: draw.buffer } }];

			if (texture) {
				entries.push(
					{ binding: 1, resource: texture },
					{ binding: 2, resource: this.#sampler }
				);
			}

			if (depth) {
				entries.push({ binding: 3, resource: depth });
			}

			if (order) {
				entries.push(
					{ binding: 4, resource: { buffer: order.records } },
					{ binding: 5, resource: { buffer: order.pairs } },
					{ binding: 6, resource: { buffer: order.parameters } }
				);
			}

			draw.records = order?.records;
			draw.pairs = order?.pairs;
			draw.parameters = order?.parameters;
			draw.pipeline = pipeline;
			draw.texture = texture;
			draw.depth = depth;
			draw.group = device.createBindGroup({
				layout: pipeline.getBindGroupLayout(0),
				entries
			});
		}

		device.queue.writeBuffer(
			draw.buffer,
			0,
			key & Feature.Gradient ? this.uniforms.data : this.uniforms.base
		);
		pass.setPipeline(pipeline);
		pass.setBindGroup(0, draw.group!);

		if (key & (Feature.Fog | Feature.Shadow)) {
			pass.setBindGroup(1, this.viewBindings!);

			if (key & Feature.Shadow) {
				pass.setBindGroup(2, this.shadowBindings!);
			}
		}

		if (!order) {
			pass.setVertexBuffer(0, instances, first * PARTICLE_BYTES);
		}

		if (!mesh) {
			pass.draw(4, count, 0);
			return;
		}

		pass.setVertexBuffer(order ? 0 : 1, mesh.vertices);

		if (mesh.indices) {
			pass.setIndexBuffer(mesh.indices, 'uint32');
			pass.drawIndexed(surface.indices!.length, count, 0, 0);
		} else {
			pass.draw(surface.vertices!.length / PARTICLE_VERTEX_FLOATS, count, 0);
		}
	}

	/**
	 * Builds a separate sequence of sorted ranges for each viewport.
	 *
	 * @remarks
	 * The order of views and layer groups must match `ParticlePass.draw()` because each
	 * ordered draw consumes the next prepared result.
	 */
	#prepareOrders(
		pass: ReturnType<GpuCommandEncoder['beginComputePass']>,
		views: readonly ViewFrame[],
		runtime: ParticleRuntime
	): void {
		const pages = runtime.pages;
		let index = 0;

		for (const view of views) {
			for (let i = 0, length = pages.length; i < length; ) {
				const page = pages[i];

				if (!page.sorted) {
					i++;
					continue;
				}

				const end = orderedEnd(pages, i);

				if (!page.local?.hidden) {
					const order = (this.#orders[index++] ??= new ParticleOrderView());
					order.prepare(this.#device, pages, i, end, view, runtime.now);
				}

				i = end;
			}
		}

		this.#trimOrders(index);

		if (index) {
			this.#sorter ??= new GpuParticleOrder(this.#device);
			this.#sorter.sort(pass, this.#orders);
		}
	}

	/** Releases per-view buffers for ordered draws that are no longer in use. */
	#trimOrders(count: number): void {
		while (this.#orders.length > count) {
			this.#orders.pop()![Symbol.dispose]();
		}

		if (!count) {
			this.#sorter?.releaseScratch();
		}
	}

	#uniformBuffer(): GpuBuffer {
		return this.#device.createBuffer({
			size: UNIFORM_BYTES,
			usage: BufferUsage.Uniform | BufferUsage.CopyDestination
		});
	}

	/**
	 * Binds the page to the shared motion pipeline and allocates its simulation uniforms.
	 */
	#simulation(storage: GpuParticleStorage): void {
		const device = this.#device;
		this.#compute ??= device.createComputePipeline({
			label: 'Dark Star particle motion',
			layout: 'auto',
			compute: {
				module: device.createShaderModule({ code: simulateParticles }),
				entryPoint: 'simulate'
			}
		});

		const buffer = (storage.motion ??= this.#uniformBuffer());
		storage.group = device.createBindGroup({
			layout: this.#compute.getBindGroupLayout(0),
			entries: [
				{ binding: 0, resource: { buffer } },
				{ binding: 1, resource: { buffer: storage.instances } }
			]
		});
	}

	/**
	 * Caches draw pipelines by feature mask so layers with the same vertex layout, blending
	 * and shading requirements share a pipeline.
	 */
	#pipeline(key: number): GpuPipeline {
		const mesh = !!(key & Feature.Mesh);
		const ordered = !!(key & Feature.Ordered);
		const additive = !!(key & Feature.Additive);
		const flat = !!(key & Feature.Flat);
		const module = this.#device.createShaderModule({ code: particleShader(key) });
		const blend = {
			color: { srcFactor: 'src-alpha', dstFactor: additive ? 'one' : 'one-minus-src-alpha' },
			alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }
		};

		return this.#device.createRenderPipeline({
			label: 'Dark Star particles',
			layout: key & (Feature.Fog | Feature.Shadow) ? this.#environmentLayout(key) : 'auto',
			vertex: {
				module,
				entryPoint: 'vertex',
				buffers: ordered
					? mesh
						? [MESH_LAYOUT]
						: []
					: mesh
						? [INSTANCE_LAYOUT, MESH_LAYOUT]
						: [INSTANCE_LAYOUT]
			},
			primitive: { topology: mesh ? 'triangle-list' : 'triangle-strip' },
			fragment: {
				module,
				entryPoint: 'fragment',
				targets: [{ format: this.#format, blend }]
			},
			depthStencil: {
				format: this.#depthFormat,
				depthWriteEnabled: false,
				depthCompare: flat ? 'always' : 'less-equal'
			}
		});
	}

	/** Reuse the camera and cascade bindings already populated by the scene pass. */
	#environmentLayout(key: number): object {
		const visibility = ShaderStage.Fragment;
		const entries: object[] = [
			{ binding: 0, visibility: ShaderStage.Vertex | visibility, buffer: { type: 'uniform' } }
		];

		if (key & Feature.Texture) {
			entries.push(
				{ binding: 1, visibility, texture: {} },
				{ binding: 2, visibility, sampler: {} }
			);
		}

		if (key & Feature.Soft) {
			entries.push({ binding: 3, visibility, texture: { sampleType: 'depth' } });
		}

		if (key & Feature.Ordered) {
			for (const binding of [4, 5, 6]) {
				entries.push({
					binding,
					visibility: ShaderStage.Vertex,
					buffer: { type: 'read-only-storage' }
				});
			}
		}

		const bindGroupLayouts = [
			this.#device.createBindGroupLayout({ entries }),
			this.#viewLayout
		];

		if (key & Feature.Shadow) {
			bindGroupLayouts.push(this.shadowLayout!);
		}

		return this.#device.createPipelineLayout({ bindGroupLayouts });
	}
}
