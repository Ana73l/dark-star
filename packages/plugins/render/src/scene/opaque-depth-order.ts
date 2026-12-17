import { INSTANCE_POSITION_FLOATS, type ModelBatch, type OpaqueOrder } from '../graphics/frame';

const DEPTH_BUCKETS = 8;

/** A stable bucket sort over representative instances, with no per-frame draw allocations. */
export class OpaqueDepthOrder implements OpaqueOrder {
	public readonly batches: ModelBatch[] = [];
	public buckets = new Uint8Array(0);
	public revision = 0;

	#distances = new Float64Array(0);
	readonly #counts = new Uint32Array(DEPTH_BUCKETS);

	public update(batches: readonly ModelBatch[], view: Float32Array): void {
		const count = batches.length;
		if (this.buckets.length < count) {
			const capacity = Math.max(count, this.buckets.length * 2);
			this.buckets = new Uint8Array(capacity);
			this.#distances = new Float64Array(capacity);
		}

		const x = -view[2];
		const y = -view[6];
		const z = -view[10];
		let min = Infinity;
		let max = -Infinity;
		for (let index = 0; index < count; index++) {
			const batch = batches[index];
			const positions = batch.positions.data;
			const middle = (batch.count >>> 1) * INSTANCE_POSITION_FLOATS;
			const last = (batch.count - 1) * INSTANCE_POSITION_FLOATS;
			const depth =
				x * (positions[0] + positions[middle] + positions[last]) +
				y * (positions[1] + positions[middle + 1] + positions[last + 1]) +
				z * (positions[2] + positions[middle + 2] + positions[last + 2]);
			this.#distances[index] = Number.isFinite(depth) ? depth : 0;
			min = Math.min(min, this.#distances[index]);
			max = Math.max(max, this.#distances[index]);
		}

		const scale = max > min ? DEPTH_BUCKETS / (max - min) : 0;
		const counts = this.#counts;
		counts.fill(0);
		let changed = this.batches.length !== count;
		for (let index = 0; index < count; index++) {
			const bucket = Math.min(
				DEPTH_BUCKETS - 1,
				Math.floor((this.#distances[index] - min) * scale)
			);
			changed ||= this.buckets[index] !== bucket;
			this.buckets[index] = bucket;
			counts[bucket]++;
		}

		let offset = 0;
		for (let bucket = 0; bucket < counts.length; bucket++) {
			const length = counts[bucket];
			counts[bucket] = offset;
			offset += length;
		}

		this.batches.length = count;
		for (let index = 0; index < count; index++) {
			const target = counts[this.buckets[index]]++;
			const batch = batches[index];
			changed ||= this.batches[target] !== batch;
			this.batches[target] = batch;
		}
		if (changed) {
			this.revision++;
		}
	}
}
