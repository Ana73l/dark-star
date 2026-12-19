import { NIL_ID } from '@dark-star/ecs';
import type { EntityId } from '@dark-star/ecs';

import { SpatialMask, SpatialQueryBuffers } from '../../src';
import type {
	Bounds2, Bounds2Columns, Bounds3Columns, Ray2, RayHit, RayResultBuffer, Radius2Columns,
	SpatialEntityColumn, SpatialPageResultBuffer, SpatialPairQuery, SpatialQueryMasks, SpatialResultBuffer,
	SpatialRows, SpatialStructure2, SpatialStructure3
} from '../../src';

/**
 * Records the maintenance calls and row data supplied to a consumer implementation.
 */
class RecordingStructure<TBounds extends Bounds2Columns> {
	public readonly calls: string[] = [];
	public readonly entries: { entity: EntityId; mask: number; stationary: boolean; minX: number }[] = [];
	public revision = 0;
	public collectPartitions: { collect(): void }[] = [];
	public buildPartitions: { build(): void }[] = [];
	readonly #buffers = new SpatialQueryBuffers();

	constructor(public readonly rows: SpatialRows<TBounds>, public readonly options?: { label: string }) {}

	public get count(): number {
		return this.entries.length;
	}

	public init(): void {
		this.calls.push('init');
	}

	public dispose(): void {
		this.#buffers.dispose();
	}

	public prepare(): void {
		this.calls.push('prepare');
		this.entries.length = 0;
		this.collectPartitions = [
			{ collect: () => this.collect(false) },
			{ collect: () => this.collect(true) }
		];
	}

	public collect(stationary: boolean): void {
		this.calls.push(stationary ? 'stationary' : 'moving');
		for (const [count, entities, bounds, category] of stationary ? this.rows.stationary : this.rows.moving) {
			for (let row = 0; row < count; row++) {
				this.entries.push({
					entity: entities[row],
					mask: category?.mask[row] ?? SpatialMask.All,
					stationary,
					minX: bounds.minX[row]
				});
			}
		}
	}

	public merge(): void {
		this.calls.push('merge');
		this.buildPartitions = [{ build: () => { this.calls.push('build'); } }];
	}

	public finish(): void {
		this.calls.push('finish');
		this.revision++;
	}

	public drainChanges(): number | undefined {
		return undefined;
	}

	public applyChanges(revision: number): void {
		this.revision = revision;
	}

	public getEntity(handle: number): EntityId {
		return this.entries[handle]?.entity ?? NIL_ID;
	}

	public nearest(): EntityId {
		throw new Error('Unimplemented test query');
	}

	public queryRadius(): SpatialResultBuffer {
		throw new Error('Unimplemented test query');
	}

	/** Returns an empty result for buffer ownership tests. */
	public queryAabb(_bounds: Bounds2, _mask?: number, out = this.#buffers.matches): SpatialResultBuffer {
		out.reset(this.revision);
		return out;
	}

	protected resetPageResults(out = this.#buffers.pages): SpatialPageResultBuffer {
		out.reset(this.revision);
		return out;
	}

	public queryAabbPages(_bounds: Bounds2, _mask?: number, out?: SpatialPageResultBuffer): SpatialPageResultBuffer {
		return this.resetPageResults(out);
	}

	public nearestBatch(
		count: number,
		_searches: Radius2Columns,
		_masks?: SpatialQueryMasks,
		out: SpatialEntityColumn = this.#buffers.nearest(count)
	): SpatialEntityColumn {
		for (let row = 0; row < count; row++) {
			out[row] = NIL_ID;
		}
		return out;
	}

	public queryRadii(count: number, _searches: Radius2Columns, _masks?: SpatialQueryMasks, out = this.#buffers.batch) {
		out.reset(this.revision, count);
		out.offsets.fill(0, 0, count + 1);
		return out;
	}

	public queryAabbs(count: number, _bounds: Bounds2Columns, _masks?: SpatialQueryMasks, out = this.#buffers.batch) {
		out.reset(this.revision, count);
		out.offsets.fill(0, 0, count + 1);
		return out;
	}

	public queryOverlaps(_options?: SpatialPairQuery, out = this.#buffers.pairs) {
		out.reset(this.revision);
		return out;
	}

	public queryFrustum(_planes: ArrayLike<number>, _mask?: number, out = this.#buffers.matches): SpatialResultBuffer {
		out.reset(this.revision);
		return out;
	}

	public queryFrustumPages(_planes: ArrayLike<number>, _mask?: number, out?: SpatialPageResultBuffer): SpatialPageResultBuffer {
		return this.resetPageResults(out);
	}

	public raycast(): RayHit | undefined {
		return undefined;
	}

	public raycastAll(_ray: Ray2, _mask?: number, out = this.#buffers.rays): RayResultBuffer {
		out.reset(this.revision);
		return out;
	}
}

export class RecordingStructure2 extends RecordingStructure<Bounds2Columns> implements SpatialStructure2<number> {
	public queryRadiusPages(
		_x: number, _y: number, _radius: number, _mask?: number, out?: SpatialPageResultBuffer
	): SpatialPageResultBuffer {
		return this.resetPageResults(out);
	}
}

export class RecordingStructure3 extends RecordingStructure<Bounds3Columns> implements SpatialStructure3<number> {
	public queryRadiusPages(
		_x: number, _y: number, _z: number, _radius: number, _mask?: number, out?: SpatialPageResultBuffer
	): SpatialPageResultBuffer {
		return this.resetPageResults(out);
	}
}
