import { assert } from '@dark-star/misc';
import type { Observer, Observable } from '@dark-star/misc';
import {
	ReadonlyEntityIndex,
	QueryRegistry,
	createPair,
	isAny,
	isPair,
	isPairComponent,
	isWildcard,
	NIL_ID,
	getStoredComponent
} from '@dark-star/entities';
import type {
	Component,
	ComponentData,
	ComponentId,
	ComponentRegistry,
	EntityId,
	PairComponent,
	RegistryView,
	ReadonlyTable,
	TableId,
	TableMap
} from '@dark-star/entities';

import type { WorkerTableRegistry } from './worker-table-registry';

/**
 * @internal
 *
 * Read and query access to the worker's mirrored entity and table metadata.
 */
export class WorkerRegistry implements RegistryView {
	/**
	 * @private
	 *
	 * Component descriptors in the order used by this operation.
	 */
	#components: ComponentRegistry;
	/**
	 * @private
	 *
	 * Tables included in the current match set or operation.
	 */
	#tables: WorkerTableRegistry;
	/**
	 * @private
	 *
	 * Read-only entity index backed by buffers published by main.
	 */
	#entities: ReadonlyEntityIndex;
	/**
	 * @private
	 *
	 * Worker-local query registry matching published table metadata.
	 */
	#queries: QueryRegistry;

	/**
	 * @private
	 *
	 * Main-world revision assigned to this worker's current invocation.
	 */
	#writeRevision = 0;

	/**
	 * Binds descriptor IDs and replicated tables to the worker's queries.
	 *
	 * @param components - Worker component registry synchronized with main.
	 * @param tables - Mirrored table registry for this worker.
	 */
	constructor(components: ComponentRegistry, tables: WorkerTableRegistry) {
		this.#components = components;
		this.#tables = tables;
		this.#entities = new ReadonlyEntityIndex();
		this.#queries = new QueryRegistry(this);
	}

	/**
	 * @internal
	 *
	 * Exposes the read-only index used to resolve entity relationships.
	 *
	 * @returns Lookup methods for table, packed location, and live ID.
	 */
	public get entityIndex(): NonNullable<RegistryView['entityIndex']> {
		return this.#entities;
	}

	/**
	 * Exposes queries that match the worker's published tables.
	 *
	 * @returns The worker-local query registry.
	 */
	public get queries(): QueryRegistry {
		return this.#queries;
	}

	/**
	 * Exposes notifications when a new mirrored table becomes visible.
	 *
	 * @returns The worker table creation observable.
	 */
	public get onTableCreated(): Observable<ReadonlyTable> {
		return this.#tables.onTableCreated;
	}

	/**
	 * @internal
	 *
	 * Reads the main-world revision assigned to this worker invocation.
	 *
	 * @returns The assigned revision, or zero when stamping is inactive.
	 */
	public getWriteRevision(): number {
		return this.#writeRevision;
	}

	/**
	 * @internal
	 *
	 * Sets the stamp used by writable borrows during this worker invocation.
	 *
	 * @param revision - Current revision published by the main world.
	 */
	public setWriteRevision(revision: number): void {
		this.#writeRevision = revision;
	}

	/**
	 * Resolves a descriptor, including a relationship pair, to a world-local ID.
	 *
	 * @param component - Component descriptor or the registered ID where supported.
	 * @returns The matching component ID.
	 */
	public resolveComponentId(component: Component): ComponentId {
		if (isPairComponent(component)) {
			return this.#resolvePairId(component);
		}

		return this.#components.resolveComponentId(component);
	}

	/**
	 * Resolves a list of selections in declaration order.
	 *
	 * @param components - Descriptors or IDs in selection order.
	 * @returns The world-local IDs aligned with the selections.
	 */
	public resolveComponentIds(components: readonly (Component | ComponentId)[]): ComponentId[] {
		let hasNonId = false;
		for (let i = 0; i < components.length; i++) {
			if (typeof components[i] !== 'bigint') {
				hasNonId = true;
				break;
			}
		}

		if (!hasNonId) {
			return components as ComponentId[];
		}

		const resolved = new Array<ComponentId>(components.length);

		for (let i = 0; i < components.length; i++) {
			resolved[i] = this.#resolveComponentId(components[i] as Component | ComponentId);
		}

		return resolved;
	}

	/**
	 * Tests whether the shared entity index contains a live entity matching this ID.
	 *
	 * @param entityId - Entity ID including its generation.
	 * @returns True when the indexed entity generation matches.
	 */
	public exists(entityId: EntityId): boolean {
		return this.#entities.has(entityId);
	}

	/**
	 * Tests component presence using a world-local component ID.
	 *
	 * @param entityId - Entity ID including its generation.
	 * @param component - Registered component ID.
	 * @returns True when the entity has the component.
	 */
	public hasComponent(entityId: EntityId, component: ComponentId): boolean;
	/**
	 * Tests component presence using a descriptor.
	 *
	 * @param entityId - Entity ID including its generation.
	 * @param component - Component descriptor to resolve and check.
	 * @returns True when the entity has the component.
	 */
	public hasComponent(entityId: EntityId, component: Component): boolean;
	/**
	 * Checks whether the entity's mirrored table contains the selected component.
	 *
	 * @param entityId - Entity ID including its generation.
	 * @param component - Component descriptor or the registered ID where supported.
	 * @returns True when the entity and component are present.
	 */
	public hasComponent(entityId: EntityId, component: Component | ComponentId): boolean;
	/**
	 * Checks whether the entity's mirrored table contains the selected component.
	 *
	 * @param entityId - Entity ID including its generation.
	 * @param component - Component descriptor or the registered ID where supported.
	 * @returns True when the entity and component are present.
	 */
	public hasComponent(entityId: EntityId, component: Component | ComponentId): boolean {
		const componentId = this.#resolveComponentId(component as Component | ComponentId);
		if (!componentId) {
			return false;
		}

		const tableId = this.#entities.getTableId(entityId);
		if (!tableId) {
			return false;
		}

		return this.#tables.hasComponentInTable(componentId, tableId);
	}

	/**
	 * Gets mirrored tables containing a component and their column indices.
	 *
	 * @param componentId - World-local ID of the component.
	 * @returns The component's table map, or undefined when it has no entries.
	 */
	public getTablesForComponent(componentId: ComponentId): TableMap | undefined {
		return this.#tables.getTablesForComponent(componentId);
	}

	/**
	 * Tests whether the specified mirrored table contains the component.
	 *
	 * @param componentId - World-local ID of the component.
	 * @param tableId - ID of the table in the current registry.
	 * @param table - Optional table instance for the supplied ID.
	 * @returns True when the table contains the component.
	 */
	public hasComponentInTable(componentId: ComponentId, tableId: TableId, table?: ReadonlyTable): boolean {
		return this.#tables.hasComponentInTable(componentId, tableId, table);
	}

	/**
	 * Resolves the physical column used for component data on the table.
	 *
	 * @param componentId - World-local ID of the component.
	 * @param tableId - ID of the table in the current registry.
	 * @returns The column index, or a negative value for a missing entry.
	 */
	public getComponentColumnIndex(componentId: ComponentId, tableId: TableId): number {
		return this.#tables.getComponentColumnIndex(componentId, tableId);
	}

	/**
	 * Looks up a table reconstructed from main-world metadata.
	 *
	 * @param tableId - ID of the table in the current registry.
	 * @returns The mirrored table, or undefined when it is unavailable.
	 */
	public getTable(tableId: TableId): ReadonlyTable | undefined {
		return this.#tables.getTable(tableId);
	}

	/**
	 * Reads or binds a data view over the entity's shared page row.
	 *
	 * @typeParam T - Component descriptor carrying the schema and storage type.
	 * @param entityId - Entity ID including its generation.
	 * @param component - Component descriptor or the registered ID where supported.
	 * @param readonly - Whether the returned view must expose read-only access.
	 * @returns The requested component view, or null when it is absent.
	 */
	public getComponent<T extends Component>(
		entityId: EntityId,
		component: T,
		readonly: boolean = false
	): ComponentData<T> | null {
		return getStoredComponent<T>(
			this.#entities,
			this.#tables,
			entityId,
			this.#resolveComponentId(component),
			readonly,
			this.#writeRevision
		);
	}

	/**
	 * Wraps a published buffer as a worker entity index page.
	 *
	 * @param buffer - Backing memory for the data being read or written.
	 */
	public createEntityIndexPage(buffer: ArrayBufferLike): void {
		this.#entities.createPage(buffer);
	}

	/**
	 * Registers a callback for new mirrored tables.
	 *
	 * @param observer - Callback receiving each table created on this worker.
	 */
	public subscribeOnTableCreated(observer: Observer<ReadonlyTable>): void {
		this.#tables.onTableCreated.subscribe(observer);
	}

	/**
	 * Removes a previously registered table callback.
	 *
	 * @param observer - Callback to remove.
	 */
	public unsubscribeOnTableCreated(observer: Observer<ReadonlyTable>): void {
		this.#tables.onTableCreated.unsubscribe(observer);
	}

	/**
	 * Disposes worker queries and drops shared index page references.
	 */
	public dispose(): void {
		this.#queries.dispose();
		this.#entities.dispose();
	}

	/**
	 * Disposes the registry through the disposable protocol.
	 */
	[Symbol.dispose](): void {
		this.dispose();
	}

	/**
	 * @private
	 *
	 * Builds a pair ID from a registered relationship and target.
	 *
	 * @param pair - Pair descriptor whose endpoints are resolved locally.
	 * @returns The encoded pair component ID.
	 */
	#resolvePairId(pair: PairComponent): ComponentId {
		const relationId = this.#components.getComponentId(pair.relation);
		if (relationId === NIL_ID || isPair(relationId)) {
			assert(false, 'Pair relation is not registered');
		}

		let targetId: ComponentId = NIL_ID;
		const target = pair.target;
		if (typeof target === 'bigint') {
			if (!isWildcard(target) && !isAny(target)) {
				if (!this.#entities.has(target)) {
					assert(false, 'Pair target entity does not exist');
				}
			}

			targetId = target;
		} else {
			if (isPairComponent(target as Component)) {
				assert(false, 'Pairs cannot target other pairs');
			}

			targetId = this.#components.getComponentId(target);
		}

		if (targetId === NIL_ID || isPair(targetId)) {
			assert(false, 'Pair target is not registered');
		}

		return createPair(relationId, targetId);
	}

	/**
	 * @private
	 *
	 * Normalizes component lookup input to its world-local ID.
	 *
	 * @param component - Component descriptor or the registered ID where supported.
	 * @returns The resolved component ID.
	 */
	#resolveComponentId(component: Component | ComponentId): ComponentId {
		if (typeof component === 'bigint') {
			return component;
		}

		return this.resolveComponentId(component);
	}
}
