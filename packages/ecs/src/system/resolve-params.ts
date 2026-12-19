import { assert } from '@dark-star/misc';

import { AccessType, isAccess } from '../access';
import { isSystemParameter } from './system-parameter';
import { SystemLocalParameter } from './system-local';
import { SystemStateParameter } from './system-state';
import type { SystemParameterBindings } from './system-parameter-bindings';

/**
 * @internal
 * Validation and slot overrides for resolving parameters during executor construction.
 *
 * @typeParam TWorld - World context used to resolve local instances.
 */
export type ResolveParamsOptions<TWorld> = {
	/**
	 * Validates each ordinary descriptor before argument resolution.
	 *
	 * @param param - Declared system parameter.
	 * @param world - Context in which the parameter would resolve.
	 */
	validateParam?: (param: unknown, world: TWorld) => void;
	/**
	 * Validates the target of an explicit access wrapper before resolving it.
	 *
	 * @param target - Descriptor wrapped by read or write access.
	 * @param world - Context in which the target would resolve.
	 */
	validateAccessTarget?: (target: unknown, world: TWorld) => void;
	/**
	 * Index of the argument slot that the partition runner fills for each invocation.
	 */
	skipIndex?: number;
	/**
	 * Owning system binding for state and local parameter slots.
	 */
	system?: { bindings: SystemParameterBindings; id: number };
};

/**
 * @internal
 * Resolves system or resource creation parameters in declaration order.
 *
 * @typeParam TWorld - World context used to resolve local instances.
 * @param params - Declared descriptors and access wrappers.
 * @param world - Context passed to the parameter resolvers.
 * @param options - Validation callbacks and any slot reserved for a region.
 * @returns Argument array, with a reserved slot left empty when requested.
 */
export const resolveParams = <TWorld>(
	params: readonly unknown[],
	world: TWorld,
	options: ResolveParamsOptions<TWorld> = {}
): unknown[] => {
	const resolved = new Array(params.length);
	const validateParam = options.validateParam;
	const validateAccessTarget = options.validateAccessTarget ?? validateParam;

	for (let i = 0; i < params.length; i++) {
		if (i === options.skipIndex) {
			continue;
		}

		const param = params[i];

		const accessor = isAccess(param);
		const target = accessor ? param.target : param;
		if (accessor) {
			validateAccessTarget?.(target, world);
		} else {
			validateParam?.(target, world);
		}
		if (target instanceof SystemLocalParameter || target instanceof SystemStateParameter) {
			const system = options.system;
			assert(system, 'SystemLocal and SystemState require a registered system');
			resolved[i] = system.bindings.resolve(target, system.id, i, accessor ? param.access : AccessType.Write);
			continue;
		}
		if (accessor || isSystemParameter(param)) {
			resolved[i] = param.resolve(world as never);
			continue;
		}

		assert(false, 'Invalid system parameter');
	}

	return resolved;
};
