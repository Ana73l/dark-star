import { assert } from '@dark-star/misc';

import type { SharedParameter } from './system-parameter';
import type { WorldContext } from '../world/world';

/**
 * Descriptor for a value owned by a single system on one executing thread.
 *
 * @remarks Each system parameter slot creates its own instance when the
 * executor binds the system. The same instance is reused across calls on
 * that thread. The executor releases instances with a `dispose()` or
 * `Symbol.dispose` method during shutdown.
 *
 * @typeParam T - Value supplied to the system.
 */
export class SystemLocalParameter<T> implements SharedParameter<T> {
	/** Allows the system to execute on main and on ECS workers. */
	public readonly mainThreadOnly = false as const;
	/** Creation callback invoked during executor binding. */
	readonly #factory: () => T;

	/**
	 * Defines the creation callback for this local parameter.
	 *
	 * @param factory - Synchronous callback returning the local value.
	 */
	constructor(factory: () => T) {
		assert(typeof factory === 'function', 'SystemLocal requires a factory');
		this.#factory = factory;
	}

	/**
	 * @internal
	 *
	 * Creates the value for one system parameter binding.
	 *
	 * @returns The thread-local instance.
	 */
	public create(): T {
		return this.#factory();
	}

	/**
	 * Reports scheduling conflicts. Local instances belong exclusively to
	 * their own system's parameter slots.
	 *
	 * @param _other - Parameter being compared.
	 * @returns False because this parameter's storage is private.
	 */
	public conflictsWith(_other: unknown): boolean {
		return false;
	}

	/**
	 * System-local values require an owning system binding.
	 *
	 * @param _world - Context attempting to resolve the parameter directly.
	 * @throws Always, when called outside registered system argument binding.
	 */
	public resolve(_world: WorldContext): T {
		assert(false, 'SystemLocal must be declared as a registered system parameter');
	}
}

/**
 * Creates a system-private, thread-local value without separate resource registration.
 *
 * @remarks The factory runs during world construction, once per system
 * parameter slot on main and each ECS worker that can execute the system.
 * Reusing a descriptor in another system or parameter slot creates another
 * instance. Values remain available across invocations on the same thread.
 * Parallel jobs on different threads receive independent values, so use this
 * parameter for reusable buffers, caches, and other system-owned scratch data.
 * Use {@link SystemState} for schema-backed values that must follow a system
 * across threads.
 *
 * Return an instance with a synchronous `dispose()` or `Symbol.dispose`
 * method to release its storage during world disposal. SystemLocal parameters are
 * supported in registered systems, including query and partition systems.
 * No resource registration or access wrapper is required.
 *
 * @typeParam T - Value returned by the factory.
 * @param factory - Synchronous callback creating the local value.
 * @returns Parameter resolving the value for its owning system.
 *
 * @example
 * ```ts
 * import { SystemLocal, component, query, read, u8 } from '@dark-star/ecs';
 *
 * const UnitFaction = component({ id: u8 });
 * const countUnits = query()
 * 	.with(UnitFaction)
 * 	.select(read(UnitFaction))
 * 	.system([SystemLocal(() => new Uint32Array(256))], (rows, counts) => {
 * 		counts.fill(0);
 * 		for (const [count, factions] of rows) {
 * 			const ids = factions.id;
 * 			for (let row = 0; row < count; row++) {
 * 				counts[ids[row]]++;
 * 			}
 * 		}
 * 		// Use the totals for this tick's faction statistics.
 * 	});
 * ```
 */
export const SystemLocal = <T>(factory: () => T): SystemLocalParameter<T> =>
	new SystemLocalParameter(factory);
