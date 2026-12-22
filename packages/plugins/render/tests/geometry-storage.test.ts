import { describe, expect, it, vi } from 'vitest';

import { GeometryArena } from '../src/graphics/geometry-arena';
import { GeometryStorage, type SharedGeometry } from '../src/graphics/geometry-storage';
import { MeshAttribute, vertexLayout } from '../src/graphics/mesh-layout';
import { IndexFormat, VERTEX_FLOATS, type ModelAsset, type ModelPrimitive } from '../src/model';

const layout = vertexLayout(1 << MeshAttribute.Position);
const primitive: ModelPrimitive = {
	vertices: { buffer: 0, byteOffset: 0, byteLength: 3 * VERTEX_FLOATS * 4 },
	indices: {
		data: { buffer: 1, byteOffset: 0, byteLength: 6 },
		format: IndexFormat.Uint16,
		count: 3
	},
	vertexCount: 3,
	materialSlot: 0,
	bounds: { min: [0, 0, 0], max: [1, 1, 0] },
	morphTargets: []
};

const model = (firstX = 0): ModelAsset => {
	const vertices = new Float32Array(3 * VERTEX_FLOATS);
	vertices[0] = firstX;
	vertices[VERTEX_FLOATS] = 1;
	vertices[2 * VERTEX_FLOATS + 1] = 1;
	return {
		buffers: [new Uint8Array(vertices.buffer), new Uint8Array(Uint16Array.of(0, 1, 2).buffer)],
		roots: [],
		nodes: [],
		meshes: [{ primitives: [primitive] }],
		materials: [],
		materialSlots: Uint32Array.of(0),
		textures: [],
		skins: [],
		clips: [],
		bounds: primitive.bounds
	};
};

const cache = () => {
	const bytes = {
		maxBufferSize: 1024,
		create: (capacity: number) => new Uint8Array(capacity),
		write: vi.fn((buffer: Uint8Array, offset: number, data: Uint8Array) =>
			buffer.set(data, offset)
		),
		destroy: vi.fn()
	};
	return {
		bytes,
		store: new GeometryStorage(new GeometryArena(bytes), new GeometryArena(bytes))
	};
};

const complete = (steps: Generator<number | Promise<unknown>, SharedGeometry<Uint8Array>>) => {
	let step = steps.next();
	if (!step.done) {
		expect(step.value).toBe(44);
		step = steps.next();
	}
	if (!step.done) {
		throw new Error('Expected a geometry allocation');
	}
	return step.value;
};

describe('shared model geometry', () => {
	it('shares exact vertex and index ranges until their last owner is released', () => {
		const { store, bytes } = cache();
		const first = complete(store.acquire(model(), primitive, layout, 44));
		const second = complete(store.acquire(model(), primitive, layout, 44));
		expect(second).toBe(first);
		expect(bytes.write).toHaveBeenCalledTimes(2);
		const distinct = complete(store.acquire(model(0.25), primitive, layout, 44));
		expect(distinct.vertex.offset).not.toBe(first.vertex.offset);
		expect(bytes.write).toHaveBeenCalledTimes(4);

		store.release(first);
		store.release(distinct);
		expect(bytes.destroy).not.toHaveBeenCalled();
		expect(second.vertex.slab.buffer).toBe(first.vertex.slab.buffer);
		store.release(second);
		expect(bytes.destroy).toHaveBeenCalledTimes(2);
	});

	it('waits for another upload and retries storage after its validation fails', async () => {
		const { store, bytes } = cache();
		const gate = Promise.withResolvers<void>();
		const first = complete(store.acquire(model(), primitive, layout, 44, () => gate.promise));
		const waiting = store.acquire(model(), primitive, layout, 44);
		const pending = waiting.next();
		expect(pending.value).toBeInstanceOf(Promise);
		gate.reject(new Error('Invalid upload'));
		await pending.value;
		const second = complete(waiting);
		expect(second).not.toBe(first);
		store.release(first);
		const third = complete(store.acquire(model(), primitive, layout, 44));
		expect(third).toBe(second);
		expect(bytes.write).toHaveBeenCalledTimes(4);
		store.release(second);
		store.release(third);
	});
});
