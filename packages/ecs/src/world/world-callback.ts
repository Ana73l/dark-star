import { resolveSystem } from '../system/executors/parallel/partition-runner';
import type { Phase } from '../system/phase';
import { resolveParams } from '../system/resolve-params';
import type { ParametersOf, System } from '../system/system';
import type { SystemParameters } from '../system/system-parameter';
import { SystemParameterBindings } from '../system/system-parameter-bindings';
import { buildExecutionOrder } from '../system/system-schedule';

import type { World } from './world';

/**
 * @internal
 *
 * Invokes a registered lifecycle callback with the world that owns it.
 */
export type WorldHook = (world: World) => void | Promise<void>;

/**
 * @internal
 *
 * Orders a one-shot schedule and resolves each system just before it runs.
 * Lifecycle systems have private local/state bindings and no tick checkpoint
 * or worker ID. Partitioned resources run serially on the calling thread.
 *
 * @param systems - Startup or disposal systems in builder order.
 * @param phases - Phase assignments from the owning builder.
 * @returns Main-thread operations in dependency order.
 */
export const lifecycleHooks = (systems: System[], phases?: ReadonlyMap<System, Phase>): WorldHook[] =>
	buildExecutionOrder(systems, phases).map(index => {
		const descriptor = systems[index];
		return async world => {
			const bindings = SystemParameterBindings.allocate([descriptor], false);
			try {
				const { params, partitions } = resolveSystem(descriptor, world, { system: { bindings, id: 0 } });
				world.revisions.beginStage();
				try {
					if (partitions) {
						await partitions.runAll();
					} else {
						const invoke = descriptor.fn;
						await invoke(...params);
					}
				} finally {
					world.revisions.endStage();
				}
			} finally {
				bindings.dispose();
			}
		};
	});

/**
 * @internal
 *
 * Resolves dependencies and brackets a one-off callback's writes with a revision stage.
 *
 * @typeParam TDependencies - Ordered parameter tuple declared by the caller.
 * @typeParam TResult - Value or promise returned by the callback.
 * @param dependencies - Descriptors resolved immediately before the callback runs.
 * @param callback - Operation invoked with the resolved values.
 * @returns A callback bound to a copy of the dependency tuple.
 */
export const bindWorldCallback = <TDependencies extends SystemParameters, TResult>(
	dependencies: TDependencies,
	callback: (...args: ParametersOf<TDependencies>) => TResult
): ((world: World) => Promise<Awaited<TResult>>) => {
	const parameters = [...dependencies];

	return async (world): Promise<Awaited<TResult>> => {
		const args = resolveParams(parameters, world) as ParametersOf<TDependencies>;
		world.revisions.beginStage();
		try {
			return await callback(...args);
		} finally {
			world.revisions.endStage();
		}
	};
};
