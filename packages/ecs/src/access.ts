import { assert } from '@dark-star/misc';

import type { ComponentData, EntityComponent, SingletonComponent } from '@dark-star/entities';
import { Entity, isSingletonComponent } from '@dark-star/entities';
import type { DataFromSchema } from '@dark-star/schema';

import type { SharedParameter } from './system/system-parameter';
import type { SystemStateParameter } from './system/system-state';
import type { World, WorldContext } from './world/world';

/**
 * Access modes used when binding parameters and checking scheduling conflicts.
 */
export const AccessType = {
	/**
	 * Allows reads of the target through the resolved argument.
	 */
	Read: 0,
	/**
	 * Allows mutation of the target through the resolved argument.
	 */
	Write: 1
} as const;
/**
 * Numeric access mode carried by an access descriptor.
 */
export type AccessType = (typeof AccessType)[keyof typeof AccessType];

/**
 * @internal
 *
 * Filters the built-in entity ID out of writable access targets.
 *
 * @typeParam T - Descriptor checked for writable access.
 */
type WritableTarget<T> = T & Exclude<T, EntityComponent>;

/**
 * @internal
 *
 * Infers the result of read access to a singleton, system state, or other system parameter.
 *
 * @typeParam TTarget - Target descriptor or relationship endpoint type.
 */
type AccessTargetRead<TTarget> =
    TTarget extends SingletonComponent<any>
        ? Readonly<ComponentData<TTarget>>
        : TTarget extends SystemStateParameter<infer TSchema>
          ? Readonly<DataFromSchema<TSchema>>
          : TTarget extends { resolveAccess(access: typeof AccessType.Read, world: World): infer TRead }
            ? TRead
            : TTarget extends { resolve(world: World): infer TResolved }
              ? TResolved
              : never;

/**
 * @internal
 *
 * Infers the writable result for a singleton or system parameter.
 *
 * @typeParam TTarget - Target descriptor or relationship endpoint type.
 */
type AccessTargetWrite<TTarget> =
    TTarget extends SingletonComponent<any>
        ? ComponentData<TTarget>
        : TTarget extends { resolveAccess(access: typeof AccessType.Write, world: World): infer TWrite }
          ? TWrite
          : TTarget extends { resolve(world: World): infer TResolved }
            ? TResolved
            : never;

/**
 * Selects the argument type corresponding to the declared access mode.
 *
 * @typeParam TTarget - Target descriptor or relationship endpoint type.
 * @typeParam A - Declared access mode.
 */
export type AccessTargetResult<TTarget, A extends AccessType> = A extends typeof AccessType.Read
    ? AccessTargetRead<TTarget>
    : AccessTargetWrite<TTarget>;

/**
 * Binds a system parameter or component descriptor to a declared access mode.
 *
 * @remarks The scheduler compares the declared access before the executor resolves any
 *   argument.
 * @typeParam TTarget - Target descriptor or relationship endpoint type.
 * @typeParam A - Declared access mode.
 */
export class AccessDescriptor<TTarget, A extends AccessType> implements SharedParameter<
    AccessTargetResult<TTarget, A>
> {
    /**
     * The declared read or write access mode.
     */
    public readonly access: A;
    /**
     * Target descriptor, view, or storage receiving the operation.
     */
    public readonly target: TTarget;
    /**
     * Access wrappers defer placement decisions to the parameter checks.
     */
    public readonly mainThreadOnly: false = false as const;

	/**
	 * Declares how this argument will access its target.
	 *
	 * @param access - Mode used for conflict checking and resolution.
	 * @param target - Component or system parameter covered by the access.
	 */
	constructor(access: A, target: TTarget & (A extends typeof AccessType.Write ? WritableTarget<TTarget> : unknown)) {
		assert(access !== AccessType.Write || target !== Entity, 'Entity IDs are read-only');

        this.access = access;
        this.target = target;
    }

    /**
     * Checks this access against another system parameter.
     *
     * @param other - Parameter or access descriptor to compare.
     * @returns True when the two declarations conflict.
     */
    public conflictsWith(other: unknown): boolean {
        if (!other || typeof other !== 'object' || !('target' in other)) {
            return false;
        }

        const { target, access } = other as { target: unknown; access?: AccessType };
        if (target !== this.target) {
            return false;
        }

        return access === undefined || access === AccessType.Write || this.access === AccessType.Write;
    }

    /**
     * Resolves the target through the current world and declared access.
     *
     * @param world - World that supplies the target instance.
     * @returns The argument made available to the system.
     */
    public resolve(world: WorldContext): AccessTargetResult<TTarget, A> {
        const target = this.target as any;

        if (isSingletonComponent(target)) {
            const componentId = world.registry.resolveComponentId(target);
            const value = world.registry.getComponent(componentId, target, this.access === AccessType.Read);
            assert(value !== null, 'Singleton component is not attached');
            return value as AccessTargetResult<TTarget, A>;
        }

        if (target && typeof target === 'object' && 'resolveAccess' in target) {
            return target.resolveAccess(this.access, world as World);
        }

        if (target && typeof target === 'object' && 'resolve' in target) {
            return target.resolve(world);
        }

        assert(false, 'Access descriptor target must be a system parameter');
    }
}

/**
 * An access descriptor that declares reads of its target.
 *
 * @typeParam T - Target component or parameter descriptor.
 */
export type ReadAccess<T> = AccessDescriptor<T, typeof AccessType.Read>;
/**
 * An access descriptor that declares writes to its target.
 *
 * @typeParam T - Target component or parameter descriptor.
 */
export type WriteAccess<T> = AccessDescriptor<T, typeof AccessType.Write>;
/**
 * The union of read and write declarations for a target.
 *
 * @typeParam T - Target shared by both access modes.
 */
export type Access<T> = ReadAccess<T> | WriteAccess<T>;

/**
 * Declares read access to a component or system parameter.
 *
 * @typeParam T - Descriptor the system reads.
 * @param target - Descriptor to read.
 * @returns A read access descriptor preserving the target's type.
 */
export const read = <T>(target: T): ReadAccess<T> => new AccessDescriptor(AccessType.Read, target);

/**
 * Declares write access to a writable component or system parameter.
 *
 * @typeParam T - Descriptor the system writes.
 * @param target - Descriptor to mutate.
 * @returns A write access descriptor preserving the target's type.
 */
export const write = <T>(target: WritableTarget<T>): WriteAccess<T> =>
	new AccessDescriptor<T, typeof AccessType.Write>(AccessType.Write, target);

/**
 * Checks whether a value is an access descriptor.
 *
 * @param target - Value to inspect.
 * @returns True for an access descriptor.
 */
export const isAccess = (target: unknown): target is AccessDescriptor<unknown, AccessType> =>
    target instanceof AccessDescriptor;

/**
 * Uses a descriptor's explicit access or wraps a bare target in its default access mode.
 *
 * @typeParam T - Bare descriptor or explicit access wrapper.
 * @param target - Target or access descriptor declared by the caller.
 * @returns The existing descriptor or one representing the default access.
 */
export const normalizeAccessor = <T extends unknown | Access<unknown>>(target: T) =>
	isAccess(target) ? target : new AccessDescriptor(target === Entity ? AccessType.Read : AccessType.Write, target);
