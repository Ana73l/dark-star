import { assert } from '@dark-star/misc';
import { SingletonComponent } from '@dark-star/entities';
import type { DescriptorMetadata } from '@dark-star/entities';

import { AccessType, isAccess } from '../access';
import type { Access } from '../access';
import type { QuerySelector } from '../query/query-selector';
import { resourcePartitionOf } from '../resource/resource-partition';
import type { World } from '../world/world';

import { isComponentAccess } from './component-access';
import type { SharedParameter, SystemParameter, SystemParameters } from './system-parameter';
import { isSystemParameter } from './system-parameter';
import { parametersConflict } from './system-schedule';
import { isWritableSystemState } from './system-state';

/**
 * @internal
 *
 * Maps one declared parameter to the value received by a system callback.
 *
 * @typeParam T - One parameter declaration from a system tuple.
 */
type ParameterResult<T> = T extends SystemParameter<infer TResolved> ? TResolved : never;

/**
 * @internal
 *
 * Parameter target that may support resolution for an explicit read or write mode.
 */
type SystemAccessTarget =
    | SingletonComponent<any>
    | { 
    	/**
    	 * Resolves the target using its default access.
    	 *
    	 * @param world - World whose registry and services resolve this operation.
    	 * @returns The world-local argument.
    	 */
    	resolve(world: World): unknown }
    | { 
    	/**
    	 * Resolves the target using an explicit read or write mode.
    	 *
    	 * @param access - The declared read or write access mode.
    	 * @param world - World whose registry and services resolve this operation.
    	 * @returns The world-local argument for the declared access.
    	 */
    	resolveAccess(access: AccessType, world: World): unknown };

/**
 * @internal
 *
 * Checks that a declaration resolves directly or through a supported access wrapper.
 *
 * @typeParam T - Candidate declaration to validate.
 */
type ValidSystemParameter<T> = T extends Access<infer Target> ? ([Target] extends [SystemAccessTarget] ? T : never) : T;

/**
 * Rejects parameters that cannot be resolved as system arguments.
 *
 * @typeParam T - Ordered tuple of parameter descriptors.
 */
export type ValidSystemParameters<T extends SystemParameters> = T & {
    [K in keyof T]: ValidSystemParameter<T[K]>;
};

/**
 * Callback receiving the resolved values of its declared parameter tuple.
 *
 * @typeParam T - Input type used to determine the resulting data or descriptor type.
 * @param args - Resolved values in declaration order.
 * @returns Completion of the callback, with a promise for asynchronous work.
 */
export type SystemFunction<T extends readonly any[] = readonly any[]> = (
    ...args: ParametersOf<T>
) => void | Promise<void>;

/**
 * Resolves a parameter tuple to the argument types expected by the callback.
 *
 * @typeParam T - Tuple of declarations before argument resolution.
 */
export type ParametersOf<T extends readonly any[]> = {
    [K in keyof T]: ParameterResult<T[K]>;
};

/**
 * @internal
 *
 * Checks whether the declared parameters allow worker placement.
 *
 * @param params - System parameter declarations or bound arguments in order.
 * @returns True when the parameter list permits execution on a worker.
 */
const canBeThreaded = (params: readonly unknown[]): boolean => {
	for (const param of params) {
		const accessor = isAccess(param);
		const target = accessor ? param.target : param;

		if (accessor && target instanceof SingletonComponent) {
			continue;
		}

		if (!isSystemParameter(target) || target.mainThreadOnly) {
			return false;
		}
	}

	return true;
};

/**
 * Descriptor for a callback, its parameter accesses, and its scheduling controls.
 *
 * @typeParam T - Ordered tuple of parameter descriptors.
 */
export class System<T extends SystemParameters = SystemParameters> {
    /**
     * System parameter declarations or bound arguments in order.
     */
    public readonly params: T;
    /**
     * Callback invoked with the bound system parameters.
     */
    public readonly fn: SystemFunction<T>;

	#name?: string;
	#displayName?: string;
	#description?: string;

    /**
     * @private
     *
     * Current placement eligibility after checking parameters and any main-thread restriction.
     */
    #canRunInWorker: boolean;
	/**
	 * @private
	 *
	 * Whether partitioned resource execution was requested for this descriptor.
	 */
	#parallel = false;
    /**
     * @private
     *
     * Configured seconds between eligible invocations, or zero for tick-based scheduling.
     */
    #intervalSeconds: number = 0;
    /**
     * @private
     *
     * Configured ticks between invocations, or zero for elapsed-time scheduling.
     */
    #tickRate: number = 1;
    /**
     * @private
     *
     * Systems ordered to follow this system.
     */
    #before: Set<System> = new Set();
    /**
     * @private
     *
     * Systems ordered to precede this system.
     */
    #after: Set<System> = new Set();

    /**
     * Stores a system callback and determines its initial worker eligibility.
     *
     * @param params - System parameter declarations or bound arguments in order.
     * @param fn - Callback invoked with the bound system parameters.
     */
    constructor(params: ValidSystemParameters<T>, fn: SystemFunction<T>) {
        this.params = params;
        this.fn = fn;

        this.#canRunInWorker = canBeThreaded(this.params);
    }

	public get name(): string | undefined {
		return this.#name;
	}

	public get displayName(): string | undefined {
		return this.#displayName;
	}

	public get description(): string | undefined {
		return this.#description;
	}

	/**
	 * Updates the supplied metadata fields and returns this system for chaining.
	 *
	 * @remarks Registration and ordering use the system descriptor itself.
	 * @param patch - Fields to update. An explicit `undefined` clears a field.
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

    /**
     * Reports whether this system can resolve all arguments on a worker.
     *
     * @returns True when its current placement allows worker execution.
     */
    get canRunInWorker(): boolean {
        return this.#canRunInWorker;
    }

    /**
     * Reports the configured elapsed-time interval.
     *
     * @returns Seconds between eligible runs, or zero when using a tick rate.
     */
    get intervalSeconds(): number {
        return this.#intervalSeconds;
    }

    /**
     * Reports the configured execution interval in ticks.
     *
     * @returns Number of ticks per run, or zero when using an elapsed-time interval.
     */
    get tickRate(): number {
        return this.#tickRate;
    }

    /**
     * Exposes dependencies that must run before this system's successors.
     *
     * @returns Systems that are ordered after this system.
     */
    get beforeSystems(): ReadonlySet<System> {
        return this.#before;
    }

    /**
     * Exposes dependencies that must complete before this system runs.
     *
     * @returns Systems ordered before this system.
     */
    get afterSystems(): ReadonlySet<System> {
        return this.#after;
    }

	/**
	 * Whether the system is eligible to distribute work after `.parallel()` is requested.
	 * A local world or a single active region can still execute the invocation on main.
	 *
	 * @returns True when parallel execution was requested and worker placement is available.
	 */
    get isParallel(): boolean {
		return this.#parallel && this.canRunInWorker;
    }

	/**
	 * Requests parallel execution over this system's resource partitions.
	 *
	 * @remarks
	 * The resource supplies the active regions and the executor distributes them. The
	 * parameter's position only determines the argument slot. Other resource inputs
	 * in a worker-capable system declare stable read access. Writable system state
	 * keeps region invocations together to protect the system's shared state row.
	 *
	 * @returns This system for chaining with scheduling options.
	 */
	public parallel(): this {
		this.#parallel = this.params.some(resourcePartitionOf) && !this.params.some(isWritableSystemState);

		return this;
	}

    /**
     * Restricts this descriptor to main-thread execution.
     *
     * @returns This system descriptor.
     */
    public forceOnMainThread(): this {
        this.#canRunInWorker = false;

        return this;
    }

    /**
     * Sets an elapsed-time interval and takes precedence over the tick rate when positive.
     *
     * @throws If seconds is negative or nonfinite.
     * @param seconds - Finite nonnegative interval in seconds. Zero disables elapsed-time gating.
     * @returns This system descriptor.
     */
    public interval(seconds: number): this {
        assert(Number.isFinite(seconds), 'Interval must be a finite number');
        assert(seconds >= 0, 'Interval must be >= 0');

        const value = Math.max(0, seconds);
        this.#intervalSeconds = value;

        if (value > 0) {
            this.#tickRate = 0;
        } else if (this.#tickRate === 0) {
            this.#tickRate = 1;
        }

        return this;
    }

    /**
     * Schedules this system every specified number of ticks.
     *
     * @throws If ticks is nonfinite or less than one.
     * @param ticks - Finite interval of at least one tick. Fractional values are rounded down.
     * @returns This system descriptor.
     */
    public rate(ticks: number): this {
        assert(Number.isFinite(ticks), 'Tick rate must be a finite number');
        assert(ticks >= 1, 'Tick rate must be >= 1');

        this.#tickRate = Math.floor(ticks);
        this.#intervalSeconds = 0;

        return this;
    }

    /**
     * Orders this system before the supplied systems.
     *
     * @throws If a supplied system is already ordered in the opposite direction.
     * @param others - Systems that must follow this one. Self references are ignored.
     * @returns This system descriptor.
     */
    public before(...others: System[]): this {
        for (const other of others) {
            if (other === this) {
                continue;
            }

            assert(!this.#after.has(other), 'System cannot be both before and after the same system');
            assert(!other.#after.has(this), 'System cannot be both before and after the same system');

            this.#before.add(other);
            other.#after.add(this);
        }

        return this;
    }

    /**
     * Orders this system after the supplied systems.
     *
     * @throws If a supplied system is already ordered in the opposite direction.
     * @param others - Systems that must precede this one. Self references are ignored.
     * @returns This system descriptor.
     */
    public after(...others: System[]): this {
        for (const other of others) {
            if (other === this) {
                continue;
            }

            assert(!this.#before.has(other), 'System cannot be both before and after the same system');
            assert(!other.#before.has(this), 'System cannot be both before and after the same system');

            this.#after.add(other);
            other.#before.add(this);
        }

        return this;
    }
}

/**
 * System whose first argument is a resolved query that may be split into page shards.
 *
 * @typeParam TSelection - Selection of component columns in result order.
 * @typeParam TParams - Ordered tuple of injected parameters.
 */
export class QuerySystem<
    TSelection extends Pick<QuerySelector, 'filter' | 'layout' | 'supportsPageSharding'> & SharedParameter<unknown>,
    TParams extends SystemParameters = SystemParameters
> extends System<[TSelection, ...TParams]> {
    /**
     * @private
     *
     * Whether this descriptor has requested query-page sharding.
     */
    #parallel: boolean = false;

    /**
     * Binds the primary query and the additional parameters to the callback.
     *
     * @param selector - Primary query supplying the callback's first argument.
     * @param params - Additional parameter descriptors in callback order.
     * @param fn - Callback receiving the query followed by the resolved parameters.
     */
    constructor(
        selector: TSelection,
        params: ValidSystemParameters<TParams>,
        fn: SystemFunction<[TSelection, ...TParams]>
    ) {
        super([selector, ...params] as ValidSystemParameters<[TSelection, ...TParams]>, fn);
    }

    /**
     * @override
     * Whether the primary query can be sharded after `.parallel()` is requested.
     *
     * @returns True when query sharding is enabled and the system is worker-capable.
     */
    public override get isParallel(): boolean {
		return this.#parallel && this.canRunInWorker;
    }

	/**
	 * @override
	 * Requests page sharding for the primary query.
	 *
	 * @remarks
	 * The executor computes page boundaries internally. The system retains full-query
	 * execution when thread placement, the query shape, or additional parameter accesses
	 * prevent disjoint shards. Writable system state prevents concurrent shards,
	 * while readonly state and thread-local values can be used by every job.
	 *
	 * @returns This system for chaining with scheduling options.
	 */
	public override parallel(): this {
		if (!this.canRunInWorker || !this.params[0].supportsPageSharding) {
			this.#parallel = false;

			return this;
		}

		this.#parallel = !this.params.some((param, index) => {
			if (index === 0) {
				return false;
			}

			if (isWritableSystemState(param)) {
				return true;
			}

			const accessor = isAccess(param);
			const target = accessor ? param.target : param;
			const componentAccess = isComponentAccess(target);
			const singletonAccess = accessor && target instanceof SingletonComponent;
			if (!componentAccess && !singletonAccess) {
				return false;
			}

			// These parameters can touch rows outside the primary shard.
			return (componentAccess && target.writes.size > 0) ||
				(singletonAccess && param.access === AccessType.Write) ||
				this.params.some((other, otherIndex) => index !== otherIndex && parametersConflict(param, other));
		});

		return this;
	}
}

/**
 * Defines a system with the provided parameter tuple and callback.
 *
 * @typeParam T - Ordered tuple of parameter descriptors.
 * @param args - Ordered parameter descriptors used for resolution and conflict checks.
 * @param systemFn - Callback invoked with the resolved arguments.
 * @returns The system descriptor to register with a world.
 */
export const system = <const T extends SystemParameters>(
    args: ValidSystemParameters<T>,
    systemFn: SystemFunction<T>
): System<T> => new System<T>(args, systemFn);
