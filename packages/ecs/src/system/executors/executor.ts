import { assert } from '@dark-star/misc';

import type { World } from '../../world/world';

import type { Phase } from '../phase';
import type { System } from '../system';
import { SystemParameterBindings } from '../system-parameter-bindings';
import { resolveSystem } from './parallel/partition-runner';
import type { PartitionRunner } from './parallel/partition-runner';

/**
 * Binds system arguments and maintains enable, pause, and timing state shared by executors.
 */
export abstract class Executor implements Disposable {
	/**
	 * @private
	 *
	 * World-owned sequence used to bracket a stage's writes.
	 */
	readonly #revisions: World['revisions'];
	/**
	 * @private
	 *
	 * Consumers awaiting acknowledgement at the end of the current stage.
	 */
	readonly #stageConsumers: number[] = [];
	/**
	 * @private
	 *
	 * Registration indices whose resolved parameters observe page changes.
	 */
	#changeConsumers?: Set<number>;
	/**
	 * @private
	 *
	 * Managed system descriptors in registration order.
	 */
	#systemList: System[];
	/**
	 * @private
	 *
	 * Resolved callback references indexed by system registration.
	 */
	#functions: Array<(...args: any[]) => void | Promise<void>>;
	/**
	 * @private
	 *
	 * System parameter declarations or bound arguments in order.
	 */
	#params: Array<unknown[]>;
	/**
	 * @private
	 *
	 * Partition runners for systems whose arguments include a resource region.
	 */
	readonly #partitions: (PartitionRunner | undefined)[];
	/** Owns system-specific state and local values. */
	readonly #bindings: SystemParameterBindings;
    /**
     * @private
     *
     * Per-system flag controlling whether the system participates in a tick.
     */
    #enabled: Uint8Array;
    /**
     * @private
     *
     * Per-system flag that suspends execution while preserving timing progress.
     */
    #paused: Uint8Array;
    /**
     * @private
     *
     * Configured elapsed-time interval in seconds for each system.
     */
    #intervalSeconds: Float64Array;
    /**
     * @private
     *
     * Configured tick interval for each system when elapsed-time gating is disabled.
     */
    #tickRates: Int32Array;
    /**
     * @private
     *
     * Accumulated seconds toward each enabled system's next interval.
     */
    #elapsed: Float64Array;
    /**
     * @private
     *
     * Eligible ticks counted for each system's tick-rate policy.
     */
    #tickCounts: Int32Array;
    /**
     * @private
     *
     * Maps descriptor identity to the executor's runtime slot.
     */
    #indexBySystem: Map<System, number> = new Map();
    /**
     * Resolves arguments and resource partition runners in registration order.
     *
     * @param world - World supplying the resolved arguments.
     * @param systems - Registered descriptors to bind.
     */
    protected constructor(world: World, systems: Iterable<System>) {
        this.#systemList = Array.from(systems);
        this.#functions = new Array(this.#systemList.length);
        this.#params = new Array(this.#systemList.length);
		this.#partitions = new Array(this.#systemList.length);
        this.#enabled = new Uint8Array(this.#systemList.length);
        this.#paused = new Uint8Array(this.#systemList.length);
        this.#intervalSeconds = new Float64Array(this.#systemList.length);
        this.#tickRates = new Int32Array(this.#systemList.length);
        this.#elapsed = new Float64Array(this.#systemList.length);
        this.#tickCounts = new Int32Array(this.#systemList.length);

        this.#enabled.fill(1);

		for (let i = 0; i < this.#systemList.length; i++) {
			const system = this.#systemList[i];
			assert(!!system, 'System cannot be null');
			this.#indexBySystem.set(system, i);
			this.#functions[i] = system.fn as (...args: any[]) => void | Promise<void>;
			this.#intervalSeconds[i] = system.intervalSeconds;
			this.#tickRates[i] = system.tickRate;
		}

		this.#revisions = world.revisions;
		this.#bindings = world.systemBindings ?? SystemParameterBindings.allocate(this.#systemList, !!world.threads?.ecs);
		try {
			for (let i = 0; i < this.#systemList.length; i++) {
				const system = this.#systemList[i];
				const { params, partitions, observesChanges } = resolveSystem(system, world, undefined, i, this.#bindings);
				if (observesChanges) {
					(this.#changeConsumers ??= new Set()).add(i);
				}
				this.#params[i] = params;
				this.#partitions[i] = partitions;
			}
		} catch (error) {
			try {
				this.#bindings.dispose();
			} catch (disposeError) {
				throw new AggregateError([error, disposeError], 'System binding and disposal failed');
			}
			throw error;
		}
	}

    /**
     * Exposes the registered systems to executor subclasses.
     *
     * @returns The registration-order system list.
     */
    protected get systemList(): readonly System[] {
        return this.#systemList;
    }

    /**
     * Disables the system and clears its pause and timing state.
     *
     * @param system - Registered system whose execution is configured.
     */
    public disable(system: System): void {
        const index = this.#getIndex(system);
        this.#enabled[index] = 0;
        this.#paused[index] = 0;
        this.#elapsed[index] = 0;
        this.#tickCounts[index] = 0;
    }

    /**
     * Enables the system and restarts its timing state.
     *
     * @param system - Registered system whose execution is configured.
     */
    public enable(system: System): void {
        const index = this.#getIndex(system);
        this.#enabled[index] = 1;
        this.#paused[index] = 0;
        this.#elapsed[index] = 0;
        this.#tickCounts[index] = 0;
    }

    /**
     * Pauses an enabled system without resetting its elapsed time or tick count.
     *
     * @param system - Registered system whose execution is configured.
     */
    public pause(system: System): void {
        const index = this.#getIndex(system);
        if (this.#enabled[index] === 0) {
            return;
        }

        this.#paused[index] = 1;
    }

	/**
	 * Resumes an enabled system from its retained timing state.
	 *
	 * @param system - Registered system whose execution is configured.
	 */
	public resume(system: System): void {
		const index = this.#getIndex(system);
		if (this.#enabled[index] === 0) {
			return;
		}

        this.#paused[index] = 0;
	}

	/**
	 * Executes one tick using the executor's scheduling strategy.
	 *
	 * @param deltaTime - Elapsed simulation time in seconds.
	 * @returns A promise for completion of execution and its commit boundaries.
	 */
	public abstract run(deltaTime?: number): Promise<void>;

    /**
     * Updates timing counters and checks whether the system is eligible on this tick.
     *
     * @param index - System registration index.
     * @param deltaTime - Elapsed simulation time in seconds.
     * @returns True when enabled, unpaused, and due under its timing policy.
     */
    protected shouldRun(index: number, deltaTime: number): boolean {
        if (this.#enabled[index] === 0) {
            return false;
        }

        if (this.#paused[index] === 1) {
            return false;
        }

        const interval = this.#intervalSeconds[index];
        if (interval > 0) {
            const next = this.#elapsed[index] + Math.max(0, deltaTime);
            if (next < interval) {
                this.#elapsed[index] = next;
                return false;
            }

            this.#elapsed[index] = next - interval;
            return true;
        }

        const rate = this.#tickRates[index];
        if (rate > 0) {
            const nextCount = this.#tickCounts[index] + 1;
            this.#tickCounts[index] = nextCount;
            return (nextCount % rate) === 0;
        }

        return true;
    }

	/**
	 * Executes a system on the current thread. A partitioned system runs all of its
	 * active regions serially.
	 *
	 * @param index - System index in registration order.
	 * @returns The callback result or a promise for serial region execution.
	 */
    protected execute(index: number): void | Promise<void> {
		const partitions = this.#partitions[index];
		if (partitions) {
			return partitions.runAll();
		}

        return this.#functions[index](...this.#params[index]);
    }

	/**
	 * @internal
	 * Looks up the resource partition runner that executor construction bound to a system.
	 *
	 * @param index - System index in registration order.
	 * @returns The runner when the system declares a resource partition.
	 */
	protected getPartitions(index: number): PartitionRunner | undefined {
		return this.#partitions[index];
	}

    /**
     * Retrieves a system's already resolved arguments.
     *
     * @param index - System registration index.
     * @returns Argument values in callback order.
     */
    protected getParams(index: number): readonly unknown[] {
        return this.#params[index];
    }

	/**
	 * Records an eligible change consumer for acknowledgement after successful execution.
	 *
	 * @param index - Registration index of the system selected to run.
	 */
	protected observeChanges(index: number): void {
		if (this.#changeConsumers?.has(index)) {
			this.#stageConsumers.push(index);
		}
	}

	/**
	 * Opens the world's revision stage before scheduling its systems.
	 *
	 * @returns The storage revision visible at entry, or zero when tracking is inactive.
	 */
	protected beginStage(): number {
		return this.#revisions.beginStage();
	}

	/**
	 * Acknowledges completed consumers and closes the world's revision stage.
	 *
	 * @param observed - Revision observed by a successful stage. Omit on failure.
	 */
	protected endStage(observed?: number): void {
		this.#revisions.endStage(observed ? this.#stageConsumers : undefined);
		this.#stageConsumers.length = 0;
	}

	/**
	 * Releases resolved arguments and system-owned local instances.
	 * Overrides must call this method to release the base executor's bindings.
	 */
	public dispose(): void {
		this.#params.length = 0;
		this.#partitions.length = 0;
		this.#bindings.dispose();
	}

	/**
	 * Calls the executor's disposal hook through the disposable protocol.
	 */
	public [Symbol.dispose](): void {
		this.dispose();
	}

	/**
	 * @private
	 *
	 * Gets the runtime slot for a registered system.
	 *
	 * @throws If the system does not belong to this executor.
	 * @param system - Registered system whose execution is configured.
	 * @returns The system's registration index.
	 */
	#getIndex(system: System): number {
		const index = this.#indexBySystem.get(system);
		assert(index !== undefined, 'System not registered in executor');
		return index;
    }
}

/**
 * Constructor contract for the world builder's executor override.
 *
 * @param world - World whose systems will be bound.
 * @param systems - Registered system descriptors.
 * @param phases - World-local tick assignments for custom schedule construction.
 * @returns The executor selected for this world.
 */
export type ExecutorClass = new (world: World, systems: Iterable<System>, phases?: ReadonlyMap<System, Phase>) => Executor;

