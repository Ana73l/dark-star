import type { SingletonComponent } from '@dark-star/entities';
import { assert } from '@dark-star/misc';

import { AccessType, isAccess } from '../access';
import type { Access } from '../access';
import type { ParametersOf, ValidSystemParameters } from '../system/system';
import type { SharedParameter, SystemParameters } from '../system/system-parameter';
import type { WorldContext } from '../world/world';

import { ResourcePartition } from './resource-partition';
import type { ResourcePartitions } from './resource-partition';

/**
 * Optional startup and shutdown hooks on an instance returned by `resource()`.
 */
export interface ResourceLifecycle {
	/**
	 * Initializes the instance on main during `build()` after all main-world instances exist.
	 * The world awaits this hook before running hooks on dependent resources, running startup
	 * callbacks, or initializing worker worlds.
	 */
	init?(): void | Promise<void>;

	/**
	 * Synchronously releases the instance in its owning world after its dependents.
	 * A failed build can dispose an instance before its `init()` hook has run.
	 */
	dispose?(): void;
}

/**
 * Paired change hooks for a worker-capable resource instance.
 *
 * @typeParam TDelta - The payload published to other worlds.
 */
export interface ResourceChanges<TDelta> {
	/**
	 * Takes pending changes for publication at a sync point.
	 *
	 * @returns The pending delta, or `undefined` when there is nothing to publish.
	 */
	drainChanges(): TDelta | undefined;

	/**
	 * Incorporates initial or subsequent changes from another thread.
	 *
	 * @param delta - Previously published changes to apply to the local instance.
	 */
	applyChanges(delta: TDelta): void;
}

/**
 * Controls where a resource is created and declares any additional access conflicts.
 *
 * @typeParam TMainThread - Whether resource creation is limited to the main thread.
 */
export type ResourceOptions<TMainThread extends boolean = boolean> = {
    /**
     * Defaults to `true`. Set to `false` to create an instance on each ECS worker as well.
     */
    readonly mainThreadOnly?: TMainThread;
    /**
     * Adds scheduling conflicts, for example when two descriptors access the same storage.
     *
     * @param other - Other parameter declaration involved in the comparison.
     * @param access - Declared access to this resource.
     * @returns True when the two declarations require separate scheduling.
     */
    readonly conflictsWith?: (other: unknown, access: AccessType) => boolean;
} & (true extends TMainThread ? unknown : { readonly mainThreadOnly: TMainThread });

/**
 * @internal
 *
 * Creates an instance from the resolved dependency tuple.
 *
 * @typeParam TDependencies - Ordered tuple of resource creation parameters.
 * @typeParam TResource - World-local resource instance type.
 * @param dependencies - Resolved creation arguments in declaration order.
 * @returns The resource instance.
 */
type ResourceFactory<TDependencies extends SystemParameters, TResource> = (
    ...dependencies: ParametersOf<TDependencies>
) => TResource;

/**
 * @internal
 *
 * Accepts a dependency that can resolve on a worker, including supported access wrappers.
 *
 * @typeParam T - Candidate dependency declaration to check for worker support.
 */
type WorkerDependency<T> =
    T extends Access<infer TTarget>
        ? TTarget extends SharedParameter<unknown> | SingletonComponent
            ? T
            : never
        : T extends SharedParameter<unknown>
          ? T
          : never;

/**
 * @internal
 *
 * Checks each dependency when resource placement can include workers.
 *
 * @typeParam TMainThread - Whether the resource is restricted to the main world.
 * @typeParam TDependencies - Ordered tuple of resource creation parameters.
 */
type CheckDependencies<TMainThread extends boolean, TDependencies extends SystemParameters> = false extends TMainThread
    ? { [K in keyof TDependencies]: WorkerDependency<TDependencies[K]> }
    : unknown;

/**
 * @internal
 *
 * Identifies incompatible or incomplete change hooks for a resource instance.
 *
 * @typeParam TResource - World-local resource instance type.
 */
type CheckDelta<TResource> = TResource extends Pick<ResourceChanges<infer TDelta>, 'drainChanges'> &
    Pick<ResourceChanges<infer TAcceptedDelta>, 'applyChanges'>
    ? Exclude<TDelta, undefined> extends TAcceptedDelta
        ? never
        : TResource
    : TResource;

/**
 * @internal
 *
 * Finds invalid change hooks in any branch of the resource instance type.
 *
 * @typeParam TResource - World-local resource instance type.
 */
type InvalidChanges<TResource> = TResource extends unknown
    ? Extract<keyof ResourceChanges<unknown>, keyof TResource> extends never
        ? never
        : CheckDelta<TResource>
    : never;

/**
 * @internal
 *
 * Rejects invalid change hooks when resource placement can include workers.
 *
 * @typeParam TMainThread - Whether the resource is restricted to the main world.
 * @typeParam TResource - World-local resource instance type.
 */
type CheckChanges<TMainThread extends boolean, TResource> = false extends TMainThread
    ? [InvalidChanges<TResource>] extends [never]
        ? unknown
        : never
    : unknown;

/**
 * @internal
 *
 * Makes options mandatory when they must specify worker placement.
 *
 * @typeParam TMainThread - Whether the resource is restricted to the main world.
 */
type ResourcePlacementOptions<TMainThread extends boolean> =
    | ResourceOptions<TMainThread>
    | (true extends TMainThread ? undefined : never);

/**
 * @internal
 *
 * Distributes resource descriptor types over the requested placement.
 *
 * @typeParam TResource - World-local resource instance type.
 * @typeParam TDependencies - Ordered tuple of resource creation parameters.
 * @typeParam TMainThread - Whether the resource is restricted to the main world.
 */
type PlacedResource<
    TResource,
    TDependencies extends SystemParameters,
    TMainThread extends boolean
> = TMainThread extends boolean ? ResourceDescriptor<TResource, TDependencies, TMainThread> : never;

/**
 * A registered resource and the system parameter that resolves its instance in each world.
 *
 * @remarks
 * Register the descriptor with `registerResource()`. Pass it to systems with `read()`
 * or `write()` to declare the intended access. A bare descriptor declares write access.
 * An instance can provide {@link ResourceLifecycle} hooks. A worker-capable resource
 * is created separately in each world and can publish changes through {@link ResourceChanges}.
 * `applyChanges` must accept every delta returned by `drainChanges`. Returning
 * `undefined` from `drainChanges` signals that there are no changes to publish.
 *
 * @typeParam TResource - Instance returned by the creation callback.
 * @typeParam TDependencies - System parameters resolved when creating the instance.
 * @typeParam TMainThread - Whether the instance is limited to the main world.
 */
export class ResourceDescriptor<
    TResource = unknown,
    TDependencies extends SystemParameters = SystemParameters,
    TMainThread extends boolean = boolean
> {
    /**
     * System parameters resolved in order before {@link ResourceDescriptor.create} is called.
     */
    public readonly dependencies: TDependencies;
    /**
     * Whether the resource is created only on the main thread.
     */
    public readonly mainThreadOnly: TMainThread;

    /**
     * @private
     *
     * Creation callback invoked with the resolved dependency arguments.
     */
    readonly #factory: ResourceFactory<TDependencies, TResource>;
    /**
     * @private
     *
     * Optional custom conflict test used after the descriptor's own access rules.
     */
    readonly #additionalConflict?: ResourceOptions['conflictsWith'];

    /**
     * Defines a resource descriptor. Use {@link resource} to infer placement and validate
     * worker dependencies and change hooks at compile time.
     *
     * @param dependencies - Parameters required to create the instance.
     * @param create - Callback receiving the resolved dependencies as positional arguments.
     * @param options - Placement and optional additional scheduling conflicts.
     */
    constructor(
        dependencies: TDependencies,
        create: ResourceFactory<TDependencies, TResource>,
        options: ResourceOptions<TMainThread>
    ) {
        this.dependencies = dependencies;
        this.mainThreadOnly = (options.mainThreadOnly ?? true) as TMainThread;
        this.#factory = create;
        this.#additionalConflict = options.conflictsWith;
    }

    /**
     * Creates an instance from its resolved dependencies. Called by the resource store.
     *
     * @param dependencies - Resolved creation inputs in declaration order.
     * @returns The instance for the current world.
     */
    public create(...dependencies: ParametersOf<TDependencies>): TResource {
        return this.#factory(...dependencies);
    }

    /**
     * Reports a scheduling conflict with another system parameter.
     *
     * @param other - The other parameter, including its access descriptor if present.
     * @param access - The access to this resource. Defaults to write.
     * @returns Whether the accesses conflict.
     */
    public conflictsWith(other: unknown, access: AccessType = AccessType.Write): boolean {
        if (
            other === this ||
            (isAccess(other) &&
                other.target === this &&
                (access === AccessType.Write || other.access === AccessType.Write))
        ) {
            return true;
        }

        return this.#additionalConflict?.(other, access) ?? false;
    }

    /**
     * Resolves the instance for a main or worker world.
     *
     * @param world - World containing the resource.
     * @returns The instance stored in that world.
     */
    public resolve(world: WorldContext): TResource {
        return world.resources.get(this);
    }

	/**
	 * Creates a system parameter that supplies one region of this resource per invocation.
	 *
	 * @remarks
	 * Register this resource with the world and declare the returned parameter in
	 * `system()`. The callback receives a single region in the corresponding argument
	 * slot. Calling `.parallel()` lets the ECS distribute regions of a worker-capable
	 * resource. A serial world runs the same collection in index order.
	 *
	 * Return an array or a reusable {@link ResourcePartitions} collection. The executor
	 * selects the collection again on subsequent runs, so a resource can replace its
	 * active regions at sync boundaries. The collection must stay stable within a run.
	 *
	 * @typeParam TPartition - View of one region.
	 * @param collection - Selects the indexed regions from the thread's local instance.
	 * @returns The region parameter to pass to `system()` directly or through `read()` or `write()`.
	 *
	 * @example
	 * ```ts
	 * import { resource, system, write } from '@dark-star/ecs';
	 *
	 * const Wetlands = resource(() => ({ plots: [Float32Array.of(0.4, 0.9), Float32Array.of(0.3, 0.8)] }));
	 * const WetlandPlots = Wetlands.partition((wetlands) => wetlands.plots);
	 * const evaporate = system([write(WetlandPlots)], (moisture) => {
	 * 	for (let cell = 0; cell < moisture.length; cell++) {
	 * 		moisture[cell] = Math.max(0, moisture[cell] - 0.02);
	 * 	}
	 * });
	 * ```
	 */
	public partition<TPartition>(
		collection: (instance: TResource) => ResourcePartitions<TPartition>
	): ResourcePartition<TPartition, TMainThread> {
		return new ResourcePartition(this, this.mainThreadOnly, collection);
	}
}

/**
 * Defines a main-thread resource with no creation dependencies.
 *
 * @typeParam TResource - Instance returned by the creation callback.
 * @param create - Callback creating the instance.
 * @param options - Optional additional access conflicts.
 * @returns A resource descriptor to register and pass to systems.
 *
 * @example
 * ```ts
 * import { resource } from '@dark-star/ecs';
 *
 * const PathCache = resource(() => new Map<string, readonly { x: number; y: number }[]>());
 * ```
 */
export function resource<TResource>(
    create: () => TResource,
    options?: ResourceOptions<true>
): ResourceDescriptor<TResource, readonly [], true>;
/**
 * Defines a resource with explicit placement and no creation dependencies.
 *
 * @typeParam TResource - Resource instance type returned by create.
 * @typeParam TMainThread - Whether instances are limited to main.
 * @param create - Callback creating an instance in each eligible world.
 * @param options - Explicit placement and optional conflict rules.
 * @returns A resource descriptor with the specified placement.
 */
export function resource<TResource, const TMainThread extends boolean>(
    create: (() => TResource) & CheckChanges<TMainThread, TResource>,
    options: ResourcePlacementOptions<TMainThread>
): PlacedResource<TResource, readonly [], TMainThread>;
/**
 * Defines a main-thread resource from resolved creation dependencies.
 *
 * @typeParam TDependencies - Ordered creation parameter tuple.
 * @typeParam TResource - Resource instance type returned by create.
 * @param dependencies - Parameter descriptors in creation argument order.
 * @param create - Callback receiving the resolved dependencies.
 * @param options - Optional conflict rules for main-thread placement.
 * @returns A main-thread resource descriptor.
 */
export function resource<const TDependencies extends SystemParameters, TResource>(
    dependencies: ValidSystemParameters<TDependencies>,
    create: ResourceFactory<TDependencies, TResource>,
    options?: ResourceOptions<true>
): ResourceDescriptor<TResource, TDependencies, true>;
/**
 * Defines a resource with explicit placement and resolved creation dependencies.
 *
 * @remarks
 * Pass resource descriptors directly to use their instances during creation. Accessors
 * can select a specific view, such as `read(Config)` for a singleton component. Declare
 * accesses to live dependencies in the systems that use them. Worker resources require
 * worker-resolvable dependencies.
 *
 * @typeParam TDependencies - Ordered tuple of creation dependencies.
 * @typeParam TResource - Instance returned by the creation callback.
 * @typeParam TMainThread - Whether the instance is limited to the main world.
 * @param dependencies - Parameters to resolve, in the callback's argument order.
 * @param create - Callback creating the instance from the resolved dependencies.
 * @param options - Placement and optional additional access conflicts.
 * @returns A resource descriptor to register and pass to systems.
 *
 * @example
 * ```ts
 * import { f32, read, resource, singleton } from '@dark-star/ecs';
 *
 * const Lighting = singleton({ maxDistance: f32 });
 * const LightFalloff = resource(
 * 	[read(Lighting)],
 * 	({ maxDistance }) => Float32Array.from({ length: 256 }, (_, index) => {
 * 		const distance = (index / 255) * maxDistance;
 * 		return 1 / (1 + distance * distance);
 * 	}),
 * 	{ mainThreadOnly: false },
 * );
 * ```
 */
export function resource<const TDependencies extends SystemParameters, TResource, const TMainThread extends boolean>(
    dependencies: ValidSystemParameters<TDependencies> & CheckDependencies<TMainThread, TDependencies>,
    create: ResourceFactory<TDependencies, TResource> & CheckChanges<TMainThread, TResource>,
    options: ResourcePlacementOptions<TMainThread>
): PlacedResource<TResource, TDependencies, TMainThread>;
/**
 * Normalizes the dependency and factory overloads to create a resource descriptor.
 *
 * @throws If the creation callback or options are invalid.
 * @param dependenciesOrCreate - Dependencies or the factory when it takes no dependencies.
 * @param createOrOptions - Factory for the dependency form or options for the no-dependency
 *   form.
 * @param options - Options for the dependency form.
 * @returns The descriptor used to register and resolve the resource.
 */
export function resource(
    dependenciesOrCreate: SystemParameters | (() => unknown),
    createOrOptions?: ResourceFactory<SystemParameters, unknown> | ResourceOptions,
    options?: ResourceOptions
): ResourceDescriptor {
    const dependencies = typeof dependenciesOrCreate === 'function' ? [] : dependenciesOrCreate;
    const create = typeof dependenciesOrCreate === 'function' ? dependenciesOrCreate : createOrOptions;
    const config = typeof dependenciesOrCreate === 'function' ? createOrOptions : options;

    assert(typeof create === 'function', 'A resource requires a creation callback');
    assert(typeof config !== 'function', 'Invalid resource options');

    return new ResourceDescriptor(dependencies, create, config ?? {});
}
