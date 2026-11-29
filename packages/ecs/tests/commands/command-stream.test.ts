import { describe, expect, it } from 'vitest';

import { f32, string8 } from '@dark-star/schema';
import { Registry, component } from '@dark-star/entities';

import { CommandStream } from '../../src/commands/command-stream';

describe('CommandStream', () => {
	it('returns a header-only payload when empty', () => {
		const stream = new CommandStream();
		const buffers = stream.encode({
			resolveComponentId: () => 0n,
			getComponentById: () => null
		});

		expect(buffers.length).toBe(1);

		const view = new DataView(buffers[0]);
		expect(view.getInt32(0, true)).toBe(0);
		expect(view.getInt32(4, true)).toBe(24);
	});

	it('keeps the final edit and its insertion order when worker commands are interleaved', () => {
		const registry = new Registry();
		const First = component({ x: f32 });
		const Second = component({ x: f32 });
		const firstId = registry.registerComponent(First);
		const secondId = registry.registerComponent(Second);
		const entity = registry.createEntity();
		const other = registry.createEntity();
		const source = new CommandStream();

		source.attach(entity, First, { x: 1 });
		source.attach(other, Second, { x: 8 });
		source.attach(entity, Second, { x: 2 });
		source.attach(entity, First, { x: 3 });
		source.detach(entity, First);
		source.attach(entity, First, { x: 4 });
		source.destroy(other);
		source.attach(other, First, { x: 9 });

		const target = new CommandStream();
		target.ingest(source.encode(registry), registry);
		expect(target.entities).toEqual([entity, entity, other]);
		expect(target.components).toEqual([secondId, firstId, undefined]);
		expect(target.data[0]).toMatchObject({ x: 2 });
		expect(target.data[1]).toMatchObject({ x: 4 });

		target.flush(registry);
		expect(registry.getComponent(entity, First)?.x).toBe(4);
		expect(registry.getComponent(entity, Second)?.x).toBe(2);
		expect(registry.exists(other)).toBe(false);
	});

	it('coalesces wide component sets and clears pooled payloads before reuse', () => {
		const registry = new Registry();
		const components = Array.from({ length: 16 }, () => component({ x: f32 }));
		for (const type of components) {
			registry.registerComponent(type);
		}

		const source = new CommandStream();
		const spawn = source.spawn();
		for (let i = 0; i < components.length; i++) {
			source.attach(spawn, components[i], { x: i + 1 });
		}
		source.detach(spawn, components[0]);
		source.attach(spawn, components[0]);
		source.detach(spawn, components[15]);

		const target = new CommandStream();
		target.ingest(source.encode(registry), registry);
		target.flush(registry);
		const tables = registry.getTablesForComponent(registry.getComponentId(components[0]))!;
		const table = registry.getTable(tables.keys().next().value!)!;
		const entity = table.pages[0].entities[0];
		expect(registry.getComponent(entity, components[0])?.x).toBe(0);
		expect(registry.getComponent(entity, components[14])?.x).toBe(15);
		expect(registry.hasComponent(entity, components[15])).toBe(false);

		source.clear();
		source.attach(entity, components[0]);
		target.ingest(source.encode(registry), registry);
		target.flush(registry);
		expect(registry.getComponent(entity, components[0])?.x).toBe(0);
		expect(registry.getComponent(entity, components[14])?.x).toBe(15);
	});

	it('ingest throws on truncated command buffers', () => {
		const stream = new CommandStream();
		const header = new SharedArrayBuffer(8);
		const view = new DataView(header);
		view.setInt32(0, 1, true);
		view.setInt32(4, 24, true);

		expect(() =>
			stream.ingest([header], {
				resolveComponentId: () => 0n,
				getComponentById: () => null
			})
		).toThrow();
	});

	it('ingest throws on stride mismatch', () => {
		const stream = new CommandStream();
		const header = new SharedArrayBuffer(32);
		const view = new DataView(header);
		view.setInt32(0, 1, true);
		view.setInt32(4, 12, true);

		expect(() =>
			stream.ingest([header], {
				resolveComponentId: () => 0n,
				getComponentById: () => null
			})
		).toThrow();
	});

	it('ingest throws on unknown component ids', () => {
		const stream = new CommandStream();
		const header = new SharedArrayBuffer(32);
		const view = new DataView(header);
		view.setInt32(0, 1, true);
		view.setInt32(4, 24, true);
		view.setInt32(8, 2, true);
		view.setInt32(12, -1, true);
		view.setBigInt64(16, 1n, true);
		view.setBigInt64(24, 999n, true);

		expect(() =>
			stream.ingest([header], {
				resolveComponentId: () => 0n,
				getComponentById: () => null
			})
		).toThrow();
	});

	it('remaps temp ids consistently when ingesting', () => {
		const registry = new Registry();
		const Position = component({ x: f32 });
		registry.registerComponent(Position);

		const resolver = {
			resolveComponentId: (componentType: any) => registry.getComponentId(componentType),
			getComponentById: (componentId: bigint) => registry.getComponentById(componentId)
		};

		const source = new CommandStream();
		const a = source.spawn();
		const b = source.spawn();
		source.attach(a, Position, { x: 1 });
		source.attach(b, Position, { x: 2 });
		const buffers = source.encode(resolver);

		const target = new CommandStream();
		target.ingest(buffers, resolver);
		target.flush(registry as any);

		const tables = registry.getTablesForComponent(registry.getComponentId(Position));
		let count = 0;
		tables?.forEach((_, tableId) => {
			const table = registry.getTable(tableId);
			if (!table) {
				return;
			}
			for (const page of table.pages) {
				count += page.count;
			}
		});

		expect(count).toBe(2);
	});

	it('encodes and decodes string payloads with partial fields', () => {
		const registry = new Registry();
		const Named = component({ name: string8(4), value: f32 });
		registry.registerComponent(Named);

		const resolver = {
			resolveComponentId: (componentType: any) => registry.getComponentId(componentType),
			getComponentById: (componentId: bigint) => registry.getComponentById(componentId)
		};

		const source = new CommandStream();
		const entity = source.spawn();
		source.attach(entity, Named, { name: 'ABCDE' });
		const buffers = source.encode(resolver);

		const target = new CommandStream();
		target.ingest(buffers, resolver);
		target.flush(registry as any);

		const table = registry.getTablesForComponent(registry.getComponentId(Named));
		let resolved: any = null;
		table?.forEach((column, tableId) => {
			const tableRef = registry.getTable(tableId);
			if (!tableRef || column < 0) {
				return;
			}
			const page = tableRef.pages[0];
			resolved = page.columns[column].get(0, true);
		});

		expect(resolved.name).toBe('ABCD');
		expect(resolved.value).toBe(0);
	});
});
