import { Prefab as BasePrefab } from '@dark-star/entities';
import type {
	Component, ComponentWriteData, DirectedRelationship, PrefabComponent, WithoutComponent
} from '@dark-star/entities';

import { QueryBuilder } from './query';
import type { QuerySelector, SelectorItems } from './query';

/**
 * A spawn recipe that also provides a reusable component filter for ECS systems.
 *
 * @remarks
 * Queries match entities with all declared root components, including those created
 * independently and those with extra components. Defaults and related entities affect
 * spawning only. Add relationship filters explicitly when a system needs them.
 *
 * @typeParam T - Root descriptors in declaration order.
 */
export class Prefab<const T extends readonly Component[] = readonly Component[]> extends BasePrefab<T> {
	/**
	 * Adds a component, tag or related prefab without changing the original recipe.
	 * The returned variant retains the ECS query methods and starts with its own metadata.
	 */
	declare public with: {
		/**
		 * Adds a root component or tag. Defaults are copied when the variant is declared.
		 *
		 * @param component - A new component or tag to include on the root.
		 * @param defaults - Initial values for data fields. Unspecified fields start at zero.
		 * @returns A reusable variant that also requires this component in its queries.
		 */
		<C extends Component>(
			component: C & PrefabComponent<C>, defaults?: ComponentWriteData<NoInfer<C>>
		): Prefab<readonly [...T, C]>;

		/**
		 * Creates a separate related entity for every root, including its nested parts.
		 *
		 * @param link - Use `incoming()` to store the pair on the related entity or `outgoing()` to store it on the root.
		 * @param related - Recipe for the other endpoint. This descriptor can be selected with `from()`.
		 * @param data - Initial fields on the pair, when the relationship carries data.
		 * @returns A new recipe with the same root query. Exclusive outgoing links replace earlier targets.
		 */
		<R extends Component>(
			link: DirectedRelationship<R>, related: BasePrefab, data?: ComponentWriteData<NoInfer<R>>
		): Prefab<T>;
	};

	/**
	 * Omits a root component or tag from the new variant and discards its defaults.
	 *
	 * @param component - Descriptor already present on the root.
	 * @returns A new recipe whose queries no longer require this component.
	 */
	declare public without: <C extends Component>(component: C & T[number]) => Prefab<WithoutComponent<T, C>>;

	/** Starts a fresh query requiring every root component and tag. */
	public query(): QueryBuilder<T[number]> {
		return new QueryBuilder<T[number]>(new Set(this.components));
	}

	/**
	 * Selects data from entities matching the root component set.
	 *
	 * @param accessors - Read or write accessors in column order. Entity IDs are always readable.
	 * @returns A selector suitable for a query system or system parameter.
	 */
	public select<S extends SelectorItems>(...accessors: S): QuerySelector<S, T[number]> {
		return this.query().select(...accessors);
	}
}

/**
 * Starts an immutable ECS prefab. Register its components with the world and pass the
 * completed descriptor directly to `commands.spawn()` or `registry.createEntity()`.
 *
 * @returns An empty recipe with query and selector methods.
 */
export const prefab = (): Prefab<readonly []> => new Prefab<readonly []>();
