import { assert } from '@dark-star/ecs';

import { ALL_LAYERS } from '../../particles/emission';
import { PARTICLE_ROW_BITS, type ParticlePage } from '../../particles/page';
import { ViewUniformOffset, type ViewFrame } from '../frame';

import {
	BufferUsage,
	ShaderStage,
	type GpuBuffer,
	type GpuCommandEncoder,
	type GpuDevice,
	type GpuPipeline
} from './device';
import {
	DIGIT_BITS,
	DIGITS,
	KEY_BITS,
	ORDER_GROUP,
	projectParticles,
	sortParticles
} from './particle-order-shaders';
import type { GpuParticleStorage } from './particle-storage';

type ComputePass = ReturnType<GpuCommandEncoder['beginComputePass']>;

const HEADER_WORDS = 8;
const RANGE_WORDS = 4;
const WORD_BYTES = Uint32Array.BYTES_PER_ELEMENT;
const PAIR_BYTES = 2 * WORD_BYTES;
const PASSES = KEY_BITS / DIGIT_BITS;
const MAX_RANGES = 2 ** (KEY_BITS - PARTICLE_ROW_BITS);
const SHIFT_ALIGNMENT = 256;

/**
 * @internal
 *
 * One output per layer and viewport. Camera masks and frustum planes filter
 * entire pages before dispatch. The upload contains one range per accepted
 * page, independent of how many particles the page holds.
 */
export class ParticleOrderView implements Disposable {
	public readonly passes: object[] = [];

	public count = 0;
	public records!: GpuBuffer;
	public pairs!: GpuBuffer;
	public parameters!: GpuBuffer;
	public projection?: object;
	public bins?: GpuBuffer;

	#capacity = 0;
	#words = new Uint32Array(0);
	#floats = new Float32Array(0);

	/**
	 * Uploads one range for each visible page in this layer and camera.
	 *
	 * @remarks
	 * Each range maps a consecutive span of sort indices to the shared record buffer and
	 * carries a page-relative clock. The GPU can therefore compare positions across different
	 * emission epochs without rewriting launch records.
	 */
	public prepare(
		device: GpuDevice,
		pages: readonly ParticlePage[],
		start: number,
		end: number,
		view: ViewFrame,
		now: number
	): void {
		const { local, program, storage } = pages[start];
		const records = (storage as GpuParticleStorage).instances;
		const layers = view.layers ?? ALL_LAYERS;
		const size = HEADER_WORDS + RANGE_WORDS * (end - start);

		if (size > this.#words.length) {
			this.parameters?.destroy();
			this.#words = new Uint32Array(Math.max(size, this.#words.length * 2));
			this.#floats = new Float32Array(this.#words.buffer);
			this.parameters = device.createBuffer({
				size: this.#words.byteLength,
				usage: BufferUsage.Storage | BufferUsage.CopyDestination
			});
			this.projection = undefined;
			this.passes.length = 0;
		}

		const words = this.#words;
		const data = this.#floats;
		let length = HEADER_WORDS;
		let count = 0;

		for (let i = start; i < end; i++) {
			const page = pages[i];

			if (
				!(layers & (local?.mask ?? page.mask)) ||
				(view.planes && !page.visible(view.planes))
			) {
				continue;
			}

			words[length] = (page.storage as GpuParticleStorage).offset + page.first;
			words[length + 1] = count;
			count += page.end - page.first;
			words[length + 2] = count;
			data[length + 3] = now - page.epoch;
			length += RANGE_WORDS;
		}

		this.count = count;

		if (!count) {
			return;
		}

		const ranges = (length - HEADER_WORDS) / RANGE_WORDS;
		assert(ranges <= MAX_RANGES, 'Too many visible page ranges in one sorted particle layer');
		const m = local?.matrix;
		const ray = ViewUniformOffset.Ray;
		const x = view.view[ray];
		const y = view.view[ray + 1];
		const z = view.view[ray + 2];

		// Common translations do not affect relative depth within the layer.
		data[0] = m ? x * m[0] + y * m[1] + z * m[2] : x;
		data[1] = m ? x * m[4] + y * m[5] + z * m[6] : y;
		data[2] = m ? x * m[8] + y * m[9] + z * m[10] : z;

		const a = program.layer.acceleration;
		data[3] = 0.5 * (data[0] * a[0] + data[1] * a[1] + data[2] * a[2]);
		words[4] = count;
		words[5] = Math.ceil(count / ORDER_GROUP);
		words[6] = ranges;
		words[7] = Number(program.stateful);
		device.queue.writeBuffer(this.parameters, 0, words, 0, length);

		if (records !== this.records) {
			this.records = records;
			this.projection = undefined;
		}

		if (count > this.#capacity) {
			this.pairs?.destroy();
			this.#capacity = Math.max(count, this.#capacity * 2);
			this.pairs = device.createBuffer({
				size: this.#capacity * PAIR_BYTES,
				usage: BufferUsage.Storage
			});
			this.projection = undefined;
			this.passes.length = 0;
		}
	}

	public [Symbol.dispose](): void {
		this.parameters?.destroy();
		this.pairs?.destroy();
	}
}

/**
 * @internal
 *
 * All cameras share the same kernels and immutable digit shifts. A pair
 * contains a sortable depth key and a packed page/row address. The even
 * pass count returns sorted addresses to the original projection buffer.
 */
export class GpuParticleOrder implements Disposable {
	readonly #device: GpuDevice;
	readonly #small: GpuPipeline;
	readonly #generate: GpuPipeline;
	readonly #shifts: object[] = [];

	#capacity = 0;
	#scratch?: GpuBuffer;
	#bins?: GpuBuffer;
	#shiftBuffer?: GpuBuffer;
	#histogram!: GpuPipeline;
	#scan!: GpuPipeline;
	#scatter!: GpuPipeline;

	public constructor(device: GpuDevice) {
		this.#device = device;

		const module = device.createShaderModule({ code: projectParticles });
		this.#small = device.createComputePipeline({
			label: 'Dark Star small particle order',
			layout: 'auto',
			compute: { module, entryPoint: 'small' }
		});
		this.#generate = device.createComputePipeline({
			label: 'Dark Star particle depths',
			layout: 'auto',
			compute: { module, entryPoint: 'generate' }
		});
	}

	/**
	 * Reserve scratch space once for the largest visible layer. Commands run in
	 * sequence, so only the final pair buffer must survive until its camera draws.
	 */
	public sort(pass: ComputePass, views: readonly ParticleOrderView[]): void {
		let largest = 0;

		for (const view of views) {
			largest = Math.max(largest, view.count);
		}

		if (largest > ORDER_GROUP && largest > this.#capacity) {
			this.#grow(largest);
		}

		for (const view of views) {
			if (view.count) {
				this.#dispatch(pass, view);
			}
		}
	}

	/** Drop scratch memory once all ordered layers have drained. Retain the compiled kernels. */
	public releaseScratch(): void {
		this.#scratch?.destroy();
		this.#bins?.destroy();
		this.#scratch = this.#bins = undefined;
		this.#capacity = 0;
	}

	public [Symbol.dispose](): void {
		this.releaseScratch();
		this.#shiftBuffer?.destroy();
	}

	/**
	 * Chooses a single workgroup sort or a sequence of radix passes for the current view.
	 *
	 * @remarks
	 * Large layers alternate between the view's pair buffer and shared scratch storage.
	 * Rebuild the bindings when either the projection inputs or the histogram allocation
	 * changes.
	 */
	#dispatch(pass: ComputePass, view: ParticleOrderView): void {
		const groups = Math.ceil(view.count / ORDER_GROUP);
		const small = groups === 1;
		const pipeline = small ? this.#small : this.#generate;
		const bins = small ? undefined : this.#bins;

		if (!view.projection || view.bins !== bins) {
			const entries = [
				{ binding: 0, resource: { buffer: view.parameters } },
				{ binding: 1, resource: { buffer: view.records } },
				{ binding: 2, resource: { buffer: view.pairs } }
			];

			if (bins) {
				entries.push({ binding: 3, resource: { buffer: bins } });
			}

			view.bins = bins;
			view.projection = this.#device.createBindGroup({
				layout: pipeline.getBindGroupLayout(0),
				entries
			});
			view.passes.length = 0;
		}

		pass.setPipeline(pipeline);
		pass.setBindGroup(0, view.projection);
		pass.dispatchWorkgroups(groups);

		if (small) {
			return;
		}

		if (!view.passes.length) {
			const scratch = this.#scratch!;
			const pairs = view.pairs;
			const layout = this.#histogram.getBindGroupLayout(0);

			for (let i = 0; i < 2; i++) {
				view.passes.push(
					this.#device.createBindGroup({
						layout,
						entries: [
							{ binding: 0, resource: { buffer: view.parameters } },
							{ binding: 1, resource: { buffer: i ? scratch : pairs } },
							{ binding: 2, resource: { buffer: i ? pairs : scratch } },
							{ binding: 3, resource: { buffer: view.bins! } }
						]
					})
				);
			}
		}

		const blocks = Math.ceil((groups * DIGITS) / ORDER_GROUP);

		for (let digit = 0; digit < PASSES; digit++) {
			pass.setPipeline(this.#histogram);
			pass.setBindGroup(0, view.passes[digit & 1]);
			pass.setBindGroup(1, this.#shifts[digit]);
			pass.dispatchWorkgroups(groups);
			pass.setPipeline(this.#scan);
			pass.dispatchWorkgroups(blocks);
			pass.setPipeline(this.#scatter);
			pass.dispatchWorkgroups(groups);
		}
	}

	/**
	 * Reserves space for one pair per record, one histogram per workgroup and the scan totals.
	 */
	#grow(count: number): void {
		if (!this.#shiftBuffer) {
			this.#createRadix();
		}

		const capacity = Math.max(count, this.#capacity * 2);
		this.releaseScratch();
		this.#capacity = capacity;

		const usage = BufferUsage.Storage;
		const bins = DIGITS * Math.ceil(capacity / ORDER_GROUP);
		this.#scratch = this.#device.createBuffer({ size: capacity * PAIR_BYTES, usage });
		this.#bins = this.#device.createBuffer({
			size: (bins + Math.ceil(bins / ORDER_GROUP)) * WORD_BYTES,
			usage
		});
	}

	/**
	 * Creates the histogram, prefix scan and scatter pipelines on the first multi-group sort.
	 *
	 * @remarks
	 * Each digit has a separate aligned shift binding. The same pipelines and immutable shifts
	 * can be reused across layers and cameras.
	 */
	#createRadix(): void {
		const device = this.#device;
		const visibility = ShaderStage.Compute;
		const input = { type: 'read-only-storage' };
		const output = { type: 'storage' };
		const shiftLayout = device.createBindGroupLayout({
			entries: [{ binding: 0, visibility, buffer: { type: 'uniform' } }]
		});
		const buffers = device.createBindGroupLayout({
			entries: [
				{ binding: 0, visibility, buffer: input },
				{ binding: 1, visibility, buffer: input },
				{ binding: 2, visibility, buffer: output },
				{ binding: 3, visibility, buffer: output }
			]
		});
		const layout = device.createPipelineLayout({ bindGroupLayouts: [buffers, shiftLayout] });
		const module = device.createShaderModule({ code: sortParticles });
		const compile = (entryPoint: string) =>
			device.createComputePipeline({
				label: `Dark Star particle ${entryPoint}`,
				layout,
				compute: { module, entryPoint }
			});
		this.#histogram = compile('histogram');
		this.#scan = compile('scan');
		this.#scatter = compile('scatter');

		const shifts = new Uint32Array((PASSES * SHIFT_ALIGNMENT) / WORD_BYTES);
		const buffer = (this.#shiftBuffer = device.createBuffer({
			size: shifts.byteLength,
			usage: BufferUsage.Uniform | BufferUsage.CopyDestination
		}));

		for (let digit = 0; digit < PASSES; digit++) {
			const offset = digit * SHIFT_ALIGNMENT;
			shifts[offset / WORD_BYTES] = digit * DIGIT_BITS;
			this.#shifts.push(
				device.createBindGroup({
					layout: shiftLayout,
					entries: [{ binding: 0, resource: { buffer, offset, size: WORD_BYTES } }]
				})
			);
		}

		device.queue.writeBuffer(buffer, 0, shifts);
	}
}
