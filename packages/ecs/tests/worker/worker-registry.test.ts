import { describe, expect, it } from 'vitest';

import { f32 } from '@dark-star/schema';
import {
	ComponentRegistry,
	EntityIndexPage,
	TABLE_PAGE_ROW_BITS,
	Registry,
	component,
	createId,
	getGeneration,
	getIndex,
	pageNumberFromIndex,
	relationship,
	slotFromIndex,
	tag
} from '@dark-star/entities';

import { WorkerRegistry } from '../../src/worker/worker-registry';
import { WorkerTableRegistry } from '../../src/worker/worker-table-registry';

const buildEntityIndexPage = (entity: bigint, tableId: number, pageId: number, row: number) => {
	const index = getIndex(entity);
	const pageNumber = pageNumberFromIndex(index);
	const slot = slotFromIndex(index);
	const page = EntityIndexPage.allocate(pageNumber, true);
	page.tableIdsBySlot[slot] = tableId >>> 0;
	page.packedLocationBySlot[slot] = (pageId << TABLE_PAGE_ROW_BITS) | row;
	page.generationBySlot[slot] = getGeneration(entity);
	return page.buffer;
};

const buildWorkerRegistryWithTable = () => {
	const Position = component({ x: f32 });
	const registry = new Registry({ useSharedBuffer: true });
	const positionId = registry.registerComponent(Position);
	const entity = registry.createEntity([Position]);
	registry.setComponent(entity, Position, { x: 1 });
	const table = registry.getEntityTable(entity)!;

	const components = new ComponentRegistry();
	components.register(Position, positionId);
	const tables = new WorkerTableRegistry(components);
	const columnLayout = table.columnLayout.map((entry) => ({
		componentId: entry.componentId,
		byteOffset: entry.byteOffset
	}));

	tables.createTable({
		id: table.id,
		type: table.type,
		columnLayout,
		pageCapacity: table.pageCapacity,
		pageBufferSize: table.pageBufferSize
	});

	for (const page of table.pages) {
		tables.createPage({
			tableId: table.id,
			pageId: page.id,
			buffer: page.buffer
		});
	}

	const workerRegistry = new WorkerRegistry(components, tables);
	const indexBuffer = registry.entityIndex.getPage(pageNumberFromIndex(getIndex(entity)))!.buffer;
	workerRegistry.createEntityIndexPage(indexBuffer);

	return { registry, workerRegistry, tables, components, Position, entity, table };
};

describe('WorkerRegistry', () => {
	it('returns false for hasComponent on missing entities', () => {
		const Position = component({ x: f32 });
		const components = new ComponentRegistry();
		components.register(Position, 1n);
		const tables = new WorkerTableRegistry(components);
		const registry = new WorkerRegistry(components, tables);

		const missingEntity = createId(1, 1);
		expect(registry.hasComponent(missingEntity, Position)).toBe(false);
	});

	it('returns null when entity points to a missing table', () => {
		const Position = component({ x: f32 });
		const components = new ComponentRegistry();
		components.register(Position, 1n);
		const tables = new WorkerTableRegistry(components);
		const registry = new WorkerRegistry(components, tables);

		const entity = createId(5, 1);
		const indexBuffer = buildEntityIndexPage(entity, 99, 0, 0);
		registry.createEntityIndexPage(indexBuffer);

		expect(registry.getComponent(entity, Position)).toBeNull();
	});

	it('returns null when entity points to a missing page', () => {
		const Position = component({ x: f32 });
		const registry = new Registry({ useSharedBuffer: true });
		const positionId = registry.registerComponent(Position);
		const entity = registry.createEntity([Position]);
		registry.setComponent(entity, Position, { x: 1 });
		const table = registry.getEntityTable(entity)!;

		const components = new ComponentRegistry();
		components.register(Position, positionId);
		const tables = new WorkerTableRegistry(components);
		const columnLayout = table.columnLayout.map((entry) => ({
			componentId: entry.componentId,
			byteOffset: entry.byteOffset
		}));

		tables.createTable({
			id: table.id,
			type: table.type,
			columnLayout,
			pageCapacity: table.pageCapacity,
			pageBufferSize: table.pageBufferSize
		});

		const workerRegistry = new WorkerRegistry(components, tables);
		const indexBuffer = buildEntityIndexPage(entity, table.id, 99, 0);
		workerRegistry.createEntityIndexPage(indexBuffer);

		expect(workerRegistry.getComponent(entity, Position)).toBeNull();
	});

	it('returns null for tag columns while hasComponent stays true', () => {
		const Tag = tag();
		const registry = new Registry({ useSharedBuffer: true });
		const tagId = registry.registerComponent(Tag);
		const entity = registry.createEntity([Tag]);
		const table = registry.getEntityTable(entity)!;

		const components = new ComponentRegistry();
		components.register(Tag, tagId);
		const tables = new WorkerTableRegistry(components);
		tables.createTable({
			id: table.id,
			type: table.type,
			columnLayout: [],
			pageCapacity: table.pageCapacity,
			pageBufferSize: table.pageBufferSize
		});
		for (const page of table.pages) {
			tables.createPage({
				tableId: table.id,
				pageId: page.id,
				buffer: page.buffer
			});
		}

		const workerRegistry = new WorkerRegistry(components, tables);
		const indexBuffer = buildEntityIndexPage(entity, table.id, table.pages[0].id, 0);
		workerRegistry.createEntityIndexPage(indexBuffer);

		expect(workerRegistry.hasComponent(entity, Tag)).toBe(true);
		expect(workerRegistry.getComponent(entity, Tag as any)).toBeNull();
	});

	it('returns null when component has no table map', () => {
		const Position = component({ x: f32 });
		const Health = component({ x: f32 });
		const registry = new Registry({ useSharedBuffer: true });
		const positionId = registry.registerComponent(Position);
		registry.registerComponent(Health);
		const entity = registry.createEntity([Position]);
		registry.setComponent(entity, Position, { x: 9 });
		const table = registry.getEntityTable(entity)!;

		const components = new ComponentRegistry();
		components.register(Position, positionId);
		components.register(Health, 999n);
		const tables = new WorkerTableRegistry(components);
		const columnLayout = table.columnLayout.map((entry) => ({
			componentId: entry.componentId,
			byteOffset: entry.byteOffset
		}));

		tables.createTable({
			id: table.id,
			type: table.type,
			columnLayout,
			pageCapacity: table.pageCapacity,
			pageBufferSize: table.pageBufferSize
		});
		for (const page of table.pages) {
			tables.createPage({ tableId: table.id, pageId: page.id, buffer: page.buffer });
		}

		const workerRegistry = new WorkerRegistry(components, tables);
		const indexBuffer = buildEntityIndexPage(entity, table.id, table.pages[0].id, 0);
		workerRegistry.createEntityIndexPage(indexBuffer);

		expect(workerRegistry.getComponent(entity, Health)).toBeNull();
	});

	it('rejects invalid pair targets and relations', () => {
		const components = new ComponentRegistry();
		const tables = new WorkerTableRegistry(components);
		const registry = new WorkerRegistry(components, tables);

		const Relation = relationship();
		const Target = component({ x: f32 });
		components.register(Relation, 10n);
		components.register(Target, 11n);

		const missingEntity = createId(10, 1);
		expect(() => registry.resolveComponentId(Relation(missingEntity))).toThrowError();

		const MissingRelation = relationship();
		expect(() => registry.resolveComponentId(MissingRelation(Target))).toThrowError();

		expect(() => registry.resolveComponentId(Relation(Relation(Target)))).toThrowError();
	});

	it('resolves components in registered tables', () => {
		const { workerRegistry, Position, entity } = buildWorkerRegistryWithTable();
		const data = workerRegistry.getComponent(entity, Position);
		expect(data?.x).toBe(1);
	});

	it('reads a reused shared row by its new ID and rejects the previous generation', () => {
		const setup = buildWorkerRegistryWithTable();
		using registry = setup.registry;
		using tables = setup.tables;
		using mirror = setup.workerRegistry;
		const { Position, entity, table } = setup;

		expect(mirror.exists(entity)).toBe(true);
		expect(mirror.hasComponentInTable(registry.getComponentId(Position), table.id)).toBe(true);
		expect(mirror.hasComponent(entity, Position)).toBe(true);
		registry.destroyEntity(entity);
		expect(mirror.exists(entity)).toBe(false);
		expect(mirror.getComponent(entity, Position)).toBeNull();

		const replacement = registry.createEntity([Position], (position) => {
			position.x = 8;
		});
		expect(getIndex(replacement)).toBe(getIndex(entity));
		expect(mirror.entityIndex.getTableId(replacement)).toBe(table.id);
		expect(mirror.exists(replacement)).toBe(true);
		expect(mirror.hasComponent(replacement, Position)).toBe(true);
		expect(mirror.getComponent(replacement, Position)?.x).toBe(8);
		expect(mirror.hasComponent(entity, Position)).toBe(false);
		expect(mirror.getComponent(entity, Position)).toBeNull();
	});
});
