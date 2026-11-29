import type { Observer } from '@dark-star/misc';

import { Entity } from '../component';
import type { Component, ComponentId } from '../component';
import type { TableId, TableMap } from '../storage';
import type { RegistryView } from '../storage/registry';

import type { Query, QueryFilter } from './query';
import type { ReadonlyTable } from '../storage/table/table';

/**
 * Registry that matches tables against query filters.
 */
export class QueryRegistry implements Disposable {
	/**
	 * @private
	 *
	 * Registry used to resolve components and tables.
	 */
	#registry: RegistryView;
	/**
	 * @private
	 *
	 * Registered queries managed by this registry.
	 */
	#queries: Query[] = [];

	/**
	 * Creates a query registry bound to a registry instance.
	 *
	 * @param registry - Registry to query against.
	 */
	constructor(registry: RegistryView) {
	    this.#registry = registry;

	    registry.onTableCreated.subscribe(this.#onTableCreated);
	}

	/**
	 * Registers a query for the given filter and returns the query handle.
	 *
	 * @remarks
	 * The returned query holds live table matches and updates as new tables are created.
	 * Empty filters match all existing tables and future tables. When only `none`
	 * is provided, all tables that do not contain the excluded components are matched.
	 *
	 * @typeParam T - Ordered tuple of selected descriptors or system parameters.
	 * @typeParam TAll - Components required in every matching table.
	 * @typeParam TSome - Components that are alternatives in the query filter.
	 * @typeParam TNone - Components excluded by the query filter.
	 * @param requiredId - Optional registered ID that must be present in every matching table, such
	 *   as a relationship pair.
	 *
	 * @example
	 * ```ts
	 * import { Registry, component } from '@dark-star/entities';
	 * import { uint32 } from '@dark-star/schema';
	 *
	 * const registry = new Registry();
	 * const Position = component({ x: uint32, y: uint32 });
	 * const Velocity = component({ x: uint32, y: uint32 });
	 *
	 * registry.registerComponent(Position);
	 * registry.registerComponent(Velocity);
	 *
	 * const query = registry.queries.registerQuery({
	 * 	all: new Set([Position]),
	 * 	some: new Set([Velocity]),
	 * 	none: new Set()
	 * });
	 *
	 * for (const table of query.tables) {
	 * 	// iterate matching tables
	 * }
	 * ```
	 *
	 * @param filter - Component filter for the query.
	 * @returns Query handle with matched tables.
	 * @throws When a component in the filter is not registered.
	 */
	public registerQuery<
	    T extends readonly unknown[],
	    TAll extends Component,
	    TSome extends Component,
	    TNone extends Component
	>(filter: QueryFilter, requiredId?: ComponentId): Query {
		const all = this.#convertComponentsToIds(filter.all);
		if (requiredId !== undefined) {
			all.push(requiredId);
		}

	    const query: Query = {
	        terms: [
	            all,
	            this.#convertComponentsToIds(filter.some),
	            this.#convertComponentsToIds(filter.none)
	        ],
	        tables: [],
	        tableIds: new Set(),
	        tableEpoch: 0
	    };

	    this.#addMatchingTablesToQuery(query);
	    this.#queries.push(query);

	    return query;
	}

	/**
	 * Clears all registered queries and detaches from table creation events.
	 *
	 * @returns void
	 */
	public dispose(): void {
		this.#registry.onTableCreated.unsubscribe(this.#onTableCreated);

		for (const query of this.#queries) {
			query.tables.length = 0;
			query.tableIds.clear();
			query.tableEpoch = 0;
		}
		this.#queries.length = 0;
	}

	/**
	 * Disposes the registry using the `using` statement protocol.
	 *
	 * @returns void
	 */
	[Symbol.dispose](): void {
		this.dispose();
	}

	/**
	 * @private
	 *
	 * Converts component descriptors to component ids.
	 *
	 * @param components - Component descriptors.
	 * @returns Component ids.
	 */
	#convertComponentsToIds(components: ReadonlySet<Component>): ComponentId[] {
	    const ids = new Array<ComponentId>(components.size);
	    let index = 0;

	    for (const component of components) {
	        const id = this.#registry.resolveComponentId(component);
	        ids[index] = id;
	        index++;
	    }

	    return ids;
	}

	/**
	 * @private
	 *
	 * Table creation observer that updates registered queries.
	 *
	 * @param table - Newly registered table to check against the live queries.
	 */
	#onTableCreated: Observer<ReadonlyTable> = (table: ReadonlyTable): void => this.#addTableToMatchingQueries(table);

	/**
	 * @private
	 *
	 * Populates a query with tables that match its terms.
	 *
	 * @param query - Query to populate.
	 * @returns void
	 */
	#addMatchingTablesToQuery(query: Query): void {
	    const registry = this.#registry;
	    const [all, some, none] = query.terms;

	    if (all.length > 0) {
	        let seedComponentId = all[0];
	        let seedSize = registry.getTablesForComponent(seedComponentId)?.size ?? 0;

	        for (let i = 1; i < all.length; i++) {
	            const componentId = all[i];
	            const size = registry.getTablesForComponent(componentId)?.size ?? 0;

	            if (size < seedSize) {
	                seedComponentId = componentId;
	                seedSize = size;
	            }
	        }

	        const seedTables = registry.getTablesForComponent(seedComponentId);
	        if (!seedTables || seedTables.size === 0) {
	            return;
	        }

	        seedTables.forEach((_column, tableId) => {
	            const table = registry.getTable(tableId);
	            if (!table) {
	                return;
	            }

	            for (const componentId of all) {
	                if (componentId === seedComponentId) {
	                    continue;
	                }

	                if (!registry.hasComponentInTable(componentId, tableId, table)) {
	                    return;
	                }
	            }

	            for (const componentId of none) {
	                if (registry.hasComponentInTable(componentId, tableId, table)) {
	                    return;
	                }
	            }

	            if (some.length > 0) {
	                let hasAny = false;

	                for (const componentId of some) {
	                    if (registry.hasComponentInTable(componentId, tableId, table)) {
	                        hasAny = true;
	                        break;
	                    }
	                }

	                if (!hasAny) {
	                    return;
	                }
	            }

	            this.#addTableToQuery(query, table);
	        });

	        return;
	    }

	    if (some.length > 0) {
	        const seenTableIds = new Set<TableId>();

	        for (const componentId of some) {
	            const tables = registry.getTablesForComponent(componentId);
	            if (!tables) {
	                continue;
	            }

	            tables.forEach((_column, tableId) => {
	                if (seenTableIds.has(tableId)) {
	                    return;
	                }

	                const table = registry.getTable(tableId);
	                if (!table) {
	                    return;
	                }

	                for (const noneComponentId of none) {
	                    if (registry.hasComponentInTable(noneComponentId, tableId, table)) {
	                        return;
	                    }
	                }

	                seenTableIds.add(tableId);
	                this.#addTableToQuery(query, table);
	            });
	        }
	    }

	    if (all.length === 0 && some.length === 0) {
	        const entityComponentId = registry.resolveComponentId(Entity);
	        const tables = registry.getTablesForComponent(entityComponentId);
	        if (!tables) {
	            return;
	        }

	        tables.forEach((_column, tableId) => {
	            const table = registry.getTable(tableId);
	            if (!table) {
	                return;
	            }

	            for (const componentId of none) {
	                if (registry.hasComponentInTable(componentId, tableId, table)) {
	                    return;
	                }
	            }

	            this.#addTableToQuery(query, table);
	        });
	    }
	}

	/**
	 * @private
	 *
	 * Updates all registered queries with a newly created table.
	 *
	 * @param table - Newly created table.
	 * @returns void
	 */
	#addTableToMatchingQueries(table: ReadonlyTable): void {
	    const registry = this.#registry;

	    queryLoop: for (const query of this.#queries) {
	        const [all, some, none] = query.terms;

	        for (const componentId of none) {
	            if (registry.hasComponentInTable(componentId, table.id, table)) {
	                continue queryLoop;
	            }
	        }

	        for (const componentId of all) {
	            if (!registry.hasComponentInTable(componentId, table.id, table)) {
	                continue queryLoop;
	            }
	        }

	        if (some.length > 0) {
	            for (const componentId of some) {
	                if (registry.hasComponentInTable(componentId, table.id, table)) {
	                    this.#addTableToQuery(query, table);
	                    continue queryLoop;
	                }
	            }
	        } else {
	            this.#addTableToQuery(query, table);
	        }
	    }
	}

	/**
	 * @private
	 *
	 * Adds a table to a query if not already present.
	 *
	 * @param query - Query to update.
	 * @param table - Table to add.
	 * @returns void
	 */
	#addTableToQuery(query: Query, table: ReadonlyTable): void {
	    if (query.tableIds.has(table.id)) {
	        return;
	    }

	    query.tableIds.add(table.id);
	    query.tables.push(table);
	    query.tableEpoch++;
	}
}
