import { assert } from '@dark-star/misc';

import { isDataComponent } from '../component';
import type { ComponentId, DataComponent } from '../component';
import type { SpawnDefinition, SpawnNode } from '../component/prefab-layout';
import type { EntityId } from '../id';

import type { ComponentEditValue } from './component/component-edits';
import type { Registry } from './registry';
import { createColumn, type Column } from './table/column';
import { calculatePageBufferSize } from './table/layout';
import type { Table } from './table/table';

/** @internal A node's ordinary IDs are constant. The tail is filled with live pairs per instance. */
interface ResolvedNode extends SpawnNode {
	readonly ids: ComponentId[];
	table?: Table;
}

/**
 * @internal
 *
 * Registry-local placement plan for a tree of related entities. The scratch ID array is
 * overwritten for each root, so a bulk spawn never needs a map per instance. Immediate
 * initializers use one scratch row for selected columns only. Deferred commands already
 * supply staged values and need no extra views.
 */
export class PrefabPlan {
	/** World-local IDs for components and the relationships used to construct pairs. */
	public readonly components: readonly ComponentId[];
	/** Target-first placement order shared by all instances of this prefab. */
	public readonly nodes: readonly ResolvedNode[];
	/** Live endpoints for the instance currently being inserted. */
	public readonly entities: EntityId[] = [];
	/** @private Optional initial field values in column order. */
	readonly #shape: SpawnDefinition;
	/** @private One reusable scratch column per selected component. */
	readonly #columns: (Column<DataComponent> | undefined)[] = [];
	/** @private Reusable row views in flattened declaration order. */
	readonly #values: ComponentEditValue[] = [];
	/** @private Callback arguments in selection order, with an optional final index. */
	readonly #args: (ComponentEditValue | number)[] = [];
	/** @private Selected columns that need clearing when the caller changes selections. */
	#selection?: readonly number[];

	/**
	 * Resolves every descriptor before inserting the first entity. A pair's target is
	 * world-local and varies per instance, so only its relationship ID is cached here.
	 */
	constructor(registry: Registry, shape: SpawnDefinition) {
		this.#shape = shape;
		this.components = registry.resolveComponentIds(shape.components);
		this.nodes = shape.nodes!.map(node => ({
			...node,
			ids: this.components.slice(node.start, node.end)
		}));
	}

	/**
	 * Binds defaults before calling the initializer so a failed callback cannot publish
	 * a partial hierarchy. Each selected component retains the storage layout it uses
	 * in the destination table, including string encodings and numeric conversions.
	 *
	 * @returns Views valid until the next root reuses the plan.
	 */
	public initialize(
		selection: readonly number[], initialize: (...args: any[]) => void, index?: number
	): readonly ComponentEditValue[] {
		if (selection !== this.#selection) {
			this.#values.length = 0;
			this.#selection = selection;
		}

		const count = selection.length;
		for (let i = 0; i < count; i++) {
			const slot = selection[i];
			let column = this.#columns[slot];
			if (!column) {
				const component = this.#shape.components[slot];
				assert(isDataComponent(component), 'Expected a writable prefab column');
				const bytes = calculatePageBufferSize([component], 1);
				column = this.#columns[slot] = createColumn(component, new ArrayBuffer(bytes), 0, 1);
			}

			column.zero(0);
			const defaults = this.#shape.defaults?.[slot];
			if (defaults) {
				column.set(0, defaults);
			}
			this.#args[i] = this.#values[slot] ??= column.get(0) as ComponentEditValue;
		}

		this.#args.length = count;
		if (index !== undefined) {
			this.#args.push(index);
		}
		initialize(...this.#args);

		return this.#values;
	}
}
