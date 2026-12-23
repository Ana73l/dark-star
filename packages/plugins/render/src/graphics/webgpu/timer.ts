import { BufferUsage, type GpuCommandEncoder, type GpuDevice } from './device';

const MAP_READ = 1;
const SAMPLE_BYTES = 2 * BigUint64Array.BYTES_PER_ELEMENT;

/** @internal Samples a single render pass without waiting for the GPU on the frame path. */
export class GpuTimer implements Disposable {
	public milliseconds?: number;

	readonly #timestamps;
	readonly #results;
	readonly #readback;
	#pending = false;

	public constructor(device: GpuDevice) {
		this.#timestamps = {
			querySet: device.createQuerySet({ type: 'timestamp', count: 2 }),
			beginningOfPassWriteIndex: 0,
			endOfPassWriteIndex: 1
		};
		this.#results = device.createBuffer({
			size: SAMPLE_BYTES,
			usage: BufferUsage.QueryResolve | BufferUsage.CopySource
		});
		this.#readback = device.createBuffer({
			size: SAMPLE_BYTES,
			usage: BufferUsage.CopyDestination | BufferUsage.MapRead
		});
	}

	public get writes() {
		return this.#pending ? undefined : this.#timestamps;
	}

	public resolve(commands: GpuCommandEncoder): void {
		if (!this.#pending) {
			commands.resolveQuerySet(this.#timestamps.querySet, 0, 2, this.#results, 0);
			commands.copyBufferToBuffer(this.#results, 0, this.#readback, 0, SAMPLE_BYTES);
		}
	}

	public read(): void {
		if (!this.#pending) {
			this.#pending = true;
			void this.#readback.mapAsync(MAP_READ).then(
				() => {
					const [start, end] = new BigUint64Array(this.#readback.getMappedRange());
					this.#readback.unmap();
					this.milliseconds = Number(end - start) / 1e6;
					this.#pending = false;
				},
				() => {
					// Device loss or disposal can cancel a pending read.
					this.#pending = false;
				}
			);
		}
	}

	public [Symbol.dispose](): void {
		this.#timestamps.querySet.destroy();
		this.#results.destroy();
		this.#readback.destroy();
	}
}
