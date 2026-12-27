import { assert } from '@dark-star/misc';

import { isDataComponent, isEntityComponent } from './component';
import type { Component, ComponentWriteData, DescriptorMetadata, EntityComponent } from './component';
import { isPairComponent } from './relationship';
import type { DirectedRelationship, PairComponent } from './relationship';
import { isSingletonComponent, type SingletonComponent } from './singleton';
import { compilePrefab, RelationshipDirection, type PrefabLink, type SpawnDefinition } from './prefab-layout';

/** Ordinary components and tags that can belong to a reusable prefab. */
export type PrefabComponent<C extends Component> =
	C extends EntityComponent | SingletonComponent<any> | Pick<PairComponent, 'dataComponent'> | ((...args: any[]) => unknown)
		? never
		: C;

/** Component tuple left after a variant drops one component. */
export type WithoutComponent<T extends readonly Component[], C extends Component> =
	number extends T['length'] ? T :
	T extends readonly [infer Head extends Component, ...infer Tail extends Component[]]
		? Head extends C ? readonly [...Tail] : readonly [Head, ...WithoutComponent<Tail, C>]
		: readonly [];

/**
 * An immutable recipe for creating entities with independent component data.
 *
 * @remarks
 * Each declaration returns a new descriptor. Reuse descriptors across spawns so the registry
 * can reuse its column mappings. Component defaults are copied at declaration time, and
 * variants start with empty descriptive metadata. Apply `.meta()` last when naming a variant.
 *
 * @typeParam T - Components and tags on the root entity, in declaration order.
 */
export class Prefab<const T extends readonly Component[] = readonly Component[]> implements DescriptorMetadata {
	/** @private Root components, excluding links whose targets only exist at spawn time. */
	#components = Object.freeze([]) as unknown as T;
	/** @private Sparse defaults indexed by the root component tuple. */
	#defaults?: readonly (ComponentWriteData<any> | undefined)[];
	/** @private One declaration per related instance, including repeated parts. */
	#links?: readonly PrefabLink[];
	/** @private Descriptive fields local to this variant. */
	#metadata?: Partial<DescriptorMetadata>;
	/** @private Shared world-independent layout, compiled only when first spawned. */
	#layout?: SpawnDefinition;

	/** Creates an empty descriptor. Use {@link prefab} to infer an empty component tuple. */
	constructor() {
		Object.freeze(this);
	}

	/** Root components used for query matching. Related entities have their own sets. */
	public get components(): T {
		return this.#components;
	}

	/** Stable name supplied by the author for tools and diagnostics. */
	public get name(): string | undefined {
		return this.#metadata?.name;
	}

	/** Human-readable label supplied for this particular variant. */
	public get displayName(): string | undefined {
		return this.#metadata?.displayName;
	}

	/** Purpose of this particular variant. */
	public get description(): string | undefined {
		return this.#metadata?.description;
	}

	/** @internal Compiled spawn columns and placement order shared by registries and command buffers. */
	public get layout(): SpawnDefinition {
		return this.#layout ??= compilePrefab(this, value => value.#links, value => value.#defaults);
	}

	/**
	 * Adds one component or tag to the root. Omitted fields start at zero.
	 *
	 * @param component - A component or tag registered in the destination world.
	 * @param defaults - Initial field values copied before each spawn initializer runs.
	 * @returns A new prefab containing the additional component.
	 * @throws If the component is already present or requires a world-specific target.
	 */
	public with<C extends Component>(
		component: C & PrefabComponent<C>, defaults?: ComponentWriteData<NoInfer<C>>
	): Prefab<readonly [...T, C]>;
	/**
	 * Creates a new related entity for each instance of the containing prefab.
	 *
	 * @remarks
	 * Incoming pairs live on the new entity. Outgoing pairs live on the containing entity.
	 * Repeating an exclusive outgoing relationship replaces its previous declaration.
	 * Each other declaration creates a separate entity, even when it reuses a descriptor.
	 *
	 * @param link - Relationship with explicit direction relative to this entity.
	 * @param related - Recipe for the other endpoint, including any nested parts.
	 * @param data - Initial fields on the relationship pair.
	 * @returns A new prefab whose root component tuple is unchanged.
	 */
	public with<R extends Component>(
		link: DirectedRelationship<R>, related: Prefab, data?: ComponentWriteData<NoInfer<R>>
	): Prefab<T>;
	public with(
		item: Component | DirectedRelationship, value?: ComponentWriteData<any> | Prefab, data?: ComponentWriteData<any>
	): Prefab {
		if ('relationship' in item) {
			assert(value instanceof Prefab, 'A directed relationship requires a related prefab');
			const { direction, relationship } = item;
			const links = this.#links?.slice() ?? [];
			const link = Object.freeze({ direction, relationship, related: value, data: snapshot(relationship, data) });
			const replaced = direction === RelationshipDirection.Outgoing && relationship.isExclusive
				? links.findIndex(other => other.direction === direction && other.relationship === relationship)
				: -1;
			if (replaced < 0) {
				links.push(link);
			} else {
				links[replaced] = link;
			}

			return this.#derive(this.#components, this.#defaults, Object.freeze(links));
		}

		assert(typeof item !== 'function' && !isPairComponent(item) && !isSingletonComponent(item) &&
			!isEntityComponent(item), 'Expected a component, tag or explicitly directed relationship');
		assert(!(value instanceof Prefab), 'Related prefabs require an explicitly directed relationship');
		assert(!this.#components.includes(item), 'A prefab cannot contain duplicate components');
		const components = Object.freeze([...this.#components, item]);
		let defaults = this.#defaults;
		if (value !== undefined) {
			const next = defaults?.slice() ?? [];
			next[this.#components.length] = snapshot(item, value);
			defaults = Object.freeze(next);
		}

		return this.#derive(components, defaults, this.#links);
	}

	/**
	 * Changes the initial values of a component already declared on the root.
	 *
	 * @param component - Data component to update.
	 * @param patch - Fields to replace. Unspecified fields retain their previous defaults.
	 * @returns A new variant that leaves existing entities and the original prefab unchanged.
	 */
	public set<C extends T[number]>(component: C, patch: ComponentWriteData<NoInfer<C>>): this {
		const index = this.#components.indexOf(component);
		assert(index >= 0 && isDataComponent(component), 'Expected a data component on the prefab');
		const defaults = this.#defaults?.slice() ?? [];
		defaults[index] = Object.freeze({ ...defaults[index], ...patch });

		return this.#derive(this.#components, Object.freeze(defaults), this.#links) as this;
	}

	/**
	 * Omits one component or tag and any defaults associated with it.
	 *
	 * @param component - Descriptor belonging to the root.
	 * @returns A new variant with the remaining components in their original order.
	 */
	public without<C extends Component>(component: C & T[number]): Prefab<WithoutComponent<T, C>> {
		const index = this.#components.indexOf(component);
		assert(index >= 0, 'Cannot remove a component absent from the prefab');
		const components = this.#components.slice();
		const defaults = this.#defaults?.slice();
		components.splice(index, 1);
		defaults?.splice(index, 1);

		const values = defaults?.some(Boolean) ? Object.freeze(defaults) : undefined;

		return this.#derive(Object.freeze(components), values, this.#links) as Prefab<WithoutComponent<T, C>>;
	}

	/**
	 * Names or describes this recipe without changing its component values.
	 *
	 * @param patch - Descriptive fields for the resulting descriptor. Omitted fields survive repeated metadata calls.
	 * @returns A distinct descriptor. Composition operations on it start with fresh metadata.
	 */
	public meta(patch: Partial<DescriptorMetadata>): this {
		assert(patch.name === undefined || (typeof patch.name === 'string' && patch.name.trim().length > 0),
			'Prefab name must be a non-blank string');
		const variant = this.#derive(this.#components, this.#defaults, this.#links);
		variant.#metadata = Object.freeze({ ...this.#metadata, ...patch });

		return variant as this;
	}

	/**
	 * @private
	 *
	 * Preserves the concrete descriptor class so ECS variants retain query methods.
	 * Unchanged frozen arrays are shared across branches of the declaration.
	 */
	#derive<U extends readonly Component[]>(
		components: U, defaults?: readonly (ComponentWriteData<any> | undefined)[], links?: readonly PrefabLink[]
	): Prefab<U> {
		const result = new (this.constructor as typeof Prefab)<U>();
		result.#components = components;
		result.#defaults = defaults;
		result.#links = links;

		return result;
	}
}

/** @internal Copies user-supplied scalar fields before they can be changed by the caller. */
const snapshot = (component: Component, data?: ComponentWriteData<any>): ComponentWriteData<any> | undefined => {
	if (data === undefined) {
		return;
	}

	assert(isDataComponent(component), 'Tags cannot have default values');
	return Object.freeze({ ...data });
};

/**
 * Starts a reusable recipe for one root entity and any related entities.
 *
 * @example
 * ```ts
 * const Goblin = prefab()
 * 	.with(Position)
 * 	.with(Health, { current: 100, max: 100 });
 * ```
 *
 * @returns An empty immutable descriptor. Register its components with each world before spawning.
 */
export const prefab = (): Prefab<readonly []> => new Prefab<readonly []>();
