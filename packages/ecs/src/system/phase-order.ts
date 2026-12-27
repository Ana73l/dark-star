import { assert } from '@dark-star/misc';

import { Tick } from './phase';
import type { Phase } from './phase';
import type { System } from './system';

/**
 * @internal
 *
 * A pair of potentially conflicting systems in phase order. Query table
 * disjointness is checked separately when the executor builds its stages.
 */
export type PhaseEdge = readonly [earlier: number, later: number];

/**
 * @internal
 *
 * Temporary boundaries used only while compiling the hierarchy. Entering a
 * parent reaches all children. Leaving a child reaches its parent's exit.
 */
type Boundary = {
	next: Boundary[];
	members: number[];
};

/**
 * @internal
 *
 * Computes phase reachability before filtering by access. If A precedes B and
 * B precedes C, a writer in A must precede a reader in C even when B is empty.
 * Walking from exits to entries also keeps unordered siblings independent.
 *
 * @param systems - Systems in one schedule, in world registration order.
 * @param phases - World-local assignments. Missing entries belong to Tick.
 * @param conflicts - Conservative test before matching tables are known.
 * @returns Candidate edges to reuse across changes to the set of archetypes.
 * @throws If a phase depends on itself, directly or through other groups.
 */
export const compilePhaseEdges = (
	systems: readonly System[],
	phases: ReadonlyMap<System, Phase> | undefined,
	conflicts: (left: System, right: System, from: number, to: number) => boolean
): PhaseEdge[] | undefined => {
	if (!phases?.size) {
		return;
	}

	const groups = new Map<Phase, { entry: Boundary; exit: Boundary }>();
	const group = (phase: Phase) => {
		let found = groups.get(phase);
		if (!found) {
			const exit: Boundary = { next: [], members: [] };
			found = { entry: { next: [exit], members: [] }, exit };
			groups.set(phase, found);
		}
		return found;
	};

	for (let i = 0, count = systems.length; i < count; i++) {
		const { entry } = group(phases.get(systems[i]) ?? Tick);
		entry.members.push(i);
	}

	// Map iteration visits newly discovered parents and links without recursion.
	for (const [phase, { entry, exit }] of groups) {
		if (phase.parent) {
			const parent = group(phase.parent);
			parent.entry.next.push(entry);
			exit.next.push(parent.exit);
		}
		for (const earlier of phase.afterPhases) {
			group(earlier).exit.next.push(entry);
		}
		for (const later of phase.beforePhases) {
			exit.next.push(group(later).entry);
		}
	}

	const edges: PhaseEdge[] = [];
	const reachable = new Set<Boundary>();
	for (const { entry, exit } of groups.values()) {
		reachable.clear();
		reachable.add(exit);
		for (const node of reachable) {
			assert(node !== entry, 'Phase dependency graph contains a cycle');
			for (const next of node.next) {
				reachable.add(next);
			}
			if (node.members.length) {
				for (const from of entry.members) {
					for (const to of node.members) {
						if (conflicts(systems[from], systems[to], from, to)) {
							edges.push([from, to]);
						}
					}
				}
			}
		}
	}
	return edges;
};
