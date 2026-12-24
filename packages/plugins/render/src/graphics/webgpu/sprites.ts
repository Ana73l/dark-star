import {
	SPRITE_ATTRIBUTES,
	SPRITE_FLOATS,
	SPRITE_STRIDE,
	type SpriteBatches
} from '../../scene/sprite-batches';
import { SpriteTextures, type TextureStorage } from '../texture-storage';

import {
	BufferUsage,
	type GpuBuffer,
	type GpuDevice,
	type GpuPass,
	type GpuPipeline,
	type GpuTextureView
} from './device';

const shader = `
	struct Vertex {
		@builtin(position) position: vec4f,
		@location(0) uv: vec2f,
		@location(1) tint: vec4f
	}

	@vertex fn vertex(
		@builtin(vertex_index) index: u32,
		@location(0) originRight: vec4f,
		@location(1) down: vec2f,
		@location(2) region: vec4f,
		@location(3) tint: vec4f
	) -> Vertex {
		let corner = vec2f(f32(index & 1u), f32(index >> 1u));
		let position = originRight.xy + corner.x * originRight.zw + corner.y * down;
		return Vertex(vec4f(position, 0.0, 1.0), region.xy + corner * region.zw, tint);
	}

	@group(0) @binding(0) var sheet: texture_2d<f32>;
	@group(0) @binding(1) var nearest: sampler;

	@fragment fn fragment(input: Vertex) -> @location(0) vec4f {
		return textureSample(sheet, nearest, input.uv) * input.tint;
	}
`;

/** Draws textured quads over the 3D color attachment without changing its depth. */
export class GpuSprites implements Disposable {
	public readonly textures: SpriteTextures<GpuTextureView>;

	readonly #pipeline: GpuPipeline;
	readonly #sampler: object;
	readonly #groups = new WeakMap<GpuTextureView, object>();
	#buffer?: GpuBuffer;
	#capacity = 0;

	public constructor(
		private readonly device: GpuDevice,
		storage: TextureStorage<GpuTextureView>,
		format: string,
		depthFormat: string
	) {
		this.textures = new SpriteTextures(storage, device.limits.maxTextureDimension2D);
		this.#sampler = device.createSampler({ lodMaxClamp: 0 });
		const module = device.createShaderModule({ label: 'Dark Star sprites', code: shader });
		const blend = {
			color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' },
			alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }
		};
		this.#pipeline = device.createRenderPipeline({
			label: 'Dark Star sprites',
			layout: 'auto',
			vertex: {
				module,
				entryPoint: 'vertex',
				buffers: [
					{
						arrayStride: SPRITE_STRIDE,
						stepMode: 'instance',
						attributes: SPRITE_ATTRIBUTES.map(({ offset, size }, shaderLocation) => ({
							shaderLocation,
							offset: offset * Float32Array.BYTES_PER_ELEMENT,
							format: 'float32x' + size
						}))
					}
				]
			},
			primitive: { topology: 'triangle-strip' },
			fragment: { module, entryPoint: 'fragment', targets: [{ format, blend }] },
			depthStencil: { format: depthFormat, depthWriteEnabled: false, depthCompare: 'always' }
		});
	}

	public draw(pass: GpuPass, sprites: SpriteBatches): void {
		const device = this.device;
		if (!this.#buffer || this.#capacity < sprites.data.byteLength) {
			this.#buffer?.destroy();
			this.#capacity = sprites.data.byteLength;
			this.#buffer = device.createBuffer({
				size: this.#capacity,
				usage: BufferUsage.Vertex | BufferUsage.CopyDestination
			});
		}

		device.queue.writeBuffer(this.#buffer, 0, sprites.data, 0, sprites.count * SPRITE_FLOATS);
		pass.setPipeline(this.#pipeline);

		for (const { view, texture, first, count } of sprites.runs) {
			const image = this.textures.get(texture);
			if (!image) {
				continue;
			}

			let group = this.#groups.get(image);
			if (!group) {
				group = device.createBindGroup({
					layout: this.#pipeline.getBindGroupLayout(0),
					entries: [
						{ binding: 0, resource: image.view },
						{ binding: 1, resource: this.#sampler }
					]
				});
				this.#groups.set(image, group);
			}

			pass.setViewport(view.x, view.y, view.width, view.height, 0, 1);
			pass.setScissorRect(view.x, view.y, view.width, view.height);
			pass.setVertexBuffer(0, this.#buffer, first * SPRITE_STRIDE);
			pass.setBindGroup(0, group);
			pass.draw(4, count, 0);
		}
	}

	public [Symbol.dispose](): void {
		this.textures[Symbol.dispose]();
		this.#buffer?.destroy();
	}
}
