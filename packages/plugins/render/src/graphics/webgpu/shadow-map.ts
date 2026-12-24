import { SHADOW_FLOATS, type DirectionalShadows } from '../../shadows/directional-shadows';
import { FLOAT32_BYTES, VIEW_FLOATS } from '../frame';
import type { InstanceArena } from '../instance-arena';
import { ShadowDraws } from '../shadow-draws';

import {
	BufferUsage,
	TextureUsage,
	type GpuBuffer,
	type GpuCommandEncoder,
	type GpuDevice,
	type GpuTexture
} from './device';

/** Per-camera depth array. Each pass records a distinct uniform buffer before submission. */
export class GpuShadowMap<Model> extends ShadowDraws<GpuBuffer, Model> {
	public readonly bindings: object;
	public readonly uniform: GpuBuffer;
	public readonly slices: {
		uniform: GpuBuffer;
		bindings: object;
		attachment: object;
		load: object;
		fixed?: GpuTexture;
		valid: boolean;
	}[] = [];
	readonly #texture: GpuTexture;

	public constructor(
		private readonly device: GpuDevice,
		shadows: DirectionalShadows,
		arena: InstanceArena<GpuBuffer>,
		layout: object,
		viewLayout: object,
		private readonly format: string
	) {
		super(shadows, arena);
		const usage = BufferUsage.Uniform | BufferUsage.CopyDestination;
		this.uniform = device.createBuffer({ size: SHADOW_FLOATS * FLOAT32_BYTES, usage });
		const texture = (this.#texture = device.createTexture({
			size: [this.size, this.size, this.count],
			format,
			usage:
				TextureUsage.Attachment |
				TextureUsage.Sampled |
				TextureUsage.CopySource |
				TextureUsage.CopyDestination
		}));
		this.bindings = device.createBindGroup({
			layout,
			entries: [
				{ binding: 0, resource: { buffer: this.uniform } },
				{ binding: 1, resource: texture.createView({ dimension: '2d-array' }) },
				{
					binding: 2,
					resource: device.createSampler({
						compare: 'less-equal',
						minFilter: 'linear',
						magFilter: 'linear'
					})
				}
			]
		});
		for (let i = 0; i < this.count; i++) {
			const uniform = device.createBuffer({ size: VIEW_FLOATS * FLOAT32_BYTES, usage });
			const bindings = device.createBindGroup({
				layout: viewLayout,
				entries: [{ binding: 0, resource: { buffer: uniform } }]
			});
			const view = texture.createView({
				dimension: '2d',
				baseArrayLayer: i,
				arrayLayerCount: 1
			});
			this.slices.push({
				uniform,
				bindings,
				valid: false,
				load: { view, depthLoadOp: 'load', depthStoreOp: 'store' },
				attachment: {
					view,
					depthLoadOp: 'clear',
					depthStoreOp: 'store',
					depthClearValue: 1
				}
			});
		}
	}

	/** Copy one complete depth subresource between the sampleable array and its static cache. */
	public copyDepth(commands: GpuCommandEncoder, layer: number, store: boolean): void {
		const slice = this.slices[layer];
		const size = [this.size, this.size, 1];
		const current = { texture: this.#texture, origin: [0, 0, layer] };
		const fixed = {
			texture: (slice.fixed ??= this.device.createTexture({
				size,
				format: this.format,
				usage: TextureUsage.CopySource | TextureUsage.CopyDestination
			}))
		};
		commands.copyTextureToTexture(store ? current : fixed, store ? fixed : current, size);
		slice.valid = true;
	}

	public override clear(): void {
		super.clear();
		this.#texture.destroy();
		this.uniform.destroy();
		for (const slice of this.slices) {
			slice.fixed?.destroy();
			slice.uniform.destroy();
		}
	}
}
