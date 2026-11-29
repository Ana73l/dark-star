import { describe, expect, it } from 'vitest';

import {
	ANY_ID,
	ENTITY_GENERATION_MAX,
	ENTITY_GENERATION_START,
	ENTITY_INDEX_HEADER_OFFSET_CAPACITY,
	ENTITY_INDEX_HEADER_OFFSET_PAGE_NUMBER,
	ENTITY_INDEX_PAGE_BYTE_LENGTH,
	ENTITY_INDEX_SLOTS_PER_PAGE,
	EntityIndexPage,
	EntityRegistry,
	ReadonlyEntityIndex,
	WILDCARD_ID,
	createId,
	pageOf,
	rowOf
} from '@dark-star/entities';

describe('entity index', () => {
	it('allocates and parses EntityIndexPage headers', () => {
		const page = EntityIndexPage.allocate(5, false);
		expect(page.pageNumber).toBe(5);
		expect(page.dataView.getUint16(ENTITY_INDEX_HEADER_OFFSET_PAGE_NUMBER, true)).toBe(5);
		expect(page.dataView.getUint16(ENTITY_INDEX_HEADER_OFFSET_CAPACITY, true)).toBe(0);

		const parsed = EntityIndexPage.fromBuffer(page.buffer);
		expect(parsed.pageNumber).toBe(5);
	});

	it('allocates SharedArrayBuffer pages when requested', () => {
		if (typeof SharedArrayBuffer === 'undefined') {
			return;
		}

		const page = EntityIndexPage.allocate(0, true);
		expect(page.buffer instanceof SharedArrayBuffer).toBe(true);
	});

	it('throws for invalid EntityIndexPage buffer size or capacity', () => {
		expect(() => {
			EntityIndexPage.fromBuffer(new ArrayBuffer(4));
		}).toThrowError(/EntityIndexPage buffer too small/);

		const buffer = new ArrayBuffer(ENTITY_INDEX_PAGE_BYTE_LENGTH);
		const dataView = new DataView(buffer);
		dataView.setUint16(ENTITY_INDEX_HEADER_OFFSET_PAGE_NUMBER, 0, true);
		dataView.setUint16(ENTITY_INDEX_HEADER_OFFSET_CAPACITY, 1, true);
		expect(() => {
			EntityIndexPage.fromBuffer(buffer);
		}).toThrowError(/EntityIndexPage capacity mismatch/);
	});

	it('ReadonlyEntityIndex respects generation and wildcard ids', () => {
		const index = new ReadonlyEntityIndex();
		const page = EntityIndexPage.allocate(0, false);
		index.createPage(page.buffer);

		expect(index.getTableId(WILDCARD_ID)).toBe(0);
		expect(index.getTableId(ANY_ID)).toBe(0);
		expect(index.getPackedLocation(WILDCARD_ID)).toBe(0);
		expect(index.getPackedLocation(ANY_ID)).toBe(0);

		const entity = createId(1, 0);
		page.tableIdsBySlot[1] = 42;
		page.packedLocationBySlot[1] = 0x00ff_00aa;
		page.generationBySlot[1] = 0;

		expect(index.getTableId(entity)).toBe(42);
		expect(index.getPackedLocation(entity)).toBe(0x00ff_00aa);
		expect(index.has(entity)).toBe(true);

		const mismatched = createId(1, 1);
		expect(index.getTableId(mismatched)).toBe(0);
		expect(index.getPackedLocation(mismatched)).toBe(0);
		expect(index.has(mismatched)).toBe(false);

		const unallocated = createId(ENTITY_INDEX_SLOTS_PER_PAGE + 1, 0);
		expect(index.getTableId(unallocated)).toBe(0);
	});

	it('ReadonlyEntityIndex returns 0 packed location for missing pages', () => {
		const index = new ReadonlyEntityIndex();
		const entity = createId(1, 0);
		expect(index.getPackedLocation(entity)).toBe(0);
	});

	it('EntityRegistry reuses ids and updates locations', () => {
		const createdPages: EntityIndexPage[] = [];
		const registry = new EntityRegistry({
			useSharedBuffer: false,
			onPageCreated: (page) => {
				createdPages.push(page);
			}
		});

		const first = registry.acquireId();
		expect(createdPages.length).toBe(0);
		expect(registry.getTableId(first)).toBe(0);

		const second = registry.acquireId();
		expect(second).toBe(createId(2, ENTITY_GENERATION_START));

		registry.setLocation(first, 12, 0, 7);
		expect(createdPages.length).toBe(1);
		expect(registry.getTableId(first)).toBe(12);
		const packed = registry.getPackedLocation(first);
		expect(packed).not.toBe(0);
		expect(pageOf(packed)).toBe(0);
		expect(rowOf(packed)).toBe(7);

		registry.clearLocation(first);
		expect(registry.getTableId(first)).toBe(0);
		expect(registry.getPackedLocation(first)).toBe(0);

		registry.releaseId(first);
		const recycled = registry.acquireId();
		expect(recycled).toBe(createId(1, ENTITY_GENERATION_START + 1));
		expect(registry.getTableId(recycled)).toBe(0);
	});

	it('wraps generation when reusing ids at max generation', () => {
		const registry = new EntityRegistry({
			useSharedBuffer: false,
			onPageCreated: () => {}
		});

		const maxGenId = createId(1, ENTITY_GENERATION_MAX);
		registry.releaseId(maxGenId);
		const recycled = registry.acquireId();
		expect(recycled).toBe(createId(1, ENTITY_GENERATION_START));
	});

	it('reads both location fields for the live generation after a move', () => {
		const registry = new EntityRegistry({ onPageCreated: () => {} });
		const location = { tableId: 0, packed: 0 };
		const original = registry.acquireId();
		registry.setLocation(original, 1, 0, 3);
		registry.clearLocation(original);
		registry.releaseId(original);
		const live = registry.acquireId();
		registry.setLocation(live, 2, 3, 4);

		expect(registry.readLocation(original, location)).toBe(false);
		expect(registry.readLocation(live, location)).toBe(true);
		expect(location.tableId).toBe(2);
		expect(pageOf(location.packed)).toBe(3);
		expect(rowOf(location.packed)).toBe(4);

		registry.moveLocation(live, 3, 0, 0);
		expect(registry.readLocation(original, location)).toBe(false);
		expect(registry.readLocation(live, location)).toBe(true);
		expect(location).toEqual({ tableId: 3, packed: 0 });
	});

	it('EntityRegistry set delegates to setLocation', () => {
		const registry = new EntityRegistry({
			useSharedBuffer: false,
			onPageCreated: () => {}
		});

		const entity = registry.acquireId();
		registry.set(entity, { tableId: 7, page: 2, row: 9 });
		expect(registry.getTableId(entity)).toBe(7);
		const packed = registry.getPackedLocation(entity);
		expect(pageOf(packed)).toBe(2);
		expect(rowOf(packed)).toBe(9);
	});

	it('disposes EntityRegistry state', () => {
		const registry = new EntityRegistry({
			useSharedBuffer: false,
			onPageCreated: () => {}
		});

		const entity = registry.acquireId();
		registry.setLocation(entity, 1, 0, 1);
		registry.dispose();
		expect(registry.getTableId(entity)).toBe(0);
	});

	it('throws when entity index space is exhausted', () => {
		const registry = new EntityRegistry({
			useSharedBuffer: false,
			onPageCreated: () => {},
			maxIndex: 1
		});

		registry.acquireId();
		expect(() => {
			registry.acquireId();
		}).toThrowError('Entity index space exhausted');
	});
});
