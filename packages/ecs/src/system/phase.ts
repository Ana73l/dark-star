import { assert } from '@dark-star/misc';
import type { DescriptorMetadata } from '@dark-star/entities';

/**
 * @internal
 *
 * A nested phase belongs to the same invocation of the world as its parent.
 * The three tick phases share one schedule so independent systems can overlap.
 */
export const PhaseSchedule = {
	Startup: 0,
	Tick: 1,
	Dispose: 2
} as const;

/** @internal Schedule selected by a phase's outermost parent. */
export type PhaseSchedule = typeof PhaseSchedule[keyof typeof PhaseSchedule];

/**
 * Groups systems whose conflicting accesses should follow the same ordering rules.
 *
 * @remarks
 * Create a descriptor with {@link phase} and pass it to {@link WorldBuilder.registerSystem}.
 * Membership belongs to each builder. Ordering a parent also orders its descendants,
 * while independent systems can share an execution stage across phase boundaries.
 */
export class Phase implements DescriptorMetadata {
	/** @private Predecessors declared on this descriptor alone. */
	readonly #after: Phase[] = [];

	/** @private Successors declared on this descriptor alone. */
	readonly #before: Phase[] = [];

	/** @private Stable, optional identifier supplied by the author. */
	#name?: string;

	/** @private Optional label intended for editors and other tools. */
	#displayName?: string;

	/** @private Optional description of this group's purpose. */
	#description?: string;

	/**
	 * @internal
	 *
	 * Creates a root or a child with the parent's lifetime.
	 *
	 * @param parent - Enclosing group for a custom phase.
	 * @param schedule - World operation that owns this group.
	 */
	constructor(
		public readonly parent?: Phase,
		/** @internal Lifetime inherited by children and their systems. */
		public readonly schedule: PhaseSchedule = parent?.schedule ?? PhaseSchedule.Tick
	) {}

	/** Optional stable name for tools. Scheduling uses descriptor identity. */
	public get name(): string | undefined {
		return this.#name;
	}

	/** Optional label for presenting the phase in an editor. */
	public get displayName(): string | undefined {
		return this.#displayName;
	}

	/** Optional explanation of the work performed by this group. */
	public get description(): string | undefined {
		return this.#description;
	}

	/** @internal Direct predecessors discovered when compiling the hierarchy. */
	public get afterPhases(): readonly Phase[] {
		return this.#after;
	}

	/** @internal Direct successors discovered when compiling the hierarchy. */
	public get beforePhases(): readonly Phase[] {
		return this.#before;
	}

	/**
	 * Updates the supplied fields without changing membership or ordering.
	 *
	 * @param patch - Metadata to merge. An explicit `undefined` clears a field.
	 * @returns This phase for chaining.
	 */
	public meta(patch: Partial<DescriptorMetadata>): this {
		assert(!Object.isFrozen(this), 'Built-in phases cannot be modified');
		if ('name' in patch) {
			const { name } = patch;
			assert(
				name === undefined || (typeof name === 'string' && name.trim().length > 0),
				'Phase name must be a non-blank string'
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
	 * Gives this group precedence over conflicting work in the supplied groups.
	 *
	 * @param others - Later phases in the same schedule.
	 * @returns This phase for chaining.
	 */
	public before(...others: Phase[]): this {
		return this.#order(this.#before, others);
	}

	/**
	 * Runs conflicting work in this group after the supplied groups.
	 *
	 * @param others - Earlier phases in the same schedule.
	 * @returns This phase for chaining.
	 */
	public after(...others: Phase[]): this {
		return this.#order(this.#after, others);
	}

	/**
	 * @private
	 *
	 * Records links on the caller so extending a plugin never modifies its phases.
	 */
	#order(links: Phase[], others: Phase[]): this {
		assert(!Object.isFrozen(this), 'Built-in phases cannot be modified');
		for (const other of others) {
			assert(other instanceof Phase && other.schedule === this.schedule, 'Phases must share a schedule');
			assert(other !== this, 'A phase cannot depend on itself');
			if (!links.includes(other)) {
				links.push(other);
			}
		}
		return this;
	}
}

/** @internal Set the phase metadata before freezing the shared descriptor and its ordering links. */
const builtIn = (descriptor: Phase, metadata: DescriptorMetadata): Phase => {
	descriptor.meta(metadata);
	Object.freeze(descriptor.beforePhases);
	Object.freeze(descriptor.afterPhases);
	Object.freeze(descriptor);
	return descriptor;
};

/** Runs once on main after resources initialize and before the first worker snapshot. */
export const Startup = builtIn(new Phase(undefined, PhaseSchedule.Startup), {
	name: '@dark-star/ecs/Startup',
	displayName: 'Startup',
	description: 'Sets up the world once on the main thread after resources initialize and before workers receive their first snapshot.'
});

/** Gives input and preparation systems precedence over conflicting tick work. */
export const PreTick = builtIn(new Phase(), {
	name: '@dark-star/ecs/PreTick',
	displayName: 'Pre-Tick',
	description: 'Prepares input and other data for the current tick before conflicting simulation systems run.'
});

/** Default group for systems registered without a phase. */
export const Tick = builtIn(new Phase().after(PreTick), {
	name: '@dark-star/ecs/Tick',
	displayName: 'Tick',
	description: 'Runs the main simulation updates and includes systems registered without an explicit phase.'
});

/** Runs after conflicting work in both preceding groups, before the tick-end commit. */
export const PostTick = builtIn(new Phase().after(Tick), {
	name: '@dark-star/ecs/PostTick',
	displayName: 'Post-Tick',
	description: 'Runs presentation and other final updates after conflicting simulation work and before the end-of-tick commit.'
});

/** Runs once on main during shutdown while world resources are still available. */
export const Dispose = builtIn(new Phase(undefined, PhaseSchedule.Dispose), {
	name: '@dark-star/ecs/Dispose',
	displayName: 'Dispose',
	description: 'Runs cleanup once on the main thread while world resources are still available.'
});

/**
 * Creates a group within an existing phase. A world discovers groups from its
 * registered systems and follows their parent and ordering links during the build.
 *
 * @param parent - Enclosing phase. Defaults to {@link Tick}.
 * @returns A reusable phase descriptor with no world-specific state.
 */
export const phase = (parent: Phase = Tick): Phase => {
	assert(parent instanceof Phase, 'Expected a parent phase');
	return new Phase(parent);
};
