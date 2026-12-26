import { assert } from '@dark-star/misc';
import { isEntityComponent, SingletonComponent } from '@dark-star/entities';
import type { Component, ComponentData, DescriptorMetadata, EntityId, PairComponent, QueryFilter } from '@dark-star/entities';

import { write } from '../access';
import type { WriteAccess } from '../access';

import type { ParametersOf, ValidSystemParameters } from './system';
import type { SystemParameter, SystemParameters } from './system-parameter';

/**
 * @internal
 *
 * Selects the side of a structural transition that must match the query.
 */
export const ReactiveTrigger = {
	Added: 0,
	Removed: 1
} as const;

/** @internal Structural operation watched by a reactive system. */
export type ReactiveTrigger = (typeof ReactiveTrigger)[keyof typeof ReactiveTrigger];

/**
 * Parameters accepted after the entity, optional component view and relationship target.
 * A bare singleton supplies its writable view. An explicit read access keeps the view read-only.
 */
export type ReactiveParameters = readonly (SystemParameter<any> | SingletonComponent<any>)[];

/**
 * Maps each bare singleton to its writable access descriptor while preserving
 * the other parameters. Applying {@link ParametersOf} to this tuple gives the
 * injected portion of a reactive callback's arguments.
 *
 * @typeParam T - Parameters declared between the watched component and callback.
 */
export type NormalizedReactiveParameters<T extends ReactiveParameters> = {
	[K in keyof T]: T[K] extends SingletonComponent<any> ? WriteAccess<T[K]> : Extract<T[K], SystemParameter<any>>
};

/**
 * Checks the extra parameters of a reactive callback while preserving their
 * order and the access mode of each explicit read or write.
 *
 * @typeParam T - Tuple supplied to `added()` or `removed()`.
 */
export type ValidReactiveParameters<T extends ReactiveParameters> = T & (
	NormalizedReactiveParameters<T> extends ValidSystemParameters<NormalizedReactiveParameters<T>> ? unknown : never
);

/**
 * A main-thread callback that must finish before the next change is delivered.
 * Return values are ignored, and returning a promise is an error because row
 * views and argument slots are reused immediately after the call.
 *
 * @typeParam Args - Arguments for one addition or removal.
 * @typeParam Result - Inferred callback result, checked for asynchronous work.
 */
export type ReactiveCallback<Args extends unknown[], Result> = (
	...args: Args
) => Result & (Result extends PromiseLike<unknown> ? never : unknown);

/**
 * Arguments passed for a single addition. Tags have no data argument. A pair
 * supplies the full target ID after its data, including the target generation.
 *
 * @typeParam C - Watched component or relationship pair.
 * @typeParam T - Additional parameters in declaration order.
 */
export type AddedArguments<C extends Component, T extends ReactiveParameters = []> = [
	entity: EntityId,
	...data: [ComponentData<C>] extends [never] ? [] : [data: ComponentData<C>],
	...target: C extends PairComponent<infer R, infer Target> ? [target: EntityId] : [],
	...params: ParametersOf<NormalizedReactiveParameters<T>>
];

/**
 * Arguments passed for a single removal. The previous row may have been reused
 * by the time the callback runs, so only IDs and injected parameters are available.
 *
 * @typeParam C - Watched component or relationship pair.
 * @typeParam T - Additional parameters in declaration order.
 */
export type RemovedArguments<C extends Component, T extends ReactiveParameters = []> = [
	entity: EntityId,
	...target: C extends PairComponent<infer R, infer Target> ? [target: EntityId] : [],
	...params: ParametersOf<NormalizedReactiveParameters<T>>
];

/**
 * Responds to a component entering or leaving an entity during a command commit.
 *
 * @remarks
 * Create a descriptor with {@link QueryBuilder.added} or {@link QueryBuilder.removed}
 * and register it with {@link WorldBuilder.registerSystem}. Callbacks run synchronously
 * on the main thread once the current round of edits has finished. Commands recorded
 * by these callbacks take effect in the next round of the same commit.
 *
 * The descriptor can be shared by multiple worlds. Each world owns its resolved
 * parameters, enabled state and pending invocations.
 */
export class ReactiveSystem implements DescriptorMetadata {
	/** Structural filter applied to the destination on addition and the source on removal. */
	public readonly filter: QueryFilter;
	/** Component or pair whose presence must change. */
	public readonly component: Component;
	/** Additional system parameters, in callback argument order. */
	public readonly params: SystemParameters;
	/** @internal Transition watched by this descriptor. */
	public readonly trigger: ReactiveTrigger;
	/** @internal Synchronous callback invoked with arguments bound by the main world. */
	public readonly fn: (...args: any[]) => void;

	#name?: string;
	#displayName?: string;
	#description?: string;

	/**
	 * @internal
	 *
	 * Captures a query's filter and normalizes singleton parameters once, before
	 * any world has to bind this descriptor.
	 */
	constructor(
		filter: QueryFilter,
		component: Component,
		trigger: ReactiveTrigger,
		params: ReactiveParameters,
		fn: (...args: any[]) => void
	) {
		assert(
			!isEntityComponent(component) && !(component instanceof SingletonComponent),
			'Reactive systems require a component, tag or relationship pair'
		);
		assert(typeof fn === 'function', 'A reactive system requires a callback');

		this.filter = filter;
		this.component = component;
		this.trigger = trigger;
		this.params = params.map((param) => param instanceof SingletonComponent ? write(param) : param);
		this.fn = fn;
	}

	/** Optional name for diagnostics and inspection. */
	public get name(): string | undefined {
		return this.#name;
	}

	/** Human-readable label for tools. */
	public get displayName(): string | undefined {
		return this.#displayName;
	}

	/** Optional explanation of the change this system handles. */
	public get description(): string | undefined {
		return this.#description;
	}

	/**
	 * Updates the supplied fields without changing the descriptor's identity.
	 *
	 * @param patch - Fields to update. An explicit `undefined` clears a field.
	 * @returns This descriptor for chaining.
	 */
	public meta(patch: Partial<DescriptorMetadata>): this {
		if ('name' in patch) {
			const { name } = patch;
			assert(
				name === undefined || (typeof name === 'string' && name.trim().length > 0),
				'System name must be a non-blank string'
			);
			this.#name = name;
		}
		if ('displayName' in patch) {
			this.#displayName = patch.displayName;
		}
		if ('description' in patch) {
			this.#description = patch.description;
		}

		return this;
	}
}
