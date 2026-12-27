import { describe, expect, it } from 'vitest';

import { f32, string8, u32, u64 } from '@dark-star/schema';
import { Entity, Registry, component, from, prefab, relationship, singleton, tag } from '@dark-star/entities';

describe('Prefab composition', () => {
	it('snapshots defaults and keeps metadata local to each immutable variant', () => {
		using registry = new Registry();
		const Position = component({ x: f32, y: f32 });
		const Label = component({ text: string8(8) }).asAoS();
		const Marker = tag();
		for (const type of [Position, Label, Marker]) {
			registry.registerComponent(type);
		}

		const initial = { x: 2, y: 3 };
		const Base = prefab()
			.with(Marker)
			.with(Position, initial)
			.with(Label, { text: 'base' })
			.meta({ name: 'Base', displayName: 'Base unit' })
			.meta({ description: 'A moving unit' });
		initial.x = 100;
		const Variant = Base.without(Marker).set(Position, { y: 8 });
		expect(Base).toMatchObject({ name: 'Base', displayName: 'Base unit', description: 'A moving unit' });
		expect(Variant.name).toBeUndefined();
		expect(Variant.displayName).toBeUndefined();
		expect(Variant.description).toBeUndefined();
		expect(Base.components).toEqual([Marker, Position, Label]);
		expect(Variant.components).toEqual([Position, Label]);
		expect(Object.isFrozen(Variant)).toBe(true);
		expect(Object.isFrozen(Variant.components)).toBe(true);

		const id = registry.createEntity(Variant, [Label, Position], (label, position) => {
			label.text = 'override';
			position.x++;
		});
		const second = registry.createEntity(Variant, [Position], position => {
			position.y++;
		});
		const original = registry.createEntity(Base);
		expect(registry.getComponent(id, Label)?.text).toBe('override');
		expect(registry.getComponent(id, Position)).toMatchObject({ x: 3, y: 8 });
		expect(registry.getComponent(second, Position)).toMatchObject({ x: 2, y: 9 });
		expect(registry.getComponent(second, Label)?.text).toBe('base');
		expect(registry.getComponent(original, Position)).toMatchObject({ x: 2, y: 3 });
	});

	it('rejects invalid declarations and invalid selections before creating entities', () => {
		using registry = new Registry();
		const Position = component({ x: f32 });
		const Other = Position.clone();
		const Marker = tag();
		const Link = relationship();
		const Unit = prefab().with(Position).with(Marker);
		registry.registerComponent(Position);
		registry.registerComponent(Marker);
		expect(() => Unit.meta({ name: ' ' })).toThrow();
		expect(() => Unit.with(Position)).toThrow();
		expect(() => Unit.without(Other)).toThrow();
		expect(() => Unit.set(Other, { x: 1 })).toThrow();
		expect(() => Unit.with(Link as never)).toThrow();
		expect(() => Unit.with(Link(1n) as never)).toThrow();
		expect(() => Unit.with(Entity as never)).toThrow();
		expect(() => Unit.with(singleton({ value: f32 }) as never)).toThrow();
		expect(() => registry.createEntity(Unit, [Other], () => {})).toThrow();
		expect(() => registry.createEntity(Unit, [Position, Position], () => {})).toThrow();
		expect(() => registry.createEntity(Unit, [Marker as never], () => {})).toThrow();
		expect(() => registry.createEntity(Unit, [from(prefab().with(Position), Position)], () => {})).toThrow();
		// @ts-expect-error Prefab initializers require an explicit selection.
		expect(() => registry.createEntity(Unit, () => {})).toThrow('requires a selection');
		expect(registry.getTablesForComponent(registry.getComponentId(Position))?.size ?? 0).toBe(0);
	});

	it('clears partial default writes and never publishes roots with unregistered parts', () => {
		using registry = new Registry();
		const Health = component({ hp: u32 });
		const Identifier = component({ id: u64 });
		const PartOf = relationship();
		const Missing = tag();
		for (const type of [Health, Identifier, PartOf]) {
			registry.registerComponent(type);
		}

		const Unit = prefab()
			.with(Health, { hp: 100 })
			.with(Identifier);
		const Invalid = Unit.set(Identifier, { id: 1 as unknown as bigint });
		expect(() => registry.createEntity(Invalid)).toThrow();
		const id = registry.createEntity([Health, Identifier]);
		expect(registry.getComponent(id, Health)?.hp).toBe(0);

		const Incomplete = Unit.with(PartOf.incoming(), prefab().with(Missing));
		expect(() => registry.createEntity(Incomplete)).toThrow();
		expect(registry.getEntityTable(id)?.pages[0].count).toBe(1);
		registry.registerComponent(Missing);
		const root = registry.createEntity(Incomplete);
		expect(registry.getComponent(root, Health)?.hp).toBe(100);
	});

	it('keeps earlier roots and rolls back an invalid part without leaving orphaned links', () => {
		using registry = new Registry();
		const Serial = component({ value: u64 });
		const PartOf = relationship().pageCapacity(1);
		const Root = tag();
		for (const type of [Serial, PartOf, Root]) {
			registry.registerComponent(type);
		}

		const Part = prefab().with(Serial, { value: 1n });
		const Base = prefab().with(Root).with(PartOf.incoming(), Part);
		const id = registry.createEntity(Base);
		const Invalid = Base.with(PartOf.incoming(), Part.set(Serial, { value: 2 as unknown as bigint }));
		expect(() => registry.createEntity(Invalid)).toThrow();
		expect(registry.getEntityTable(id)?.pages[0].count).toBe(1);
		const next = registry.createEntity(Base);
		expect(registry.exists(id)).toBe(true);
		expect(registry.exists(next)).toBe(true);
		expect(next).not.toBe(id);
		for (const entity of [id, next]) {
			const table = registry.getTablesForComponent(registry.resolveComponentId(PartOf(entity)))!;
			const page = registry.getTable(table.keys().next().value!)!.pages[0];
			expect(page.count).toBe(1);
			expect(registry.getComponent(page.entities[0], Serial)?.value).toBe(1n);
		}
	});

	it('rejects ambiguous repeated descriptors and gives each occurrence its own data and lifetime', () => {
		using registry = new Registry();
		const WheelData = component({ angle: f32 });
		const ChildOf = relationship({ slot: u32 }).exclusive().destroyWithTarget().pageCapacity(2);
		registry.registerComponent(WheelData);
		registry.registerComponent(ChildOf);
		const Wheel = prefab().with(WheelData, { angle: 12 });
		const Vehicle = prefab()
			.with(ChildOf.incoming(), Wheel, { slot: 1 })
			.with(ChildOf.incoming(), Wheel, { slot: 2 });
		expect(ChildOf.incoming()).toBe(ChildOf.incoming());
		expect(ChildOf.outgoing()).toBe(ChildOf.outgoing());
		expect(() => registry.createEntity(Vehicle, [from(Wheel, WheelData)], () => {})).toThrow('Ambiguous');
		const root = registry.createEntity(Vehicle);
		const pair = ChildOf(root);
		const tableId = registry.getTablesForComponent(registry.resolveComponentId(pair))!.keys().next().value!;
		const [left, right] = registry.getTable(tableId)!.pages[0].entities;
		expect(left).not.toBe(right);
		expect(registry.getComponent(left, pair)?.slot).toBe(1);
		expect(registry.getComponent(right, pair)?.slot).toBe(2);
		registry.setComponent(left, WheelData, { angle: 42 });
		expect(registry.getComponent(right, WheelData)?.angle).toBe(12);
		registry.destroyEntity(root);
		expect(registry.exists(left)).toBe(false);
		expect(registry.exists(right)).toBe(false);
	});

	it('replaces an exclusive outgoing declaration before allocating any targets', () => {
		using registry = new Registry();
		const Equipped = relationship().exclusive();
		const Sword = tag();
		const Bow = tag();
		for (const type of [Equipped, Sword, Bow]) {
			registry.registerComponent(type);
		}
		const Knight = prefab().with(Equipped.outgoing(), prefab().with(Sword));
		const Archer = Knight.with(Equipped.outgoing(), prefab().with(Bow));
		const id = registry.createEntity(Archer);
		const table = registry.getTablesForComponent(registry.getComponentId(Bow))!.keys().next().value!;
		const target = registry.getTable(table)!.pages[0].entities[0];
		expect(registry.hasComponent(id, Equipped(target))).toBe(true);
		expect(registry.getTablesForComponent(registry.getComponentId(Sword))?.size ?? 0).toBe(0);
	});

	it('replaces a nested exclusive owner without creating an unreachable subtree', () => {
		using registry = new Registry();
		const PartOf = relationship().exclusive();
		const Spare = tag();
		const Wheel = tag();
		for (const type of [PartOf, Spare, Wheel]) {
			registry.registerComponent(type);
		}

		const OldOwner = prefab().with(Spare);
		const Part = prefab()
			.with(Wheel)
			.with(PartOf.outgoing(), OldOwner);
		const Vehicle = prefab().with(PartOf.incoming(), Part);
		const id = registry.createEntity(Vehicle);
		const table = registry.getTablesForComponent(registry.getComponentId(Wheel))!.keys().next().value!;
		const wheel = registry.getTable(table)!.pages[0].entities[0];
		expect(registry.hasComponent(wheel, PartOf(id))).toBe(true);
		expect(registry.getTablesForComponent(registry.getComponentId(Spare))?.size ?? 0).toBe(0);
	});

	it('initializes nested parts by identity once per root and discards a failing instance', () => {
		using registry = new Registry();
		const Part = component({ value: u32 });
		const Label = component({ text: string8(6) }).asAoS();
		const Link = relationship();
		for (const type of [Part, Link, Label]) {
			registry.registerComponent(type);
		}
		const Inner = prefab().with(Part, { value: 3 }).with(Label);
		const Other = Inner.set(Part, { value: 9 });
		const Middle = prefab().with(Link.outgoing(), Inner).with(Link.outgoing(), Other);
		const Root = prefab().with(Link.incoming(), Middle);
		const selection = [from(Inner, Label, Part), from(Other, Part)] as const;
		const seen: number[] = [];
		expect(() => registry.createEntity(3, Root, selection, (label, first, second, i) => {
			seen.push(i);
			expect(first.value).toBe(3);
			expect(second.value).toBe(9);
			label.text = 'part';
			first.value = i;
			if (i === 2) {
				throw new Error('Cancel this tree');
			}
		})).toThrow('Cancel this tree');
		expect(seen).toEqual([0, 1, 2]);
		const table = registry.getTablesForComponent(registry.getComponentId(Part))!.keys().next().value!;
		const page = registry.getTable(table)!.pages[0];
		expect(page.count).toBe(4);
		expect(Array.from(page.entities.slice(0, page.count), id => registry.getComponent(id, Part)?.value))
			.toEqual([0, 9, 1, 9]);
	});
});
