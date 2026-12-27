import { assert, Observable } from '@dark-star/misc';

import { createPair, getIndex, getPairRelationIndex, getPairTargetIndex, isAny, isPair, isWildcard, NIL_ID } from '../id';
import type { EntityId } from '../id';
import { Entity, isDataComponent } from '../component';
import type { Component, ComponentData, ComponentId, ComponentWriteData, DataComponent, Prefab } from '../component';
import { EcsSingleton, isSingletonComponent } from '../component/singleton';
import { isPairComponent } from '../component/relationship';
import type { PairComponent } from '../component/relationship';
import type { SpawnDefinition } from '../component/prefab-layout';
import { QueryRegistry } from '../query';

import type { ReadonlyTable, Table, TableId } from './table/table';
import type { TablePage } from './table/table-page';
import { createColumn } from './table/column';
import type { Column } from './table/column';
import { calculatePageBufferSize } from './table/layout';
import { TableRegistry } from './table/table-registry';
import { EntityRegistry, pageOf, rowOf } from './entity/entity-registry';
import type { EntityIndexPage, ReadonlyEntityIndex } from './entity/readonly-entity-index';
import { ComponentRegistry } from './component/component-registry';
import type { TableMap } from './component/component-index';
import { getComponentEdit, hasComponentEdit } from './component/component-edits';
import type { ComponentEdits, ComponentEditValue } from './component/component-edits';
import { PairRegistry } from './component/pair-registry';
import { PrefabPlan } from './prefab-plan';
import { SpawnSelections, type SpawnSelection } from './spawn-selection';
import type { BulkSpawnInitializer, SpawnInitializer, SpawnShape } from './spawn-types';

/**
 * @internal
 *
 * Registry configuration options.
 */
type RegistryParams = {
	/**
	 * When true, allocations use {@link SharedArrayBuffer} when available.
	 */
	useSharedBuffer?: boolean;
	/**
	 * Reserves page revision storage for callers that assign write revisions.
	 */
	trackChanges?: boolean;
};

/**
 * Registry access for queries and component views without structural mutation.
 */
export interface RegistryView {
	/**
	 * @internal
	 *
	 * Entity locations used to resolve relationship endpoints and row ranges.
	 */
	readonly entityIndex?: Pick<ReadonlyEntityIndex, 'getTableId' | 'getPackedLocation' | 'resolveId'>;

	/**
	 * Observable that emits when a new table is created.
	 */
	readonly onTableCreated: Pick<Observable<ReadonlyTable>, 'subscribe' | 'once' | 'unsubscribe'>;
	/**
	 * Query registry bound to this registry.
	 */
	readonly queries: QueryRegistry;

	/**
	 * @internal
	 *
	 * Reads the revision assigned to writes through this view.
	 *
	 * @returns The assigned revision, or zero when stamping is inactive.
	 */
	getWriteRevision(): number;
	/**
	 * Returns true when the entity exists.
	 *
	 * @param entityId - Entity id obtained from this registry.
	 * @returns True when the entity exists in the registry.
	 */
	exists(entityId: EntityId): boolean;
	/**
	 * Returns component data for an entity, or null if missing.
	 *
	 * @param entityId - Entity id obtained from this registry.
	 * @param component - Component descriptor registered with this registry.
	 * @param readonly - When true, returns a readonly view if supported.
	 * @returns Component data or null.
	 * @typeParam T - Component descriptor carrying the schema and storage type.
	 */
	getComponent<T extends Component>(entityId: EntityId, component: T, readonly?: boolean): ComponentData<T> | null;
	/**
	 * Returns true when the entity has the component.
	 *
	 * @param entityId - Entity id obtained from this registry.
	 * @param component - Component descriptor or id registered with this registry.
	 * @returns True when the component is present.
	 */
	hasComponent(entityId: EntityId, component: Component | ComponentId): boolean;
	/**
	 * Resolves a component to its id.
	 *
	 * @param component - Component descriptor registered with this registry.
	 * @returns Component id.
	 * @throws When the component is not registered.
	 */
	resolveComponentId(component: Component): ComponentId;
	/**
	 * Resolves a list of components to ids.
	 *
	 * @param components - Component descriptors or ids registered with this registry.
	 * @returns Component ids.
	 * @throws When a component is not registered.
	 */
	resolveComponentIds(components: readonly (Component | ComponentId)[]): ComponentId[];
	/**
	 * Returns the table map for a component id, if registered.
	 *
	 * @param componentId - Component id registered with this registry.
	 * @returns Table map or undefined.
	 */
	getTablesForComponent(componentId: ComponentId): TableMap | undefined;
	/**
	 * Returns true when a table contains the component id.
	 *
	 * @param componentId - Component id registered with this registry.
	 * @param tableId - Table id from this registry.
	 * @param table - Optional table instance.
	 * @returns True when the component is present in the table.
	 */
	hasComponentInTable(componentId: ComponentId, tableId: TableId, table?: ReadonlyTable): boolean;
	/**
	 * Returns a table by id when present.
	 *
	 * @param tableId - Table id from this registry.
	 * @returns Table or undefined.
	 */
	getTable(tableId: TableId): ReadonlyTable | undefined;
	/**
	 * Returns the column index for a component within a table.
	 *
	 * @param componentId - Component id registered with this registry.
	 * @param tableId - Table id from this registry.
	 * @returns Column index, or -1 when not present.
	 */
	getComponentColumnIndex(componentId: ComponentId, tableId: TableId): number;
}

/**
 * Looks up an already-resolved component in an entity's current row.
 *
 * @typeParam T - Component descriptor carrying the schema and storage type.
 * @param entities - Index holding the live entity and packed row location.
 * @param tables - Lookup for the table and its physical component column.
 * @param entityId - Entity whose component data is requested.
 * @param componentId - Registered ID of the requested component.
 * @param readonly - Whether to return a read-only view.
 * @param writeRevision - Revision to stamp when borrowing a writable component.
 * @param reuse - Optional writable view from a previous lookup for the same
 *   descriptor. Writable lookups rebind this view to the requested row.
 * @returns The requested view, or null when the entity or component has no stored row.
 */
export const getStoredComponent = <T extends Component>(
	entities: Pick<ReadonlyEntityIndex, 'getTableId' | 'getPackedLocation'>,
	tables: Pick<RegistryView, 'getTable' | 'getComponentColumnIndex'>,
	entityId: EntityId,
	componentId: ComponentId,
	readonly: boolean,
	writeRevision = 0,
	reuse?: ComponentData<T>
): ComponentData<T> | null => {
	if (componentId === NIL_ID) {
		return null;
	}

	const tableId = entities.getTableId(entityId);
	if (!tableId) {
		return null;
	}

	const table = tables.getTable(tableId);
	if (!table) {
		return null;
	}

	const column = tables.getComponentColumnIndex(componentId, tableId);
	if (column < 0) {
		return null;
	}

	const location = entities.getPackedLocation(entityId);
	const page = table.pages[pageOf(location)];
	if (writeRevision && !readonly && column > 0) {
		page?.markChanged(column, writeRevision);
	}

	if (!readonly && page && reuse !== undefined) {
		page.columns[column].getInto(rowOf(location), reuse);
		return reuse;
	}

	return (page?.columns[column].get(rowOf(location), readonly) as ComponentData<T>) ?? null;
};

/**
 * @internal
 *
 * Minimum compatible moves required to copy by column instead of moving each row separately.
 */
const MIN_MOVE_BATCH_ROWS = 4;

/**
 * @internal
 *
 * Records structural changes while the affected IDs still have their original
 * generations. Creation has no source table and destruction has no destination.
 * Row compaction within a table never counts as a transition.
 *
 * @remarks The recorder runs inside a batch. It may inspect table types and
 * capture IDs, but must defer reading rows or invoking application code until
 * the registry has finished applying the batch.
 */
export interface TableTransitionRecorder {
	/**
	 * Records an individual change without allocating a temporary ID buffer.
	 *
	 * @param entity - Full ID of the entity that changed tables.
	 * @param source - Original table, absent on creation.
	 * @param destination - Resulting table, absent on destruction.
	 */
	record(entity: EntityId, source: ReadonlyTable | undefined, destination: ReadonlyTable | undefined): void;

	/**
	 * Records an ordered range of entities that all made the same transition.
	 * The registry may reuse the ID storage as soon as the call returns.
	 *
	 * @param ids - Borrowed page column or registry scratch array.
	 * @param start - First changed index, inclusive.
	 * @param end - First index past the changed range.
	 * @param source - Original table, absent on creation.
	 * @param destination - Resulting table, absent on destruction.
	 */
	recordBatch(
		ids: ArrayLike<EntityId>,
		start: number,
		end: number,
		source: ReadonlyTable | undefined,
		destination: ReadonlyTable | undefined
	): void;
}

/**
 * @internal
 *
 * Bounds the search per new link even in a dense graph or a pre-existing
 * cycle. Self-links and direct reverse links are checked independently.
 */
const CYCLE_CHECK_BUDGET = 64;

/**
 * @internal
 *
 * Minimum destruction run length required to build page-wide removal groups.
 */
const MIN_GROUPED_DESTROYS = 1_024;

export type { ComponentEdits, ComponentEditValue } from './component/component-edits';

/**
 * @internal
 *
 * Coalesced structural changes and optional data writes for one entity.
 */
type EntityEdit = {
	/**
	 * Final additions and field payloads for the entity.
	 */
	readonly attach?: ComponentEdits;
	/**
	 * Final removals for the entity.
	 */
	readonly detach?: ComponentEdits;
	/**
	 * Whether destruction supersedes all other edits for the entity.
	 */
	readonly destroy: boolean;
};

/**
 * @internal
 *
 * Contiguous temporary IDs and initializer data in declaration order.
 */
export interface EntitySpawnBatch {
	/**
	 * First member or position of the active range.
	 */
	readonly first: EntityId;
	/**
	 * Number of entries in the active range.
	 */
	readonly count: number;
	/**
	 * Ordered component set shared by the spawned entities.
	 */
	readonly shape: SpawnDefinition;
	/**
	 * Component columns in their layout order. An empty array indicates a run of zeroed rows.
	 * Omit the columns if this source supports only row-by-row reads.
	 */
	readonly columns?: readonly (Column<DataComponent> | undefined)[];
	/**
	 * Reads one staged spawn's initial component values by batch index.
	 *
	 * @param index - Zero-based row in the staged spawn batch.
	 * @returns Initial values in shape order, or undefined for a spawn with no payload.
	 */
	read(index: number): readonly ComponentEditValue[] | undefined;
}

/**
 * @internal
 *
 * Resolved table and component column mapping reused when spawning the same prefab.
 */
type SpawnPlan = {
	/**
	 * Table whose type, layout, or pages are used.
	 */
	readonly table: Table;
	/**
	 * IDs in the order expected by this operation.
	 */
	readonly ids: readonly ComponentId[];
	/**
	 * Component columns in their layout order.
	 */
	readonly columns: readonly number[];
	/**
	 * One scratch row for each data pair superseded by a later target in
	 * the shape. Preserves initializer argument order without storing the pair.
	 */
	readonly superseded?: (Column<DataComponent> | undefined)[];
	/**
	 * Singleton component IDs whose placement must be checked before spawning.
	 */
	readonly singletons: readonly ComponentId[];
	/**
	 * Reusable writable component views passed to spawn initializers.
	 */
	readonly views: unknown[];
	/** Pre-resolved default writes for immediate spawns. */
	readonly defaults?: readonly { column: number; data: ComponentEditValue }[];
	/** Last explicit selection bound to this plan's reusable argument views. */
	selection?: readonly number[];
	/** Table column indices in initializer argument order. */
	selectedColumns?: readonly number[];
};

/**
 * @internal
 *
 * A staged batch whose edited rows will be placed later in command order.
 * The original plan keeps initializer columns aligned if a target disappears.
 */
type EditedSpawn = {
	readonly batch: EntitySpawnBatch;
	readonly plan?: SpawnPlan;
};

/**
 * @internal
 *
 * Consecutive edits that can share a source page and destination table or spawn shape.
 */
type PageEditBatch = {
	/**
	 * Origin of the data, descriptor, or storage being copied.
	 */
	source: Table | undefined;
	/**
	 * Storage page whose rows or buffer are being operated on.
	 */
	page: TablePage | undefined;
	/**
	 * Destination table or buffer for the operation.
	 */
	destination: Table | undefined;
	/**
	 * Number of entries in the active range.
	 */
	count: number;
	/**
	 * IDs in the order expected by this operation.
	 */
	ids: EntityId[];
	/**
	 * Source row indices in operation order.
	 */
	rows: number[];
	/**
	 * Temporary spawn IDs corresponding to the reserved live IDs in this batch.
	 */
	spawnKeys: EntityId[];
	/**
	 * Initial component edits for queued spawn rows.
	 */
	attachments: (ComponentEdits | undefined)[];
};

/**
 * @internal
 *
 * Scratch space for a single target deletion. A concrete pair belongs to
 * every row in its table, so traversal needs one visit per table even when
 * thousands of entities share a parent.
 */
type RelationshipCleanup = {
	/** Table IDs enter a branch. Table references finish it after its descendants. */
	pending: (TableId | Table)[];
	/** Tables reached by ownership links, including any cycles or shared descendants. */
	owned: Set<TableId>;
	/** Tables in descendant-first removal order. */
	order: Table[];
	/** Ordinary pairs to remove from surviving sources. */
	detach: ComponentId[];
};

/**
 * @internal
 *
 * Reserves traversal state only for registries that use ownership links.
 * The arrays grow with the number of affected tables and pair types.
 */
const createRelationshipCleanup = (): RelationshipCleanup => ({
	pending: [],
	owned: new Set<TableId>(),
	order: [],
	detach: []
});

/**
 * @internal
 *
 * Rows selected for removal from one page and their owning table.
 */
type RemovalPage = {
	/**
	 * Table whose type, layout, or pages are used.
	 */
	table: Table;
	/**
	 * Source row indices in operation order.
	 */
	rows: number[];
};

/**
 * Registry that owns entities, components, tables, and queries.
 *
 * @remarks
 * The registry is the primary entry point for entity creation, component
 * registration, and structural changes such as attach/detach/move.
 *
 * @example
 * ```ts
 * import { Registry, component } from '@dark-star/entities';
 * import { int16 } from '@dark-star/schema';
 *
 * const registry = new Registry();
 * const Position = component({ x: int16, y: int16 });
 * registry.registerComponent(Position);
 *
 * const entity = registry.createEntity([Position]);
 * registry.attachComponent(entity, Position, { x: 1, y: 2 });
 * registry.detachComponent(entity, Position);
 * ```
 *
 * @see QueryRegistry
 */
export class Registry implements Disposable, RegistryView {
	/**
	 * Observable that emits when a new table is created.
	 */
	public readonly onTableCreated: Observable<Table> = new Observable();
	/**
	 * Observable that emits when a new table page is created.
	 */
	public readonly onTablePageCreated: Observable<[TableId, TablePage]> = new Observable();
	/**
	 * Observable that emits when a new entity index page is created.
	 */
	public readonly onEntityIndexPageCreated: Observable<EntityIndexPage> = new Observable();
	/**
	 * @private
	 *
	 * Revision assigned by the storage caller for the current write phase.
	 */
	#writeRevision = 0;

	/**
	 * @private
	 *
	 * Entity id registry and index.
	 */
	#entities: EntityRegistry;
	/**
	 * @private
	 *
	 * Reusable scratch record containing the last successfully located entity's table and packed
	 * row.
	 */
	readonly #entityLocation = { tableId: 0, packed: 0 };
	/**
	 * @private
	 *
	 * Component registry for component descriptors.
	 */
	#components: ComponentRegistry;
	/**
	 * @private
	 *
	 * Table registry for component sets.
	 */
	#tables: TableRegistry;
	/**
	 * @private
	 *
	 * Pair registry for relation/target pairs.
	 */
	#pairs: PairRegistry;
	/**
	 * @private
	 *
	 * Query registry bound to this registry.
	 */
	#queries: QueryRegistry;
	/**
	 * @private
	 *
	 * Reusable empty component shape owned by the registry.
	 */
	readonly #emptyComponents: readonly ComponentId[] = [];
	/**
	 * @private
	 *
	 * Reusable empty attachment set owned by the registry.
	 */
	readonly #emptyComponentEdits: ComponentEdits = { ids: [], size: 0 };
	/**
	 * @private
	 *
	 * Maps temporary spawn IDs to live IDs reserved during the current commit.
	 */
	readonly #reservedIds = new Map<EntityId, EntityId>();
	/**
	 * @private
	 *
	 * Staged spawn batches whose temporary IDs received additional edits.
	 */
	readonly #editedSpawns = new Map<EntityId, EditedSpawn>();
	/**
	 * @private
	 *
	 * Pairs invalidated during the current commit. A pair ID encodes the target
	 * index without its generation. Even if an observer reuses that slot, an
	 * earlier command still refers to the original target.
	 */
	readonly #invalidatedPairs = new Set<ComponentId>();
	/**
	 * @private
	 *
	 * Live IDs acquired for the current staged span before row publication.
	 */
	readonly #spawnIds: EntityId[] = [];
	/**
	 * @private
	 *
	 * Cached spawn layouts keyed by spawn descriptor identity.
	 */
	#spawnPlans = new WeakMap<SpawnDefinition, SpawnPlan>();

	/** @private Prevalidated view order for each reusable descriptor. */
	readonly #selections = new SpawnSelections();

	/** @private Per-world endpoint IDs and reusable scratch rows for nested prefabs. */
	#hierarchies = new WeakMap<SpawnDefinition, PrefabPlan>();
	/**
	 * @private
	 *
	 * Guards structural mutation while a callback writes an uncommitted spawn row.
	 */
	#initializingSpawn = false;
	/**
	 * @private
	 *
	 * Reusable component ID list used when resolving a spawn shape.
	 */
	readonly #creationIds: ComponentId[] = [];
	/**
	 * @private
	 *
	 * Target indices awaiting a cycle check. Reused across structural edits
	 * and allocated only when a source has potential incoming links.
	 */
	#cycleTargets?: Uint32Array;
	/**
	 * @private
	 *
	 * Reused across target deletions after the first registration of a
	 * relationship that destroys its sources along with the target.
	 */
	#relationshipCleanup?: RelationshipCleanup;
	/**
	 * @private
	 *
	 * Prevents a second deferred commit from entering an active commit.
	 */
	#applyingEdits = false;
	/**
	 * @private
	 *
	 * Optional recorder scoped to the current batch, including moves caused
	 * by deleting a relationship target.
	 */
	#transitions?: TableTransitionRecorder;
	/**
	 * @private
	 *
	 * Consecutive entity destructions awaiting grouped removal.
	 */
	readonly #destroyRun: EntityId[] = [];
	/**
	 * @private
	 *
	 * Entity IDs released in command order after their rows are removed.
	 */
	readonly #removalOrder: EntityId[] = [];
	/**
	 * @private
	 *
	 * Groups independent removed rows by their source page.
	 */
	readonly #removalPages = new Map<TablePage, RemovalPage>();
	/**
	 * @private
	 *
	 * Reusable records backing grouped source-page removals.
	 */
	readonly #removalPool: RemovalPage[] = [];
	/**
	 * @private
	 *
	 * Reusable batch for adjacent compatible moves, removals, and reserved spawns.
	 */
	readonly #pageEdits: PageEditBatch = {
		source: undefined,
		page: undefined,
		destination: undefined,
		count: 0,
		ids: [],
		rows: [],
		spawnKeys: [],
		attachments: []
	};
	/**
	 * @private
	 *
	 * Temporary row marks used to identify holes and surviving tail rows during compaction.
	 */
	#removedRows = new Uint8Array(0);
	/**
	 * @private
	 *
	 * Component id for the singleton marker component.
	 */
	#ecsSingletonId: ComponentId = NIL_ID;

	/**
	 * Creates a registry instance.
	 *
	 * @param params - Registry configuration options.
	 *
	 * @remarks
	 * When `useSharedBuffer` is enabled, new pages are allocated using
	 * `SharedArrayBuffer` when available.
	 */
	constructor(params: RegistryParams = {}) {
		const { useSharedBuffer = false, trackChanges = false } = params ?? {};
	    const entityIndexPageCreated = this.onEntityIndexPageCreated;
	    const tableCreated = this.onTableCreated;
	    const tablePageCreated = this.onTablePageCreated;

	    this.#components = new ComponentRegistry();
	    this.#entities = new EntityRegistry({
	        useSharedBuffer,
	        onPageCreated: (page) => {
	            entityIndexPageCreated.notify(page);
	        }
	    });
	    this.#tables = new TableRegistry(this.#components, {
	        useSharedBuffer,
			trackChanges,
	        onTableCreated: tableCreated,
	        onTablePageCreated: tablePageCreated
	    });
	    this.#pairs = new PairRegistry(this.#components);
	    this.#queries = new QueryRegistry(this);

	    const ecsEntityId = this.registerComponent(Entity);
	    this.#tables.setEntityComponentId(ecsEntityId);
	    this.#ecsSingletonId = this.registerComponent(EcsSingleton);
	}

	/**
	 * Query registry bound to this registry.
	 *
	 * @returns Query registry instance for this registry.
	 */
	public get queries(): QueryRegistry {
	    return this.#queries;
	}

	/**
	 * @internal
	 *
	 * Exposes the location lookups required by query evaluation.
	 *
	 * @returns Read-only lookups for live IDs, table IDs, and packed row locations.
	 */
	public get entityIndex(): NonNullable<RegistryView['entityIndex']> {
		return this.#entities;
	}

	/**
	 * @internal
	 *
	 * Revision currently assigned to registry writes.
	 *
	 * @returns The assigned stamp, or zero when stamping is inactive.
	 */
	public getWriteRevision(): number {
		return this.#writeRevision;
	}

	/**
	 * @internal
	 *
	 * Assigns the stamp used by subsequent component writes and structural changes.
	 *
	 * @param revision - Revision allocated by the caller, or zero to skip stamping.
	 */
	public setWriteRevision(revision: number): void {
		this.#writeRevision = revision;
	}

	/**
	 * Returns the table map for a component id, if registered.
	 *
	 * @param componentId - Component id registered with this registry.
	 * @returns Table map or undefined when the component id is unknown.
	 */
	public getTablesForComponent(componentId: ComponentId): TableMap | undefined {
	    return this.#tables.getTablesForComponent(componentId);
	}

	/**
	 * Returns true when a table contains the component id.
	 *
	 * @param componentId - Component id registered with this registry.
	 * @param tableId - Table id from this registry.
	 * @param table - Optional table instance.
	 * @returns True when the component is present in the table.
	 */
	public hasComponentInTable(componentId: ComponentId, tableId: TableId, table?: Table): boolean {
	    return this.#tables.hasComponentInTable(componentId, tableId, table);
	}

	/**
	 * Returns the column index for a component within a table.
	 *
	 * @param componentId - Component id registered with this registry.
	 * @param tableId - Table id from this registry.
	 * @returns Column index, or -1 when not present.
	 */
	public getComponentColumnIndex(componentId: ComponentId, tableId: TableId): number {
	    return this.#tables.getComponentColumnIndex(componentId, tableId);
	}

	/**
	 * Returns a table by id when present.
	 *
	 * @param tableId - Table id from this registry.
	 * @returns Table or undefined.
	 */
	public getTable(tableId: TableId): Table | undefined {
	    return this.#tables.getTable(tableId);
	}

	/**
	 * Returns the table id for an entity, or 0 if missing.
	 *
	 * @param entityId - Entity id obtained from this registry.
	 * @returns Table id or 0.
	 */
	public getEntityTableId(entityId: EntityId): TableId {
	    return this.#entities.getTableId(entityId);
	}

	/**
	 * Visits all currently allocated entity index pages.
	 *
	 * @param visit - Callback receiving the backing page in index order.
	 */
	public forEachEntityIndexPage(visit: (page: EntityIndexPage) => void): void {
		this.#entities.forEachPage(visit);
	}

	/**
	 * Returns the table for an entity when present.
	 *
	 * @param entityId - Entity id obtained from this registry.
	 * @returns Table or undefined when the entity is missing.
	 */
	public getEntityTable(entityId: EntityId): Table | undefined {
	    const tableId = this.getEntityTableId(entityId);
	    if (!tableId) {
	        return undefined;
	    }

	    return this.#tables.getTable(tableId);
	}

	/**
	 * Returns a table that adds the given component to the source table.
	 *
	 * @param source - Source table from this registry.
	 * @param componentId - Component id to add.
	 * @returns Destination table.
	 */
	public tableWith(source: Table, componentId: ComponentId): Table {
	    return this.#tables.tableWith(source, componentId);
	}

	/**
	 * Returns a table that removes the given component from the source table.
	 *
	 * @param source - Source table from this registry.
	 * @param componentId - Component id to remove.
	 * @returns Destination table.
	 */
	public tableWithout(source: Table, componentId: ComponentId): Table {
	    return this.#tables.tableWithout(source, componentId);
	}

	/**
	 * Creates a new entity with optional components.
	 *
	 * @param components - Components, tags, or pair components (or their ids) to attach at creation.
	 * @returns Newly created entity id.
	 * @throws When a singleton component is added to the wrong entity id.
	 */
	public createEntity(components?: readonly (Component | ComponentId)[]): EntityId;
	/** Creates one entity from a component list. The callback receives data views in list order. */
	public createEntity<const T extends readonly Component[]>(components: T, initialize?: SpawnInitializer<T>): EntityId;

	/** Creates one complete prefab instance with its declared defaults and returns its root's live ID. */
	public createEntity(prefab: Prefab): EntityId;

	/**
	 * Initializes the selected views with their defaults and creates the entire instance
	 * when the callback completes. A failed initializer leaves no partial hierarchy.
	 *
	 * @param prefab - Reusable recipe with optional nested instances.
	 * @param selection - Root components and related groups selected with `from()`.
	 * @param initialize - Synchronous callback receiving writable views in selection order.
	 * @returns The live ID of the root. Views are valid only during the callback.
	 */
	public createEntity<T extends readonly Component[], const S extends readonly SpawnSelection<NoInfer<T>>[]>(
		prefab: Prefab<T>, selection: S, initialize: SpawnInitializer<S>
	): EntityId;

	/** Creates a batch from a component list. The callback receives the zero-based row index last. */
	public createEntity<const T extends readonly Component[]>(
		count: number, components: T, initialize?: BulkSpawnInitializer<T>
	): void;

	/** Creates the requested number of independent root instances, each with its own related entities. */
	public createEntity(count: number, prefab: Prefab): void;

	/**
	 * Creates a batch of prefab instances with per-root overrides.
	 *
	 * @param count - Number of roots, excluding their related entities.
	 * @param prefab - Shared recipe for each instance.
	 * @param selection - Writable root and related views to expose.
	 * @param initialize - Called once per root after defaults, with its zero-based index last.
	 */
	public createEntity<T extends readonly Component[], const S extends readonly SpawnSelection<NoInfer<T>>[]>(
		count: number, prefab: Prefab<T>, selection: S, initialize: BulkSpawnInitializer<S>
	): void;

	public createEntity(
		shapeOrCount: readonly (Component | ComponentId)[] | Prefab | number = this.#emptyComponents,
		shapeOrInitialize?: SpawnShape | readonly SpawnSelection[] | ((...args: any[]) => void),
		selectionOrInitialize?: readonly SpawnSelection[] | ((...args: any[]) => void),
		initialize?: (...args: any[]) => void
	): EntityId | void {
		assert(!this.#initializingSpawn, 'Cannot change entity structure from a spawn initializer');

		if (typeof shapeOrCount === 'number') {
			assert(Number.isSafeInteger(shapeOrCount) && shapeOrCount >= 0, 'Invalid spawn count');
			assert(shapeOrInitialize && typeof shapeOrInitialize !== 'function', 'Bulk creation requires a shape');
			if ('layout' in shapeOrInitialize) {
				this.#createPrefab(shapeOrInitialize, selectionOrInitialize, initialize, shapeOrCount);
			} else if (shapeOrCount > 0) {
				assert(!initialize && (!selectionOrInitialize || typeof selectionOrInitialize === 'function'),
					'Expected a component list and an optional initializer');
				this.#insertSpawns({ components: shapeOrInitialize as readonly Component[] }, selectionOrInitialize, shapeOrCount);
			}

			return;
		}

		if ('layout' in shapeOrCount) {
			return this.#createPrefab(shapeOrCount, shapeOrInitialize as readonly SpawnSelection[],
				selectionOrInitialize as (...args: any[]) => void);
		}
		if (typeof shapeOrInitialize === 'function') {
			return this.#insertSpawns({ components: shapeOrCount as readonly Component[] }, shapeOrInitialize);
		}

		const components = shapeOrCount;
		const componentIds = this.#creationIds;
		componentIds.length = components.length;
		for (let i = 0; i < componentIds.length; i++) {
			componentIds[i] = this.resolveComponentId(components[i]);
		}

		const entityId = this.#entities.acquireId();

		try {
			for (let i = 0; i < componentIds.length; i++) {
				this.#assertSingletonTarget(entityId, componentIds[i]);
			}

			this.#placeEntity(entityId, this.#tables.getOrCreateTable(componentIds));
		} catch (error) {
			if (!this.exists(entityId)) {
				this.#entities.releaseId(entityId);
			}

			throw error;
		}

		return entityId;
	}

	/**
	 * Registers a component and returns its component id.
	 *
	 * @remarks
	 * If the component is already registered, the existing id is returned.
	 *
	 * @param component - Component descriptor to register.
	 * @returns Component id assigned to the component.
	 * @throws When a pair component is passed.
	 */
	public registerComponent(component: Component): ComponentId {
		assert(!isPairComponent(component), 'Pair components cannot be registered');

		const existing = this.#components.getComponentId(component);
		if (existing !== NIL_ID) {
			return existing;
		}

		const componentId = this.createEntity();
		this.#components.register(component, componentId);
		this.#tables.ensureComponentEntry(componentId);

		if ('destroysWithTarget' in component && component.destroysWithTarget) {
			this.#relationshipCleanup ??= createRelationshipCleanup();
		}

		if (isSingletonComponent(component)) {
			this.#components.registerSingleton(componentId);
			if (this.#ecsSingletonId !== NIL_ID) {
				this.attachComponent(componentId, this.#ecsSingletonId);
			}
		}

		return componentId;
	}

	/**
	 * Returns the id for a component or {@link NIL_ID} if missing.
	 *
	 * @param component - Component descriptor registered with this registry.
	 * @returns Component id or {@link NIL_ID}.
	 */
	public getComponentId(component: Component): ComponentId {
	    return this.#tryResolveComponentId(component);
	}

	/**
	 * Returns the component for an id, or null if missing.
	 *
	 * @param componentId - Component id registered with this registry.
	 * @returns Component descriptor or null.
	 */
	public getComponentById(componentId: ComponentId): Component | null {
	    return this.#components.getComponentById(componentId);
	}

	/**
	 * Returns true when the entity exists.
	 *
	 * @param entityId - Entity id obtained from this registry.
	 * @returns True when the entity exists in the registry.
	 */
	public exists(entityId: EntityId): boolean {
	    return this.#entities.has(entityId);
	}

	/**
	 * Destroys an entity and releases its id.
	 *
	 * @remarks
	 * Incoming relationships normally detach. A relationship configured with
	 * `destroyWithTarget()` also destroys its sources and their owned descendants.
	 * If the entity does not exist, this method performs no work.
	 *
	 * @param entityId - Entity id obtained from this registry.
	 * @returns void
	 */
	public destroyEntity(entityId: EntityId): void {
		assert(!this.#initializingSpawn, 'Cannot change entity structure from a spawn initializer');

		let table = this.#locateEntityTable(entityId);
		if (!table) {
			return;
		}

		if (this.#pairs.hasTarget(entityId)) {
			this.#removePairsTargetingEntity(entityId);
			table = this.#locateEntityTable(entityId);
			if (!table) {
				return;
			}
		}

		const location = this.#entityLocation.packed;
		const page = table.pages[pageOf(location)];
		if (page) {
			this.#removeEntityFromTablePage(table, page, rowOf(location));
			this.#transitions?.record(entityId, table, undefined);
			this.#releaseEntity(entityId);
		}
	}

	/**
	 * Returns component data for an entity by component id.
	 *
	 * @remarks
	 * Returns null when the entity is missing, when the component is not present,
	 * or when the component is a tag component.
	 *
	 * @param entityId - Entity id obtained from this registry.
	 * @param component - Component id registered with this registry.
	 * @param readonly - When true, returns a readonly view if supported.
	 * @returns Component data or null.
	 * @typeParam T - Component descriptor carrying the schema and storage type.
	 */
	public getComponent<T extends Component>(
	    entityId: EntityId,
	    component: ComponentId,
	    readonly?: boolean
	): ComponentData<T> | null;
	/**
	 * Returns component data for an entity by component descriptor.
	 *
	 * @remarks
	 * Returns null when the entity is missing, when the component is not present,
	 * or when the component is a tag component.
	 *
	 * @param entityId - Entity id obtained from this registry.
	 * @param component - Component descriptor registered with this registry.
	 * @param readonly - When true, returns a readonly view if supported.
	 * @returns Component data or null.
	 * @typeParam T - Component descriptor carrying the schema and storage type.
	 */
	public getComponent<T extends Component>(
	    entityId: EntityId,
	    component: T,
	    readonly?: boolean
	): ComponentData<T> | null;
	/**
	 * Resolves a component descriptor or registered ID and binds its row view.
	 *
	 * @typeParam T - Component descriptor carrying the schema and storage type.
	 * @param entityId - Entity ID including its generation.
	 * @param component - Descriptor or world-local ID of the component requested.
	 * @param readonly - Whether the returned view must expose read-only access.
	 * @returns The stored component view, or null if it is missing.
	 */
	public getComponent<T extends Component>(
	    entityId: EntityId,
	    component: T | ComponentId,
	    readonly: boolean = false
	): ComponentData<T> | null {
		return getStoredComponent<T>(
			this.#entities, this.#tables, entityId, this.#tryResolveComponentId(component), readonly, this.#writeRevision
		);
	}

	/**
	 * Returns true when the entity has the component id.
	 *
	 * @remarks
	 * Returns false when the entity does not exist or the component id is unknown.
	 *
	 * @param entityId - Entity id obtained from this registry.
	 * @param component - Component id registered with this registry.
	 * @returns True when the entity has the component.
	 */
	public hasComponent(entityId: EntityId, component: ComponentId): boolean;
	/**
	 * Returns true when the entity has the component descriptor.
	 *
	 * @remarks
	 * Returns false when the entity does not exist or the component is not registered.
	 *
	 * @param entityId - Entity id obtained from this registry.
	 * @param component - Component descriptor registered with this registry.
	 * @returns True when the entity has the component.
	 */
	public hasComponent(entityId: EntityId, component: Component): boolean;
	/**
	 * Implementation signature for component presence checks.
	 *
	 * @param entityId - Entity id obtained from this registry.
	 * @param component - Component descriptor or id registered with this registry.
	 * @returns True when the entity has the component.
	 */
	public hasComponent(entityId: EntityId, component: Component | ComponentId): boolean {
	    const componentId = this.#tryResolveComponentId(component);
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
	 * Attaches a component id to an entity.
	 *
	 * @remarks
	 * If the entity does not exist, no changes are made. If the component is
	 * already present, the table is not changed.
	 *
	 * @param entityId - Entity id obtained from this registry.
	 * @param component - Component id registered with this registry.
	 * @returns void
	 * @throws When a singleton targets another entity or a relationship cycle is detected.
	 */
	public attachComponent(entityId: EntityId, component: ComponentId): void;
	/**
	 * Attaches a component descriptor to an entity.
	 *
	 * @remarks
	 * If the entity does not exist, no changes are made. If the component is
	 * already present, the table is not changed. A new exclusive target
	 * replaces the old pair in one move. Its data starts at zero.
	 *
	 * @param entityId - Entity id obtained from this registry.
	 * @param component - Component descriptor registered with this registry.
	 * @returns void
	 * @throws When the component is unregistered, a singleton target is invalid, or a cycle is detected.
	 */
	public attachComponent(entityId: EntityId, component: Component): void;
	/**
	 * Attaches a component id to an entity and writes its data.
	 *
	 * @remarks
	 * If the entity does not exist, no changes are made. If the component is
	 * already present, the data is written in-place without moving tables.
	 *
	 * @param entityId - Entity id obtained from this registry.
	 * @param component - Component id registered with this registry.
	 * @param data - Component data to write.
	 * @returns void
	 * @throws When a singleton targets another entity or a relationship cycle is detected.
	 */
	public attachComponent(entityId: EntityId, component: ComponentId, data?: ComponentWriteData<any>): void;
	/**
	 * Attaches a component descriptor to an entity and writes its data.
	 *
	 * @remarks
	 * If the entity does not exist, no changes are made. If the component is
	 * already present, the data is written in place. Switching exclusive
	 * targets discards the old pair's fields and initializes the new pair
	 * with the supplied values.
	 *
	 * @param entityId - Entity id obtained from this registry.
	 * @param component - Component descriptor registered with this registry.
	 * @param data - Component data to write.
	 * @returns void
	 * @throws When the component is unregistered, a singleton target is invalid, or a cycle is detected.
	 * @typeParam T - Component descriptor carrying the schema and storage type.
	 */
	public attachComponent<T extends Component>(entityId: EntityId, component: T, data: ComponentWriteData<T>): void;
	/**
	 * Adds a component to the live entity or writes its data in place when already attached.
	 *
	 * @param entityId - Entity ID including its generation.
	 * @param component - Descriptor or world-local ID of the component to attach.
	 * @param data - Optional fields to write after the component is present.
	 */
	public attachComponent(
	    entityId: EntityId,
	    component: Component | ComponentId,
	    data?: ComponentWriteData<any>
	): void {
		this.#changeComponent(entityId, this.resolveComponentId(component), true, data);
	}

	/**
	 * Writes data for an existing component on an entity by descriptor.
	 *
	 * @remarks
	 * If the entity is missing or does not have the component, no changes are made.
	 *
	 * @param entityId - Entity id obtained from this registry.
	 * @param component - Component descriptor registered with this registry.
	 * @param data - Component data to write.
	 * @returns void
	 * @throws When the component is not registered or a singleton target is invalid.
	 * @typeParam T - Component descriptor carrying the schema and storage type.
	 */
	public setComponent<T extends Component>(entityId: EntityId, component: T, data: ComponentWriteData<T>): void;
	/**
	 * Writes data for an existing component on an entity by id.
	 *
	 * @remarks
	 * If the entity is missing or does not have the component, no changes are made.
	 *
	 * @param entityId - Entity id obtained from this registry.
	 * @param component - Component id registered with this registry.
	 * @param data - Component data to write.
	 * @returns void
	 * @throws When the component is not registered or a singleton target is invalid.
	 */
	public setComponent(entityId: EntityId, component: ComponentId, data: ComponentWriteData<any>): void;
	/**
	 * Implementation signature for component write overloads.
	 *
	 * @param entityId - Entity id obtained from this registry.
	 * @param component - Component descriptor or id registered with this registry.
	 * @param data - Component data to write.
	 * @returns void
	 */
	public setComponent(entityId: EntityId, component: Component | ComponentId, data: ComponentWriteData<any>): void {
	    const componentId = this.resolveComponentId(component);
	    this.#assertSingletonTarget(entityId, componentId);

	    const tableId = this.#entities.getTableId(entityId);
	    if (!tableId) {
	        return;
	    }

	    const table = this.#tables.getTable(tableId);
	    if (!table) {
	        return;
	    }

	    const tablesForComponent = this.#tables.getTablesForComponent(componentId);
	    if (!tablesForComponent) {
	        return;
	    }

	    const columnIndex = tablesForComponent.get(table.id);
	    if (columnIndex === undefined || columnIndex < 0) {
	        return;
	    }

	    const packed = this.#entities.getPackedLocation(entityId);
	    const pageIndex = pageOf(packed);
	    const row = rowOf(packed);
	    const page = table.pages[pageIndex];
	    if (!page) {
	        return;
	    }

	    page.columns[columnIndex].set(row, data);
		page.markChanged(columnIndex, this.#writeRevision);
	}

	/**
	 * Writes data for a component only when the entity is in the given table (descriptor overload).
	 *
	 * @remarks
	 * If the entity is not in the provided table, no changes are made.
	 *
	 * @param entityId - Entity id obtained from this registry.
	 * @param component - Component descriptor registered with this registry.
	 * @param table - Target table from this registry.
	 * @param data - Component data to write.
	 * @returns void
	 * @typeParam T - Component descriptor carrying the schema and storage type.
	 */
	public setComponentInTable<T extends Component>(
	    entityId: EntityId,
	    component: T,
	    table: Table,
	    data: ComponentWriteData<T>
	): void;
	/**
	 * Writes data for a component only when the entity is in the given table (id overload).
	 *
	 * @remarks
	 * If the entity is not in the provided table, no changes are made.
	 *
	 * @param entityId - Entity id obtained from this registry.
	 * @param component - Component id registered with this registry.
	 * @param table - Target table from this registry.
	 * @param data - Component data to write.
	 * @returns void
	 */
	public setComponentInTable(
	    entityId: EntityId,
	    component: ComponentId,
	    table: Table,
	    data: ComponentWriteData<any>
	): void;
	/**
	 * Implementation signature for in-table component writes.
	 *
	 * @param entityId - Entity id obtained from this registry.
	 * @param component - Component descriptor or id registered with this registry.
	 * @param table - Target table from this registry.
	 * @param data - Component data to write.
	 * @returns void
	 */
	public setComponentInTable(
	    entityId: EntityId,
	    component: Component | ComponentId,
	    table: Table,
	    data: ComponentWriteData<any>
	): void {
	    const componentId = this.resolveComponentId(component);

	    const tableId = this.#entities.getTableId(entityId);
	    if (!tableId || tableId !== table.id) {
	        return;
	    }

	    const columnIndex = this.#tables.getComponentColumnIndex(componentId, table.id);
	    if (columnIndex < 0) {
	        return;
	    }

	    const packed = this.#entities.getPackedLocation(entityId);
	    const pageIndex = pageOf(packed);
	    const row = rowOf(packed);
	    const page = table.pages[pageIndex];
	    if (!page) {
	        return;
	    }

	    page.columns[columnIndex].set(row, data);
		page.markChanged(columnIndex, this.#writeRevision);
	}

	/**
	 * Detaches a component id from an entity.
	 *
	 * @remarks
	 * If the entity is missing or does not have the component, no changes are made.
	 *
	 * @param entityId - Entity id obtained from this registry.
	 * @param component - Component id registered with this registry.
	 * @returns void
	 * @throws When the component is not registered or a singleton target is invalid.
	 */
	public detachComponent(entityId: EntityId, component: ComponentId): void;
	/**
	 * Detaches a component descriptor from an entity.
	 *
	 * @remarks
	 * If the entity is missing or does not have the component, no changes are made.
	 *
	 * @param entityId - Entity id obtained from this registry.
	 * @param component - Component descriptor registered with this registry.
	 * @returns void
	 * @throws When the component is not registered or a singleton target is invalid.
	 */
	public detachComponent(entityId: EntityId, component: Component): void;
	/**
	 * Implementation signature for component detach overloads.
	 *
	 * @param entityId - Entity id obtained from this registry.
	 * @param component - Component descriptor or id registered with this registry.
	 * @returns void
	 */
	public detachComponent(entityId: EntityId, component: Component | ComponentId): void {
		this.#changeComponent(entityId, this.resolveComponentId(component), false);
	}

	/**
	 * Moves an entity into the provided destination table.
	 *
	 * @remarks
	 * If the entity is missing or already in the destination table, no changes are made.
	 *
	 * @param entityId - Entity id obtained from this registry.
	 * @param destination - Destination table from this registry.
	 * @returns void
	 * @throws When the destination adds a missing relationship target or a detected cycle.
	 */
	public moveEntity(entityId: EntityId, destination: Table): void {
		assert(!this.#initializingSpawn, 'Cannot change entity structure from a spawn initializer');

	    this.#moveEntityToTable(entityId, destination);
	}

	/**
	 * Moves all live rows from one table to another, preserving IDs and shared component values.
	 *
	 * @remarks Destination-only components start at their zero value. Source pages remain allocated.
	 *   Moving to the same table is a no-op. Row order can change.
	 * @param source - Table whose entities will move.
	 * @param destination - Table receiving the rows.
	 * @throws If either table belongs to another registry, a singleton or relationship
	 *   target is invalid, or the move would introduce a detected relationship cycle.
	 */
	public moveTable(source: Table, destination: Table): void {
		assert(!this.#initializingSpawn, 'Cannot change entity structure from a spawn initializer');
		assert(
			this.getTable(source.id) === source && this.getTable(destination.id) === destination,
			'Tables must belong to this registry'
		);

		if (source === destination) {
			return;
		}

		if (destination.acyclicPairs) {
			for (const page of source.pages) {
				const count = page.count;
				for (let row = 0; row < count; row++) {
					this.#checkNewPairs(page.entities[row], destination.acyclicPairs, source);
				}
			}
		}

		let addedSingleton: ComponentId = NIL_ID;
		for (const id of destination.type) {
			if (isPair(id) && !source.type.includes(id)) {
				this.#registerPairTarget(id);
			}
			if (this.#components.isSingleton(id) && !source.type.includes(id)) {
				assert(
					source.pages.every((page) => page.count === 0 || (page.count === 1 && page.entities[0] === id)),
					'Singleton components can only be added to themselves'
				);
				addedSingleton = id;
			}
		}

		let plan: Int32Array | undefined;
		for (let pageIndex = source.pages.length - 1; pageIndex >= 0; pageIndex--) {
			const from = source.pages[pageIndex];
			while (from?.count) {
				const to = this.#tables.findOrCreateAvailablePage(destination);
				// Page creation can notify observers that change the row counts.
				const previous = from.count;
				const start = to.count;
				const count = Math.min(previous, to.capacity - start);
				if (count === 0) {
					continue;
				}
				assert(
					addedSingleton === NIL_ID || (previous === 1 && from.entities[0] === addedSingleton),
					'Singleton components can only be added to themselves'
				);

				plan ??= this.#tables.getMovePlan(source, destination);
				const first = previous - count;
				for (let i = 0; i < plan.length; i++) {
					const column = plan[i];
					if (column >= 0) {
						to.columns[i + 1].copyFrom(start, from.columns[column], first, count);
					}
				}

				to.columns[0].copyFrom(start, from.columns[0], first, count);
				const pageId = to.id;
				const end = start + count;
				for (let row = start; row < end; row++) {
					this.#entities.moveLocation(to.entities[row], destination.id, pageId, row);
				}

				to.setCount(end, this.#writeRevision);
				destination.markOccupancyChanged();
				this.#tables.markPageUsed(destination, to);
				this.#truncatePage(source, from, first, previous);
				this.#transitions?.recordBatch(to.entities, start, end, source, destination);
			}
		}
	}

	/**
	 * Resolves a component or id into a registered component id.
	 *
	 * @remarks
	 * Pair components are resolved into pair ids on demand. Pair components
	 * targeting missing entities are rejected unless a wildcard or any id is used.
	 *
	 * @param component - Component descriptor or id.
	 * @returns Component id.
	 * @throws When the component is not registered or invalid.
	 */
	public resolveComponentId(component: Component | ComponentId): ComponentId {
		if (typeof component === 'bigint' && isPair(component)) {
			this.#registerPairTarget(component);
			return component;
		}

		const componentId = this.#tryResolveComponentId(component);
		assert(componentId !== NIL_ID, 'Component not registered');
		return componentId;
	}

	/**
	 * Resolves a list of components or ids into component ids.
	 *
	 * @remarks
	 * Pair components are resolved into pair ids on demand.
	 *
	 * @param components - Component descriptors or ids.
	 * @returns Component ids.
	 * @throws When a component is not registered.
	 */
	public resolveComponentIds(components: readonly (Component | ComponentId)[]): ComponentId[] {
		const count = components.length;
		for (let i = 0; i < count; i++) {
			const component = components[i];
			if (typeof component !== 'bigint' || isPair(component)) {
				const resolved = new Array<ComponentId>(count);
				for (let j = 0; j < count; j++) {
					resolved[j] = this.resolveComponentId(components[j]);
				}
				return resolved;
			}
		}

		return components as ComponentId[];
	}

	/**
	 * Disposes all registries and clears observers.
	 *
	 * @returns void
	 */
	public dispose(): void {
		assert(!this.#initializingSpawn, 'Cannot dispose the registry from a spawn initializer');

		this.#spawnPlans = new WeakMap();
		this.#hierarchies = new WeakMap();
		this.#creationIds.length = 0;
		this.#pageEdits.ids.length = 0;
		this.#pageEdits.rows.length = 0;
		this.#pageEdits.spawnKeys.length = 0;
		this.#pageEdits.attachments.length = 0;
		this.#removalPool.length = 0;
		this.#relationshipCleanup = undefined;
		this.#removedRows = new Uint8Array(0);

		this.#queries.dispose();
		this.#tables.dispose();
		this.#components.dispose();
		this.#entities.dispose();
		this.#pairs.dispose();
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
	 * @internal
	 *
	 * Applies an ordered batch of coalesced ECS edits.
	 *
	 * @remarks
	 * Exclusive targets resolve in attachment list order. The registry checks
	 * the resulting links against edits already applied in this commit. An
	 * attachment to a target destroyed earlier in the batch is skipped before
	 * it can replace an exclusive link. Other edits on the source still apply.
	 * A failed cycle check leaves earlier successful edits in place.
	 *
	 * @param spawns - Temporary IDs and initialized spawn batches in recording order.
	 * @param edits - Coalesced component changes and destructions ordered by their first recorded
	 *   edit.
	 * @param transitions - Optional recorder for actual table transitions during this batch.
	 */
	public applyEdits(
		spawns: readonly (EntityId | EntitySpawnBatch)[],
		edits: ReadonlyMap<EntityId, EntityEdit>,
		transitions?: TableTransitionRecorder
	): void {
		const reserved = this.#reservedIds;
		const editedSpawns = this.#editedSpawns;
		const destroys = this.#destroyRun;
		assert(!this.#initializingSpawn, 'Cannot change entity structure from a spawn initializer');
		assert(!this.#applyingEdits, 'Cannot apply entity edits while another batch is in progress');

		this.#applyingEdits = true;
		this.#transitions = transitions;
		try {
			let spawnEdits: ReadonlyMap<EntityId, EntityEdit> | undefined;
			if (spawns.length > 0) {
				for (const id of edits.keys()) {
					if (id < 0n) {
						spawnEdits = edits;
						break;
					}
				}
			}

			for (const tempId of spawns) {
				if (typeof tempId !== 'bigint') {
					this.#flushPageEdits();
					this.#insertSpawns(tempId.shape, tempId, tempId.count, spawnEdits);
					continue;
				}

				const id = this.#entities.acquireId();
				reserved.set(tempId, id);

				if (!edits.has(tempId)) {
					this.#queueSpawn(tempId, id, this.#emptyComponentEdits);
				}
			}

			this.#flushPageEdits();
			for (const [key, edit] of edits) {
				const id = reserved.get(key);
				if (id === undefined && edit.destroy) {
					destroys.push(key);
					continue;
				}

				if (destroys.length > 0) {
					this.#flushDestroyRun();
				}

				const attach = this.#invalidatedPairs.size > 0 && edit.attach
					? this.#liveAttachments(edit.attach)
					: edit.attach ?? this.#emptyComponentEdits;
				if (id === undefined) {
					this.#editEntity(key, attach, edit.detach);
					continue;
				}

				if (edit.destroy) {
					this.#flushPageEdits();
					this.#entities.releaseId(id);
					reserved.delete(key);
				} else if (editedSpawns.has(key)) {
					this.#flushPageEdits();
					this.#applyEditedSpawn(id, key, editedSpawns.get(key)!, attach, edit.detach);
					reserved.delete(key);
				} else {
					this.#queueSpawn(key, id, attach);
				}
			}

			if (destroys.length > 0) {
				this.#flushDestroyRun();
			}
			this.#flushPageEdits();
		} catch (error) {
			if (destroys.length > 0) {
				this.#flushDestroyRun();
			}
			this.#flushPageEdits();
			throw error;
		} finally {
			for (const id of reserved.values()) {
				if (!this.exists(id)) {
					this.#entities.releaseId(id);
				}
			}

			reserved.clear();
			editedSpawns.clear();
			this.#invalidatedPairs.clear();
			this.#transitions = undefined;
			this.#applyingEdits = false;
		}
	}

	/**
	 * @private
	 *
	 * Resolves the selected writable views once per call, before reserving any IDs.
	 * Flat and nested recipes share the public single and batch overloads.
	 */
	#createPrefab(
		prefab: Prefab, selection?: readonly SpawnSelection[] | ((...args: any[]) => void),
		initialize?: (...args: any[]) => void, count?: number
	): EntityId {
		const shape = prefab.layout;
		let indices: readonly number[] | undefined;
		if (selection || initialize) {
			assert(Array.isArray(selection) && typeof initialize === 'function',
				'Prefab initialization requires a selection and callback');
			indices = this.#selections.resolve(shape, selection);
		}

		return count === 0 ? NIL_ID : this.#insertSpawns(shape, initialize, count, undefined, indices);
	}

	/**
	 * @private
	 *
	 * Resolves a spawn definition to the table and data columns used by its spawn initializers.
	 *
	 * @param shape - Ordered component set shared by the spawned entities.
	 * @returns The cached plan for the spawn definition in this registry.
	 */
	#spawnPlan(shape: SpawnDefinition): SpawnPlan {
		const cached = this.#spawnPlans.get(shape);
		if (cached) {
			return cached;
		}

		const ids = this.resolveComponentIds(shape.components);
		assert(new Set(ids).size === ids.length, 'A spawn definition cannot contain duplicate components');

		const table = this.#tables.getOrCreateTable(ids);
		let superseded: SpawnPlan['superseded'];
		const columns = ids.map((id, index) => {
			const column = this.#tables.getComponentColumnIndex(id, table.id);
			if (column < 0 && isPair(id)) {
				const data = this.#components.getDataComponentById(id);
				if (data) {
					const buffer = new ArrayBuffer(calculatePageBufferSize([data], 1));
					(superseded ??= [])[index] = createColumn(data, buffer, 0, 1);
				}
			}

			return column;
		});

		const defaults = shape.defaults?.flatMap((data, i) => data ? [{ column: columns[i], data }] : []);
		const plan: SpawnPlan = {
			defaults,
			table,
			ids,
			columns,
			superseded,
			singletons: ids.filter(id => this.#components.isSingleton(id)),
			views: []
		};

		// Pairs may refer to entities that disappear or are replaced between calls.
		if (!shape.components.some(isPairComponent)) {
			this.#spawnPlans.set(shape, plan);
		}

		return plan;
	}

	/**
	 * @private
	 *
	 * Creates a run of rows from an initializer or a replayed batch, applying edits to reserved
	 * spawns where needed.
	 *
	 * @param shape - Spawn definition to instantiate.
	 * @param source - Direct initializer or staged spawn batch.
	 * @param count - Number of root instances to insert.
	 * @param edits - Optional edits targeting temporary IDs in the batch.
	 * @param selection - Column offsets in the order requested by a prefab initializer.
	 * @returns The last live ID placed by the insertion.
	 */
	#insertSpawns(
		shape: SpawnDefinition,
		source?: ((...args: any[]) => void) | EntitySpawnBatch,
		count?: number,
		edits?: ReadonlyMap<EntityId, EntityEdit>,
		selection?: readonly number[]
	): EntityId {
		const initialize = typeof source === 'function' ? source : undefined;
		const batch = typeof source === 'function' ? undefined : source;
		if (shape.nodes) {
			return this.#insertHierarchies(shape, count, batch, edits, initialize, selection);
		}

		const rows = count ?? 1;
		let key = edits?.size ? batch?.first : undefined;
		let plan = batch ? undefined : this.#spawnPlan(shape);
		if (plan && selection && plan.selection !== selection) {
			const { columns: mapping } = plan;
			plan.views.length = 0;
			plan.selection = selection;
			plan.selectedColumns = selection.map(index => mapping[index]);
		}

		let edited: EditedSpawn | undefined;
		let page: TablePage | undefined;
		let id: EntityId = NIL_ID;
		const columns = !edits && rows > 1 ? batch?.columns : undefined;
		if (columns) {
			plan = this.#spawnPlan(shape);
			if (plan.singletons.length === 0) {
				return this.#insertColumnSpawns(plan, batch!, columns);
			}
		}

		for (let i = 0; i < rows; i++) {
			id = this.#entities.acquireId();
			if (key !== undefined) {
				const tempId = key--;
				const edit = edits!.get(tempId);
				if (edit) {
					this.#reservedIds.set(tempId, id);
					if (!edit.destroy) {
						plan ??= this.#spawnPlan(shape);
						edited ??= { batch: batch!, plan };
						this.#editedSpawns.set(tempId, edited);
					}
					continue;
				}
			}

			try {
				plan ??= this.#spawnPlan(shape);
				const { table, singletons } = plan;
				for (const singleton of singletons) {
					this.#assertSingletonTarget(id, singleton);
				}

				while (!page || page.full) {
					page = this.#tables.findOrCreateAvailablePage(table);
				}

				if (!batch && plan.defaults) {
					const defaults = plan.defaults;
					for (let j = 0, length = defaults.length; j < length; j++) {
						const { column, data } = defaults[j];
						page.columns[column].set(page.count, data!);
					}
				}

				if (initialize) {
					this.#initializeSpawn(plan, page, initialize, count === undefined ? undefined : i);
				} else if (batch) {
					this.#writeSpawn(plan, table, page, batch.read(i));
				}

				this.#placeEntityInPage(id, table, page);
			} catch (error) {
				if (!batch && page && !page.full) {
					this.#zeroSpawnRow(page, page.count);
				}
				this.#entities.releaseId(id);
				throw error;
			}
		}

		return id;
	}

	/**
	 * @private
	 *
	 * Inserts trees from immediate calls or staged command rows. Only the root has a
	 * temporary ID, so a pending edit can reserve the entire tree until that edit is
	 * resolved. A cancelled root never leaves orphaned parts behind.
	 */
	#insertHierarchies(
		shape: SpawnDefinition, count: number | undefined, batch?: EntitySpawnBatch,
		edits?: ReadonlyMap<EntityId, EntityEdit>, initialize?: (...args: any[]) => void, selection?: readonly number[]
	): EntityId {
		let plan = this.#hierarchies.get(shape);
		if (!plan) {
			plan = new PrefabPlan(this, shape);
			this.#hierarchies.set(shape, plan);
		}

		const rows = count ?? 1;
		let root: EntityId = NIL_ID;
		let key = edits?.size ? batch?.first : undefined;
		for (let i = 0; i < rows; i++) {
			if (key !== undefined) {
				const tempId = key--;
				const edit = edits!.get(tempId);
				if (edit) {
					this.#reservedIds.set(tempId, this.#entities.acquireId());
					if (!edit.destroy) {
						this.#editedSpawns.set(tempId, { batch: batch! });
					}
					continue;
				}
			}

			let values = batch?.read(i);
			if (initialize) {
				this.#initializingSpawn = true;
				try {
					values = plan.initialize(selection!, initialize, count === undefined ? undefined : i);
				} finally {
					this.#initializingSpawn = false;
				}
			}
			root = this.#placeHierarchy(shape, plan, values);
		}

		return root;
	}

	/**
	 * @private
	 *
	 * Places each endpoint directly into its final table. Every link targets an earlier
	 * live entity in this instance. This allows pair registration without constructing
	 * transient pair descriptors or moving an entity a second time to attach its links.
	 * Reactive systems consume the recorded transitions after the entire commit.
	 */
	#placeHierarchy(
		shape: SpawnDefinition, plan: PrefabPlan, values?: readonly ComponentEditValue[],
		key?: EntityId, attach?: ComponentEdits, detach?: ComponentEdits
	): EntityId {
		const { nodes, components, entities } = plan;
		const root = shape.root!;
		const reserved = key === undefined ? undefined : this.#reservedIds.get(key);
		let placed = 0;
		try {
			const count = nodes.length;
			for (; placed < count; placed++) {
				const node = nodes[placed];
				const { ids, targets, start } = node;
				const linkCount = targets.length;
				for (let i = 0; i < linkCount; i++) {
					const slot = ids.length - linkCount + i;
					const target = entities[targets[i]];
					const pair = createPair(components[start + slot], target);
					const relation = shape.components[start + slot];
					if (isDataComponent(relation)) {
						this.#components.registerPairDataComponent(pair, relation);
					}
					this.#tables.ensureComponentEntry(pair);
					this.#pairs.registerTargetPair(pair, target);
					ids[slot] = pair;
				}

				let table = node.table;
				if (!table) {
					table = this.#tables.getOrCreateTable(ids);
					if (linkCount === 0) {
						node.table = table;
					}
				}

				const edits = placed === root ? attach : undefined;
				if (edits) {
					table = this.#resolveEditedTable(table, edits, detach ?? this.#emptyComponentEdits);
				}
				let page = this.#tables.findOrCreateAvailablePage(table);
				while (page.full) {
					page = this.#tables.findOrCreateAvailablePage(table);
				}
				const id = placed === root && reserved !== undefined ? reserved : this.#entities.acquireId();
				try {
					if (edits) {
						for (const component of table.type) {
							this.#assertSingletonTarget(id, component);
						}
					}
					for (let i = 0, length = ids.length; i < length; i++) {
						const data = values?.[start + i] ?? shape.defaults?.[start + i];
						if (data && !(edits && hasComponentEdit(edits, ids[i]))) {
							const column = this.#tables.getComponentColumnIndex(ids[i], table.id);
							if (column > 0) {
								page.columns[column].set(page.count, data);
							}
						}
					}
					if (edits) {
						this.#writeAttachments(table, page, page.count, edits);
					}
					this.#placeEntityInPage(id, table, page);
					entities[placed] = id;
				} catch (error) {
					this.#zeroSpawnRow(page, page.count);
					if (id !== reserved) {
						this.#entities.releaseId(id);
					}
					throw error;
				}
			}
		} catch (error) {
			if (key !== undefined && placed > root) {
				// Destruction below releases the root. The commit must not release its ID again.
				this.#reservedIds.delete(key);
			}
			while (placed > 0) {
				this.destroyEntity(entities[--placed]);
			}
			throw error;
		}

		return entities[root];
	}

	/**
	 * @private
	 *
	 * Copies initialized column spans to destination pages and publishes newly acquired IDs.
	 *
	 * @param plan - Resolved spawn layout and destination table.
	 * @param batch - Staged rows to place.
	 * @param columns - Initialized source columns in shape order.
	 * @returns The last inserted entity ID.
	 */
	#insertColumnSpawns(plan: SpawnPlan, batch: EntitySpawnBatch, columns: NonNullable<EntitySpawnBatch['columns']>): EntityId {
		const { table } = plan;
		const ids = this.#spawnIds;
		let last: EntityId = NIL_ID;
		let offset = 0;
		while (offset < batch.count) {
			const page = this.#tables.findOrCreateAvailablePage(table);
			const available = Math.min(batch.count - offset, page.capacity - page.count);
			if (available === 0) {
				continue;
			}

			let pending: EntityId = NIL_ID;
			try {
				try {
					while (ids.length < available) {
						const id = this.#entities.acquireId();
						if (!this.#entities.hasLocationPage(id)) {
							// Publish the buffered prefix before an index-page listener can observe or edit the table.
							pending = id;
							break;
						}
						ids.push(id);
					}
				} finally {
					if (ids.length > 0) {
						last = ids[ids.length - 1];
						const count = ids.length;
						this.#writeSpawnColumns(plan, page, columns, offset);
						offset += count;
					}
				}

				if (pending !== NIL_ID) {
					this.#writeSpawn(plan, table, page, batch.read(offset++));
					this.#placeEntityInPage(pending, table, page);
					last = pending;
				}
			} catch (error) {
				if (pending !== NIL_ID) {
					this.#entities.releaseId(pending);
				}
				throw error;
			}
		}
		return last;
	}

	/**
	 * @private
	 *
	 * Writes initialized columns and records the acquired IDs into one destination page.
	 *
	 * @param plan - Spawn layout defining the destination columns.
	 * @param page - Destination page with room for the reserved IDs.
	 * @param source - Initialized backing columns.
	 * @param offset - First staged row to copy.
	 */
	#writeSpawnColumns(
		plan: SpawnPlan, page: TablePage, source: NonNullable<EntitySpawnBatch['columns']>, offset: number
	): void {
		const ids = this.#spawnIds;
		const table = plan.table;
		const start = page.count;
		const pageId = page.id;
		let inserted = 0;
		try {
			for (let i = 0; i < source.length; i++) {
				const column = plan.columns[i];
				const from = source[i];
				if (column > 0 && from) {
					page.columns[column].copyFrom(start, from, offset, ids.length);
				}
			}

			for (; inserted < ids.length; inserted++) {
				const row = start + inserted;
				const id = ids[inserted];
				if (table.acyclicPairs) {
					this.#checkNewPairs(id, table.acyclicPairs);
				}
				this.#entities.setLocation(id, table.id, pageId, row);
				page.entities[row] = id;
			}
		} finally {
			if (inserted < ids.length) {
				for (let i = inserted; i < ids.length; i++) {
					this.#entities.releaseId(ids[i]);
				}
				for (let i = 1; i < page.columns.length; i++) {
					page.columns[i].clear(start + inserted, ids.length - inserted);
				}
			}
			if (inserted > 0) {
				page.setCount(start + inserted, this.#writeRevision);
				table.markOccupancyChanged();
				this.#tables.markPageUsed(table, page);
				this.#transitions?.recordBatch(ids, 0, inserted, undefined, table);
			}
			ids.length = 0;
		}
	}

	/**
	 * @private
	 *
	 * Binds reusable views to the next row before invoking its initializer.
	 *
	 * @param plan - Spawn column layout and reusable view tuple.
	 * @param page - Destination page whose next row is being initialized.
	 * @param initialize - Callback writing values before the row is made live.
	 * @param index - Optional batch index supplied after the component views.
	 */
	#initializeSpawn(
		plan: SpawnPlan, page: TablePage, initialize: (...args: any[]) => void, index?: number
	): void {
		const { views, superseded } = plan;
		const columns = plan.selectedColumns ?? plan.columns;
		const row = page.count;
		let arg = 0;
		this.#initializingSpawn = true;

		try {
			const count = columns.length;
			for (let i = 0; i < count; i++) {
				const column = columns[i];
				if (column > 0) {
					const view = views[arg];
					if (view === undefined) {
						views[arg] = page.columns[column].get(row);
					} else {
						page.columns[column].getInto(row, view as never);
					}
					arg++;
				} else if (superseded) {
					const scratch = superseded[i];
					if (scratch) {
						scratch.zero(0);
						views[arg++] ??= scratch.get(0);
					}
				}
			}

			if (index !== undefined) {
				views[arg++] = index;
			}

			if (views.length !== arg) {
				views.length = arg;
			}
			initialize(...views);
		} finally {
			this.#initializingSpawn = false;
		}
	}

	/**
	 * @private
	 *
	 * Places a reserved spawn into the table produced by edits to its initial shape.
	 *
	 * @param id - Live ID reserved for the spawn.
	 * @param key - Temporary ID identifying the row in the batch.
	 * @param spawn - Original staged spawn data and column mapping.
	 * @param attach - Additions with live targets and their initial values.
	 * @param detach - Components to omit from the original shape.
	 */
	#applyEditedSpawn(
		id: EntityId, key: EntityId, spawn: EditedSpawn,
		attach: ComponentEdits, detach: ComponentEdits = this.#emptyComponentEdits
	): void {
		const batch = spawn.batch;
		if (batch.shape.nodes) {
			const plan = this.#hierarchies.get(batch.shape)!;
			this.#placeHierarchy(batch.shape, plan, batch.read(Number(batch.first - key)), key, attach, detach);
			return;
		}

		const plan = spawn.plan!;
		let source = plan.table;
		if (this.#invalidatedPairs.size > 0) {
			for (const pair of plan.table.type) {
				if (this.#invalidatedPairs.has(pair)) {
					source = this.#tables.tableWithout(source, pair);
				}
			}
		}
		const table = this.#resolveEditedTable(source, attach, detach);
		for (const componentId of table.type) {
			this.#assertSingletonTarget(id, componentId);
		}

		let page = this.#tables.findOrCreateAvailablePage(table);
		while (page.full) {
			page = this.#tables.findOrCreateAvailablePage(table);
		}

		this.#writeSpawn(plan, table, page, batch.read(Number(batch.first - key)), attach);
		this.#placeEntityInPage(id, table, page);
	}

	/**
	 * @private
	 *
	 * Writes initial data and optional attachments into the next destination row.
	 *
	 * @param plan - Spawn layout describing staged component order.
	 * @param table - Destination table selected after resolving the spawn's shape.
	 * @param page - Destination page with an available row.
	 * @param data - Staged component values in shape order.
	 * @param attach - Additional values from edits targeting this spawn.
	 */
	#writeSpawn(
		plan: SpawnPlan, table: Table, page: TablePage,
		data?: readonly ComponentEditValue[], attach?: ComponentEdits
	): void {
		const row = page.count;
		try {
			for (let i = 0; data && i < data.length; i++) {
				const value = data[i];
				if (value === undefined || (attach && hasComponentEdit(attach, plan.ids[i]))) {
					continue;
				}

				const column = table === plan.table
					? plan.columns[i]
					: this.#tables.getComponentColumnIndex(plan.ids[i], table.id);
				if (column > 0) {
					page.columns[column].set(row, value);
				}
			}

			if (attach) {
				this.#writeAttachments(table, page, row, attach);
			}
		} catch (error) {
			this.#zeroSpawnRow(page, row);
			throw error;
		}
	}

	/**
	 * @private
	 *
	 * Clears data from a row whose initialization failed or was abandoned.
	 *
	 * @param page - Storage page whose rows or buffer are being operated on.
	 * @param row - Destination row to reset before reuse.
	 */
	#zeroSpawnRow(page: TablePage, row: number): void {
		for (let i = 1; i < page.columns.length; i++) {
			page.columns[i].zero(row);
		}
	}

	/**
	 * @private
	 *
	 * Queues placement of a reserved ID with its final set of attached components.
	 *
	 * @param key - Temporary ID used to look up the spawn's reservation.
	 * @param entityId - Live ID acquired for the empty row.
	 * @param attach - Final component IDs and initial data for the spawn.
	 */
	#queueSpawn(key: EntityId, entityId: EntityId, attach: ComponentEdits): void {
		for (let i = 0; i < attach.size; i++) {
			this.#assertSingletonTarget(entityId, attach.ids[i]);
		}

		const batch = this.#pageEdits;
		let table = batch.source === undefined ? batch.destination : undefined;
		if (!table || !this.#matchesSpawnType(table, attach)) {
			this.#flushPageEdits();
			const { ids, size } = attach;
			table = this.#tables.getOrCreateTable(ids.length === size ? ids : ids.slice(0, size));
		} else if (batch.count === table.pageCapacity) {
			this.#flushPageEdits();
		}

		batch.destination = table;
		const index = batch.count++;
		batch.ids[index] = entityId;
		batch.spawnKeys[index] = key;
		batch.attachments[index] = attach;
	}

	/**
	 * @private
	 *
	 * Checks whether a queued spawn can reuse the current batch's destination table.
	 *
	 * @param table - Candidate destination table.
	 * @param attach - Component IDs defining the spawn's final type.
	 * @returns True when the final component set matches the table exactly.
	 */
	#matchesSpawnType(table: Table, attach: ComponentEdits): boolean {
		const type = table.type;
		if (type.length !== attach.size) {
			return false;
		}

		for (let i = 0; i < type.length; i++) {
			if (attach.ids[i] !== type[i] && !hasComponentEdit(attach, type[i])) {
				return false;
			}
		}

		return true;
	}

	/**
	 * @private
	 *
	 * Applies consecutive destructions, grouping independent removals by page when the run is
	 * large.
	 */
	#flushDestroyRun(): void {
		const run = this.#destroyRun;
		try {
			if (run.length < MIN_GROUPED_DESTROYS) {
				for (const id of run) {
					this.#queueDestroy(id);
				}

				this.#flushPageEdits();
				return;
			}

			this.#flushPageEdits();
			const pages = this.#removalPages;
			const order = this.#removalOrder;
			const pool = this.#removalPool;
			for (const id of run) {
				const table = this.#locateEntityTable(id);
				if (!table) {
					continue;
				}

				if (this.#pairs.hasTarget(id)) {
					this.#flushRemovalPages();
					this.destroyEntity(id);
					continue;
				}

				const location = this.#entityLocation.packed;
				const page = table.pages[pageOf(location)];
				let removal = pages.get(page);
				if (!removal) {
					removal = pool[pages.size] ??= { table, rows: [] };
					removal.table = table;
					removal.rows.length = 0;
					pages.set(page, removal);
				}

				removal.rows.push(rowOf(location));
				order.push(id);
			}
		} finally {
			run.length = 0;
			if (this.#removalOrder.length > 0) {
				this.#flushRemovalPages();
			}
		}
	}

	/**
	 * @private
	 *
	 * Compacts grouped source pages and releases the removed IDs in command order.
	 */
	#flushRemovalPages(): void {
		const pages = this.#removalPages;
		const order = this.#removalOrder;
		try {
			for (const [page, { table, rows }] of pages) {
				this.#removeRows(table, page, rows, rows.length);
				rows.length = 0;
			}

			if (this.#transitions) {
				this.#recordRemovals(order, this.#transitions);
			}

			// Preserve the order in which the entity index can reuse IDs.
			for (const id of order) {
				this.#releaseEntity(id);
			}
		} catch (error) {
			// Finalize rows already removed if a later page failed.
			for (const id of order) {
				const table = this.getEntityTable(id);
				if (table) {
					const location = this.#entities.getPackedLocation(id);
					if (pages.get(table.pages[pageOf(location)])?.rows.length === 0) {
						this.#releaseEntity(id);
					}
				}
			}

			throw error;
		} finally {
			pages.clear();
			order.length = 0;
		}
	}

	/**
	 * @private
	 *
	 * Coalesces consecutive destructions from the same table before releasing
	 * their IDs. The page compaction order can differ from the original command
	 * order when a run crosses several tables or revisits an earlier page.
	 *
	 * @param ids - Removed entities in command order, still indexed by their source table.
	 * @param transitions - Recorder for the current commit.
	 */
	#recordRemovals(ids: readonly EntityId[], transitions: TableTransitionRecorder): void {
		const count = ids.length;
		let start = 0;
		while (start < count) {
			const table = this.getEntityTable(ids[start])!;
			let end = start + 1;
			while (end < count && this.#entities.getTableId(ids[end]) === table.id) {
				end++;
			}

			transitions.recordBatch(ids, start, end, table, undefined);
			start = end;
		}
	}

	/**
	 * @private
	 *
	 * Queues a live entity for page removal, falling back to immediate removal for observable
	 * relationship cleanup.
	 *
	 * @param entityId - Entity ID including its generation.
	 */
	#queueDestroy(entityId: EntityId): void {
		const source = this.#locateEntityTable(entityId);
		if (!source) {
			return;
		}

		if (this.#pairs.hasTarget(entityId) || !this.#queuePageRow(entityId, source, this.#entityLocation.packed)) {
			this.#flushPageEdits();
			this.destroyEntity(entityId);
		}
	}

	/**
	 * @private
	 *
	 * Adds a known entity row to the current compatible page batch.
	 *
	 * @param entityId - Live entity being moved or removed.
	 * @param source - Table currently containing the entity.
	 * @param location - Packed source page and row validated by the caller.
	 * @param destination - Table to move to, or omitted for removal.
	 * @returns True when the row was queued. False asks the caller to retry the now-current
	 *   location.
	 */
	#queuePageRow(entityId: EntityId, source: Table, location: number, destination?: Table): boolean {
		const batch = this.#pageEdits;
		let page = source.pages[pageOf(location)];
		if (batch.count > 0 && (batch.source !== source || batch.page !== page || batch.destination !== destination)) {
			const canNotify = batch.destination !== undefined;
			const compactsPage = batch.page === page;
			this.#flushPageEdits();

			if (canNotify) {
				if (this.#locateEntityTable(entityId) !== source || (!destination && this.#pairs.hasTarget(entityId))) {
					return false;
				}

				location = this.#entityLocation.packed;
				page = source.pages[pageOf(location)];
			} else if (compactsPage) {
				location = this.#entities.getPackedLocation(entityId);
				page = source.pages[pageOf(location)];
			}
		}

		batch.source = source;
		batch.page = page;
		batch.destination = destination;
		const index = batch.count++;
		batch.ids[index] = entityId;
		batch.rows[index] = rowOf(location);

		return true;
	}

	/**
	 * @private
	 *
	 * Applies pending spawns, moves, or removals and releases the batch's active references.
	 */
	#flushPageEdits(): void {
		const batch = this.#pageEdits;
		const { count, source, page, destination, ids, rows } = batch;
		if (count === 0) {
			return;
		}

		try {
			if (!source) {
				this.#spawnRows(destination!, batch);
				return;
			}

			if (destination && count < MIN_MOVE_BATCH_ROWS) {
				for (let i = 0; i < count; i++) {
					const row = rows[i];
					const tail = page!.count - 1;
					for (let j = i + 1; j < count; j++) {
						if (rows[j] === tail) {
							rows[j] = row;
							break;
						}
					}

					this.#moveRow(ids[i], source, page!, row, destination);
				}
				return;
			}

			if (destination) {
				if (destination.acyclicPairs) {
					for (let i = 0; i < count; i++) {
						this.#checkNewPairs(ids[i], destination.acyclicPairs, source);
					}
				}
				this.#copyPageEdits(source, page!, destination, batch);
			} else {
				this.#removeRows(source, page!, rows, count);
				this.#transitions?.recordBatch(ids, 0, count, source, undefined);
				for (let i = 0; i < count; i++) {
					this.#releaseEntity(ids[i]);
				}
			}
		} finally {
			if (!source) {
				batch.attachments.fill(undefined, 0, count);
			}

			batch.count = 0;
			batch.source = undefined;
			batch.page = undefined;
			batch.destination = undefined;
		}
	}

	/**
	 * @private
	 *
	 * Removes one row directly or compacts a page around several removed rows.
	 *
	 * @param table - Table whose type, layout, or pages are used.
	 * @param page - Storage page whose rows or buffer are being operated on.
	 * @param rows - Distinct physical row indices selected for removal.
	 * @param count - Number of active indices in the row list.
	 */
	#removeRows(table: Table, page: TablePage, rows: readonly number[], count: number): void {
		if (count === 1) {
			this.#removeEntityFromTablePage(table, page, rows[0]);
		} else {
			this.#compactPage(table, page, rows, count);
		}
	}

	/**
	 * @private
	 *
	 * Places queued entities of one shape and writes their attachments.
	 *
	 * @param table - Destination table for the batch.
	 * @param argument2 - Prepared row IDs, temporary spawn keys, and initial attachments.
	 */
	#spawnRows(table: Table, { count, ids, spawnKeys, attachments }: PageEditBatch): void {
		const layout = table.columnLayout;
		let page = this.#tables.findOrCreateAvailablePage(table);
		for (let i = 0; i < count; i++) {
			if (page.full) {
				page = this.#tables.findOrCreateAvailablePage(table);
			}

			const id = ids[i];
			const row = this.#insertRow(id, table, page);
			this.#reservedIds.delete(spawnKeys[i]);
			const attach = attachments[i]!;
			for (let column = 0; column < layout.length; column++) {
				const data = getComponentEdit(attach, layout[column].componentId);
				if (data !== undefined) {
					page.columns[column + 1].set(row, data);
				}
			}
		}
		this.#transitions?.recordBatch(ids, 0, count, undefined, table);
	}

	/**
	 * @private
	 *
	 * Copies common columns into destination pages, reindexes moved IDs, and compacts the source
	 * page.
	 *
	 * @param source - Source table providing the original column layout.
	 * @param sourcePage - Page containing all rows in this edit batch.
	 * @param destination - Table receiving the moved rows.
	 * @param batch - Source row and entity IDs in move order.
	 */
	#copyPageEdits(source: Table, sourcePage: TablePage, destination: Table, batch: PageEditBatch): void {
		const plan = this.#tables.getMovePlan(source, destination);
		const { count, ids, rows } = batch;
		let offset = 0;
		while (offset < count) {
			const page = this.#tables.findOrCreateAvailablePage(destination);
			const start = page.count;
			const size = Math.min(page.capacity - start, count - offset);
			if (offset > 0) {
				// Earlier chunks can swap some of the remaining rows during compaction.
				for (let i = offset; i < offset + size; i++) {
					rows[i] = rowOf(this.#entities.getPackedLocation(ids[i]));
				}
			}

			for (let column = 0; column < plan.length; column++) {
				const sourceColumn = plan[column];
				if (sourceColumn >= 0) {
					const from = sourcePage.columns[sourceColumn];
					const to = page.columns[column + 1];
					for (let i = 0; i < size; i++) {
						to.copyFrom(start + i, from, rows[offset + i]);
					}
				}
			}

			for (let i = 0; i < size; i++) {
				const id = ids[offset + i];
				const row = start + i;
				page.entities[row] = id;
				this.#entities.moveLocation(id, destination.id, page.id, row);
			}

			page.setCount(start + size, this.#writeRevision);
			destination.markOccupancyChanged();
			this.#tables.markPageUsed(destination, page);
			this.#compactPage(source, sourcePage, rows, size, offset);
			offset += size;
		}

		this.#transitions?.recordBatch(ids, 0, count, source, destination);
	}

	/**
	 * @private
	 *
	 * Fills holes from surviving tail rows, then clears the vacated suffix.
	 *
	 * @param table - Table whose type, layout, or pages are used.
	 * @param page - Storage page whose rows or buffer are being operated on.
	 * @param rows - Row indices to remove, with an optional active subrange.
	 * @param count - Number of rows to remove.
	 * @param offset - Starting position in the supplied row list.
	 */
	#compactPage(table: Table, page: TablePage, rows: readonly number[], count: number, offset = 0): void {
		const oldCount = page.count;
		const remaining = oldCount - count;
		const entities = page.entities;
		const columns = page.columns;
		if (remaining > 0) {
			if (this.#removedRows.length < oldCount) {
				this.#removedRows = new Uint8Array(page.capacity);
			}

			const removed = this.#removedRows;
			const end = offset + count;
			for (let i = offset; i < end; i++) {
				removed[rows[i]] = 1;
			}

			let tail = oldCount - 1;
			for (let i = offset; i < end; i++) {
				const row = rows[i];
				if (row >= remaining) {
					continue;
				}

				while (removed[tail]) {
					tail--;
				}

				for (let column = 1; column < columns.length; column++) {
					columns[column].copyWithin(tail, row);
				}

				const id = entities[tail--];
				entities[row] = id;
				this.#entities.moveLocation(id, table.id, page.id, row);
			}

			for (let i = offset; i < end; i++) {
				removed[rows[i]] = 0;
			}
		}

		this.#truncatePage(table, page, remaining, oldCount);
	}

	/**
	 * @private
	 *
	 * Clears a vacated suffix, stamps the new count, and makes the page available for allocation.
	 *
	 * @param table - Table owning the page.
	 * @param page - Page whose tail rows were removed or relocated.
	 * @param remaining - Number of surviving rows at the start of the page.
	 * @param oldCount - Active row count before removal.
	 */
	#truncatePage(table: Table, page: TablePage, remaining: number, oldCount: number): void {
		const columns = page.columns;
		for (let column = 1; column < columns.length; column++) {
			columns[column].clear(remaining, oldCount - remaining);
		}

		page.entities.fill(NIL_ID, remaining, oldCount);
		page.setCount(remaining, this.#writeRevision);
		table.markOccupancyChanged();
		if (oldCount === page.capacity) {
			this.#tables.markPageAvailable(table, page);
		}
	}

	/**
	 * @private
	 *
	 * Clears the live location and returns the ID to the entity allocator.
	 *
	 * @param id - Entity ID whose row has already been removed.
	 */
	#releaseEntity(id: EntityId): void {
		this.#entities.clearLocation(id);
		this.#entities.releaseId(id);
	}

	/**
	 * @private
	 *
	 * Drops links invalidated by an earlier destruction before resolving the
	 * destination table. This preserves an existing exclusive link if its
	 * proposed replacement no longer exists.
	 *
	 * @param attach - Ordered additions and payloads owned by the command stream.
	 * @returns The original list unless an attachment was invalidated. Only a
	 * mixed edit needs a filtered copy, which a queued spawn can retain safely.
	 */
	#liveAttachments(attach: ComponentEdits): ComponentEdits {
		const { ids, data, size } = attach;
		let kept: ComponentId[] | undefined;
		let values: ComponentEditValue[] | undefined;
		for (let i = 0; i < size; i++) {
			const id = ids[i];
			if (this.#invalidatedPairs.has(id)) {
				if (size === 1) {
					return this.#emptyComponentEdits;
				}
				if (!kept) {
					kept = ids.slice(0, i);
					values = data?.slice(0, i);
				}
			} else if (kept) {
				kept.push(id);
				values?.push(data?.[i]);
			}
		}

		return kept ? { ids: kept, size: kept.length, data: values } : attach;
	}

	/**
	 * @private
	 *
	 * Applies one entity's final component set and data writes.
	 *
	 * @param entityId - Entity ID including its generation.
	 * @param attach - Additions with live targets and their field values.
	 * @param detach - Components to remove from this entity.
	 */
	#editEntity(
		entityId: EntityId, attach: ComponentEdits, detach: ComponentEdits = this.#emptyComponentEdits
	): void {
		if (attach.size === 0 && detach.size === 0) {
			return;
		}

		if (attach.size === 0 && detach.size === 1) {
			this.#changeComponent(entityId, detach.ids[0], false, undefined, true);
			return;
		}

		if (attach.size === 1 && detach.size === 0) {
			this.#changeComponent(entityId, attach.ids[0], true, attach.data?.[0], true);
			return;
		}

		this.#flushPageEdits();
		for (let i = 0; i < attach.size; i++) {
			this.#assertSingletonTarget(entityId, attach.ids[i]);
		}

		for (let i = 0; i < detach.size; i++) {
			this.#assertSingletonTarget(entityId, detach.ids[i]);
		}

		const source = this.getEntityTable(entityId);
		if (!source) {
			return;
		}

		const destination = this.#resolveEditedTable(source, attach, detach);
		const location = this.#entities.getPackedLocation(entityId);
		const page = source.pages[pageOf(location)];
		const row = rowOf(location);

		if (source === destination) {
			this.#writeAttachments(source, page, row, attach);
		} else {
			const destinationPage = this.#moveRow(entityId, source, page, row, destination);
			this.#writeAttachments(destination, destinationPage, destinationPage.count - 1, attach);
		}
	}

	/**
	 * @private
	 *
	 * Resolves the final table for the supplied additions and removals.
	 *
	 * @param source - Table containing the entity before editing.
	 * @param attach - Components to add or update.
	 * @param detach - Components to remove.
	 * @returns The table matching the entity after all edits.
	 */
	#resolveEditedTable(source: Table, attach: ComponentEdits, detach: ComponentEdits): Table {
		let added: ComponentId = NIL_ID;
		let removed: ComponentId = NIL_ID;
		let changes = 0;

		for (let i = 0; i < attach.size; i++) {
			const id = attach.ids[i];
			// A repeated target can supersede an earlier attachment in this edit.
			if (!this.#tables.getTablesForComponent(id)?.has(source.id) ||
				(attach.size > 1 && this.#components.getRelationshipSettings(id)?.isExclusive)) {
				added = id;
				changes++;
			}
		}

		for (let i = 0; i < detach.size; i++) {
			const id = detach.ids[i];
			if (source.type.includes(id)) {
				removed = id;
				changes++;
			}
		}

		if (changes === 0) {
			return source;
		}

		if (changes === 1) {
			return added === NIL_ID
				? this.#tables.tableWithout(source, removed)
				: this.#tables.tableWith(source, added);
		}

		const type: ComponentId[] = [];
		for (const id of source.type) {
			if (!hasComponentEdit(detach, id) && !hasComponentEdit(attach, id)) {
				type.push(id);
			}
		}

		// Preserve the registry's edit order even when an existing pair is reattached.
		for (let i = 0; i < attach.size; i++) {
			type.push(attach.ids[i]);
		}

		return this.#tables.getOrCreateTable(type);
	}

	/**
	 * @private
	 *
	 * Applies one addition, removal, or data write and uses cached transitions where available.
	 *
	 * @param entityId - Entity ID including its generation.
	 * @param componentId - World-local ID of the component.
	 * @param attach - True to add or update the component, false to remove it.
	 * @param data - Optional payload written after the component is present.
	 * @param deferred - Whether this change may join the current page batch.
	 */
	#changeComponent(
		entityId: EntityId,
		componentId: ComponentId,
		attach: boolean,
		data?: ComponentWriteData<any>,
		deferred = false
	): void {
		assert(!this.#initializingSpawn, 'Cannot change entity structure from a spawn initializer');

		this.#assertSingletonTarget(entityId, componentId);

		let source = this.#locateEntityTable(entityId);
		if (!source) {
			return;
		}

		let packed = this.#entityLocation.packed;
		let edge = source.edges.get(componentId);
		if (deferred) {
			if (data === undefined) {
				const next = attach ? edge?.add : edge?.remove;
				if (next) {
					if (!this.#queuePageRow(entityId, source, packed, next)) {
						this.#changeComponent(entityId, componentId, attach);
					}
					return;
				}

				if (attach ? edge?.remove : edge?.add) {
					return;
				}
			}

			// Resolve cold edges and write payloads after committing the earlier queued rows.
			if (this.#pageEdits.count > 0) {
				this.#flushPageEdits();
				source = this.#locateEntityTable(entityId);
				if (!source) {
					return;
				}

				packed = this.#entityLocation.packed;
				edge = source.edges.get(componentId);
			}
		}

		const cachedDestination = attach ? edge?.add : edge?.remove;
		const destination = cachedDestination ?? (attach
			? this.#tables.tableWith(source, componentId)
			: this.#tables.tableWithout(source, componentId));
		if (source === destination && data === undefined) {
			return;
		}

		if (!cachedDestination) {
			// Creating a table can notify observers that change the entity's location.
			if (this.#locateEntityTable(entityId) !== source) {
				this.#changeComponent(entityId, componentId, attach, data);
				return;
			}

			packed = this.#entityLocation.packed;
		}
		let page = source.pages[pageOf(packed)];
		let row = rowOf(packed);
		if (source !== destination) {
			page = this.#moveRow(entityId, source, page, row, destination);
			row = page.count - 1;
		}

		if (data !== undefined) {
			this.#writeAttachment(destination, page, row, componentId, data);
		}
	}

	/**
	 * @private
	 *
	 * Applies each defined component payload to an existing row.
	 *
	 * @param table - Table whose type, layout, or pages are used.
	 * @param page - Storage page whose rows or buffer are being operated on.
	 * @param row - Zero-based row within the storage page.
	 * @param attach - Final attachment payloads indexed by component ID.
	 */
	#writeAttachments(table: Table, page: TablePage, row: number, attach: ComponentEdits): void {
		for (let i = 0; i < attach.size; i++) {
			const data = attach.data?.[i];
			if (data !== undefined) {
				this.#writeAttachment(table, page, row, attach.ids[i], data);
			}
		}
	}

	/**
	 * @private
	 *
	 * Writes supplied fields if the destination table stores the component.
	 *
	 * @param table - Table whose type, layout, or pages are used.
	 * @param page - Storage page whose rows or buffer are being operated on.
	 * @param row - Zero-based row within the storage page.
	 * @param id - Component ID identifying the destination column.
	 * @param data - Component field values supplied for the operation.
	 */
	#writeAttachment(table: Table, page: TablePage, row: number, id: ComponentId, data: ComponentWriteData<any>): void {
		const column = this.#tables.getComponentColumnIndex(id, table.id);
		if (column >= 0) {
			page.columns[column].set(row, data);
			page.markChanged(column, this.#writeRevision);
		}
	}

	/**
	 * @private
	 *
	 * Appends the ID to an available page without publishing its entity index location.
	 *
	 * @param entityId - Entity ID including its generation.
	 * @param table - Table whose type, layout, or pages are used.
	 * @returns Destination page whose last row now holds the ID.
	 */
	#appendRow(entityId: EntityId, table: Table): TablePage {
		const page = this.#tables.findOrCreateAvailablePage(table);
		this.#appendToPage(entityId, table, page);

		return page;
	}

	/**
	 * @private
	 *
	 * Appends the ID and updates page occupancy.
	 *
	 * @param entityId - Entity ID including its generation.
	 * @param table - Table whose type, layout, or pages are used.
	 * @param page - Storage page whose rows or buffer are being operated on.
	 * @returns The new row index in the page.
	 */
	#appendToPage(entityId: EntityId, table: Table, page: TablePage): number {
		const row = page.count;
		page.entities[row] = entityId;
		page.setCount(row + 1, this.#writeRevision);
		table.markOccupancyChanged();
		this.#tables.markPageUsed(table, page);

		return row;
	}

	/**
	 * @private
	 *
	 * Appends an entity and records its location in the index.
	 *
	 * @param entityId - Entity ID including its generation.
	 * @param table - Table whose type, layout, or pages are used.
	 * @returns Page containing the placed entity.
	 */
	#placeEntity(entityId: EntityId, table: Table): TablePage {
		const page = this.#tables.findOrCreateAvailablePage(table);
		this.#placeEntityInPage(entityId, table, page);

		return page;
	}

	/**
	 * @private
	 *
	 * Publishes an individual spawn immediately after its location is valid.
	 * Grouped spawns call {@link Registry.#insertRow} and publish the range together.
	 *
	 * @param id - New live ID being placed.
	 * @param table - Table whose type, layout, or pages are used.
	 * @param page - Storage page whose rows or buffer are being operated on.
	 */
	#placeEntityInPage(id: EntityId, table: Table, page: TablePage): void {
		this.#insertRow(id, table, page);
		this.#transitions?.record(id, undefined, table);
	}

	/**
	 * @private
	 *
	 * Appends a row and records its location, rolling the row back if indexing fails.
	 * The caller owns transition delivery for the individual row or its enclosing batch.
	 *
	 * @param id - Full entity ID assigned to this row.
	 * @param table - Destination table.
	 * @param page - Page with a free row.
	 * @returns The new row index in the destination page.
	 */
	#insertRow(id: EntityId, table: Table, page: TablePage): number {
		if (table.acyclicPairs) {
			this.#checkNewPairs(id, table.acyclicPairs);
		}

		const row = this.#appendToPage(id, table, page);
		try {
			this.#entities.setLocation(id, table.id, page.id, row);
		} catch (error) {
			this.#removeEntityFromTablePage(table, page, row);
			throw error;
		}

		return row;
	}

	/**
	 * @private
	 *
	 * Removes an entity from a table page and compacts the page.
	 *
	 * @param table - Table containing the page.
	 * @param page - Page to remove from.
	 * @param index - Row index of the entity to remove.
	 * @returns void
	 */
	#removeEntityFromTablePage(table: Table, page: TablePage, index: number): void {
	    const columns = page.columns;
	    const entities = page.entities;
	    const lastIndex = page.count - 1;
	    const wasFull = page.full;

	    if (index < lastIndex) {
	        for (let columnIndex = 1; columnIndex < columns.length; columnIndex++) {
	            const column = columns[columnIndex];
	            column.copyWithin(lastIndex, index);
	            column.zero(lastIndex);
	        }

	        entities[index] = entities[lastIndex];
	        this.#entities.moveLocation(entities[index], table.id, page.id, index);
	    } else {
	        for (let columnIndex = 1; columnIndex < columns.length; columnIndex++) {
	            columns[columnIndex].zero(lastIndex);
	        }
	    }

	    entities[lastIndex] = NIL_ID;
		page.setCount(lastIndex, this.#writeRevision);
		table.markOccupancyChanged();

	    if (wasFull) {
	        this.#tables.markPageAvailable(table, page);
	    }
	}

	/**
	 * @private
	 *
	 * Validates singleton component targeting rules.
	 *
	 * @param entityId - Entity id being modified.
	 * @param componentId - Component id being attached or detached.
	 * @returns void
	 * @throws When the singleton component is attached to a different entity id.
	 */
	#assertSingletonTarget(entityId: EntityId, componentId: ComponentId): void {
	    if (!this.#components.isSingleton(componentId)) {
	        return;
	    }

	    if (entityId !== componentId) {
	        assert(false, 'Singleton components can only be added to themselves');
	    }
	}

	/**
	 * @private
	 *
	 * Checks only links introduced by this move. A path back to the source
	 * must end in a table containing the reverse pair. The table index rules
	 * out that path immediately for sources with no incoming links.
	 *
	 * @param id - Entity acquiring the links.
	 * @param pairs - Acyclic pairs in the final destination type.
	 * @param source - Previous table, omitted when placing a new entity.
	 * @throws When a new pair links the source to itself or closes a detected cycle.
	 */
	#checkNewPairs(id: EntityId, pairs: readonly ComponentId[], source?: Table): void {
		const count = pairs.length;
		for (let i = 0; i < count; i++) {
			const pair = pairs[i];
			if (source?.type.includes(pair)) {
				continue;
			}

			const target = getPairTargetIndex(pair);
			assert(target !== getIndex(id), 'An acyclic relationship cannot target its own source');

			const relation = getPairRelationIndex(pair);
			const incoming = this.#tables.getTablesForComponent(createPair(BigInt(relation), id));
			if (incoming?.size) {
				this.#checkCycle(target, relation, incoming);
			}
		}
	}

	/**
	 * @private
	 *
	 * Searches outward from a proposed target, visiting nearer targets first.
	 * Each inspected pair consumes one slot of the budget, even if it belongs
	 * to another relationship. This bounds both memory and work on wide graphs.
	 *
	 * @param target - Index of the first target to inspect.
	 * @param relation - Relationship index to follow along the path.
	 * @param incoming - Tables with a direct link back to the source.
	 * @throws When a visited entity already links to the source.
	 */
	#checkCycle(target: number, relation: number, incoming: TableMap): void {
		const targets = this.#cycleTargets ??= new Uint32Array(CYCLE_CHECK_BUDGET);
		targets[0] = target;
		let end = 1;
		let remaining = CYCLE_CHECK_BUDGET - 1;
		for (let next = 0; next < end; next++) {
			const table = this.getEntityTable(this.#entities.resolveId(targets[next]));
			if (!table?.acyclicPairs) {
				continue;
			}

			assert(!incoming.has(table.id), 'Attaching this pair would create a relationship cycle');
			const links = table.acyclicPairs;
			const length = Math.min(links.length, remaining);
			for (let link = 0; link < length; link++) {
				const candidate = links[link];
				if (getPairRelationIndex(candidate) === relation) {
					targets[end++] = getPairTargetIndex(candidate);
				}
			}
			remaining -= length;
		}
	}

	/**
	 * @private
	 *
	 * Moves an entity to a destination table, preserving component data.
	 *
	 * @param entityId - Entity id to move.
	 * @param destination - Destination table.
	 * @returns void
	 */
	#moveEntityToTable(entityId: EntityId, destination: Table): void {
		const source = this.#locateEntityTable(entityId);
		if (!source || destination.id === source.id) {
			return;
		}

		for (const id of destination.type) {
			if (isPair(id) && !source.type.includes(id)) {
				this.#registerPairTarget(id);
			}
		}

		const location = this.#entityLocation.packed;
		const page = source.pages[pageOf(location)];
		if (page) {
			this.#moveRow(entityId, source, page, rowOf(location), destination);
		}
	}

	/**
	 * @private
	 *
	 * Transfers shared component data, removes the source row, and updates the live index location.
	 *
	 * @param entityId - Entity ID including its generation.
	 * @param source - Current table for the entity.
	 * @param page - Source page containing the row.
	 * @param row - Index of the entity within the source page.
	 * @param destination - Table receiving the moved entity.
	 * @returns Destination page whose last row holds the moved entity.
	 */
	#moveRow(entityId: EntityId, source: Table, page: TablePage, row: number, destination: Table): TablePage {
		if (destination.acyclicPairs) {
			this.#checkNewPairs(entityId, destination.acyclicPairs, source);
		}

		const destinationPage = this.#appendRow(entityId, destination);
		const destinationRow = destinationPage.count - 1;
		const movePlan = this.#tables.getMovePlan(source, destination);
		const sourceColumns = page.columns;
		const destinationColumns = destinationPage.columns;
		for (let i = 0; i < movePlan.length; i++) {
			const sourceColumn = movePlan[i];
			if (sourceColumn >= 0) {
				destinationColumns[i + 1].copyFrom(destinationRow, sourceColumns[sourceColumn], row);
			}
		}

		this.#removeEntityFromTablePage(source, page, row);
		this.#entities.moveLocation(entityId, destination.id, destinationPage.id, destinationRow);

		this.#transitions?.record(entityId, source, destination);
		return destinationPage;
	}

	/**
	 * @private
	 *
	 * Validates an ID and populates the reusable location record.
	 *
	 * @param entityId - Entity ID including its generation.
	 * @returns The entity's current table, or undefined when its location is no longer live.
	 */
	#locateEntityTable(entityId: EntityId): Table | undefined {
		if (this.#entities.readLocation(entityId, this.#entityLocation)) {
			return this.#tables.getTable(this.#entityLocation.tableId);
		}
	}

	/**
	 * @private
	 *
	 * Resolves a component descriptor or id to a component id without throwing.
	 *
	 * @param component - Component descriptor or id.
	 * @returns Component id or {@link NIL_ID} when invalid.
	 */
	#tryResolveComponentId(component: Component | ComponentId): ComponentId {
	    if (typeof component === 'bigint') {
	        return component;
	    }

	    if (isPairComponent(component)) {
	        return this.#tryResolvePairId(component);
	    }

	    return this.#components.getComponentId(component);
	}

	/**
	 * @private
	 *
	 * Validates a packed pair supplied directly or through a cached table.
	 * Unlike a descriptor, it carries only the target index, so it refers to
	 * the current occupant. Register that target for incoming link cleanup.
	 *
	 * @param pair - Packed relationship and target indices.
	 * @throws When the target slot is empty and is not a query wildcard.
	 */
	#registerPairTarget(pair: ComponentId): void {
		const index = getPairTargetIndex(pair);
		const target = this.#entities.resolveId(index);
		if (target === NIL_ID) {
			const id = BigInt(index);
			assert(isWildcard(id) || isAny(id), 'Relationship target does not exist');
			return;
		}

		this.#pairs.registerTargetPair(pair, target);
	}

	/**
	 * @private
	 *
	 * Resolves a pair component to a pair id without throwing.
	 *
	 * @param pair - Pair component descriptor.
	 * @returns Pair id or {@link NIL_ID} when invalid.
	 */
	#tryResolvePairId(pair: PairComponent): ComponentId {
	    const relationId = this.#components.getComponentId(pair.relation);
	    if (relationId === NIL_ID || isPair(relationId)) {
	        return NIL_ID;
	    }

	    let targetId: ComponentId = NIL_ID;
	    const target = pair.target;
	    if (typeof target === 'bigint') {
	        if (!isWildcard(target) && !isAny(target)) {
	            if (!this.#entities.has(target)) {
	                return NIL_ID;
	            }
	        }

	        targetId = target;
	    } else {
	        if (isPairComponent(target)) {
	            return NIL_ID;
	        }

	        targetId = this.#components.getComponentId(target);
	    }

	    if (targetId === NIL_ID || isPair(targetId)) {
	        return NIL_ID;
	    }

	    const pairId = createPair(relationId, targetId);

	    const pairComponent = this.#pairs.getOrCreatePair(pairId, pair);
	    if (pairComponent.dataComponent) {
	        this.#components.registerPairDataComponent(pairId, pairComponent.dataComponent);
	    }

	    this.#tables.ensureComponentEntry(pairId);
	    this.#pairs.registerTargetPair(pairId, targetId);

	    return pairId;
	}

	/**
	 * @private
	 *
	 * Follows incoming ownership links before moving any surviving sources.
	 * An entity can both own and reference another entity, so detaching first
	 * could move a whole table that is about to be destroyed.
	 *
	 * @param entityId - Live target of the initial destruction.
	 */
	#removePairsTargetingEntity(entityId: EntityId): void {
		const scratch = this.#relationshipCleanup;
		if (!scratch) {
			this.#pairs.removePairsForTarget(entityId, (pairId) => {
				if (this.#applyingEdits) {
					this.#invalidatedPairs.add(pairId);
				}
				this.#detachFromSurvivors(pairId);
			});
			return;
		}

		// Moving surviving rows can notify table observers that destroy another target.
		const cleanup = scratch.detach.length > 0 ? createRelationshipCleanup() : scratch;
		const { pending, owned, order, detach } = cleanup;

		try {
			this.#collectIncomingPairs(entityId, cleanup);
			for (const pairId of detach) {
				this.#detachFromSurvivors(pairId, owned);
			}
			if (order.length > 0) {
				this.#destroyOwnedTables(order);
			}
		} finally {
			pending.length = 0;
			if (owned.size > 0) {
				owned.clear();
			}
			order.length = 0;
			detach.length = 0;
		}
	}

	/**
	 * @private
	 *
	 * Drains the incoming pair index in depth-first order. The first visit
	 * marks an entire table for destruction. The second visit appends it to
	 * the removal order once its descendants have been processed. This also
	 * terminates for cyclic graphs without imposing a maximum depth.
	 *
	 * @param entityId - Root of the deletion.
	 * @param cleanup - Reusable traversal stack and cleanup lists.
	 */
	#collectIncomingPairs(entityId: EntityId, cleanup: RelationshipCleanup): void {
		const { pending, owned, order, detach } = cleanup;

		const queueTable = (_column: number, tableId: TableId) => {
			pending.push(tableId);
		};

		const collectPair = (pairId: ComponentId) => {
			if (this.#applyingEdits) {
				this.#invalidatedPairs.add(pairId);
			}

			if (this.#components.getRelationshipSettings(pairId)?.destroysWithTarget) {
				this.#tables.getTablesForComponent(pairId)?.forEach(queueTable);
			} else {
				detach.push(pairId);
			}
		};

		this.#pairs.removePairsForTarget(entityId, collectPair);
		while (pending.length > 0) {
			const entry = pending.pop()!;
			if (typeof entry !== 'number') {
				order.push(entry);
				continue;
			}
			if (owned.has(entry)) {
				continue;
			}

			const table = this.#tables.getTable(entry)!;
			owned.add(entry);
			pending.push(table);
			for (const page of table.pages) {
				const { entities, count } = page;
				for (let row = 0; row < count; row++) {
					const id = entities[row];
					if (this.#pairs.hasTarget(id)) {
						this.#pairs.removePairsForTarget(id, collectPair);
					}
				}
			}
		}
	}

	/**
	 * @private
	 *
	 * Records all removals while every target generation still resolves, even
	 * for a cycle or a link between siblings. Whole pages can then be cleared
	 * without copying or compacting any rows.
	 *
	 * @param order - Unique tables reached by cascading destruction.
	 */
	#destroyOwnedTables(order: readonly Table[]): void {
		const transitions = this.#transitions;
		if (transitions) {
			for (const table of order) {
				for (const page of table.pages) {
					if (page.count > 0) {
						transitions.recordBatch(page.entities, 0, page.count, table, undefined);
					}
				}
			}
		}

		for (const table of order) {
			for (const page of table.pages) {
				const { entities, count } = page;
				if (count === 0) {
					continue;
				}

				for (let row = 0; row < count; row++) {
					this.#releaseEntity(entities[row]);
				}
				this.#truncatePage(table, page, 0, count);
			}
		}
	}

	/**
	 * @private
	 *
	 * Detaches a pair only from tables that survive the cascade.
	 *
	 * @param componentId - Component id to remove.
	 * @param owned - Tables scheduled for complete removal.
	 */
	#detachFromSurvivors(componentId: ComponentId, owned?: ReadonlySet<TableId>): void {
		const tablesForComponent = this.#tables.getTablesForComponent(componentId);
		if (!tablesForComponent || tablesForComponent.size === 0) {
			return;
		}

		tablesForComponent.forEach((_column, tableId) => {
			if (owned?.has(tableId)) {
				return;
			}

			const table = this.#tables.getTable(tableId);
			if (!table?.pages.length) {
				return;
			}

			this.moveTable(table, this.#tables.tableWithout(table, componentId));
		});
	}
}
