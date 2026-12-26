import { assert } from '@dark-star/misc';
import { NIL_ID, NIL_TABLE_ID } from '@dark-star/entities';
import type { EntityId, ReadonlyTable, Registry, TableId, TableTransitionRecorder } from '@dark-star/entities';

import type { CommandStream } from '../../commands/command-stream';
import type { World } from '../../world/world';
import type { ReactiveSystem } from '../reactive-system';
import { SystemParameterBindings } from '../system-parameter-bindings';

import { ReactiveBinding } from './reactive-binding';
import type { ReactiveMatch } from './reactive-binding';

/** @internal Caps feedback chains before a cyclic sequence can hang a commit. */
const MAX_COMMIT_ROUNDS = 64;
/** @internal Initial number of matching callbacks stored by a world with reactive systems. */
const INITIAL_QUEUE_CAPACITY = 64;
/** @internal Geometric growth keeps repeated large spawn batches allocation-free after warmup. */
const QUEUE_GROWTH_FACTOR = 2;

/**
 * @internal
 *
 * Collects component transitions and dispatches their callbacks on the main
 * thread. Each round finishes all structural writes before the first callback
 * runs. Follow-up commands reuse the cleared stream, keeping worker publication
 * outside the loop.
 */
export class ReactiveExecutor implements Disposable, TableTransitionRecorder {
	/** @private The authoritative registry. Worker registries never collect changes. */
	readonly #registry: Registry;
	/** @private Main-thread state slots, independent of scheduled worker system indices. */
	readonly #bindings: SystemParameterBindings;
	/** @private Iteration order is the builder's registration order. */
	readonly #systems = new Map<ReactiveSystem, ReactiveBinding>();
	/** @private Transition plans keyed by source and destination, including empty plans. */
	readonly #plans = new Map<TableId, Map<TableId, ReactiveMatch[]>>();
	/** @private Last source table, absent for spawns. */
	#source?: ReadonlyTable;
	/** @private Last destination table, absent for destructions. */
	#destination?: ReadonlyTable;
	/** @private Cached plan for consecutive rows following the same table edge. */
	#matches?: ReactiveMatch[];
	/** @private Enabled matches in registration order for the current batch. */
	readonly #batchMatches: ReactiveMatch[] = [];
	/** @private Target IDs resolved once per match while their generations are still live. */
	readonly #batchTargets: EntityId[] = [];

	/** @private Reusable queue of plan references and full IDs, never row locations. */
	readonly #queue = new Array<ReactiveMatch>(INITIAL_QUEUE_CAPACITY);
	/** @private Source entity IDs in invocation order, preserved across row compaction. */
	#entities = new BigUint64Array(INITIAL_QUEUE_CAPACITY);
	/** @private Full target IDs for pairs, or NIL_ID for ordinary components. */
	#targets = new BigUint64Array(INITIAL_QUEUE_CAPACITY);
	/** @private Length of the populated prefix of the queue for the current round. */
	#count = 0;
	/** @private Prevents a callback from flushing the stream while its round is still being delivered. */
	#running = false;

	/**
	 * Allocates world-local parameter storage. Binding waits until resource
	 * initialization is complete so descriptors can resolve their dependencies.
	 *
	 * @param registry - Storage to observe during command application.
	 * @param systems - Reactive descriptors in builder registration order.
	 */
	constructor(registry: Registry, systems: readonly ReactiveSystem[]) {
		this.#registry = registry;
		this.#bindings = SystemParameterBindings.allocate(systems, false);
	}

	/**
	 * Resolves callbacks once before startup commands are committed.
	 *
	 * @param world - Main world whose services are injected into callbacks.
	 * @param systems - Same descriptor order used to allocate the state slots.
	 */
	public bind(world: World, systems: readonly ReactiveSystem[]): void {
		const count = systems.length;
		for (let i = 0; i < count; i++) {
			const system = systems[i];
			this.#systems.set(system, new ReactiveBinding(world, system, i, this.#bindings));
		}
	}

	/**
	 * Changes future delivery without invalidating the cached table matches.
	 * Disabled callbacks never accumulate pending work for a later replay.
	 *
	 * @param system - Descriptor registered with this world.
	 * @param enabled - Whether to collect and dispatch matches.
	 */
	public setEnabled(system: ReactiveSystem, enabled: boolean): void {
		const binding = this.#systems.get(system);
		assert(binding, 'Reactive system is not registered in this world');
		binding.enabled = enabled;
	}

	/**
	 * Drains a commit synchronously, including any commands queued by callbacks.
	 * A failed round discards pending invocations and follow-up commands. Changes
	 * already applied to the registry remain visible.
	 *
	 * @param stream - Main command stream after merging any worker edits.
	 * @throws When a callback attempts a nested commit or the round limit is exceeded.
	 */
	public apply(stream: CommandStream): void {
		assert(!this.#running, 'Cannot commit recursively from a reactive system');
		this.#running = true;
		try {
			let round = 0;
			while (stream.length) {
				assert(round < MAX_COMMIT_ROUNDS, 'Reactive system commit round limit exceeded');
				round++;
				stream.flush(this.#registry, this);

				const count = this.#count;
				for (let i = 0; i < count; i++) {
					const { binding, component } = this.#queue[i];
					if (binding.enabled) {
						binding.run(this.#entities[i], component, this.#targets[i]);
					}
				}
				this.#count = 0;
			}
		} finally {
			this.#running = false;
			this.#count = 0;
			if (stream.length) {
				stream.clear();
			}
		}
	}

	/**
	 * Records a single change without creating a one-element batch. The entity
	 * can move again before delivery, so the queue only retains full IDs.
	 *
	 * @param entity - Entity that changed archetypes.
	 * @param source - Original archetype, absent on spawn.
	 * @param destination - Resulting archetype, absent on destruction.
	 */
	public record(entity: EntityId, source?: ReadonlyTable, destination?: ReadonlyTable): void {
		const matches = this.#matchesFor(source, destination);
		const length = matches.length;
		for (let i = 0; i < length; i++) {
			const match = matches[i];
			const target = this.#resolveTarget(match);
			if (target === undefined) {
				continue;
			}

			if (this.#count === this.#entities.length) {
				this.#grow(this.#count + 1);
			}
			const index = this.#count++;
			this.#queue[index] = match;
			this.#entities[index] = entity;
			this.#targets[index] = target;
		}
	}

	/**
	 * Records a contiguous group of identical table transitions. A batch that
	 * matches no enabled systems returns without reading its entity IDs.
	 *
	 * @remarks Every row of an archetype has the same relationship pairs. Resolve
	 * the live targets once, then reserve space for exactly the invocations that
	 * will be queued. Keep entities in registry order and matches in registration
	 * order so callbacks observe the same sequence as individual transitions.
	 *
	 * @param ids - Borrowed ID column or registry scratch array.
	 * @param start - First changed index, inclusive.
	 * @param end - First index past the changed range.
	 * @param source - Original archetype, absent on spawn.
	 * @param destination - Resulting archetype, absent on destruction.
	 */
	public recordBatch(
		ids: ArrayLike<EntityId>,
		start: number,
		end: number,
		source?: ReadonlyTable,
		destination?: ReadonlyTable
	): void {
		const matches = this.#matchesFor(source, destination);
		const length = matches.length;
		if (!length) {
			return;
		}

		const active = this.#batchMatches;
		const resolved = this.#batchTargets;
		let count = 0;
		for (let i = 0; i < length; i++) {
			const match = matches[i];
			const target = this.#resolveTarget(match);
			if (target !== undefined) {
				active[count] = match;
				resolved[count] = target;
				count++;
			}
		}
		if (!count) {
			return;
		}

		let next = this.#count;
		const required = next + (end - start) * count;
		if (required > this.#entities.length) {
			this.#grow(required);
		}

		const queue = this.#queue;
		const entities = this.#entities;
		const targets = this.#targets;
		if (count === 1) {
			const match = active[0];
			const target = resolved[0];
			for (let row = start; row < end; row++) {
				queue[next] = match;
				entities[next] = ids[row];
				targets[next] = target;
				next++;
			}
		} else {
			for (let row = start; row < end; row++) {
				const entity = ids[row];
				for (let i = 0; i < count; i++) {
					queue[next] = active[i];
					entities[next] = entity;
					targets[next] = resolved[i];
					next++;
				}
			}
		}
		this.#count = next;
	}

	/** Releases parameter instances and cached descriptors without synthesizing removals. */
	public dispose(): void {
		this.#plans.clear();
		this.#systems.clear();
		this.#queue.length = 0;
		this.#batchMatches.length = 0;
		this.#batchTargets.length = 0;
		this.#matches = undefined;
		this.#source = undefined;
		this.#destination = undefined;
		this.#bindings.dispose();
	}

	/** Releases the same per-world storage as {@link dispose}. */
	public [Symbol.dispose](): void {
		this.dispose();
	}

	/**
	 * @private
	 *
	 * Resolves the current generation of a relationship target. A fixed target
	 * must still have its original generation even when a new entity has reused
	 * its index and the table transition is already cached.
	 *
	 * @param match - Cached match for a concrete component or pair.
	 * @returns The target ID, NIL_ID for ordinary components, or undefined to skip delivery.
	 */
	#resolveTarget(match: ReactiveMatch): EntityId | undefined {
		const binding = match.binding;
		if (!binding.enabled) {
			return undefined;
		}
		if (match.targetIndex === undefined) {
			return NIL_ID;
		}

		const target = this.#registry.entityIndex.resolveId(match.targetIndex);
		return binding.target === undefined || binding.target === target ? target : undefined;
	}

	/**
	 * @private
	 *
	 * Reuses the last plan across consecutive rows and pages with the same
	 * source and destination, including when that plan contains no matches.
	 */
	#matchesFor(source?: ReadonlyTable, destination?: ReadonlyTable): readonly ReactiveMatch[] {
		if (source !== this.#source || destination !== this.#destination || !this.#matches) {
			this.#source = source;
			this.#destination = destination;
			this.#matches = this.#plan(source, destination);
		}

		return this.#matches;
	}

	/**
	 * @private
	 *
	 * Resolves an archetype transition once, even when no systems match.
	 * The absent side of a spawn or destruction uses the reserved table ID.
	 */
	#plan(source?: ReadonlyTable, destination?: ReadonlyTable): ReactiveMatch[] {
		const from = source?.id ?? NIL_TABLE_ID;
		const to = destination?.id ?? NIL_TABLE_ID;
		let edges = this.#plans.get(from);
		if (!edges) {
			edges = new Map();
			this.#plans.set(from, edges);
		}

		let matches = edges.get(to);
		if (!matches) {
			matches = [];
			for (const system of this.#systems.values()) {
				system.match(source, destination, matches);
			}
			edges.set(to, matches);
		}

		return matches;
	}

	/**
	 * @private
	 *
	 * Extends all queue columns together. A large batch can cross several
	 * capacity thresholds while requiring only one allocation per ID column.
	 *
	 * @param required - Total queue length after recording this change or batch.
	 */
	#grow(required: number): void {
		let capacity = this.#entities.length * QUEUE_GROWTH_FACTOR;
		while (capacity < required) {
			capacity *= QUEUE_GROWTH_FACTOR;
		}

		const entities = new BigUint64Array(capacity);
		const targets = new BigUint64Array(capacity);
		entities.set(this.#entities.subarray(0, this.#count));
		targets.set(this.#targets.subarray(0, this.#count));
		this.#queue.length = capacity;
		this.#entities = entities;
		this.#targets = targets;
	}
}
