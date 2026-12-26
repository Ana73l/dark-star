import { assert, isPromiseLike } from '@dark-star/misc';
import {
	getIndex,
	getPairRelationIndex,
	getPairTargetIndex,
	getStoredComponent,
	isAny,
	isDataComponent,
	isPair,
	isPairComponent,
	isWildcard
} from '@dark-star/entities';
import type { Component, ComponentData, ComponentId, EntityId, ReadonlyTable, Registry, TableId } from '@dark-star/entities';

import { resourcePartitionOf } from '../../resource/resource-partition';
import type { World } from '../../world/world';
import { ReactiveTrigger } from '../reactive-system';
import type { ReactiveSystem } from '../reactive-system';
import { resolveParams } from '../resolve-params';
import type { SystemParameterBindings } from '../system-parameter-bindings';

import { PartitionRunner } from './parallel/partition-runner';

/**
 * @internal
 *
 * One concrete component change that invokes a binding. A wildcard relationship
 * can produce several matches for the same transition, one per changed target.
 * The target index is stable across reuse of the table, but its generation is not.
 */
export interface ReactiveMatch {
	readonly binding: ReactiveBinding;
	readonly component: ComponentId;
	readonly targetIndex?: number;
}

/**
 * @internal
 *
 * Binds a reactive descriptor to one world's table filter, parameter instances
 * and reusable argument slots. No row or target views are captured during a move.
 */
export class ReactiveBinding {
	/** Disabled bindings ignore transitions without retaining a backlog. */
	public enabled = true;
	/** Fixed target with its generation, omitted for wildcard pairs and ordinary components. */
	public readonly target?: EntityId;

	/** @private Main registry used to rebind writable views after compaction. */
	readonly #registry: Registry;
	/** @private Live table matches. An unfiltered handler needs no query registration. */
	readonly #tables?: ReadonlySet<TableId>;
	/** @private Registered component ID or the relation ID for a pair. */
	readonly #component: ComponentId;
	/** @private Relation index shared by all concrete targets of the watched pair. */
	readonly #relation?: number;
	/** @private Whether the destination supplies the matching archetype. */
	readonly #added: boolean;
	/** @private Synchronous callback shared by the descriptor's world-local bindings. */
	readonly #invoke: ReactiveSystem['fn'];
	/** @private Reusable structural arguments followed by the resolved system parameters. */
	readonly #args: unknown[];
	/** @private Position of the optional data view in the callback argument list. */
	readonly #dataSlot?: number;
	/** @private The writable row view is rebound for each addition, including across pages. */
	#view?: ComponentData<Component>;
	/** @private Position of the optional full target ID in the callback argument list. */
	readonly #targetSlot?: number;
	/** @private Iterates an injected partition source serially on the main thread. */
	readonly #partitions?: PartitionRunner;

	/**
	 * Resolves the parameters after resources are ready and before startup spawns.
	 * System-local values and state are owned by this binding's slot in the world.
	 *
	 * @param world - Main world receiving committed changes.
	 * @param system - Descriptor in registration order.
	 * @param id - World-local index among reactive systems.
	 * @param bindings - Storage for reactive system state and local instances.
	 */
	constructor(world: World, system: ReactiveSystem, id: number, bindings: SystemParameterBindings) {
		const { component, filter, params } = system;
		const registry = world.registry;
		this.#registry = registry;
		if (filter.all.size || filter.some.size || filter.none.size) {
			this.#tables = world.queries.registerQuery(filter).tableIds;
		}
		this.#added = system.trigger === ReactiveTrigger.Added;
		this.#invoke = system.fn;

		const args: unknown[] = [undefined];
		if (this.#added && isDataComponent(component)) {
			this.#dataSlot = args.length;
			args.push(undefined);
		}

		if (isPairComponent(component)) {
			this.#component = registry.resolveComponentId(component.relation);
			this.#relation = getIndex(this.#component);
			this.#targetSlot = args.length;
			args.push(undefined);

			const target = registry.resolveComponentId(component.target);
			if (!isWildcard(target) && !isAny(target)) {
				this.target = target;
			}
		} else {
			this.#component = registry.resolveComponentId(component);
		}

		let partitionIndex: number | undefined;
		const count = params.length;
		for (let i = 0; i < count; i++) {
			if (resourcePartitionOf(params[i])) {
				assert(partitionIndex === undefined, 'A system can have only one partition source');
				partitionIndex = i;
			}
		}

		const offset = args.length;
		args.push(...resolveParams(params, world, { skipIndex: partitionIndex, system: { bindings, id } }));
		this.#args = args;
		if (partitionIndex !== undefined) {
			const partition = resourcePartitionOf(params[partitionIndex])!;
			this.#partitions = new PartitionRunner(
				this.#invoke, args, offset + partitionIndex, partition, partition.resource.resolve(world)
			);
		}
	}

	/**
	 * Appends the changes for a previously unseen table transition. Matching
	 * the filter alone cannot trigger a callback if the component was retained.
	 *
	 * @param source - Original archetype, absent on spawn.
	 * @param destination - Resulting archetype, absent on destruction.
	 * @param matches - Cached invocations in system registration order.
	 */
	public match(source: ReadonlyTable | undefined, destination: ReadonlyTable | undefined, matches: ReactiveMatch[]): void {
		const table = this.#added ? destination : source;
		if (!table || (this.#tables && !this.#tables.has(table.id))) {
			return;
		}

		const other = this.#added ? source : destination;
		if (this.#relation === undefined) {
			if (table.type.includes(this.#component) && !other?.type.includes(this.#component)) {
				matches.push({ binding: this, component: this.#component });
			}
			return;
		}

		for (const pair of table.type) {
			if (isPair(pair) && getPairRelationIndex(pair) === this.#relation && !other?.type.includes(pair)) {
				const targetIndex = getPairTargetIndex(pair);
				if (this.target === undefined || getIndex(this.target) === targetIndex) {
					matches.push({ binding: this, component: pair, targetIndex });
				}
			}
		}
	}

	/**
	 * Invokes a single match after the registry has published every row in the
	 * round. A target destroyed in the same round can already have removed a
	 * newly added pair, in which case there is no live addition to deliver.
	 *
	 * @param entity - Full ID captured during the transition.
	 * @param component - Concrete component or pair, including for wildcard matches.
	 * @param target - Full target ID captured before any possible index reuse.
	 */
	public run(entity: EntityId, component: ComponentId, target: EntityId): void {
		const args = this.#args;
		args[0] = entity;
		if (this.#dataSlot !== undefined) {
			const registry = this.#registry;
			const data = getStoredComponent(
				registry.entityIndex, registry, entity, component, false, registry.getWriteRevision(), this.#view
			);
			if (data === null) {
				return;
			}
			this.#view = data;
			args[this.#dataSlot] = data;
		} else if (this.#added && this.#targetSlot !== undefined && !this.#registry.hasComponent(entity, component)) {
			return;
		}
		if (this.#targetSlot !== undefined) {
			args[this.#targetSlot] = target;
		}

		const partitions = this.#partitions;
		if (partitions) {
			const count = partitions.prepare();
			for (let i = 0; i < count; i++) {
				assertSynchronous(partitions.run(i));
			}
		} else {
			const invoke = this.#invoke;
			assertSynchronous(invoke(...args));
		}
	}
}

/**
 * @internal
 *
 * JavaScript callers can return a promise despite the synchronous TypeScript
 * signature. Consume any rejection before failing the commit immediately.
 */
const assertSynchronous = (result: unknown): void => {
	if (isPromiseLike(result)) {
		void Promise.resolve(result).catch(() => undefined);
		assert(false, 'Reactive systems must be synchronous');
	}
};
