import { isPromiseLike } from '@dark-star/misc';

import type { World } from '../../world/world';
import type { WorldSync } from '../../world/world-sync';

import type { Phase } from '../phase';
import type { System } from '../system';
import { Executor } from './executor';
import { buildExecutionOrder } from '../system-schedule';

/**
 * @internal
 *
 * Runs systems on the current thread in dependency order.
 */
export class LocalExecutor extends Executor {
	/**
	 * @private
	 *
	 * Registration indices in serial dependency order.
	 */
	#order: number[];
	/**
	 * @private
	 *
	 * Synchronizer committing deferred changes around local execution.
	 */
	#sync: WorldSync;

	/**
	 * Binds the systems and builds the serial execution order.
	 *
	 * @param world - World whose registry and services resolve this operation.
	 * @param systems - Systems in their world registration order.
	 * @param phases - Phase assignments used to order conflicting systems.
	 */
	constructor(world: World, systems: Iterable<System>, phases?: ReadonlyMap<System, Phase>) {
		super(world, systems);
		this.#order = buildExecutionOrder(this.systemList, phases);
		this.#sync = world.sync;
	}

	/**
	 * Commits pending work, executes each eligible system serially, and commits this tick's
	 * changes.
	 *
	 * @param deltaTime - Elapsed simulation time in seconds.
	 * @returns A promise for the whole tick including its final commit.
	 */
	public async run(deltaTime: number = 0): Promise<void> {
		if (this.#sync.hasPendingChanges()) {
			await this.#sync.commit();
		}

		for (let i = 0; i < this.#order.length; i++) {
			const index = this.#order[i];
			if (!this.shouldRun(index, deltaTime)) {
				continue;
			}

			const observed = this.beginStage();
			this.observeChanges(index);
			try {
				const result = this.execute(index);
				if (isPromiseLike(result)) {
					await result;
				}
			} catch (error) {
				this.endStage();
				throw error;
			}

			this.endStage(observed);
		}

		if (this.#sync.hasPendingChanges()) {
			await this.#sync.commit();
		}
	}
}
