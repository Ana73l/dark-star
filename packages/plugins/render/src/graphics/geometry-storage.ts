import { IndexFormat, modelBytes, type ModelAsset, type ModelPrimitive } from '../model';
import type { GeometryArena, GeometrySpan } from './geometry-arena';
import { packVertices, type VertexLayout } from './mesh-layout';

const WORD_BYTES = Uint32Array.BYTES_PER_ELEMENT;
const HASH_OFFSET = 0x811c_9dc5;
const HASH_PRIME = 0x0100_0193;

const hashBytes = (data: Uint8Array, seed: number): number => {
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	let hash = seed ^ data.byteLength;
	let offset = 0;

	for (; offset + WORD_BYTES <= data.length; offset += WORD_BYTES) {
		hash = Math.imul(hash ^ view.getUint32(offset, true), HASH_PRIME);
	}
	for (; offset < data.length; offset++) {
		hash = Math.imul(hash ^ data[offset], HASH_PRIME);
	}
	return hash;
};

const equalBytes = (a: Uint8Array | undefined, b: Uint8Array | undefined): boolean => {
	if (a === b) {
		return true;
	}
	if (!a || !b || a.length !== b.length) {
		return false;
	}

	const left = new DataView(a.buffer, a.byteOffset, a.byteLength);
	const right = new DataView(b.buffer, b.byteOffset, b.byteLength);
	let offset = 0;
	for (; offset + WORD_BYTES <= a.length; offset += WORD_BYTES) {
		if (left.getUint32(offset, true) !== right.getUint32(offset, true)) {
			return false;
		}
	}
	for (; offset < a.length; offset++) {
		if (a[offset] !== b[offset]) {
			return false;
		}
	}
	return true;
};

interface MeshSource {
	/** Identical base vertices can be rigged to different bones. */
	readonly influences?: ModelPrimitive;
	readonly vertexBytes: Uint8Array<ArrayBuffer>;
	readonly indexBytes?: Uint8Array<ArrayBuffer>;
	readonly vertexCount: number;
	readonly indexFormat?: IndexFormat;
	readonly layout: VertexLayout;
}

/** Immutable GPU ranges shared by models with the same geometry and vertex layout. */
export interface SharedGeometry<TBuffer> {
	readonly vertex: GeometrySpan<TBuffer>;
	readonly index?: GeometrySpan<TBuffer>;
	readonly source: MeshSource;
	readonly key: number;
	references: number;
	pending?: Promise<void>;
}

export type GeometryValidation = (create: boolean) => Promise<void> | undefined;

/** Reuses exact source meshes while leaving node transforms and material bindings model-local. */
export class GeometryStorage<TBuffer> {
	readonly #entries = new Map<number, SharedGeometry<TBuffer>[]>();

	public constructor(
		public readonly vertices: GeometryArena<TBuffer>,
		public readonly indices: GeometryArena<TBuffer>,
		public readonly alignVerticesToStride = false
	) {}

	public *acquire(
		asset: ModelAsset,
		primitive: ModelPrimitive,
		layout: VertexLayout,
		uploadBytes: number,
		validation?: GeometryValidation
	): Generator<number | Promise<unknown>, SharedGeometry<TBuffer>> {
		const vertexBytes = modelBytes(asset, primitive.vertices);
		const indexBytes = primitive.indices && modelBytes(asset, primitive.indices.data);
		const source = {
			influences: layout.influences ? primitive : undefined,
			vertexBytes,
			indexBytes,
			layout,
			vertexCount: primitive.vertexCount,
			indexFormat: primitive.indices?.format
		};
		const vertexHash = hashBytes(vertexBytes, HASH_OFFSET);
		const key = indexBytes ? hashBytes(indexBytes, vertexHash) : vertexHash;
		let budgeted = false;

		for (;;) {
			const cached = this.#find(key, source);

			if (cached) {
				if (cached.pending && cached.pending !== validation?.(false)) {
					// Failed uploads are evicted. A different model can retry in its own scope.
					yield cached.pending.catch(() => undefined);
					continue;
				}
				cached.references++;
				return cached;
			}

			if (budgeted) {
				break;
			}
			budgeted = true;
			yield uploadBytes;
		}

		const pending = validation?.(true);
		const alignment = this.alignVerticesToStride ? layout.buffer.arrayStride : WORD_BYTES;
		const vertex = this.vertices.upload(packVertices(asset, primitive, layout), alignment);
		let index: GeometrySpan<TBuffer> | undefined;

		try {
			if (indexBytes) {
				index = this.indices.upload(indexBytes, WORD_BYTES);
			}
		} catch (error) {
			this.vertices.release(vertex);
			throw error;
		}

		const entry: SharedGeometry<TBuffer> = {
			source,
			key,
			vertex,
			index,
			references: 1,
			pending
		};
		let entries = this.#entries.get(key);

		if (!entries) {
			entries = [];
			this.#entries.set(key, entries);
		}
		entries.push(entry);
		void pending?.then(
			() => {
				entry.pending = undefined;
			},
			() => this.#forget(entry)
		);
		return entry;
	}

	public release(entry: SharedGeometry<TBuffer>): void {
		if (--entry.references === 0) {
			this.#forget(entry);
			this.vertices.release(entry.vertex);

			if (entry.index) {
				this.indices.release(entry.index);
			}
		}
	}

	#find(key: number, source: MeshSource): SharedGeometry<TBuffer> | undefined {
		for (const entry of this.#entries.get(key) ?? []) {
			const cached = entry.source;

			if (
				cached.layout === source.layout &&
				cached.influences === source.influences &&
				cached.vertexCount === source.vertexCount &&
				cached.indexFormat === source.indexFormat &&
				equalBytes(cached.indexBytes, source.indexBytes) &&
				equalBytes(cached.vertexBytes, source.vertexBytes)
			) {
				return entry;
			}
		}
	}

	#forget(entry: SharedGeometry<TBuffer>): void {
		const entries = this.#entries.get(entry.key);
		const index = entries?.indexOf(entry) ?? -1;

		if (entries && index >= 0) {
			entries.splice(index, 1);
			if (entries.length === 0) {
				this.#entries.delete(entry.key);
			}
		}
	}
}
