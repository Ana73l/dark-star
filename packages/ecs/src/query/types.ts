import { ComponentStorageType } from '@dark-star/entities';
import type {
	Component,
	ComponentData,
	EntityComponent,
	EntityIds,
	EntityView
} from '@dark-star/entities';
import type { Field, MutableSchemaViewAoS, ReadonlySchemaViewAoS, Schema } from '@dark-star/schema';

import type { Access, ReadAccess, WriteAccess } from '../access';

/**
 * @internal
 *
 * Extracts the schema or field descriptor carried by a component type.
 *
 * @typeParam T - Component descriptor from which to infer the schema.
 */
type ComponentSchemaOf<T> = T extends Component<infer S, any> ? S : never;
/**
 * @internal
 *
 * Extracts the storage kind carried by a component descriptor.
 *
 * @typeParam T - Component descriptor from which to infer storage.
 */
type ComponentStorageOf<T> = T extends Component<any, infer S> ? S : never;
/**
 * @internal
 *
 * Extracts the selected component schema with a general schema fallback.
 *
 * @typeParam T - Component descriptor used to derive field access types.
 */
type SchemaOf<T> = ComponentSchemaOf<T> extends Schema ? ComponentSchemaOf<T> : Schema;

/**
 * Component descriptor accepted by the selector type.
 */
export type SelectableComponent = Component;
/**
 * Ordered tuple of component descriptors or explicit access wrappers.
 */
export type SelectorItems = readonly (SelectableComponent | Access<SelectableComponent>)[];

/**
 * Unwraps a selection item to its component descriptor type.
 *
 * @typeParam T - Bare component or access wrapper appearing in a selection.
 */
export type ComponentOf<T> =
	T extends Access<infer C>
		? (C extends SelectableComponent ? C : never)
		: T extends SelectableComponent
			? T
			: never;

/**
 * Rejects excluded components and requires selected data to be present in the filter, with
 * Entity always available.
 *
 * @typeParam S - Selection or storage kind used to choose the resulting type.
 * @typeParam TAll - Components required in every matching table.
 * @typeParam TSome - Components that are alternatives in the query filter.
 * @typeParam TNone - Components excluded by the query filter.
 */
export type EnsureAllowed<S, TAll extends Component, TSome extends Component, TNone extends Component> = S extends TNone
	? never
	: S extends EntityComponent
		? S
		: S extends TAll | TSome
			? S
			: never;

/**
 * Resolves and validates the selected component types in declaration order.
 *
 * @typeParam T - Ordered tuple of selected descriptors or system parameters.
 * @typeParam TAll - Components required in every matching table.
 * @typeParam TSome - Components that are alternatives in the query filter.
 * @typeParam TNone - Components excluded by the query filter.
 */
export type SelectedComponents<
	T extends readonly unknown[],
	TAll extends Component,
	TSome extends Component,
	TNone extends Component
> = { [K in keyof T]: EnsureAllowed<ComponentOf<T[K]>, TAll, TSome, TNone> };

/**
 * @internal
 *
 * Removes tags from types that can produce a data view.
 *
 * @typeParam T - Input type used to determine the resulting data or descriptor type.
 */
type NonTagComponent<T> = T extends Component
	? ComponentStorageOf<T> extends typeof ComponentStorageType.Tag
		? never
		: T
	: never;

/**
 * @internal
 *
 * Extracts the selected components with read access, including the Entity column.
 *
 * @typeParam T - Selection item to test for read access.
 */
type ReadAccessorComponent<T> = T extends ReadAccess<infer C> ? NonTagComponent<C> : T extends EntityComponent ? T : never;
/**
 * @internal
 *
 * Extracts writable data components and excludes Entity IDs.
 *
 * @typeParam T - Selection item to test for write access.
 */
type WriteAccessorComponent<T> = Exclude<
	T extends WriteAccess<infer C> ? NonTagComponent<C> : NonTagComponent<T>,
	EntityComponent
>;

/**
 * Union of components that the selection reads.
 *
 * @typeParam T - Ordered tuple of selected descriptors or system parameters.
 */
export type SelectedReadComponents<T extends readonly unknown[]> = ReadAccessorComponent<T[number]>;
/**
 * Union of components that the selection can mutate.
 *
 * @typeParam T - Ordered tuple of selected descriptors or system parameters.
 */
export type SelectedWriteComponents<T extends readonly unknown[]> = WriteAccessorComponent<T[number]>;

/**
 * Components selected from alternatives without being required by the all filter.
 *
 * @typeParam T - Ordered tuple of selected descriptors or system parameters.
 * @typeParam TAll - Components required in every matching table.
 * @typeParam TSome - Components that are alternatives in the query filter.
 */
export type SelectedOptionalComponents<
	T extends readonly unknown[],
	TAll extends Component,
	TSome extends Component
> = Extract<SelectedComponents<T, TAll, TSome, never>[number], Extract<Exclude<TSome, TAll>, Component>>;

/**
 * Read-only data view for a selected component.
 *
 * @typeParam T - Component descriptor carrying the schema and storage type.
 */
export type ReadonlyDataComponent<T extends Component> = Readonly<ComponentData<T>>;
/**
 * Data view used when a selection declares write access.
 *
 * @typeParam T - Component descriptor carrying the schema and storage type.
 */
export type WritableDataComponent<T extends Component> = ComponentData<T>;

/**
 * Adds undefined when the component can be absent from a matching table.
 *
 * @typeParam T - View type before adding optionality.
 * @typeParam C - Component whose stored data is being selected.
 * @typeParam O - Component types that may be missing from a matching table.
 */
export type OptionalDataComponent<T, C extends Component, O extends Component> = C extends O
	? T | undefined
	: T;

/**
 * Row views in selector order, honoring optional components and read/write declarations.
 *
 * @typeParam T - Ordered tuple of selected descriptors or system parameters.
 * @typeParam TAll - Components required in every matching table.
 * @typeParam TSome - Components that are alternatives in the query filter.
 * @typeParam TNone - Components excluded by the query filter.
 */
export type SelectedDataTuple<
	T extends readonly unknown[],
	TAll extends Component,
	TSome extends Component,
	TNone extends Component
> = {
	[K in keyof T]: T[K] extends infer Item
		? (
				Item extends Access<infer AC>
					? AC extends Component
						? AC
						: never
					: Item extends Component
						? Item
						: never
			) extends infer C
			? ComponentStorageOf<C> extends typeof ComponentStorageType.Entity
				? EntityView
				: ComponentStorageOf<C> extends typeof ComponentStorageType.Tag
					? never
					: C extends TNone
						? never
						: C extends TAll | TSome
							? (Item extends ReadAccess<any> ? Readonly<ComponentData<C>> : ComponentData<C>) extends infer V
								? C extends Extract<Exclude<TSome, TAll>, Component>
									? V | undefined
									: V
								: never
							: never
			: never
		: never;
};

/**
 * Batch columns in selector order, using field arrays for SoA and a schema view for AoS.
 *
 * @typeParam T - Ordered tuple of selected descriptors or system parameters.
 * @typeParam TAll - Components required in every matching table.
 * @typeParam TSome - Components that are alternatives in the query filter.
 * @typeParam TNone - Components excluded by the query filter.
 */
export type SelectedColumnData<
	T extends readonly unknown[],
	TAll extends Component,
	TSome extends Component,
	TNone extends Component
> = {
	[K in keyof T]: T[K] extends infer Item
		? (
				Item extends Access<infer AC>
					? AC extends Component
						? AC
						: never
					: Item extends Component
						? Item
						: never
			) extends infer C
			? ComponentStorageOf<C> extends typeof ComponentStorageType.Entity
				? EntityIds
				: ComponentStorageOf<C> extends typeof ComponentStorageType.Tag
					? never
					: C extends TNone
						? never
						: C extends TAll | TSome
							? (
								ComponentStorageOf<C> extends typeof ComponentStorageType.AoS
									? Item extends ReadAccess<any>
										? ReadonlySchemaViewAoS<SchemaOf<C>>
										: MutableSchemaViewAoS<SchemaOf<C>>
									: ComponentStorageOf<C> extends typeof ComponentStorageType.SoA
										? {
										[Key in keyof SchemaOf<C>]:
											SchemaOf<C>[Key] extends Field<infer U>
												? U extends number | bigint
													? Item extends ReadAccess<any>
														? { readonly [index: number]: U }
														: { [index: number]: U }
													: Item extends ReadAccess<any>
														? { readonly [index: number]: number }
														: { [index: number]: number }
												: never;
										}
										: never
								) extends infer Value
									? C extends Extract<Exclude<TSome, TAll>, Component>
										? Value | undefined
										: Value
									: never
							: never
			: never
		: never;
};

/**
 * Reports whether the selection is read-only, including an unwrapped Entity descriptor.
 *
 * @typeParam T - Selection item to classify.
 */
export type IsReadAccess<T> = T extends ReadAccess<any> | EntityComponent ? true : false;
/**
 * Reports whether the selection grants write access to component data.
 *
 * @typeParam T - Selection item to classify.
 */
export type IsWriteAccess<T> = T extends EntityComponent | WriteAccess<EntityComponent>
	? false
	: T extends WriteAccess<any>
		? true
		: T extends Component
			? ComponentStorageOf<T> extends typeof ComponentStorageType.Tag
				? false
				: true
			: false;
