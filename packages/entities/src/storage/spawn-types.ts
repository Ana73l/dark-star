import type { Component, ComponentData, ComponentStorageType, Prefab } from '../component';
import type { RelatedSelection, SpawnSelection } from './spawn-selection';

/**
 * Ordered component descriptors or an immutable prefab.
 *
 * @typeParam T - Ordered tuple of component descriptors.
 */
export type SpawnShape<T extends readonly Component[] = readonly Component[]> = T | Prefab<T>;

/**
 * @internal
 *
 * Writable component views passed to the initializer, in selection order for prefabs or list order for direct component arrays.
 *
 * @typeParam T - Ordered tuple of component descriptors.
 */
type SpawnComponents<T extends readonly (Component | SpawnSelection)[]> =
	number extends T['length']
		? ComponentData<T[number]>[]
		: T extends readonly [infer Head, ...infer Tail extends (Component | SpawnSelection)[]]
			? Head extends RelatedSelection<infer Group>
				? [...SpawnComponents<Group>, ...SpawnComponents<Tail>]
				: Head extends Component
					? Head['storage'] extends typeof ComponentStorageType.Tag | typeof ComponentStorageType.Entity
						? SpawnComponents<Tail>
						: [ComponentData<Head>, ...SpawnComponents<Tail>]
					: never
			: [];

/**
 * Synchronous initializer. Writable component views are valid for the duration of the call.
 *
 * @typeParam T - Ordered tuple of component descriptors.
 * @param components - Writable views of the new entity's data components, in the requested order.
 */
export type SpawnInitializer<T extends readonly (Component | SpawnSelection)[]> = (...components: SpawnComponents<T>) => void;

/**
 * Initializes one row of a bulk spawn, with the zero-based index after its components.
 *
 * @typeParam T - Ordered tuple of component descriptors.
 * @param args - Writable component views in the requested order followed by the zero-based batch index.
 */
export type BulkSpawnInitializer<T extends readonly (Component | SpawnSelection)[]> =
	(...args: [...SpawnComponents<T>, index: number]) => void;
