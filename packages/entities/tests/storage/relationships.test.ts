import { describe, expect, it } from 'vitest';

import { uint32 } from '@dark-star/schema';
import {
	Registry,
	TABLE_PAGE_BUFFER_SIZE,
	WILDCARD_ID,
	archetype,
	component,
	createPair,
	getIndex,
	relationship,
	tag
} from '@dark-star/entities';

describe('Relationship settings', () => {
	it('keeps the descriptor callable and preserves settings across storage and schema changes', () => {
		const Link = relationship({ cost: uint32 });
		expect(Link.isExclusive).toBe(false);
		expect(Link.isAcyclic).toBe(false);
		expect(Link.maxPageCapacity).toBeUndefined();

		const configured = Link
			.exclusive()
			.acyclic()
			.pageCapacity(3)
			.meta({ name: 'Link' });

		expect(configured).toBe(Link);
		expect(configured.asAoS().asSoA().name).toBe('Link');
		const clone = Link.clone();
		expect(clone(2n).relation).toBe(clone);
		for (const copy of [
			Link.asAoS().asSoA(), clone, Link.define('rank', uint32), Link.extend({ rank: uint32 })
		]) {
			expect(copy.isExclusive).toBe(true);
			expect(copy.isAcyclic).toBe(true);
			expect(copy.maxPageCapacity).toBe(3);
			copy.exclusive(false).acyclic(false).pageCapacity(1);
		}
		expect(Link.isExclusive).toBe(true);
		expect(Link.isAcyclic).toBe(true);
		expect(Link.maxPageCapacity).toBe(3);
	});

	it('rejects invalid limits before changing the descriptor', () => {
		const Link = relationship().pageCapacity(2);
		for (const capacity of [0, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
			expect(() => Link.pageCapacity(capacity)).toThrow('positive safe integer');
		}
		expect(Link.maxPageCapacity).toBe(2);
	});

	it('captures settings at first registration in each registry', () => {
		using first = new Registry();
		using second = new Registry();
		const Link = relationship().exclusive().acyclic().pageCapacity(2);
		const type = first.registerComponent(Link);
		Link.exclusive(false).acyclic(false).pageCapacity(5);
		expect(first.registerComponent(Link)).toBe(type);
		second.registerComponent(Link);

		for (const registry of [first, second]) {
			const a = registry.createEntity();
			const b = registry.createEntity();
			const source = registry.createEntity([Link(a), Link(b)]);
			expect(registry.hasComponent(source, Link(a))).toBe(registry === second);
			expect(registry.hasComponent(source, Link(b))).toBe(true);
			expect(registry.getEntityTable(source)?.pageCapacity).toBe(registry === first ? 2 : 5);
			if (registry === first) {
				expect(() => registry.attachComponent(source, Link(source))).toThrow('acyclic');
			} else {
				registry.attachComponent(source, Link(source));
				expect(registry.hasComponent(source, Link(source))).toBe(true);
			}
		}
	});
});

describe('Exclusive relationships', () => {
	it('replaces only the matching pair, resets its data and never restores it on detach', () => {
		using registry = new Registry();
		const DockedTo = relationship({ port: uint32 }).exclusive();
		const Visits = relationship();
		const Fuel = component({ level: uint32 });
		for (const descriptor of [DockedTo, Visits, Fuel]) {
			registry.registerComponent(descriptor);
		}

		const a = registry.createEntity();
		const b = registry.createEntity();
		const ship = registry.createEntity([DockedTo(a), Visits(a), Visits(b), Fuel], (dock, fuel) => {
			dock.port = 4;
			fuel.level = 75;
		});
		const original = registry.getEntityTable(ship);
		const pairId = registry.resolveComponentId(DockedTo(b));
		for (let i = 0; i < 2; i++) {
			registry.attachComponent(ship, pairId);
			expect(registry.hasComponent(ship, DockedTo(a))).toBe(false);
			expect(registry.getComponent(ship, DockedTo(b))?.port).toBe(0);
			const destination = registry.getEntityTable(ship);
			registry.attachComponent(ship, DockedTo(b), { port: 8 });
			expect(registry.getEntityTable(ship)).toBe(destination);
			expect(registry.getComponent(ship, DockedTo(b))?.port).toBe(8);
			registry.attachComponent(ship, DockedTo(a), { port: 9 });
			expect(registry.getEntityTable(ship)).toBe(original);
		}

		registry.detachComponent(ship, DockedTo(a));
		expect(registry.hasComponent(ship, DockedTo(WILDCARD_ID))).toBe(false);
		expect(registry.hasComponent(ship, Visits(a))).toBe(true);
		expect(registry.hasComponent(ship, Visits(b))).toBe(true);
		expect(registry.getComponent(ship, Fuel)?.level).toBe(75);
	});

	it('resolves repeated targets in declaration order and preserves initializer arguments', () => {
		using registry = new Registry();
		const Owner = relationship({ rank: uint32 }).exclusive().asAoS();
		const Item = component({ serial: uint32 });
		const Mark = tag();
		registry.registerComponent(Owner);
		registry.registerComponent(Mark);
		registry.registerComponent(Item);
		const a = registry.createEntity();
		const b = registry.createEntity();
		const shape = archetype(Owner(b), Mark, Item, Owner(a));
		registry.createEntity(3, shape, (discarded, item, owner, index) => {
			expect(discarded.rank).toBe(0);
			discarded.rank = 99;
			item.serial = index + 10;
			owner.rank = index + 1;
		});

		const id = registry.createEntity([Item, Mark, Owner(b), Owner(a)]);
		const table = registry.getEntityTable(id)!;
		expect(table.pages[0].count).toBe(4);
		for (let i = 0; i < 3; i++) {
			const child = table.pages[0].entities[i];
			expect(registry.hasComponent(child, Owner(b))).toBe(false);
			expect(registry.getComponent(child, Item)?.serial).toBe(i + 10);
			expect(registry.getComponent(child, Owner(a))?.rank).toBe(i + 1);
		}
	});

	it('honors the final target in a mixed edit even when the source already has that pair', () => {
		using registry = new Registry();
		const Link = relationship({ cost: uint32 }).exclusive();
		const Flag = tag();
		registry.registerComponent(Link);
		const flagId = registry.registerComponent(Flag);
		const a = registry.createEntity();
		const b = registry.createEntity();
		const id = registry.createEntity([Link(a)]);
		const first = registry.resolveComponentId(Link(a));
		const second = registry.resolveComponentId(Link(b));
		const attach = { ids: [second, flagId, first], size: 3, data: [{ cost: 1 }, undefined, { cost: 2 }] };
		registry.applyEdits([], new Map([[id, { destroy: false, attach }]]));
		expect(registry.getComponent(id, Link(a))?.cost).toBe(2);
		expect(registry.hasComponent(id, Link(b))).toBe(false);
		expect(registry.hasComponent(id, Flag)).toBe(true);

		registry.destroyEntity(b);
		expect(registry.hasComponent(id, Link(a))).toBe(true);
		registry.destroyEntity(a);
		expect(registry.hasComponent(id, Link(WILDCARD_ID))).toBe(false);
	});
});

describe('Acyclic relationships', () => {
	it('keeps the existing parent and payload when reparenting would close a cycle', () => {
		using registry = new Registry();
		const ChildOf = relationship({ depth: uint32 }).exclusive().acyclic();
		const relationId = registry.registerComponent(ChildOf);
		const root = registry.createEntity();
		const a = registry.createEntity([ChildOf(root)], link => {
			link.depth = 1;
		});
		const b = registry.createEntity([ChildOf(a)]);
		const c = registry.createEntity([ChildOf(b)]);
		const before = registry.getEntityTable(a);
		expect(() => registry.attachComponent(a, ChildOf(a))).toThrow('acyclic');
		expect(() => registry.attachComponent(a, ChildOf(b))).toThrow('cycle');
		expect(() => registry.attachComponent(a, createPair(relationId, c))).toThrow('cycle');
		expect(registry.getEntityTable(a)).toBe(before);
		expect(registry.getComponent(a, ChildOf(root))?.depth).toBe(1);

		registry.detachComponent(b, ChildOf(a));
		registry.attachComponent(a, ChildOf(c));
		expect(registry.hasComponent(a, ChildOf(c))).toBe(true);
	});

	it('follows branches of the same relationship and ignores other paths', () => {
		using registry = new Registry();
		const Needs = relationship().acyclic();
		const RefersTo = relationship().acyclic();
		registry.registerComponent(Needs);
		registry.registerComponent(RefersTo);
		const a = registry.createEntity();
		const b = registry.createEntity();
		const c = registry.createEntity([Needs(a)]);
		const d = registry.createEntity([Needs(b), Needs(c)]);
		registry.attachComponent(a, RefersTo(d));
		expect(() => registry.attachComponent(a, Needs(d))).toThrow('cycle');
		registry.attachComponent(b, Needs(c));
		expect(registry.hasComponent(b, Needs(c))).toBe(true);
	});

	it('checks cached moves and preflights a whole table before moving any rows', () => {
		using registry = new Registry();
		const Parent = relationship().acyclic();
		registry.registerComponent(Parent);
		const Mark = tag();
		registry.registerComponent(Mark);
		const a = registry.createEntity([Mark]);
		const b = registry.createEntity([Mark]);
		const source = registry.getEntityTable(a)!;
		const target = registry.tableWith(source, registry.resolveComponentId(Parent(b)));
		expect(() => registry.moveTable(source, target)).toThrow('acyclic');
		expect(() => registry.moveEntity(b, target)).toThrow('acyclic');
		expect(registry.getEntityTable(a)).toBe(source);
		expect(registry.getEntityTable(b)).toBe(source);
		registry.moveEntity(a, target);
		expect(() => registry.attachComponent(b, Parent(a))).toThrow('cycle');
	});

	it('resolves the live generation after target deletion and index reuse', () => {
		using registry = new Registry();
		const Parent = relationship().acyclic();
		registry.registerComponent(Parent);
		const a = registry.createEntity();
		const b = registry.createEntity([Parent(a)]);
		registry.destroyEntity(a);
		const replacement = registry.createEntity([Parent(b)]);
		expect(getIndex(replacement)).toBe(getIndex(a));
		expect(() => registry.attachComponent(b, Parent(replacement))).toThrow('cycle');
	});
});

describe('Relationship page capacity', () => {
	it('uses the smallest pair limit, allocates compact pages and reuses freed rows', () => {
		using registry = new Registry({ trackChanges: true, useSharedBuffer: true });
		const Parent = relationship().pageCapacity(2);
		const Owner = relationship({ rank: uint32 }).pageCapacity(5);
		const Value = component({ x: uint32 });
		registry.registerComponent(Parent);
		registry.registerComponent(Owner);
		registry.registerComponent(Value);
		const parent = registry.createEntity();
		const shape = archetype(Owner(parent), Parent(parent), Value);
		const first = registry.createEntity(shape);
		registry.createEntity(4, shape, (owner, value, index) => {
			owner.rank = index;
			value.x = index + 10;
		});
		const table = registry.getEntityTable(first)!;
		expect(table.pageCapacity).toBe(2);
		expect(table.pageBufferSize).toBeLessThan(TABLE_PAGE_BUFFER_SIZE);
		expect(table.pages.map(page => page.count)).toEqual([2, 2, 1]);
		for (const page of table.pages) {
			expect(page.buffer).toBeInstanceOf(SharedArrayBuffer);
			expect(page.buffer.byteLength).toBe(table.pageBufferSize);
		}
		const last = table.pages[2].entities[0];
		expect(registry.getComponent(last, Owner(parent))?.rank).toBe(3);
		expect(registry.getComponent(last, Value)?.x).toBe(13);

		registry.detachComponent(first, Parent(parent));
		expect(registry.getEntityTable(first)?.pageCapacity).toBe(5);
		registry.attachComponent(first, Parent(parent));
		expect(table.pages).toHaveLength(3);
		registry.destroyEntity(parent);
		expect(registry.getEntityTable(last)?.pageBufferSize).toBe(TABLE_PAGE_BUFFER_SIZE);
		expect(registry.getComponent(last, Value)?.x).toBe(13);
	});

	it('never exceeds the normal page budget and leaves unrelated tables unchanged', () => {
		using registry = new Registry();
		const Link = relationship().pageCapacity(Number.MAX_SAFE_INTEGER);
		const Small = relationship().pageCapacity(1);
		registry.registerComponent(Link);
		registry.registerComponent(Small);
		const other = registry.createEntity();
		const normal = registry.getEntityTable(other)!;
		const large = registry.getEntityTable(registry.createEntity([Link(other)]))!;
		expect(large.pageCapacity).toBe(normal.pageCapacity);
		expect(large.pageBufferSize).toBe(TABLE_PAGE_BUFFER_SIZE);
		expect(registry.getEntityTable(registry.createEntity([Small]))?.pageCapacity).toBe(normal.pageCapacity);
		expect(registry.getEntityTable(registry.createEntity([Small(other)]))?.pageCapacity).toBe(1);
	});
});
