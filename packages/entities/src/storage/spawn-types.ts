import type { Archetype, Component, ComponentData, ComponentStorageType } from '../component';

/**
 * Ordered component descriptors or an archetype supplying those descriptors.
 *
 * @typeParam T - Ordered tuple of component descriptors.
 */
export type SpawnShape<T extends readonly Component[] = readonly Component[]> = T | Archetype<T>;

/**
 * @internal
 *
 * Writable component views passed to the initializer, in shape declaration order.
 *
 * @typeParam T - Ordered tuple of component descriptors.
 */
type SpawnComponents<T extends readonly Component[]> =
	number extends T['length']
		? ComponentData<T[number]>[]
		: T extends readonly [infer Head extends Component, ...infer Tail extends Component[]]
			? Head['storage'] extends typeof ComponentStorageType.Tag | typeof ComponentStorageType.Entity
				? SpawnComponents<Tail>
				: [ComponentData<Head>, ...SpawnComponents<Tail>]
			: [];

/**
 * Synchronous initializer. Writable component views are valid for the duration of the call.
 *
 * @typeParam T - Ordered tuple of component descriptors.
 * @param components - Writable views of the new entity's data components, in shape order.
 */
export type SpawnInitializer<T extends readonly Component[]> = (...components: SpawnComponents<T>) => void;

/**
 * Initializes one row of a bulk spawn, with the zero-based index after its components.
 *
 * @typeParam T - Ordered tuple of component descriptors.
 * @param args - Writable component views in shape order followed by the zero-based batch index.
 */
export type BulkSpawnInitializer<T extends readonly Component[]> =
	(...args: [...SpawnComponents<T>, index: number]) => void;
