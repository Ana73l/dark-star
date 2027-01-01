import { createMemo } from 'solid-js';
import type { Accessor } from 'solid-js';

import { NIL_ID } from '@dark-star/ecs';
import type { Component, ComponentData, DataComponentDescriptor, EntityId, SingletonComponent } from '@dark-star/ecs';

import type { WorldSubscriptions } from './subscriptions';
import { useSubscriptions } from './world-provider';

/**
 * An entity ID or a reactive selection, such as the tower currently being inspected.
 * A missing ID and `NIL_ID` both represent an empty selection.
 */
export type EntitySource = EntityId | null | undefined | Accessor<EntityId | null | undefined>;

/**
 * Immutable public fields copied from a data component or singleton.
 *
 * @remarks Snapshots retain their values when the entity moves to another
 *   table, loses the component or gets destroyed. No storage view escapes
 *   the provider's read callback.
 * @typeParam C - Descriptor whose schema supplies the field names and types.
 */
export type ComponentSnapshot<C extends DataComponentDescriptor> = Readonly<ComponentData<C>>;

/**
 * @internal
 *
 * Rebinds only when the selected ID changes. Keeping the reader in a separate
 * memo prevents a field update from releasing and recreating the subscription.
 *
 * @param source - Fixed entity or the accessor tracking the active selection.
 * @param subscribe - Acquires a reader owned by the active selection.
 * @returns A signal accessor that follows the selected entity.
 */
const follow = <T>(source: EntitySource, subscribe: (id: EntityId) => Accessor<T>): Accessor<T> => {
	if (typeof source !== 'function') {
		return subscribe(source ?? NIL_ID);
	}

	const selected = createMemo(() => source() ?? NIL_ID);
	const reader = createMemo(() => subscribe(selected()));

	return () => reader()();
};

/**
 * @internal
 *
 * Copies schema fields only when their values differ. Borrowed views stay
 * inside the sampling callback, even when a selector returns its entire input.
 *
 * @param subscriptions - Provider responsible for the lifetime of this reader.
 * @param id - Full entity ID, including its generation.
 * @param descriptor - Data layout shared by the snapshot consumers.
 * @returns The last committed snapshot, or undefined for a missing row.
 */
const observe = <C extends DataComponentDescriptor>(
	subscriptions: WorldSubscriptions,
	id: EntityId,
	descriptor: C
): Accessor<ComponentSnapshot<C> | undefined> => {
	if (id === NIL_ID) {
		return () => undefined;
	}

	return subscriptions.watch<ComponentSnapshot<C> | undefined>(descriptor, id, undefined, () => {
		const fields = Object.keys(descriptor.schema) as (keyof ComponentData<C>)[];
		const count = fields.length;
		const registry = subscriptions.world.registry;

		return previous => {
			const row = registry.getComponent(id, descriptor, true);
			if (!row) {
				return undefined;
			}

			if (previous) {
				let index = 0;
				for (; index < count; index++) {
					const field = fields[index];
					if (!Object.is(previous[field], row[field])) {
						break;
					}
				}

				if (index === count) {
					return previous;
				}
			}

			const copy = {} as ComponentData<C>;
			for (let index = 0; index < count; index++) {
				const field = fields[index];
				copy[field] = row[field];
			}

			return Object.freeze(copy);
		};
	});
};

/**
 * @internal
 *
 * Projects a snapshot through a Solid memo so unrelated field changes do not
 * invalidate consumers of an unchanged selection.
 *
 * @param snapshot - Data source shared by all readers of the same row.
 * @param select - Optional projection, evaluated only for present data.
 * @returns The original accessor or a memo of its selected value.
 */
const project = <T, R>(snapshot: Accessor<T | undefined>, select?: (value: T) => R): Accessor<T | R | undefined> => {
	if (!select) {
		return snapshot;
	}

	return createMemo(() => {
		const value = snapshot();

		return value === undefined ? undefined : select(value);
	}, undefined, { equals: Object.is });
};

/**
 * Reads a world singleton as a frozen snapshot shared by the current provider.
 *
 * @typeParam C - Singleton descriptor whose schema determines the snapshot fields.
 * @param descriptor - Singleton registered in the world, including the built-in Time.
 * @returns The current fields, or undefined while unavailable or awaiting a first tick.
 */
export function useSingleton<C extends SingletonComponent>(descriptor: C): Accessor<ComponentSnapshot<C> | undefined>;
/**
 * Subscribes to a value derived from a singleton. Selecting one field avoids
 * rerunning dependent UI when only the other fields change.
 *
 * @typeParam C - Singleton descriptor registered in the world.
 * @typeParam R - Value computed from the snapshot.
 * @param descriptor - Singleton to observe.
 * @param select - Pure projection of the current immutable fields.
 * @returns The projection, or undefined until a snapshot is available.
 */
export function useSingleton<C extends SingletonComponent, R>(
	descriptor: C,
	select: (data: ComponentSnapshot<C>) => R
): Accessor<R | undefined>;
export function useSingleton<C extends SingletonComponent, R>(
	descriptor: C,
	select?: (data: ComponentSnapshot<C>) => R
): Accessor<ComponentSnapshot<C> | R | undefined> {
	const subscriptions = useSubscriptions();
	const id = subscriptions.world.registry.getComponentId(descriptor);

	return project(observe(subscriptions, id, descriptor), select);
}

/**
 * Observes a component on a fixed entity or a reactive selection.
 *
 * @remarks The accessor follows the complete ID, so a new entity that reuses a
 *   deleted entity's index cannot inherit the selection.
 * @typeParam C - Data component descriptor determining the snapshot fields.
 * @param entity - Entity ID or accessor returning the current selection.
 * @param descriptor - Component whose public fields the UI displays.
 * @returns A frozen snapshot, or undefined while the entity or component is absent.
 */
export function useComponent<C extends DataComponentDescriptor>(
	entity: EntitySource,
	descriptor: C
): Accessor<ComponentSnapshot<C> | undefined>;
/**
 * Tracks a projection of the selected entity's component.
 *
 * @typeParam C - Component descriptor whose fields the selector can read.
 * @typeParam R - Value returned by the projection.
 * @param entity - Fixed ID or reactive selection.
 * @param descriptor - Data component to observe on the selected entity.
 * @param select - Pure projection called only while the component exists.
 * @returns The selected value, or undefined when there is no snapshot.
 */
export function useComponent<C extends DataComponentDescriptor, R>(
	entity: EntitySource,
	descriptor: C,
	select: (data: ComponentSnapshot<C>) => R
): Accessor<R | undefined>;
export function useComponent<C extends DataComponentDescriptor, R>(
	entity: EntitySource,
	descriptor: C,
	select?: (data: ComponentSnapshot<C>) => R
): Accessor<ComponentSnapshot<C> | R | undefined> {
	const subscriptions = useSubscriptions();
	const snapshot = follow(entity, id => observe(subscriptions, id, descriptor));

	return project(snapshot, select);
}

/**
 * Tracks the presence of a tag or component without copying its fields.
 *
 * @param entity - Fixed entity ID or an accessor for the current selection.
 * @param descriptor - Component or tag whose presence controls the UI.
 * @returns False for an empty selection, a destroyed entity or a missing component.
 */
export const useHas = (entity: EntitySource, descriptor: Component): Accessor<boolean> => {
	const subscriptions = useSubscriptions();
	const key = subscriptions.derivedKey(descriptor);

	return follow(entity, id => {
		if (id === NIL_ID) {
			return () => false;
		}

		return subscriptions.watch(key, id, false, () => {
			const registry = subscriptions.world.registry;

			return () => registry.hasComponent(id, descriptor);
		});
	});
};
