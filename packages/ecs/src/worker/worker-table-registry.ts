import { assert, Observable } from '@dark-star/misc';
import { Entity, ReadonlyTable, TableComponentIndex } from '@dark-star/entities';
import type { ColumnLayout, ComponentRegistry, TableId, TablePage } from '@dark-star/entities';

import type { TableCreatePayload, TablePageCreatePayload } from './protocol/payloads';

/**
 * @internal
 *
 * Reconstructs table layouts and page views from metadata published by main.
 */
export class WorkerTableRegistry extends TableComponentIndex implements Disposable {
	/**
	 * @internal
	 *
	 * Whether attached page buffers include column and row membership revisions.
	 */
	public trackChanges = false;
	/**
	 * Notifies worker queries after a mirrored table has been indexed.
	 */
	public readonly onTableCreated: Observable<ReadonlyTable> = new Observable();
	/**
	 * @private
	 *
	 * Registry that maps descriptors to world-local component IDs.
	 */
	readonly #componentRegistry: ComponentRegistry;
	/**
	 * @private
	 *
	 * Tables included in the current match set or operation.
	 */
	readonly #tables: (ReadonlyTable | undefined)[] = [];

	/**
	 * Binds the descriptor registry used to recreate published columns.
	 *
	 * @param componentRegistry - Registry that maps descriptors to world-local component IDs.
	 */
	constructor(componentRegistry: ComponentRegistry) {
		super();
		this.#componentRegistry = componentRegistry;
	}

	/**
	 * Creates a worker-local table and indexes its component membership.
	 *
	 * @param payload - Authoritative table ID, type, and column layout.
	 */
	public createTable(payload: TableCreatePayload): void {
		if (this.#tables[payload.id]) {
			return;
		}

		for (let i = 0; i < payload.columnLayout.length; i++) {
			const entry = payload.columnLayout[i];
			if (entry.dataComponentId === undefined) {
				continue;
			}

			if (this.#componentRegistry.getDataComponentById(entry.componentId)) {
				continue;
			}

			const dataComponent = this.#componentRegistry.getDataComponentById(entry.dataComponentId);
			assert(dataComponent, 'Column data component is not registered');
			this.#componentRegistry.registerPairDataComponent(entry.componentId, dataComponent);
		}

		const columnLayout: ColumnLayout[] = new Array(payload.columnLayout.length);
		for (let i = 0; i < payload.columnLayout.length; i++) {
			const entry = payload.columnLayout[i];
			const component = this.#componentRegistry.getDataComponentById(entry.componentId);
			assert(component, 'Column component is not registered');

			columnLayout[i] = {
				componentId: entry.componentId,
				component,
				byteOffset: entry.byteOffset
			};
		}

		const table = new ReadonlyTable(
			payload.id,
			payload.type,
			columnLayout,
			payload.pageCapacity,
			payload.pageBufferSize
		);
		this.#tables[payload.id] = table;

		this.indexTable(table, this.#componentRegistry.getComponentId(Entity));
		this.onTableCreated.notify(table);
	}

	/**
	 * Looks up a reconstructed table by its authoritative ID.
	 *
	 * @param tableId - ID of the table in the current registry.
	 * @returns The worker table, or undefined until its layout is published.
	 */
	public getTable(tableId: TableId): ReadonlyTable | undefined {
		return this.#tables[tableId];
	}

	/**
	 * Adds a shared page to an existing mirrored table.
	 *
	 * @param payload - Owning table and page IDs plus the shared backing buffer.
	 * @returns The newly attached page view.
	 */
	public createPage(payload: TablePageCreatePayload): TablePage {
		const table = this.#tables[payload.tableId];
		assert(table, 'Table not registered in worker');

		return table.attachPage(payload.pageId, payload.buffer, this.trackChanges);
	}

	/**
	 * Discards mirrored table and component index entries.
	 */
	public dispose(): void {
		this.componentIndex.clear();
		this.#tables.length = 0;
	}

	/**
	 * Releases table views through the disposable protocol.
	 */
	[Symbol.dispose](): void {
		this.dispose();
	}
}
