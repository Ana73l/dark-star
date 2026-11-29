import { describe, expect, it } from 'vitest';

import { alignToCacheLine, isCacheLineAligned } from '@dark-star/misc';
import { int16, string8, uint32, uint64 } from '@dark-star/schema';

import {
	AoSColumn,
	ComponentRegistry,
	Entity,
	EntitiesColumn,
	SoAColumn,
	Table,
	TablePage,
	TABLE_PAGE_BUFFER_SIZE,
	TABLE_PAGE_HEADER_SIZE,
	calculateMaxPageCapacity,
	calculatePageBufferSize,
	buildColumnLayout,
	component,
	createColumn,
	createId,
	singleton
} from '@dark-star/entities';

describe('layout and columns', () => {
	it('calculates page capacities and buffer sizes', () => {
		const emptyCapacity = calculateMaxPageCapacity([]);
		const expectedEmpty = Math.max(1, Math.floor((TABLE_PAGE_BUFFER_SIZE - TABLE_PAGE_HEADER_SIZE) / 8));
		expect(emptyCapacity).toBe(expectedEmpty);

		const schema = component({ x: uint32 });
		const capacity = calculateMaxPageCapacity([schema]);
		expect(capacity).toBeGreaterThan(0);

		const bufferSize = calculatePageBufferSize([schema], 1);
		expect(bufferSize).toBeGreaterThan(0);

		const aosSchema = component({ x: uint64 }).asAoS();
		const aosCapacity = calculateMaxPageCapacity([aosSchema]);
		const fits = calculatePageBufferSize([aosSchema], aosCapacity);
		const overflow = calculatePageBufferSize([aosSchema], aosCapacity + 1);
		expect(fits).toBeLessThanOrEqual(TABLE_PAGE_BUFFER_SIZE);
		expect(overflow).toBeGreaterThan(TABLE_PAGE_BUFFER_SIZE);
	});

	it('builds column layout with aligned offsets', () => {
		const comp = component({ x: uint32, y: int16 });
		const layout = buildColumnLayout([{ componentId: createId(1, 0), component: comp }], 4);
		expect(layout.length).toBe(1);
		expect(layout[0].byteOffset).toBeGreaterThan(0);
		expect(layout[0].component).toBe(comp);
		expect(isCacheLineAligned(layout[0].byteOffset)).toBe(true);
	});

	it('AoS and SoA layouts use different byte sizing rules', () => {
		const schema = { x: uint32, y: uint32 };
		const aos = component(schema).asAoS();
		const soa = component(schema);
		const capacity = 1;

		let offset = TABLE_PAGE_HEADER_SIZE;
		offset = alignToCacheLine(offset);
		offset += 8 * capacity;
		offset = alignToCacheLine(offset);
		offset += aos.bytes * capacity;
		const expectedAos = alignToCacheLine(offset);

		let soaOffset = TABLE_PAGE_HEADER_SIZE;
		soaOffset = alignToCacheLine(soaOffset);
		soaOffset += 8 * capacity;
		for (const fieldName in soa.schema) {
			const field = soa.schema[fieldName];
			soaOffset = alignToCacheLine(soaOffset);
			soaOffset += field.bytes * capacity;
		}
		const expectedSoa = alignToCacheLine(soaOffset);

		expect(calculatePageBufferSize([aos], capacity)).toBe(expectedAos);
		expect(calculatePageBufferSize([soa], capacity)).toBe(expectedSoa);
	});

	it('EntitiesColumn provides entity views and copy/zero', () => {
		const buffer = new ArrayBuffer(64);
		const column = new EntitiesColumn(Entity, buffer, 0, 4);
		const entityId = createId(12, 3);
		column.entities[0] = entityId;
		const view = column.get(0);
		expect(view.id).toBe(entityId);
		expect(view.index).toBe(12);
		expect(view.generation).toBe(3);

		const batch = column.getBatch();
		expect(batch).toBe(column.entities);

		// @ts-expect-error Entity IDs can only be written by storage operations.
		expect(() => column.set(0, view)).toThrow('Entity IDs are read-only');
		expect(column.entities[0]).toBe(createId(12, 3));

		column.copyWithin(0, 1);
		expect(column.entities[1]).toBe(column.entities[0]);

		column.zero(1);
		expect(column.entities[1]).toBe(0n);
	});

	it('AoSColumn reads/writes and copies', () => {
		const comp = component({ x: uint32, y: int16 }).asAoS();
		const buffer = new ArrayBuffer(comp.bytes * 4);
		const column = new AoSColumn(comp, buffer, 0, 4);

		column.set(0, { x: 10, y: -4 });
		const view = column.get(0);
		expect(view.x).toBe(10);
		expect(view.y).toBe(-4);

		const target = column.get(1);
		column.getInto(0, target);
		expect(target.x).toBe(10);

		const batch = column.getBatch();
		expect(batch.x).toBe(column.get(0).x);

		column.copyWithin(0, 1);
		expect(column.get(1).x).toBe(10);

		const otherBuffer = new ArrayBuffer(comp.bytes * 4);
		const other = new AoSColumn(comp, otherBuffer, 0, 4);
		other.set(0, { x: 22, y: 5 });
		column.copyFrom(2, other, 0);
		expect(column.get(2).x).toBe(22);
		expect(column.get(2).y).toBe(5);

		column.set(2, { x: 7 });
		expect(column.get(2).x).toBe(7);
		expect(column.get(2).y).toBe(5);

		column.zero(2);
		expect(column.get(2).x).toBe(0);

		column.clear(0, 4);
		expect(column.get(0).x).toBe(0);
	});

	it('SoAColumn handles scalar and string fields', () => {
		const schema = component({ x: uint32, name: string8(4), big: uint64 });
		const buffer = new ArrayBuffer(256);
		const column = new SoAColumn(schema, buffer, 0, 4);

		column.set(0, { x: 5, name: 'AB', big: 12n });
		expect(column.get(0).x).toBe(5);
		expect(column.get(0).name).toBe('AB');
		expect(column.get(0).big).toBe(12n);

		const view = column.get(0);
		column.getInto(0, view);
		expect(view.name).toBe('AB');

		const batch = column.getBatch();
		expect(batch).toBe(column.arrays);

		column.copyWithin(0, 1);
		expect(column.get(1).x).toBe(5);
		expect(column.get(1).name).toBe('AB');
		expect(column.get(1).big).toBe(12n);

		const otherBuffer = new ArrayBuffer(256);
		const other = new SoAColumn(schema, otherBuffer, 0, 4);
		other.set(0, { x: 9, name: 'CD', big: 44n });
		column.copyFrom(2, other, 0);
		expect(column.get(2).x).toBe(9);
		expect(column.get(2).name).toBe('CD');
		expect(column.get(2).big).toBe(44n);

		column.zero(1);
		expect(column.get(1).x).toBe(0);
		expect(column.get(1).name).toBe('');
		expect(column.get(1).big).toBe(0n);

		column.clear(0, 4);
		expect(column.get(0).x).toBe(0);
	});

	it('TablePage initializes and tracks state', () => {
		const dataComponent = component({ x: uint32 });
		const layout = buildColumnLayout([{ componentId: createId(1, 0), component: dataComponent }], 4);
		const buffer = new ArrayBuffer(256);
		const page = TablePage.create(buffer);
		page.initialize(2, 4, layout);

		expect(page.id).toBe(2);
		expect(page.capacity).toBe(4);
		expect(page.empty).toBe(true);
		page.count = 4;
		expect(page.full).toBe(true);
		expect(page.columns.length).toBe(2);
		expect(page.entities.length).toBe(4);
		expect(page.columns[0]).toBeInstanceOf(EntitiesColumn);

		page.clear();
		expect(page.entities[0]).toBe(0n);
	});

	it('Table creates layout and handles singleton capacity', () => {
		const registry = new ComponentRegistry();
		const position = component({ x: uint32 });
		const singletonComponent = singleton({ x: uint32 });
		const positionId = createId(1, 0);
		const singletonId = createId(2, 0);
		registry.register(position, positionId);
		registry.register(singletonComponent, singletonId);
		registry.registerSingleton(singletonId);

		const normalTable = Table.create(1, new BigUint64Array([positionId]), registry);
		expect(normalTable.pageCapacity).toBeGreaterThan(1);
		expect(normalTable.bloom.mayHave(positionId)).toBe(true);

		const singletonTable = Table.create(2, new BigUint64Array([singletonId]), registry);
		expect(singletonTable.pageCapacity).toBe(1);

		const readonlyTable = normalTable as Table;
		const page = readonlyTable.attachPage(0, new ArrayBuffer(normalTable.pageBufferSize));
		expect(page.capacity).toBe(normalTable.pageCapacity);
	});

	it('Table.addEdge does not overwrite existing edges', () => {
		const registry = new ComponentRegistry();
		const position = component({ x: uint32 });
		const positionId = createId(1, 0);
		registry.register(position, positionId);

		const table = Table.create(1, new BigUint64Array([positionId]), registry);
		const edgeA = { add: table, remove: undefined };
		const edgeB = { add: undefined, remove: table };

		table.addEdge(positionId, edgeA);
		table.addEdge(positionId, edgeB);

		expect(table.edges.get(positionId)).toBe(edgeA);
	});

	it('createColumn dispatches to correct column type', () => {
		const entityColumn = createColumn(Entity, new ArrayBuffer(64), 0, 4);
		expect(entityColumn).toBeInstanceOf(EntitiesColumn);

		const aos = component({ x: uint32 }).asAoS();
		const aosColumn = createColumn(aos, new ArrayBuffer(64), 0, 4);
		expect(aosColumn).toBeInstanceOf(AoSColumn);

		const soa = component({ x: uint32 });
		const soaColumn = createColumn(soa, new ArrayBuffer(64), 0, 4);
		expect(soaColumn).toBeInstanceOf(SoAColumn);
	});
});
