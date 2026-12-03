import { describe, expect, it } from 'vitest';

import { int16, uint32 } from '@dark-star/schema';

import {
	AoSComponent,
	ComponentStorageType,
	Entity,
	EntityView,
	EcsSingleton,
	SoAComponent,
	TagComponent,
	component,
	createId,
	createPair,
	isAoSComponent,
	isDataComponent,
	isEntityComponent,
	isPairComponent,
	isSoAComponent,
	isSingletonComponent,
	relationship,
	singleton,
	tag
} from '@dark-star/entities';

describe('component descriptors', () => {
	it('patches optional component metadata and preserves it across storage conversions', () => {
		const Position = component({ x: uint32 });
		const Hidden = tag();
		const Clock = singleton({ tick: uint32 });

		expect(Position.name).toBeUndefined();
		expect(Position.displayName).toBeUndefined();
		expect(Position.description).toBeUndefined();
		expect(Position.meta({ name: '@example/Position', displayName: 'Position' })).toBe(Position);
		Position.meta({ description: 'An entity’s location.' });
		expect(Position.name).toBe('@example/Position');
		expect(Position.displayName).toBe('Position');
		expect(Position.description).toBe('An entity’s location.');
		expect(Position.clone().name).toBeUndefined();
		expect(Position.define('y', uint32).displayName).toBeUndefined();
		expect(Position.extend({ y: uint32 }).description).toBeUndefined();
		expect(() => Position.meta({ name: ' ' })).toThrow('Component name must be a non-blank string');
		expect(Position.name).toBe('@example/Position');

		const RowPosition = Position.asAoS();
		expect(RowPosition.name).toBe('@example/Position');
		expect(RowPosition.displayName).toBe('Position');
		expect(RowPosition.description).toBe('An entity’s location.');
		expect(RowPosition.meta({ name: 'RowPosition', description: undefined })).toBe(RowPosition);
		const ColumnPosition = RowPosition.asSoA();
		expect(ColumnPosition.name).toBe('RowPosition');
		expect(ColumnPosition.displayName).toBe('Position');
		expect(ColumnPosition.description).toBeUndefined();
		expect(Position.name).toBe('@example/Position');
		expect(Hidden.meta({ name: 'Hidden' })).toBe(Hidden);
		expect(Hidden.name).toBe('Hidden');
		expect(Clock.meta({ name: 'Clock' })).toBe(Clock);
		expect(Clock.name).toBe('Clock');
	});

	it('keeps a relationship with metadata callable and preserves its fields on conversion', () => {
		const relationshipDescriptor = relationship({ strength: uint32 });
		expect(relationshipDescriptor.name).toBeUndefined();

		const DockedTo = relationshipDescriptor
			.meta({ name: 'DockedTo', displayName: 'Docked to' })
			.meta({ description: 'Links a ship to a station.' });
		expect(DockedTo).toBe(relationshipDescriptor);
		expect(DockedTo.name).toBe('DockedTo');
		expect(DockedTo.asSoA().displayName).toBe('Docked to');
		const converted = DockedTo.asAoS().asSoA();
		expect(converted.name).toBe('DockedTo');
		expect(converted.displayName).toBe('Docked to');
		expect(converted.description).toBe('Links a ship to a station.');

		const pair = DockedTo(createId(1, 0));
		expect(pair.relation).toBe(DockedTo);
		expect(pair.name).toBeUndefined();
		expect(() => pair.meta({ name: 'Station' })).toThrow('Set metadata on the relationship descriptor');
	});

	it('AoSComponent exposes size/alignment and supports views', () => {
		const schema = { x: int16, y: int16 };
		const comp = new AoSComponent(schema);

		expect(comp.bytes).toBe(4);
		expect(comp.alignment).toBe(2);
		expect(comp.storage).toBe(ComponentStorageType.AoS);

		const buffer = new ArrayBuffer(comp.bytes * 2);
		const view = comp.createInstance(new DataView(buffer), 0);
		view.x = 12;
		view.y = -3;
		expect(view.x).toBe(12);
		expect(view.y).toBe(-3);

		const readOnly = comp.createReadonlyInstance(new DataView(buffer), 0);
		expect(readOnly.x).toBe(12);
		const readOnlyDescriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(readOnly), 'x');
		expect(readOnlyDescriptor?.set).toBeUndefined();

		const extended = comp.define('z', int16);
		expect(extended.schema).toHaveProperty('z');
		expect(extended.bytes).toBe(6);

		const merged = comp.extend({ z: int16 });
		expect(merged.schema).toHaveProperty('z');
		expect(merged.bytes).toBe(6);

		const clone = comp.clone();
		expect(clone).not.toBe(comp);
		expect(clone.schema).toEqual(comp.schema);

		const soa = comp.asSoA();
		expect(soa.storage).toBe(ComponentStorageType.SoA);
		expect(soa.bytes).toBe(comp.bytes);
	});

	it('SoAComponent exposes size/alignment and supports views', () => {
		const schema = { x: int16, y: int16 };
		const comp = new SoAComponent(schema);

		expect(comp.bytes).toBe(4);
		expect(comp.alignment).toBe(2);
		expect(comp.storage).toBe(ComponentStorageType.SoA);

		const arrays = { x: new Int16Array(2), y: new Int16Array(2) };
		const view = comp.createInstance(arrays, 1);
		view.x = 7;
		view.y = -9;
		expect(arrays.x[1]).toBe(7);
		expect(arrays.y[1]).toBe(-9);

		const readOnly = comp.createReadonlyInstance(arrays, 1);
		expect(readOnly.x).toBe(7);
		const readOnlyDescriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(readOnly), 'x');
		expect(readOnlyDescriptor?.set).toBeUndefined();

		const extended = comp.define('z', int16);
		expect(extended.schema).toHaveProperty('z');
		expect(extended.bytes).toBe(6);

		const merged = comp.extend({ z: int16 });
		expect(merged.schema).toHaveProperty('z');
		expect(merged.bytes).toBe(6);

		const clone = comp.clone();
		expect(clone).not.toBe(comp);
		expect(clone.schema).toEqual(comp.schema);

		const aos = comp.asAoS();
		expect(aos.storage).toBe(ComponentStorageType.AoS);
		expect(aos.bytes).toBe(comp.bytes);
	});

	it('TagComponent exposes tag behavior and conversions', () => {
		const comp = new TagComponent();
		expect(comp.bytes).toBe(0);
		expect(comp.alignment).toBe(0);
		expect(comp.storage).toBe(ComponentStorageType.Tag);

		const defined = comp.define('x', uint32);
		expect(defined.storage).toBe(ComponentStorageType.SoA);
		expect(defined.schema).toHaveProperty('x');

		const extended = comp.extend({ x: uint32 });
		expect(extended.storage).toBe(ComponentStorageType.SoA);
		expect(extended.schema).toHaveProperty('x');

		const clone = comp.clone();
		expect(clone).not.toBe(comp);
	});

	it('component factory returns tag or soa', () => {
		const tagComponent = component();
		expect(tagComponent.storage).toBe(ComponentStorageType.Tag);

		const emptyTagComponent = component({});
		expect(emptyTagComponent.storage).toBe(ComponentStorageType.Tag);

		const soaComponent = component({ x: uint32 });
		expect(soaComponent.storage).toBe(ComponentStorageType.SoA);

		const tagComponent2 = tag();
		expect(tagComponent2.storage).toBe(ComponentStorageType.Tag);
	});

	it('Entity component and view behave as expected', () => {
		expect(Entity.name).toBe('@dark-star/entities/Entity');
		expect(Entity.storage).toBe(ComponentStorageType.Entity);
		expect(Entity.bytes).toBe(8);
		expect(Entity.alignment).toBe(8);
		expect(Entity.schema).toHaveProperty('id');
		expect(Entity.schema).toHaveProperty('index');
		expect(Entity.schema).toHaveProperty('generation');
		expect(Entity.schema).toHaveProperty('isPair');
		expect(Entity.schema).toHaveProperty('first');
		expect(Entity.schema).toHaveProperty('second');

		expect(() => {
			Entity.define('x', uint32);
		}).toThrowError('Entity component cannot have fields defined');
		expect(() => {
			Entity.extend({ x: uint32 });
		}).toThrowError('Entity component cannot be extended');
		expect(() => {
			Entity.clone();
		}).toThrowError('Entity component cannot be cloned');

		const array = new BigUint64Array(2);
		const id = createId(123, 4);
		array[0] = id;
		const view = new EntityView(array, 0);
		expect(view.id).toBe(id);
		expect(view.index).toBe(123);
		expect(view.generation).toBe(4);
		expect(view.isPair).toBe(false);

		const pair = createPair(createId(9, 0), createId(11, 0));
		array[1] = pair;
		const pairView = new EntityView(array, 1);
		expect(pairView.isPair).toBe(true);
		expect(pairView.first).toBe(9);
		expect(pairView.second).toBe(11);
	});

	it('Singleton component utilities', () => {
		const singletonComponent = singleton({ x: uint32 });
		expect(singletonComponent.storage).toBe(ComponentStorageType.AoS);
		expect(isSingletonComponent(singletonComponent)).toBe(true);
		expect(isSingletonComponent(component())).toBe(false);
		expect(EcsSingleton.storage).toBe(ComponentStorageType.Tag);
		expect(EcsSingleton.name).toBe('@dark-star/entities/EcsSingleton');
		expect(EcsSingleton.bytes).toBe(0);

		const defined = singletonComponent.define('y', uint32);
		expect(isSingletonComponent(defined)).toBe(true);

		const extended = singletonComponent.extend({ y: uint32 });
		expect(isSingletonComponent(extended)).toBe(true);

		const clone = singletonComponent.clone();
		expect(isSingletonComponent(clone)).toBe(true);
	});

	it('Relationship components and pairs', () => {
		const tagRelation = relationship();
		const dataRelation = relationship({ x: uint32 });
		const tagTarget = tag();
		const dataTarget = component({ x: uint32 });

		expect(tagRelation.storage).toBe(ComponentStorageType.Tag);
		expect(tagRelation.bytes).toBe(0);
		expect(dataRelation.storage).toBe(ComponentStorageType.SoA);
		expect(dataRelation.bytes).toBeGreaterThan(0);

		const tagPair = tagRelation(tagTarget);
		expect(tagPair.dataComponent).toBeNull();

		const targetDataPair = tagRelation(dataTarget);
		expect(targetDataPair.dataComponent).toBe(dataTarget);

		const relationDataPair = dataRelation(tagTarget);
		expect(relationDataPair.dataComponent).toBe(dataRelation);

		const bothDataPair = dataRelation(dataTarget);
		expect(bothDataPair.dataComponent).toBe(dataRelation);

		expect(() => {
			tagRelation(targetDataPair);
		}).toThrowError('Pairs cannot target other pairs');

		expect(() => {
			dataRelation(bothDataPair);
		}).toThrowError('Pairs cannot target other pairs');

		expect(() => {
			tagRelation.createInstance(new DataView(new ArrayBuffer(16)), 0);
		}).toThrowError('Cannot create instance for tag relationship');

		const aosRelation = dataRelation.asAoS();
		expect(aosRelation.storage).toBe(ComponentStorageType.AoS);
		const soaRelation = aosRelation.asSoA();
		expect(soaRelation.storage).toBe(ComponentStorageType.SoA);

		const defined = dataRelation.define('y', uint32);
		expect(defined.schema).toHaveProperty('y');
		const extended = dataRelation.extend({ y: uint32 });
		expect(extended.schema).toHaveProperty('y');
		const clone = dataRelation.clone();
		expect(clone).not.toBe(dataRelation);

		expect(isPairComponent(tagPair)).toBe(true);
		expect(isPairComponent(dataRelation)).toBe(false);
	});

	it('component type guards detect storage kinds', () => {
		const aos = component({ x: uint32 }).asAoS();
		const soa = component({ x: uint32 });
		const tagComponent = tag();

		expect(isAoSComponent(aos)).toBe(true);
		expect(isAoSComponent(soa)).toBe(false);

		expect(isSoAComponent(soa)).toBe(true);
		expect(isSoAComponent(tagComponent)).toBe(false);

		expect(isEntityComponent(Entity)).toBe(true);
		expect(isEntityComponent(soa)).toBe(false);

		expect(isDataComponent(aos)).toBe(true);
		expect(isDataComponent(soa)).toBe(true);
		expect(isDataComponent(Entity)).toBe(true);
		expect(isDataComponent(tagComponent)).toBe(false);
	});

	it('relationship data instances and tag conversions', () => {
		const dataRelation = relationship({ x: uint32 });
		const arrays = { x: new Uint32Array(2) };
		const view = dataRelation.createInstance(arrays, 1);
		view.x = 12;
		expect(arrays.x[1]).toBe(12);

		const readonly = dataRelation.createReadonlyInstance(arrays, 1);
		const readonlyDescriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(readonly), 'x');
		expect(readonlyDescriptor?.set).toBeUndefined();

		const aosRelation = dataRelation.asAoS();
		const buffer = new ArrayBuffer(aosRelation.bytes * 2);
		const aosView = aosRelation.createInstance(new DataView(buffer), 0);
		aosView.x = 7;
		expect(aosView.x).toBe(7);

		const tagRelation = relationship();
		expect(() => {
			tagRelation.asAoS();
		}).toThrowError('Cannot convert tag relationship to AoS storage');
		expect(() => {
			tagRelation.asSoA();
		}).toThrowError('Cannot convert tag relationship to SoA storage');
	});

	it('relationship pairs accept entity id targets', () => {
		const relation = relationship({ x: uint32 });
		const targetEntity = createId(123, 0);
		const pair = relation(targetEntity);
		expect(pair.target).toBe(targetEntity);
		expect(pair.dataComponent).toBe(relation);
	});
});
