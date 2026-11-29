import { assert } from '@dark-star/misc';

import type { RelationshipEndpoint, RelationshipTerm } from '../component';
import { createPair, getIndex, getPairRelationIndex, getPairTargetIndex, isPair, NIL_ID, WILDCARD_ID } from '../id';
import type { EntityId } from '../id';
import type { ReadonlyTable, ReadonlyTablePage, RegistryView, TablePage } from '../storage';
import { pageOf, rowOf } from '../storage/entity/entity-registry';

import type { Query } from './query';

/**
 * @internal
 *
 * Contiguous rows in a single table page selected by a relationship query.
 */
export type RowRange = {
	/**
	 * Table whose type, layout, or pages are used.
	 */
	table: ReadonlyTable;
	/**
	 * Storage page whose rows or buffer are being operated on.
	 */
	page: ReadonlyTablePage;
	/**
	 * First selected row in the page, inclusive.
	 */
	start: number;
	/**
	 * Number of consecutive rows in the selected range.
	 */
	count: number;
};

/**
 * @internal
 *
 * Page and row span used to coalesce or exclude relationship matches.
 */
type TableRange = RowRange & { 
	/**
	 * Storage page whose rows or buffer are being operated on.
	 */
	page: TablePage };

// Numeric endpoints are slots, while bigint endpoints are fixed entity ids.
/**
 * @internal
 *
 * Slot reserved for the query's implicit current entity.
 */
const SELF = 0;
/**
 * @internal
 *
 * Compiled relationship endpoint represented by a variable slot or a fixed entity ID.
 */
type Endpoint = number | EntityId;
/**
 * @internal
 *
 * Relationship test with compiled endpoints and traversal bounds.
 */
type Term = {
	/**
	 * Relationship component that labels the edge.
	 */
	relation: EntityId;
	/**
	 * Origin of the data, descriptor, or storage being copied.
	 */
	source: Endpoint;
	/**
	 * Target descriptor, view, or storage receiving the operation.
	 */
	target: Endpoint;
	/**
	 * Maximum number of edges this compiled term can traverse.
	 */
	maxDepth: number;
	/**
	 * Caches candidate target indices per table for whole-page relationship matching.
	 */
	targetIndices: WeakMap<ReadonlyTable, readonly number[]>;
};
/**
 * @internal
 *
 * Current entity bindings indexed by the compiled variable slots.
 */
type Values = (EntityId | undefined)[];
/**
 * @internal
 *
 * Named entity bindings supplied to a relationship query iteration.
 */
type Bindings = EntityId | Readonly<Record<string, EntityId | undefined>>;

/**
 * @internal
 *
 * Resolves a compiled endpoint using its fixed ID or current variable binding.
 *
 * @param endpoint - Compiled endpoint to resolve.
 * @param values - Entity bindings indexed by variable slot.
 * @returns The resolved entity ID or undefined for an unbound variable.
 */
const valueOf = (endpoint: Endpoint, values: Values): EntityId | undefined =>
	typeof endpoint === 'number' ? values[endpoint] : endpoint;

/**
 * @internal
 *
 * Identifies a direct relationship that can match entire archetypes.
 *
 * @param terms - Relationship terms attached to the selector.
 * @returns The term eligible for matching whole pages, or undefined when row-level evaluation
 *   is needed.
 */
export const wholePageRelationship = (terms: readonly RelationshipTerm[]): RelationshipTerm | undefined => {
	const term = terms[0];
	if (terms.length === 1 && term.source === '$this' && term.target !== '$this' && term.maxDepth === 1) {
		return term;
	}

	return undefined;
};

/**
 * @internal
 *
 * A relationship plan over a registered component query and the live entity index.
 */
export class RelationshipQuery {
	/**
	 * @private
	 *
	 * Registry used to resolve world-local storage or component IDs.
	 */
	readonly #registry: RegistryView;
	/**
	 * @private
	 *
	 * Zero-based index of the item to access.
	 */
	readonly #index: NonNullable<RegistryView['entityIndex']>;
	/**
	 * @private
	 *
	 * Maps relationship variable names to their compiled slot indices.
	 */
	readonly #slots = new Map<string, number>();
	/**
	 * @private
	 *
	 * Query component or relationship constraints.
	 */
	readonly #terms: readonly Term[];
	/**
	 * @private
	 *
	 * Whether the compiled relationship plan can emit entire matching pages.
	 */
	readonly #wholePages: boolean;

	/**
	 * Compiles relationship endpoints and retains the table query and traversal terms.
	 *
	 * @param registry - Registry used to resolve relationship IDs and live endpoints.
	 * @param query - Base query supplying candidate tables.
	 * @param terms - Relationship terms to bind and check.
	 */
	constructor(registry: RegistryView, public readonly query: Readonly<Query>, terms: readonly RelationshipTerm[]) {
		assert(registry.entityIndex, 'Relationship queries require an entity index');
		assert(terms.length > 0, 'Relationship queries require at least one term');

		this.#registry = registry;
		this.#index = registry.entityIndex;
		this.#wholePages = wholePageRelationship(terms) !== undefined;
		this.#terms = terms.map((term) => ({
			relation: registry.resolveComponentId(term.relation),
			source: this.#compileEndpoint(term.source),
			target: this.#compileEndpoint(term.target),
			maxDepth: term.maxDepth,
			targetIndices: new WeakMap()
		}));
	}

	/**
	 * Reports whether the plan can assign whole pages to workers.
	 *
	 * @returns True when the relationship terms permit page sharding.
	 */
	public get wholePages(): boolean {
		return this.#wholePages;
	}

	/**
	 * Prepares an iteration with the supplied relationship variables and optional table
	 * restriction.
	 *
	 * @param bindings - Entity IDs for named variables used by the terms.
	 * @param shardTables - Optional tables assigned to this worker shard.
	 * @returns A function producing a fresh iterator over matching row ranges.
	 */
	public bind(bindings?: Bindings, shardTables?: readonly ReadonlyTable[]): () => IterableIterator<RowRange> {
		const values: Values = new Array(this.#slots.size + 1);

		if (typeof bindings === 'bigint') {
			assert(this.#slots.size === 1, 'A bare entity id requires exactly one relationship binding');

			values[1] = bindings;
		} else if (bindings) {
			for (const name of Object.keys(bindings)) {
				const slot = this.#slots.get(name);
				assert(slot !== undefined, `Unknown relationship binding: ${name}`);

				values[slot] = bindings[name];
			}
		}

		return () => this.#ranges(values, shardTables);
	}

	/**
	 * @private
	 *
	 * Converts a named variable or literal ID to its indexed query representation.
	 *
	 * @param endpoint - Relationship endpoint from the query term.
	 * @returns The compiled variable slot or literal target.
	 */
	#compileEndpoint(endpoint: RelationshipEndpoint): Endpoint {
		if (typeof endpoint === 'bigint') {
			return endpoint;
		}
		if (endpoint === '$this') {
			return SELF;
		}

		const name = endpoint.slice(1);
		assert(endpoint.startsWith('$') && name.length > 0, 'Invalid relationship variable');

		let slot = this.#slots.get(name);
		if (slot === undefined) {
			slot = this.#slots.size + 1;
			this.#slots.set(name, slot);
		}

		return slot;
	}

	/**
	 * @private
	 *
	 * Finds page and row ranges matching the bound query.
	 *
	 * @param bound - Initial values of the compiled variables.
	 * @param shardTables - Optional subset of candidate tables.
	 * @returns Matching row ranges.
	 */
	*#ranges(bound: Values, shardTables?: readonly ReadonlyTable[]): IterableIterator<RowRange> {
		for (const id of bound) {
			if (id !== undefined && !this.#index.getTableId(id)) {
				return;
			}
		}
		for (const { source, target } of this.#terms) {
			if ((typeof source === 'bigint' && !this.#index.getTableId(source)) ||
				(typeof target === 'bigint' && !this.#index.getTableId(target))) {
				return;
			}
		}

		const first = this.#terms[0];
		const target = valueOf(first.target, bound);

		if (this.#wholePages) {
			// All rows of a matching archetype hold the same exact pair.
			const pair = createPair(first.relation, target ?? WILDCARD_ID);
			const tables = shardTables ?? this.#sourceTables(pair);
			const matches = shardTables ? this.#registry.getTablesForComponent(pair) : this.query.tableIds;
			for (const table of tables) {
				if (matches?.has(table.id)) {
					yield* this.#tableRanges(table);
				}
			}
			return;
		}

		if (this.#terms.length === 1 && first.source === SELF && target !== undefined) {
			yield* this.#descendantRanges(first, target);
			return;
		}

		const terms = this.#orderTerms(bound);
		const seen = new Set<EntityId>();
		let range: RowRange | undefined;

		for (const id of this.#match(terms, 0, bound.slice())) {
			if (id === undefined) {
				for (const table of this.query.tables) {
					yield* this.#tableRanges(table);
				}
				return;
			}
			if (seen.has(id)) {
				continue;
			}
			seen.add(id);

			const table = this.#registry.getTable(this.#index.getTableId(id));
			const location = this.#index.getPackedLocation(id);
			const page = table?.pages[pageOf(location)];
			const row = rowOf(location);
			if (!table || !page || row >= page.count) {
				continue;
			}
			if (range?.page === page && range.start + range.count === row) {
				range.count++;
				continue;
			}
			if (range) {
				yield range;
			}

			range = { table, page, start: row, count: 1 };
		}
		if (range) {
			yield range;
		}
	}

	/**
	 * @private
	 *
	 * Walks relationship descendants and yields the ranges covered by matching entities.
	 *
	 * @param term - Compiled traversal term.
	 * @param root - Starting entity for traversal.
	 * @returns Row ranges for the matching descendants.
	 */
	*#descendantRanges(term: Term, root: EntityId): IterableIterator<RowRange> {
		const table = this.#registry.getTable(this.#index.getTableId(root));
		const location = this.#index.getPackedLocation(root);
		const page = table?.pages[pageOf(location)];
		const row = rowOf(location);
		if (!table || !page || row >= page.count) {
			return;
		}

		const seed: TableRange = { table, page, start: row, count: 1 };
		let frontier = [seed];
		let next: TableRange[] = [];
		// A pair shares its target across every row in an archetype.
		const visited = new Set<number>();

		for (let depth = 1; frontier.length > 0; depth++) {
			const expand = depth < term.maxDepth;
			for (const { page, start, count } of frontier) {
				for (let row = start, end = start + count; row < end; row++) {
					const pair = createPair(term.relation, page.entities[row]);
					for (const source of this.#sourceTables(pair)) {
						if (visited.has(source.id)) {
							continue;
						}
						visited.add(source.id);

						const match = this.query.tableIds.has(source.id);
						if (!expand && !match) {
							continue;
						}
						for (const range of this.#tableRanges(source, seed)) {
							if (expand) {
								next.push(range);
							}
							if (match) {
								yield range;
							}
						}
					}
				}
			}

			frontier.length = 0;
			const previous = frontier;
			frontier = next;
			next = previous;
		}
	}

	/**
	 * @private
	 *
	 * Selects a matching order that favors terms with known endpoint bindings.
	 *
	 * @param bound - Initial variable values for this iteration.
	 * @returns The terms in evaluation order.
	 */
	#orderTerms(bound: Values): Term[] {
		const known = bound.map((id) => id !== undefined);
		const pending = this.#terms.slice();
		const ordered: Term[] = [];

		while (pending.length > 0) {
			let best = 0;
			let bestScore = -1;
			for (let i = 0; i < pending.length; i++) {
				const { source, target } = pending[i];
				const score = Number(typeof source === 'bigint' || known[source] === true)
					+ Number(typeof target === 'bigint' || known[target] === true);
				if (score > bestScore) {
					best = i;
					bestScore = score;
				}
			}

			const [term] = pending.splice(best, 1);
			ordered.push(term);
			if (typeof term.source === 'number') {
				known[term.source] = true;
			}
			if (typeof term.target === 'number') {
				known[term.target] = true;
			}
		}

		return ordered;
	}

	/**
	 * @private
	 *
	 * Recursively evaluates terms and yields entities satisfying their endpoint bindings.
	 *
	 * @param terms - Compiled terms in evaluation order.
	 * @param i - Index of the next term to test.
	 * @param values - Current bindings, reused during matching.
	 * @returns Matches produced by the remaining terms.
	 */
	*#match(terms: readonly Term[], i: number, values: Values): IterableIterator<EntityId | undefined> {
		if (i === terms.length) {
			yield values[SELF];
			return;
		}

		const term = terms[i];
		const source = valueOf(term.source, values);
		const target = valueOf(term.target, values);

		if (source === undefined && target === undefined) {
			const slot = term.source as number;
			for (const id of this.#sources(createPair(term.relation, WILDCARD_ID))) {
				if (this.#matchesSlot(slot, id)) {
					values[slot] = id;
					yield* this.#match(terms, i, values);
				}
			}
			values[slot] = undefined;
			return;
		}
		if (source !== undefined && target !== undefined) {
			if (this.#connects(term, source, target)) {
				yield* this.#match(terms, i + 1, values);
			}
			return;
		}

		const reverse = source === undefined;
		const slot = (reverse ? term.source : term.target) as number;
		const root = (reverse ? target : source) as EntityId;

		for (const id of this.#reachable(term, root, reverse)) {
			if (this.#matchesSlot(slot, id)) {
				values[slot] = id;
				yield* this.#match(terms, i + 1, values);
			}
		}
		values[slot] = undefined;
	}

	/**
	 * @private
	 *
	 * Checks whether a bound entity can satisfy the specified compiled slot.
	 *
	 * @param slot - Index of the endpoint variable.
	 * @param id - Candidate entity ID for that slot.
	 * @returns True when the entity satisfies the slot constraints.
	 */
	#matchesSlot(slot: number, id: EntityId): boolean {
		return slot !== SELF || this.query.tableIds.has(this.#index.getTableId(id));
	}

	/**
	 * @private
	 *
	 * Checks whether the relationship connects the two supplied entities within the term's
	 * traversal rules.
	 *
	 * @param term - Relationship test to apply.
	 * @param source - Entity at the source endpoint.
	 * @param target - Entity at the destination endpoint.
	 * @returns True when the term connects the endpoints.
	 */
	#connects(term: Term, source: EntityId, target: EntityId): boolean {
		if (term.maxDepth === 1) {
			const tableId = this.#index.getTableId(source);
			return this.#registry.hasComponentInTable(createPair(term.relation, target), tableId);
		}

		for (const id of this.#reachable(term, source, false)) {
			if (id === target) {
				return true;
			}
		}
		return false;
	}

	/**
	 * @private
	 *
	 * Enumerates reachable IDs within the compiled term's depth bounds.
	 *
	 * @param term - Relationship and traversal limits.
	 * @param root - Starting entity.
	 * @param reverse - Whether to follow edges toward sources.
	 * @returns Reachable entity IDs.
	 */
	*#reachable(term: Term, root: EntityId, reverse: boolean): IterableIterator<EntityId> {
		if (term.maxDepth === 1) {
			yield* this.#neighbors(term, root, reverse);
			return;
		}

		const seen = new Set<EntityId>([root]);
		const queue = [root];
		let head = 0;

		for (let depth = 0; head < queue.length && depth < term.maxDepth; depth++) {
			const end = queue.length;
			for (; head < end; head++) {
				for (const id of this.#neighbors(term, queue[head], reverse)) {
					if (!seen.has(id)) {
						seen.add(id);
						queue.push(id);
						yield id;
					}
				}
			}
		}
	}

	/**
	 * @private
	 *
	 * Enumerates a single step along the compiled relationship.
	 *
	 * @param term - Relationship descriptor and direction rules.
	 * @param root - Entity whose neighboring endpoints are requested.
	 * @param reverse - Whether to enumerate sources instead of targets.
	 * @returns Entity IDs adjacent to the supplied endpoint.
	 */
	*#neighbors(term: Term, root: EntityId, reverse: boolean): IterableIterator<EntityId> {
		if (reverse) {
			yield* this.#sources(createPair(term.relation, root));
			return;
		}

		const table = this.#registry.getTable(this.#index.getTableId(root));
		if (!table) {
			return;
		}

		let indices = term.targetIndices.get(table);
		if (!indices) {
			const relationIndex = getIndex(term.relation);
			const targets: number[] = [];
			for (const pair of table.type) {
				if (isPair(pair) && getPairRelationIndex(pair) === relationIndex) {
					targets.push(getPairTargetIndex(pair));
				}
			}
			indices = targets;
			term.targetIndices.set(table, indices);
		}

		for (const index of indices) {
			const id = this.#index.resolveId(index);
			if (id !== NIL_ID) {
				yield id;
			}
		}
	}

	/**
	 * @private
	 *
	 * Finds candidate source tables storing the given pair pattern.
	 *
	 * @param pair - Pair ID or pattern to match.
	 * @returns Matching tables within the base query scope.
	 */
	*#sourceTables(pair: EntityId): IterableIterator<ReadonlyTable> {
		const tables = this.#registry.getTablesForComponent(pair);
		if (tables) {
			for (const id of tables.keys()) {
				const table = this.#registry.getTable(id);
				if (table) {
					yield table;
				}
			}
		}
	}

	/**
	 * @private
	 *
	 * Enumerates entity IDs in the matching pair tables.
	 *
	 * @param pair - Pair ID or pattern to match.
	 * @returns Source entity IDs.
	 */
	*#sources(pair: EntityId): IterableIterator<EntityId> {
		for (const table of this.#sourceTables(pair)) {
			for (const page of table.pages) {
				const count = page.count;
				for (let i = 0; i < count; i++) {
					yield page.entities[i];
				}
			}
		}
	}

	/**
	 * @private
	 *
	 * Enumerates populated page ranges, omitting an optional excluded range.
	 *
	 * @param table - Matching table whose pages are visited.
	 * @param excluded - Range already accounted for by the caller.
	 * @returns Page ranges to include in iteration.
	 */
	*#tableRanges(table: ReadonlyTable, excluded?: TableRange): IterableIterator<TableRange> {
		for (const page of table.pages) {
			const count = page.count;
			if (page === excluded?.page) {
				const row = excluded.start;
				if (row > 0) {
					yield { table, page, start: 0, count: row };
				}
				if (row + 1 < count) {
					yield { table, page, start: row + 1, count: count - row - 1 };
				}
			} else if (count > 0) {
				yield { table, page, start: 0, count };
			}
		}
	}
}
