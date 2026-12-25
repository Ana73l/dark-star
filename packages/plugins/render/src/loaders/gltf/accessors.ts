import { assert } from '@dark-star/ecs';

import { GltfAccessorWidth, type GltfDocument } from './document';

const ComponentType = {
	Int8: 5120,
	Uint8: 5121,
	Int16: 5122,
	Uint16: 5123,
	Uint32: 5125,
	Float32: 5126
} as const;

const INDEX_COMPONENT_TYPES: readonly number[] = [
	ComponentType.Uint8,
	ComponentType.Uint16,
	ComponentType.Uint32
];

const MAX_INT8 = 127;
const MAX_UINT8 = 255;
const MAX_INT16 = 32_767;
const MAX_UINT16 = 65_535;

const sizes: Readonly<Record<number, number>> = {
	[ComponentType.Int8]: Int8Array.BYTES_PER_ELEMENT,
	[ComponentType.Uint8]: Uint8Array.BYTES_PER_ELEMENT,
	[ComponentType.Int16]: Int16Array.BYTES_PER_ELEMENT,
	[ComponentType.Uint16]: Uint16Array.BYTES_PER_ELEMENT,
	[ComponentType.Uint32]: Uint32Array.BYTES_PER_ELEMENT,
	[ComponentType.Float32]: Float32Array.BYTES_PER_ELEMENT
};

const component = (view: DataView, offset: number, type: number, normalized: boolean): number => {
	switch (type) {
		case ComponentType.Int8: {
			const n = view.getInt8(offset);

			return normalized ? Math.max(-1, n / MAX_INT8) : n;
		}
		case ComponentType.Uint8: {
			const n = view.getUint8(offset);

			return normalized ? n / MAX_UINT8 : n;
		}
		case ComponentType.Int16: {
			const n = view.getInt16(offset, true);

			return normalized ? Math.max(-1, n / MAX_INT16) : n;
		}
		case ComponentType.Uint16: {
			const n = view.getUint16(offset, true);

			return normalized ? n / MAX_UINT16 : n;
		}
		case ComponentType.Uint32: {
			return view.getUint32(offset, true);
		}
		case ComponentType.Float32: {
			return view.getFloat32(offset, true);
		}
		default: {
			return assert(false, 'Unsupported glTF accessor component type');
		}
	}
};

/** Reads strided and sparse glTF accessors into contiguous typed arrays. */
export class Accessors {
	readonly #values = new Map<number, Float32Array<ArrayBuffer>>();

	public constructor(
		public readonly document: GltfDocument,
		public readonly buffers: readonly Uint8Array<ArrayBuffer>[]
	) {}

	public bytes(index: number): Uint8Array<ArrayBuffer> {
		const view = this.document.bufferViews?.[index];
		assert(view, 'Missing glTF buffer view');
		const buffer = this.buffers[view.buffer];
		const start = view.byteOffset ?? 0;
		const end = start + view.byteLength;
		assert(
			buffer && start >= 0 && end <= buffer.byteLength,
			'glTF buffer view is out of range'
		);

		return buffer.subarray(start, end);
	}

	/** Reuse the same decoded array for all channels referencing this input accessor. */
	public floats(index: number): Float32Array<ArrayBuffer> {
		let values = this.#values.get(index);

		if (values === undefined) {
			const accessor = this.#accessor(index);
			values = new Float32Array(accessor.count * GltfAccessorWidth[accessor.type]);
			this.#read(index, values);
			this.#values.set(index, values);
		}

		return values;
	}

	public indices(index: number): Uint32Array<ArrayBuffer> {
		const accessor = this.#accessor(index);
		assert(
			GltfAccessorWidth[accessor.type] === GltfAccessorWidth.SCALAR &&
				INDEX_COMPONENT_TYPES.includes(accessor.componentType) &&
				!accessor.normalized,
			'Expected an unsigned glTF index accessor'
		);
		const values = new Uint32Array(accessor.count);
		this.#read(index, values);

		return values;
	}

	#accessor(index: number) {
		const a = this.document.accessors?.[index];
		assert(
			a &&
				Object.hasOwn(GltfAccessorWidth, a.type) &&
				sizes[a.componentType] &&
				Number.isSafeInteger(a.count) &&
				a.count > 0,
			'Invalid or unsupported glTF accessor'
		);

		return a;
	}

	#view(index: number): DataView<ArrayBuffer> {
		const bytes = this.bytes(index);

		return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	}

	#read(index: number, out: Float32Array | Uint32Array): void {
		const a = this.#accessor(index);
		const width = GltfAccessorWidth[a.type];
		const size = sizes[a.componentType];
		const normalized = a.normalized ?? false;

		if (a.bufferView !== undefined) {
			const view = this.#view(a.bufferView);
			const start = a.byteOffset ?? 0;
			const stride = this.document.bufferViews![a.bufferView].byteStride ?? width * size;
			assert(stride >= width * size, 'Invalid glTF accessor stride');

			for (let row = 0; row < a.count; row++) {
				for (let lane = 0; lane < width; lane++) {
					out[row * width + lane] = component(
						view,
						start + row * stride + lane * size,
						a.componentType,
						normalized
					);
				}
			}
		}

		const sparse = a.sparse;

		if (sparse === undefined) {
			return;
		}

		const { indices, values } = sparse;
		assert(
			INDEX_COMPONENT_TYPES.includes(indices.componentType),
			'Invalid glTF sparse index type'
		);
		const indexView = this.#view(indices.bufferView);
		const valueView = this.#view(values.bufferView);
		let previous = -1;

		for (let i = 0; i < sparse.count; i++) {
			const row = component(
				indexView,
				(indices.byteOffset ?? 0) + i * sizes[indices.componentType],
				indices.componentType,
				false
			);
			assert(row > previous && row < a.count, 'Invalid glTF sparse index');
			previous = row;

			for (let lane = 0; lane < width; lane++) {
				out[row * width + lane] = component(
					valueView,
					(values.byteOffset ?? 0) + (i * width + lane) * size,
					a.componentType,
					normalized
				);
			}
		}
	}
}
