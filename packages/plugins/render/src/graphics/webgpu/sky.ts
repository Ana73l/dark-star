import { assert } from '@dark-star/ecs';

import type { SkyImage } from '../../loaders/sky';
import type { SkyLayer, ViewSky } from '../../scene/view-sky';
import { imageMipCount } from '../frame';

import {
	BufferUsage,
	TextureUsage,
	type GpuBuffer,
	type GpuDevice,
	type GpuPass,
	type GpuPipeline,
	type GpuTexture
} from './device';

// A jump from one edge of the panorama to the other is a short angular
// distance. Correct the gradients before selecting the mip at this seam.
const panorama = `
	let dir = normalize(input.ray);
	let longitude = atan2(dir.x, -dir.z + 1e-20);
	let uv = vec2f(0.5 + longitude / 6.28318530718, acos(clamp(dir.y, -1.0, 1.0)) / 3.14159265359);
	var dx = dpdx(uv);
	var dy = dpdy(uv);
	dx.x -= round(dx.x);
	dy.x -= round(dy.x);
	let rgb = textureSampleGrad(image, skySampler, uv, dx, dy).rgb;
`;

const shader = (cube: boolean): string => `
	struct Vertex {
		@builtin(position) position: vec4f,
		@location(0) ray: vec3f
	}

	@group(0) @binding(0) var<uniform> sky: array<vec4f, 3>;
	@group(0) @binding(1) var image: ${cube ? 'texture_cube' : 'texture_2d'}<f32>;
	@group(0) @binding(2) var skySampler: sampler;

	@vertex fn vertex(@builtin(vertex_index) index: u32) -> Vertex {
		let xy = vec2f(f32((index << 1u) & 2u), f32(index & 2u)) * 2.0 - 1.0;
		let ray = sky[2].xyz + xy.x * sky[0].xyz + xy.y * sky[1].xyz;
		return Vertex(vec4f(xy, 1.0, 1.0), ray);
	}

	@fragment fn fragment(input: Vertex) -> @location(0) vec4f {
		${cube ? 'let rgb = textureSample(image, skySampler, input.ray).rgb;' : panorama}
		return vec4f(rgb * sky[0].w, sky[1].w);
	}
`;

interface SkyTexture {
	readonly texture: GpuTexture;
	readonly view: object;
	readonly pipeline: GpuPipeline;
	readonly sampler: object;
}

interface SkyBinding {
	readonly uniform: GpuBuffer;
	revision: number;
	texture?: SkyTexture;
	group?: object;
}

type RecordMips = (texture: GpuTexture, levels: number, face: number) => object;

/**
 * @internal
 *
 * Owns one texture per loaded sky and one uniform buffer per active camera
 * layer. Separate buffers keep queued views independent until GPU submission.
 * Stationary cameras reuse both bindings and ray data.
 */
export class GpuSky implements Disposable {
	readonly #device: GpuDevice;
	readonly #format: string;
	readonly #depthFormat: string;
	readonly #recordMips: RecordMips;
	readonly #pipelines: GpuPipeline[] = [];
	readonly #textures = new Map<SkyImage, SkyTexture>();
	readonly #bindings = new Map<SkyLayer, SkyBinding>();

	public constructor(
		device: GpuDevice,
		format: string,
		depthFormat: string,
		recordMips: RecordMips
	) {
		this.#device = device;
		this.#format = format;
		this.#depthFormat = depthFormat;
		this.#recordMips = recordMips;
	}

	public draw(pass: GpuPass, sky: ViewSky): void {
		const device = this.#device;
		for (let i = sky.count - 1; i >= 0; i--) {
			const layer = sky.layers[i];
			const { image, data, revision } = layer;
			if (!image || image.released) {
				continue;
			}

			const texture = this.#textures.get(image) ?? this.#upload(image);
			let binding = this.#bindings.get(layer);
			if (!binding) {
				const uniform = device.createBuffer({
					size: data.byteLength,
					usage: BufferUsage.Uniform | BufferUsage.CopyDestination
				});
				binding = { uniform, revision: -1 };
				this.#bindings.set(layer, binding);
			}

			if (binding.revision !== revision) {
				device.queue.writeBuffer(binding.uniform, 0, data);
				binding.revision = revision;
			}

			if (binding.texture !== texture) {
				binding.group = device.createBindGroup({
					layout: texture.pipeline.getBindGroupLayout(0),
					entries: [
						{ binding: 0, resource: { buffer: binding.uniform } },
						{ binding: 1, resource: texture.view },
						{ binding: 2, resource: texture.sampler }
					]
				});
				binding.texture = texture;
			}

			pass.setPipeline(texture.pipeline);
			pass.setBindGroup(0, binding.group!);
			pass.draw(3, 1, 0);
		}
	}

	public releaseView(sky: ViewSky): void {
		for (const layer of sky.layers) {
			this.#bindings.get(layer)?.uniform.destroy();
			this.#bindings.delete(layer);
		}
	}

	public release(image: SkyImage): void {
		const texture = this.#textures.get(image);
		if (texture) {
			texture.texture.destroy();
			this.#textures.delete(image);
			for (const binding of this.#bindings.values()) {
				if (binding.texture === texture) {
					binding.group = binding.texture = undefined;
				}
			}
		}
	}

	public [Symbol.dispose](): void {
		for (const { texture } of this.#textures.values()) {
			texture.destroy();
		}
		for (const { uniform } of this.#bindings.values()) {
			uniform.destroy();
		}
		this.#textures.clear();
		this.#bindings.clear();
	}

	#pipeline(cube: boolean): GpuPipeline {
		const device = this.#device;
		const module = device.createShaderModule({ label: 'Dark Star sky', code: shader(cube) });
		const blend = {
			color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' },
			alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }
		};

		return device.createRenderPipeline({
			label: 'Dark Star sky',
			layout: 'auto',
			vertex: { module, entryPoint: 'vertex' },
			fragment: {
				module,
				entryPoint: 'fragment',
				targets: [{ format: this.#format, blend }]
			},
			depthStencil: {
				format: this.#depthFormat,
				depthWriteEnabled: false,
				depthCompare: 'equal'
			}
		});
	}

	#upload(sky: SkyImage): SkyTexture {
		const device = this.#device;
		const { cube, images } = sky;
		const { width, height } = images[0];
		assert(
			width <= device.limits.maxTextureDimension2D,
			'Sky texture exceeds the WebGPU device limit'
		);
		const pipeline = (this.#pipelines[Number(cube)] ??= this.#pipeline(cube));
		const levels = imageMipCount(images[0]);
		const texture = device.createTexture({
			size: [width, height, images.length],
			mipLevelCount: levels,
			format: 'rgba8unorm-srgb',
			usage: TextureUsage.CopyDestination | TextureUsage.Sampled | TextureUsage.Attachment
		});

		try {
			const commands: object[] = [];
			for (let face = 0; face < images.length; face++) {
				device.queue.copyExternalImageToTexture(
					{ source: images[face] },
					{ texture, origin: [0, 0, face] },
					[width, height]
				);
				if (levels > 1) {
					commands.push(this.#recordMips(texture, levels, face));
				}
			}
			if (commands.length) {
				device.queue.submit(commands);
			}

			const view = texture.createView({ dimension: cube ? 'cube' : '2d' });
			const sampler = device.createSampler({
				addressModeU: cube ? 'clamp-to-edge' : 'repeat',
				magFilter: 'linear',
				minFilter: 'linear',
				mipmapFilter: 'linear'
			});
			const entry = { texture, view, pipeline, sampler };
			this.#textures.set(sky, entry);

			return entry;
		} catch (error) {
			texture.destroy();
			throw error;
		}
	}
}
