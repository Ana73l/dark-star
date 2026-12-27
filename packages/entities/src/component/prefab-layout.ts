import type { Component, ComponentWriteData } from './component';
import type { Prefab } from './prefab';
import type { DirectedRelationship } from './relationship';

/** @internal Direction of a prefab link relative to the containing entity. */
export const RelationshipDirection = {
	Incoming: 0,
	Outgoing: 1
} as const;

/** @internal Numeric direction used when compiling prefab links. */
export type RelationshipDirection = (typeof RelationshipDirection)[keyof typeof RelationshipDirection];

/** @internal An occurrence of a related descriptor with its own optional pair data. */
export interface PrefabLink extends DirectedRelationship {
	readonly related: Prefab;
	readonly data?: ComponentWriteData<any>;
}

/**
 * @internal
 *
 * A contiguous range of columns for one entity in a flattened spawn.
 * The last `targets.length` columns represent relationships to earlier nodes.
 * A worker sends these small indices instead of world-specific entity IDs.
 */
export interface SpawnNode {
	readonly start: number;
	readonly end: number;
	readonly targets: readonly number[];
}

/**
 * @internal
 *
 * One slot per declared component or pair across the entire instance.
 * Array spawns and flat prefabs need only the component list.
 */
export interface SpawnDefinition {
	readonly components: readonly Component[];
	readonly defaults?: readonly (ComponentWriteData<any> | undefined)[];
	readonly nodes?: readonly SpawnNode[];
	readonly root?: number;
	readonly owners?: readonly Prefab[];
}

/**
 * @internal
 *
 * Orders a prefab tree once so every pair target has a live ID when its source is inserted.
 * Outgoing targets precede their owner, whereas incoming sources follow it.
 * Multiple occurrences of a descriptor receive distinct column ranges.
 */
export const compilePrefab = (
	root: Prefab, linksOf: (value: Prefab) => readonly PrefabLink[] | undefined,
	defaultsOf: (value: Prefab) => SpawnDefinition['defaults']
): SpawnDefinition => {
	if (!linksOf(root)) {
		return Object.freeze({ components: root.components, defaults: defaultsOf(root) });
	}

	const components: Component[] = [];
	const defaults: (ComponentWriteData<any> | undefined)[] = [];
	const owners: Prefab[] = [];
	const nodes: SpawnNode[] = [];
	const visit = (owner: Prefab, parent?: number, incoming?: PrefabLink): number => {
		const links = linksOf(owner);
		const targets: number[] = [];
		const pairs: PrefabLink[] = [];
		if (incoming) {
			targets.push(parent!);
			pairs.push(incoming);
		}

		if (links) {
			for (const link of links) {
				if (link.direction !== RelationshipDirection.Outgoing) {
					continue;
				}

				// Nesting a part under a new exclusive owner replaces its previous owner.
				// Skip that entire branch before it can allocate an unreachable entity.
				if (incoming?.relationship === link.relationship && link.relationship.isExclusive) {
					continue;
				}

				targets.push(visit(link.related));
				pairs.push(link);
			}
		}

		const index = nodes.length;
		const start = components.length;
		const values = defaultsOf(owner);
		for (let i = 0, count = owner.components.length; i < count; i++) {
			if (values?.[i]) {
				defaults[components.length] = values[i];
			}
			components.push(owner.components[i]);
		}
		for (const pair of pairs) {
			if (pair.data) {
				defaults[components.length] = pair.data;
			}
			components.push(pair.relationship);
		}
		owners.push(owner);
		nodes.push(Object.freeze({ start, end: components.length, targets: Object.freeze(targets) }));
		if (links) {
			for (const link of links) {
				if (link.direction === RelationshipDirection.Incoming) {
					visit(link.related, index, link);
				}
			}
		}

		return index;
	};

	const index = visit(root);
	return Object.freeze({
		components: Object.freeze(components),
		nodes: Object.freeze(nodes),
		owners: Object.freeze(owners),
		root: index,
		defaults: defaults.length ? Object.freeze(defaults) : undefined
	});
};
