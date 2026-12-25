import { modelAnimations } from '../../animation/baked-bones';
import { AlphaMode } from '../../model';
import {
	INSTANCE_POSITION_FLOATS,
	type ModelBatch,
	type ViewFrame
} from '../frame';
import {
	BufferUsage,
	type GpuBuffer,
	type GpuCommandEncoder,
	type GpuDevice,
	type GpuPipeline
} from './device';
import { cullOccludedBatches, reduceOccluderDepth } from './occlusion-shaders';

const TARGET_WORDS = 12;
const MIN_BATCHES = 16;
const MIN_OCCLUDER_RADIUS_NDC = 0.22;

interface TargetBounds {
	count: number;
	readonly values: Float64Array;
}

export interface OcclusionPacket {
	readonly buffer: GpuBuffer;
	readonly entries: Float32Array<ArrayBuffer>;
	readonly offsets: Uint32Array<ArrayBuffer>;
	bindings?: object;
	tiles?: GpuBuffer;
}

/** Tests whole opaque batches against the farthest depth in each covered tile. */
export class Occlusion {
	readonly #bounds = new WeakMap<ModelBatch, TargetBounds>();
	readonly #viewport: GpuBuffer;
	#tiles?: GpuBuffer;
	#tileBinding?: object;
	#depth?: object;
	#tileWidth = 0;
	#tileHeight = 0;
	#reduce?: GpuPipeline;
	#cull?: GpuPipeline;
	#disposed = false;

	public constructor(readonly device: GpuDevice) {
		this.#viewport = device.createBuffer({
			size: 16,
			usage: BufferUsage.Uniform | BufferUsage.CopyDestination
		});
		const compile = (label: string, code: string) =>
			device.createComputePipelineAsync({
				label,
				layout: 'auto',
				compute: { module: device.createShaderModule({ label, code }), entryPoint: 'main' }
			});
		void Promise.all([
			compile('Dark Star reduce occluder depth', reduceOccluderDepth),
			compile('Dark Star test occlusion bounds', cullOccludedBatches)
		]).then(
			([reduce, cull]) => {
				this.#reduce = reduce;
				this.#cull = cull;
			},
			(error: unknown) => {
				if (!this.#disposed) {
					console.warn('Could not initialize WebGPU occlusion', error);
				}
			}
		);
	}

	public select(frame: ViewFrame): ModelBatch | undefined {
		if (!this.#cull || !this.#reduce || frame.batches.length < MIN_BATCHES) {
			return undefined;
		}

		const view = frame.view;
		const projection = Math.hypot(view[1], view[5], view[9]);
		let best = MIN_OCCLUDER_RADIUS_NDC;
		let occluder: ModelBatch | undefined;
		for (const batch of frame.batches) {
			// A single large mesh gives the depth pass a bounded instance cost.
			if (batch.count !== 1) {
				continue;
			}
			const [x, y, z] = batch.positions.data;
			const w = view[3] * x + view[7] * y + view[11] * z + view[15];
			const attributes = batch.attributes.data;
			const offset = batch.layout.scale;
			const scale =
				offset < 0
					? 1
					: Math.max(
							Math.abs(attributes[offset]),
							Math.abs(attributes[offset + 1]),
							Math.abs(attributes[offset + 2])
						);
			const size = (batch.radius * scale * projection) / w;
			if (
				w > 0 &&
				size > best &&
				batch.primitives.some(({ material }) => material.alphaMode === AlphaMode.Opaque)
			) {
				occluder = batch;
				best = size;
			}
		}
		return occluder;
	}

	public invalidate(batches: readonly ModelBatch[]): void {
		for (const batch of batches) {
			const cached = this.#bounds.get(batch);
			if (cached) {
				cached.count = -1;
			}
		}
	}

	public createPacket(count: number): OcclusionPacket {
		const entries = new Float32Array(count * TARGET_WORDS);
		const buffer = this.device.createBuffer({
			size: entries.byteLength,
			usage: BufferUsage.Storage | BufferUsage.CopyDestination
		});
		return { buffer, entries, offsets: new Uint32Array(entries.buffer) };
	}

	public writeTarget(
		packet: OcclusionPacket,
		row: number,
		batch: ModelBatch,
		start: number,
		end: number,
		drawn: boolean
	): void {
		const offset = row * TARGET_WORDS;
		const bounds = start === end || drawn ? undefined : this.#box(batch);
		const { entries, offsets } = packet;
		if (bounds) {
			entries[offset] = bounds[0];
			entries[offset + 1] = bounds[1];
			entries[offset + 2] = bounds[2];
			entries[offset + 4] = bounds[3];
			entries[offset + 5] = bounds[4];
			entries[offset + 6] = bounds[5];
		}
		entries[offset + 3] = batch.count;
		entries[offset + 7] = drawn ? 1 : bounds ? 0 : 2;
		offsets[offset + 8] = start;
		offsets[offset + 9] = end;
	}

	public reduce(commands: GpuCommandEncoder, depth: object, width: number, height: number): void {
		const pipeline = this.#reduce!;
		if (this.#depth !== depth) {
			const columns = Math.ceil(width / 8);
			const rows = Math.ceil(height / 8);
			if (columns !== this.#tileWidth || rows !== this.#tileHeight) {
				this.#tiles?.destroy();
				this.#tiles = this.device.createBuffer({
					size: columns * rows * 4,
					usage: BufferUsage.Storage
				});
				this.#tileWidth = columns;
				this.#tileHeight = rows;
			}
			this.device.queue.writeBuffer(
				this.#viewport,
				0,
				Uint32Array.of(width, height, columns, rows)
			);
			this.#tileBinding = this.device.createBindGroup({
				layout: pipeline.getBindGroupLayout(0),
				entries: [
					{ binding: 0, resource: depth },
					{ binding: 1, resource: { buffer: this.#tiles! } }
				]
			});
			this.#depth = depth;
		}
		const pass = commands.beginComputePass();
		pass.setPipeline(pipeline);
		pass.setBindGroup(0, this.#tileBinding!);
		pass.dispatchWorkgroups(this.#tileWidth, this.#tileHeight);
		pass.end();
	}

	public cull(
		commands: GpuCommandEncoder,
		packets: readonly { packet: OcclusionPacket; indirect: GpuBuffer }[],
		view: GpuBuffer
	): void {
		const pipeline = this.#cull!;
		const pass = commands.beginComputePass();
		pass.setPipeline(pipeline);
		for (const { packet, indirect } of packets) {
			if (!packet.bindings || packet.tiles !== this.#tiles) {
				packet.bindings = this.device.createBindGroup({
					layout: pipeline.getBindGroupLayout(0),
					entries: [
						{ binding: 0, resource: { buffer: view } },
						{ binding: 1, resource: { buffer: this.#viewport } },
						{ binding: 2, resource: { buffer: this.#tiles! } },
						{ binding: 3, resource: { buffer: packet.buffer } },
						{ binding: 4, resource: { buffer: indirect } }
					]
				});
				packet.tiles = this.#tiles;
			}
			this.device.queue.writeBuffer(packet.buffer, 0, packet.entries);
			pass.setBindGroup(0, packet.bindings);
			pass.dispatchWorkgroups(Math.ceil(packet.entries.length / (TARGET_WORDS * 64)));
		}
		pass.end();
	}

	public dispose(): void {
		this.#disposed = true;
		this.#tiles?.destroy();
		this.#viewport.destroy();
	}

	#box(batch: ModelBatch): Float64Array | undefined {
		const cached = this.#bounds.get(batch);
		if (cached?.count === batch.count) {
			return cached.values;
		}
		const positions = batch.positions.data;
		const attributes = batch.attributes.data;
		const { min, max } = modelAnimations.get(batch.model)?.bounds ?? batch.model.bounds;
		const { rotation, scale, stride } = batch.layout;
		const transformed = rotation >= 0 || scale >= 0;
		let minX = Infinity,
			minY = Infinity,
			minZ = Infinity;
		let maxX = -Infinity,
			maxY = -Infinity,
			maxZ = -Infinity;
		for (let row = 0; row < batch.count; row++) {
			const p = row * INSTANCE_POSITION_FLOATS;
			const x = positions[p],
				y = positions[p + 1],
				z = positions[p + 2];
			let radius = 0;
			if (transformed) {
				const a = row * stride;
				radius = batch.radius;
				if (rotation >= 0) {
					const imaginarySquared =
						attributes[a] ** 2 + attributes[a + 1] ** 2 + attributes[a + 2] ** 2;
					radius *= Math.max(
						1,
						Math.hypot(
							1 - 2 * imaginarySquared,
							2 * attributes[a + 3] * Math.sqrt(imaginarySquared)
						)
					);
				}
				if (scale >= 0) {
					const offset = a + scale;
					radius *= Math.max(
						Math.abs(attributes[offset]),
						Math.abs(attributes[offset + 1]),
						Math.abs(attributes[offset + 2])
					);
				}
			}
			minX = Math.min(minX, x + (transformed ? -radius : min[0]));
			minY = Math.min(minY, y + (transformed ? -radius : min[1]));
			minZ = Math.min(minZ, z + (transformed ? -radius : min[2]));
			maxX = Math.max(maxX, x + (transformed ? radius : max[0]));
			maxY = Math.max(maxY, y + (transformed ? radius : max[1]));
			maxZ = Math.max(maxZ, z + (transformed ? radius : max[2]));
		}
		const pad =
			Math.max(
				Math.abs(minX),
				Math.abs(minY),
				Math.abs(minZ),
				Math.abs(maxX),
				Math.abs(maxY),
				Math.abs(maxZ)
			) *
				1e-6 +
			1e-4;
		if (!Number.isFinite(pad)) {
			return undefined;
		}
		const values = cached?.values ?? new Float64Array(6);
		values[0] = minX - pad;
		values[1] = minY - pad;
		values[2] = minZ - pad;
		values[3] = maxX + pad;
		values[4] = maxY + pad;
		values[5] = maxZ + pad;
		if (cached) {
			cached.count = batch.count;
		} else {
			this.#bounds.set(batch, { count: batch.count, values });
		}
		return values;
	}
}
