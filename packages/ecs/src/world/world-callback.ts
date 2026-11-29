import { resolveParams } from '../system/resolve-params';
import type { ParametersOf } from '../system/system';
import type { SystemParameters } from '../system/system-parameter';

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
