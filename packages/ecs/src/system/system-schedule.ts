import { assert } from '@dark-star/misc';

import { AccessType, isAccess } from '../access';
import type { Access } from '../access';
import { EventDescriptor } from '../event';
import { QuerySelector } from '../query/query-selector';
import { ResourceDescriptor } from '../resource';
import { resourceAccess } from '../resource/resource-partition';
import { isComponentAccess } from './component-access';
import type { Phase } from './phase';
import { compilePhaseEdges } from './phase-order';
import type { PhaseEdge } from './phase-order';
import type { System } from './system';
import { isSystemParameter } from './system-parameter';

/**
 * Exclusive system count limit for the dependency graph's Uint16 indices.
 */
export const MAX_SYSTEM_COUNT = 0xffff;

/**
 * @internal
 *
 * Dependency graph indexed by system registration order.
 */
type Graph = {
	/**
	 * Systems represented by the graph, in registration order.
	 */
	nodes: readonly System[];
	/**
	 * Successor indices for each system.
	 */
	edges: number[][];
	/**
	 * Number of outstanding predecessors for each system.
	 */
	indegrees: Uint16Array;
};

/**
 * @internal
 *
 * Checks whether this access can only read its target.
 *
 * @param access - The declared read or write access mode.
 * @returns True for read access.
 */
const isReadOnlyAccess = (access: Access<any>): boolean => access.access === AccessType.Read;

/**
 * @internal
 *
 * Checks whether two explicit accesses require exclusive use of the same target.
 *
 * @param left - First input in the comparison.
 * @param right - Second input in the comparison.
 * @returns True for matching targets when either access writes.
 */
const isAccessConflict = (left: Access<any>, right: Access<any>): boolean => {
	if (left.target !== right.target) {
		return false;
	}

	return !(isReadOnlyAccess(left) && isReadOnlyAccess(right));
};

/**
 * @internal
 *
 * Dispatches a parameter conflict check to its descriptor-specific implementation.
 *
 * @param param - First parameter including any access wrapper.
 * @param target - Unwrapped first target.
 * @param other - Second parameter including any access wrapper.
 * @param otherTarget - Unwrapped second target.
 * @returns True when the first descriptor reports a conflict.
 */
const conflictsWith = (param: unknown, target: unknown, other: unknown, otherTarget: unknown): boolean => {
	if (target instanceof EventDescriptor || target instanceof ResourceDescriptor) {
		return target.conflictsWith(other, isAccess(param) ? param.access : AccessType.Write);
	}
	if (isComponentAccess(target)) {
		return target.conflictsWith(other);
	}
	return isSystemParameter(target) && target.conflictsWith(otherTarget);
};

/**
 * @internal
 *
 * Recognizes a simple query eligible for table-disjointness checks.
 *
 * @param param - Parameter declaration being checked or resolved.
 * @returns True for a query selector without relationship terms, including wrapped selectors.
 */
const isQueryParameter = (param: unknown): boolean => {
	if (param instanceof QuerySelector) {
		return !param.hasRelationshipTerms;
	}

	if (isAccess(param)) {
		return param.target instanceof QuerySelector && !param.target.hasRelationshipTerms;
	}

	return false;
};

/**
 * @internal
 * Checks whether two declared parameters conflict when executed in the same stage.
 *
 * @remarks
 * A partition parameter contributes the access mode of its parent resource, because
 * its active regions are selected later. Both parameters can report a conflict.
 *
 * @param left - First parameter or access wrapper.
 * @param right - Second parameter or access wrapper.
 * @returns Whether the scheduler must separate the accesses.
 */
export const parametersConflict = (left: unknown, right: unknown): boolean => {
	left = resourceAccess(left);
	right = resourceAccess(right);
	const leftTarget = isAccess(left) ? left.target : left;
	const rightTarget = isAccess(right) ? right.target : right;
	if (isAccess(left) && isAccess(right)) {
		if (!isSystemParameter(leftTarget) && !isSystemParameter(rightTarget)) {
			return isAccessConflict(left, right);
		}
	}

	return conflictsWith(left, leftTarget, right, rightTarget) || conflictsWith(right, rightTarget, left, leftTarget);
};

/**
 * @internal
 *
 * Tests whether two sets of table IDs share an entry.
 *
 * @param left - First input in the comparison.
 * @param right - Second input in the comparison.
 * @returns True when the sets overlap.
 */
const setsIntersect = (left: ReadonlySet<number>, right: ReadonlySet<number>): boolean => {
	let smaller = left;
	let larger = right;

	if (left.size > right.size) {
		smaller = right;
		larger = left;
	}

	for (const value of smaller) {
		if (larger.has(value)) {
			return true;
		}
	}

	return false;
};

/**
 * @internal
 *
 * Checks parameter access and applies table disjointness for eligible query conflicts.
 *
 * @param left - First input in the comparison.
 * @param right - Second input in the comparison.
 * @param leftIndex - First system's registration index.
 * @param rightIndex - Second system's registration index.
 * @param tableSets - Optional known matching tables per system.
 * @returns True when the systems must be scheduled in separate stages.
 */
const systemsConflict = (
	left: System,
	right: System,
	leftIndex: number,
	rightIndex: number,
	tableSets?: ReadonlyArray<ReadonlySet<number> | null>
): boolean => {
	const leftParams = left.params;
	const rightParams = right.params;
	let hasConflict = false;
	let hasNonQueryConflict = false;

	for (let i = 0; i < leftParams.length; i++) {
		for (let j = 0; j < rightParams.length; j++) {
			if (parametersConflict(leftParams[i], rightParams[j])) {
				hasConflict = true;
				if (!(isQueryParameter(leftParams[i]) && isQueryParameter(rightParams[j]))) {
					hasNonQueryConflict = true;
				}
			}
		}
	}

	if (!hasConflict) {
		return false;
	}

	if (hasNonQueryConflict) {
		return true;
	}

	if (!tableSets) {
		return true;
	}

	const leftTables = tableSets[leftIndex];
	const rightTables = tableSets[rightIndex];
	if (!leftTables || !rightTables) {
		return true;
	}

	return setsIntersect(leftTables, rightTables);
};

/**
 * @internal
 *
 * Builds the registered systems' dependency edges and predecessor counts.
 *
 * @throws If the system count exceeds the graph's index capacity.
 * @param systems - Systems in their world registration order.
 * @param phaseEdges - Ordered pairs whose parameters can conflict.
 * @param tableSets - Current query matches for the pooled schedule.
 * @returns The graph used for topological ordering.
 */
const buildGraph = (
	systems: readonly System[],
	phaseEdges?: readonly PhaseEdge[],
	tableSets?: StageBuildOptions['tableSets']
): Graph => {
	const count = systems.length;
	assert(count < MAX_SYSTEM_COUNT, 'System count exceeds Uint16 index capacity');
	const indexBySystem = new Map<System, number>();

	for (let i = 0; i < count; i++) {
		indexBySystem.set(systems[i], i);
	}

	const edges: number[][] = new Array(count);
	for (let i = 0; i < count; i++) {
		edges[i] = [];
	}
	const indegrees = new Uint16Array(count);

	// Resolve both declarations here so shared systems never retain their callers.
	const addEdge = (from: number | undefined, to: number | undefined): void => {
		if (from === undefined || to === undefined || edges[from].includes(to)) {
			return;
		}

		edges[from].push(to);
		indegrees[to]++;
	};

	for (let i = 0; i < count; i++) {
		const system = systems[i];

		for (const next of system.beforeSystems) {
			addEdge(i, indexBySystem.get(next));
		}

		for (const previous of system.afterSystems) {
			addEdge(indexBySystem.get(previous), i);
		}
	}

	if (phaseEdges) {
		for (const [from, to] of phaseEdges) {
			const earlier = systems[from];
			const later = systems[to];
			if (earlier.beforeSystems.has(later) || later.afterSystems.has(earlier)) {
				continue;
			}
			if (!tableSets || systemsConflict(earlier, later, from, to, tableSets)) {
				edges[from].push(to);
				indegrees[to]++;
			}
		}
	}

	return { nodes: systems, edges, indegrees };
};

/**
 * Topologically orders registered systems for serial execution.
 *
 * @throws If the graph contains a dependency cycle.
 * @param systems - Systems in their world registration order.
 * @param phases - Optional phase assignments for this schedule.
 * @returns System indices in dependency order.
 */
export const buildExecutionOrder = (
	systems: readonly System[],
	phases?: ReadonlyMap<System, Phase>
): number[] => orderSystems(buildGraph(systems, compilePhaseEdges(systems, phases, systemsConflict)));

/**
 * @internal
 *
 * Consumes the graph's indegrees in dependency order. A remaining node after
 * the ready queue drains indicates a cycle, even if its query currently has no rows.
 */
const orderSystems = ({ nodes, edges, indegrees }: Graph): number[] => {
	const ready: number[] = [];
	const ordered: number[] = [];

	for (let i = 0; i < indegrees.length; i++) {
		if (indegrees[i] === 0) {
			ready.push(i);
		}
	}

	let cursor = 0;
	while (cursor < ready.length) {
		const index = ready[cursor];
		cursor++;

		ordered.push(index);

		const outgoing = edges[index];
		for (let i = 0; i < outgoing.length; i++) {
			const neighbor = outgoing[i];
			indegrees[neighbor]--;
			if (indegrees[neighbor] === 0) {
				ready.push(neighbor);
			}
		}
	}

	assert(ordered.length === nodes.length, 'System dependency graph contains a cycle');

	return ordered;
};

/**
 * Optional scope information for disjoint query conflict checks.
 */
export type StageBuildOptions = {
	/** World-local phase membership, keyed by registered descriptor. */
	phases?: ReadonlyMap<System, Phase>;
	/**
	 * Known matching table IDs per system. A null entry requires conservative conflict handling.
	 */
	tableSets?: ReadonlyArray<ReadonlySet<number> | null>;
};

/**
 * Groups dependency-ready systems into stages without known access conflicts.
 *
 * @throws If the graph contains a dependency cycle.
 * @param systems - Systems in their world registration order.
 * @param options - Phase assignments and matching table sets for query conflicts.
 * @returns Stages containing system registration indices.
 */
export const buildExecutionStages = (
	systems: readonly System[],
	options: StageBuildOptions = {}
): number[][] => createStageBuilder(systems, options.phases)(options.tableSets);

/**
 * @internal
 *
 * Captures the phase topology once for a pooled executor. Only the matching
 * table sets change when new archetypes invalidate the execution stages.
 *
 * @param systems - Systems in worker registration order.
 * @param phases - Assignments from the world builder.
 * @returns A stage compiler that accepts the current table snapshot.
 */
export const createStageBuilder = (systems: readonly System[], phases?: ReadonlyMap<System, Phase>) => {
	const phaseEdges = compilePhaseEdges(systems, phases, systemsConflict);
	// A new table can activate an edge that is dormant at startup. Validate the
	// combined graph once so a conflicting explicit dependency fails at build time.
	if (phaseEdges?.length && systems.some(system => system.beforeSystems.size || system.afterSystems.size)) {
		orderSystems(buildGraph(systems, phaseEdges));
	}

	return (tableSets?: StageBuildOptions['tableSets']): number[][] =>
		groupStages(buildGraph(systems, phaseEdges, tableSets), tableSets);
};

/** @internal Consumes one dependency graph, grouping ready systems by compatible access. */
const groupStages = ({ nodes, edges, indegrees }: Graph, tableSets?: StageBuildOptions['tableSets']): number[][] => {
	const ready: number[] = [];
	const batches: number[][] = [];
	const total = nodes.length;
	let scheduledCount = 0;

	for (let i = 0; i < indegrees.length; i++) {
		if (indegrees[i] === 0) {
			ready.push(i);
		}
	}

	while (ready.length > 0) {
		const batchIndices: number[] = [];
		const deferred: number[] = [];

		for (let i = 0; i < ready.length; i++) {
			const index = ready[i];
			const system = nodes[index];

			let conflicts = false;
			for (let j = 0; j < batchIndices.length; j++) {
				if (systemsConflict(system, nodes[batchIndices[j]], index, batchIndices[j], tableSets)) {
					conflicts = true;
					break;
				}
			}

			if (conflicts) {
				deferred.push(index);
				continue;
			}

			batchIndices.push(index);
		}

		if (batchIndices.length === 0) {
			const index = deferred.shift();
			if (index === undefined) {
				break;
			}
			batchIndices.push(index);
		}

		batches.push(batchIndices);

		for (let i = 0; i < batchIndices.length; i++) {
			const index = batchIndices[i];
			scheduledCount++;

			const outgoing = edges[index];
			for (let j = 0; j < outgoing.length; j++) {
				const neighbor = outgoing[j];
				indegrees[neighbor]--;
				if (indegrees[neighbor] === 0) {
					deferred.push(neighbor);
				}
			}
		}

		ready.length = 0;
		for (let i = 0; i < deferred.length; i++) {
			ready.push(deferred[i]);
		}
	}

	assert(scheduledCount === total, 'System dependency graph contains a cycle');

	return batches;
};
