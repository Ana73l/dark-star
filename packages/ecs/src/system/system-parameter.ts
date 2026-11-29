import type { World, WorldContext } from '../world/world';

/**
 * Descriptor whose instance can resolve in the main world or a worker world.
 *
 * @typeParam T - Argument returned when this parameter resolves.
 */
export interface SharedParameter<T> {
	/**
	 * Declares that the parameter may resolve on any ECS thread.
	 */
	readonly mainThreadOnly: false;

	/**
	 * Checks whether this parameter conflicts with another declaration.
	 *
	 * @param other - Other declaration or value being compared.
	 * @returns True when the scheduler must separate the accesses.
	 */
	conflictsWith(other: unknown): boolean;
	/**
	 * Resolves this argument in the executing world.
	 *
	 * @param world - World whose registry and services resolve this operation.
	 * @returns The argument supplied to the system.
	 */
	resolve(world: WorldContext): T;
}

/**
 * Descriptor whose resolved argument requires the main world.
 *
 * @typeParam T - Argument returned when this parameter resolves on the main world.
 */
export interface MainParameter<T> {
    /**
     * Declares that the parameter requires the main world's context.
     */
    readonly mainThreadOnly: true;
    
    /**
     * Checks whether this main-world parameter conflicts with another declaration.
     *
     * @param other - Other declaration or value being compared.
     * @returns True when the accesses require separate scheduling.
     */
    conflictsWith(other: unknown): boolean;
    /**
     * Resolves the argument through services available on the main world.
     *
     * @param world - World whose registry and services resolve this operation.
     * @returns The argument supplied to the system.
     */
    resolve(world: World): T;
}

/**
 * Parameter descriptor supported by system argument resolution.
 *
 * @typeParam T - Argument supplied to the callback after resolution.
 */
export type SystemParameter<T> = SharedParameter<T> | MainParameter<T>;
/**
 * Ordered tuple of resolvable system parameters.
 */
export type SystemParameters = readonly SystemParameter<any>[];

/**
 * Tests whether a value supplies the parameter resolution and conflict contract.
 *
 * @param param - Parameter declaration being checked or resolved.
 * @returns True when the value can be treated as a system parameter descriptor.
 */
export const isSystemParameter = (param: unknown): param is SystemParameter<any> => {
	return !!param && typeof param === 'object' && 'resolve' in param;
};
