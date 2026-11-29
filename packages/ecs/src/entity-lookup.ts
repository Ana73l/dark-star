import { assert } from '@dark-star/misc';
import {
	ComponentData,
	ComponentId,
	EntityId,
	isDataComponent,
	type Component,
	type RegistryView
} from '@dark-star/entities';

import type { SharedParameter } from './system';
import { componentAccessConflicts } from './system/component-access';
import type { WorldContext } from './world';
import { normalizeAccessor, AccessType } from './access';
import type { SelectedReadComponents, SelectedWriteComponents } from './query/types';

/**
 * @internal
 *
 * Extracts components that may be read through the lookup.
 *
 * @typeParam T - Ordered tuple of selected descriptors or system parameters.
 */
type LookupReadComponents<T extends readonly unknown[]> = SelectedReadComponents<T>;
/**
 * @internal
 *
 * Extracts components for which the lookup may resolve mutable views.
 *
 * @typeParam T - Ordered tuple of selected descriptors or system parameters.
 */
type LookupWriteComponents<T extends readonly unknown[]> = SelectedWriteComponents<T>;
/**
 * @internal
 *
 * Union of components selected for read or write access through the lookup.
 *
 * @typeParam T - Ordered tuple of selected descriptors or system parameters.
 */
type LookupAccessibleComponents<T extends readonly unknown[]> = LookupReadComponents<T> | LookupWriteComponents<T>;

/**
 * Provides random access to selected components by entity ID.
 *
 * @remarks Presence tests inspect the registry. Data reads and writes are checked against the
 *   system's declarations.
 * @typeParam T - Ordered tuple of selected descriptors or system parameters.
 */
export class EntityLookupView<T extends readonly unknown[] = readonly unknown[]> {
	/**
	 * @private
	 *
	 * Components or parameters that the system may read.
	 */
	#reads: ReadonlySet<Component>;
	/**
	 * @private
	 *
	 * Components or parameters that the system may mutate.
	 */
	#writes: ReadonlySet<Component>;
	/**
	 * @private
	 *
	 * Registry used to resolve world-local storage or component IDs.
	 */
	#registry: RegistryView;

	/**
	 * Binds the lookup to the registry and its declared component access.
	 *
	 * @param registry - Registry for the current world.
	 * @param reads - Components available through read-only views.
	 * @param writes - Components available through writable views.
	 */
	constructor(registry: RegistryView, reads: ReadonlySet<Component>, writes: ReadonlySet<Component>) {
		this.#registry = registry;
		this.#reads = reads;
		this.#writes = writes;
	}

	/**
	 * Tests whether an ID refers to a live entity in this world.
	 *
	 * @param entityId - Entity ID including its generation.
	 * @returns True for a live entity whose generation matches.
	 */
	public exists(entityId: EntityId): boolean {
		return this.#registry.exists(entityId);
	}

	/**
	 * Tests component presence using an ID resolved in the current world.
	 *
	 * @param entityId - Entity ID including its generation.
	 * @param component - World-local component ID.
	 * @returns True when the entity has the component.
	 */
	public has(entityId: EntityId, component: ComponentId): boolean;
	/**
	 * Tests whether the entity has the given component descriptor.
	 *
	 * @param entityId - Entity ID including its generation.
	 * @param component - Component descriptor to look for.
	 * @returns True when the entity has the component.
	 */
	public has(entityId: EntityId, component: Component): boolean;
	/**
	 * Tests whether the entity carries the requested component.
	 *
	 * @param entityId - Entity ID including its generation.
	 * @param component - Component descriptor or world-local component ID.
	 * @returns True when the component is present on the entity.
	 */
	public has(entityId: EntityId, component: Component | ComponentId): boolean;
	/**
	 * Tests whether the entity carries the requested component.
	 *
	 * @param entityId - Entity ID including its generation.
	 * @param component - Component descriptor or world-local component ID.
	 * @returns True when the component is present on the entity.
	 */
	public has(entityId: EntityId, component: Component | ComponentId): boolean {
		return this.#registry.hasComponent(entityId, component);
	}

	/**
	 * Reads a component declared for read access.
	 *
	 * @typeParam TComponent - Component descriptor used to infer its data type.
	 * @param entityId - Entity ID including its generation.
	 * @param component - Component descriptor or the registered ID where supported.
	 * @returns A read-only view, or null when the entity or component is absent.
	 */
	public get<TComponent extends LookupReadComponents<T>>(
		entityId: EntityId,
		component: TComponent
	): Readonly<ComponentData<TComponent>> | null;
	/**
	 * Gets a view of a component declared for write access.
	 *
	 * @typeParam TComponent - Component descriptor used to infer its data type.
	 * @param entityId - Entity ID including its generation.
	 * @param component - Component descriptor or the registered ID where supported.
	 * @returns A writable view, or null when the entity or component is absent.
	 */
	public get<TComponent extends LookupWriteComponents<T>>(
		entityId: EntityId,
		component: TComponent
	): ComponentData<TComponent> | null;
	/**
	 * Requests a read-only view explicitly.
	 *
	 * @typeParam TComponent - Component descriptor used to infer its data type.
	 * @param entityId - Entity ID including its generation.
	 * @param component - Component descriptor or the registered ID where supported.
	 * @param readonly - True to request a read-only view.
	 * @returns A read-only view, or null when the entity or component is absent.
	 */
	public get<TComponent extends LookupAccessibleComponents<T>>(
		entityId: EntityId,
		component: TComponent,
		readonly: true
	): Readonly<ComponentData<TComponent>> | null;
	/**
	 * Requests a writable view explicitly.
	 *
	 * @throws If this lookup did not declare write access to the component.
	 * @typeParam TComponent - Component descriptor used to infer its data type.
	 * @param entityId - Entity ID including its generation.
	 * @param component - Component descriptor or the registered ID where supported.
	 * @param readonly - False to request a writable view.
	 * @returns A writable view, or null when the entity or component is absent.
	 */
	public get<TComponent extends LookupWriteComponents<T>>(
		entityId: EntityId,
		component: TComponent,
		readonly?: false
	): ComponentData<TComponent> | null;
	/**
	 * Resolves a component view using the requested mode and the declared access.
	 *
	 * @throws If the requested access was not declared.
	 * @typeParam TComponent - Component descriptor used to infer its data type.
	 * @param entityId - Entity ID including its generation.
	 * @param component - Component descriptor or the registered ID where supported.
	 * @param readonly - Optional preference for a read-only or writable view.
	 * @returns The permitted view, or null when the entity or component is absent.
	 */
	public get<TComponent extends Component>(
		entityId: EntityId,
		component: TComponent,
		readonly: boolean = !this.#writes.has(component)
	): ComponentData<TComponent> | null {
		if (readonly) {
			assert(
				this.#reads.has(component) || this.#writes.has(component),
				'Component was not declared as a read dependency'
			);
		} else {
			assert(this.#writes.has(component), 'Component was not declared as a write dependency');
		}

		return this.#registry.getComponent(entityId, component, readonly);
	}
}

/**
 * Declares the component access used by an injected entity lookup.
 *
 * @typeParam T - Ordered tuple of selected descriptors or system parameters.
 */
export class EntityLookup<T extends readonly unknown[] = readonly unknown[]> implements SharedParameter<
	EntityLookupView<T>
> {
	/**
	 * Access modes or descriptors in selection order.
	 */
	public readonly accessors: AccessType[];
	/**
	 * Components or parameters that the system may read.
	 */
	public readonly reads: Set<Component>;
	/**
	 * Components or parameters that the system may mutate.
	 */
	public readonly writes: Set<Component>;

	/**
	 * Collects the component descriptors read or written by this lookup.
	 *
	 * @param accessors - Component descriptors and access wrappers declared for random access.
	 */
	constructor(accessors: readonly unknown[]) {
		const normalizedAccessors: AccessType[] = [];
		const reads = new Set<Component>();
		const writes = new Set<Component>();

		for (const raw of accessors) {
			const { access, target } = normalizeAccessor(raw);

			assert(isDataComponent(target), 'select(): only data components can be selected');

			normalizedAccessors.push(access);

			if (access === AccessType.Read) {
				if (!writes.has(target)) {
					reads.add(target);
				}
			} else {
				reads.delete(target);
				writes.add(target);
			}
		}

		this.accessors = normalizedAccessors;
		this.reads = reads;
		this.writes = writes;
	}

	/**
	 * Allows the lookup to resolve against either the authoritative or mirrored registry.
	 */
	public readonly mainThreadOnly: false = false as const;

	/**
	 * Checks the lookup's component access against another parameter.
	 *
	 * @param other - Other declaration or value being compared.
	 * @returns True when the declared component access conflicts.
	 */
	public conflictsWith(other: unknown): boolean {
		return componentAccessConflicts(this, other);
	}

	/**
	 * Creates the lookup view for the executing world.
	 *
	 * @param world - World whose registry and services resolve this operation.
	 * @returns An entity lookup with this descriptor's allowed component access.
	 */
	public resolve(world: WorldContext): EntityLookupView<T> {
		return new EntityLookupView<T>(world.registry, this.reads, this.writes);
	}
}

/**
 * Declares random access to specified components by entity ID.
 *
 * @typeParam T - Ordered tuple of selected descriptors or system parameters.
 * @param accessors - Components or read/write wrappers that the system may access.
 * @returns A system parameter that resolves to an entity lookup view.
 */
export const entityLookup = <T extends readonly unknown[] = readonly unknown[]>(...accessors: T): EntityLookup<T> =>
	new EntityLookup(accessors);
