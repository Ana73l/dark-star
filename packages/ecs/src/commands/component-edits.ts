import type { ComponentId } from '@dark-star/entities';
import type { ComponentEdits, ComponentEditValue } from '@dark-star/entities/internal';

/**
 * @internal
 *
 * Maximum edit count handled without a map of component IDs.
 */
const SMALL_LIST_LIMIT = 12;

/**
 * @internal
 *
 * Keeps common edits in insertion order and uses a map for wide edits.
 */
export class ComponentEditList implements ComponentEdits {
	/**
	 * IDs in the order expected by this operation.
	 */
	public readonly ids: ComponentId[] = [];
	/**
	 * Size of the active storage or range.
	 */
	public size = 0;
	/**
	 * Component field values supplied for the operation.
	 */
	public data?: ComponentEditValue[];
	/**
	 * Lookup for wider edit lists after preparation.
	 */
	public overflow?: Map<ComponentId, ComponentEditValue>;
	/**
	 * @private
	 *
	 * Reusable lookup backing for edits exceeding the small-list limit.
	 */
	#wide?: Map<ComponentId, ComponentEditValue>;

	/**
	 * Adds a component edit or replaces the payload for an existing edit.
	 *
	 * @param id - Component ID to write.
	 * @param data - Optional payload for the edit.
	 */
	public set(id: ComponentId, data?: ComponentEditValue): void {
		if (this.overflow) {
			this.overflow.set(id, data);
			this.size = this.overflow.size;
			return;
		}

		const ids = this.ids;
		const size = this.size;
		for (let i = 0; i < size; i++) {
			if (ids[i] === id) {
				this.#writeData(i, data);
				return;
			}
		}

		if (size === SMALL_LIST_LIMIT) {
			const wide = (this.#wide ??= new Map());
			for (let i = 0; i < size; i++) {
				wide.set(ids[i], this.data?.[i]);
			}

			wide.set(id, data);
			this.overflow = wide;
		} else {
			ids[size] = id;
			this.#writeData(size, data);
		}

		this.size = size + 1;
	}

	/**
	 * Removes an edit and keeps the remaining IDs and payloads aligned.
	 *
	 * @param id - Component ID whose edit is removed.
	 */
	public delete(id: ComponentId): void {
		if (this.overflow) {
			this.overflow.delete(id);
			this.size = this.overflow.size;
			return;
		}

		const { ids, data, size } = this;
		for (let i = 0; i < size; i++) {
			if (ids[i] !== id) {
				continue;
			}

			for (let j = i + 1; j < size; j++) {
				ids[j - 1] = ids[j];
				if (data) {
					data[j - 1] = data[j];
				}
			}

			this.size = size - 1;
			if (data) {
				data[this.size] = undefined;
			}
			return;
		}
	}

	/**
	 * Prepares the completed list for repeated lookup by the registry.
	 */
	public prepare(): void {
		if (!this.overflow) {
			return;
		}

		let i = 0;
		for (const [id, value] of this.overflow) {
			this.ids[i] = id;
			this.#writeData(i++, value);
		}
	}

	/**
	 * Clears edited IDs and releases payload references for reuse.
	 */
	public reset(): void {
		if (this.overflow) {
			this.overflow.clear();
			this.data?.fill(undefined, 0, Math.max(this.size, SMALL_LIST_LIMIT));
			this.overflow = undefined;
		} else {
			this.data?.fill(undefined, 0, this.size);
		}

		this.size = 0;
	}

	/**
	 * @private
	 *
	 * Updates the optional data column at one active edit slot.
	 *
	 * @param index - Index of the matching component ID.
	 * @param data - Payload to store for that edit.
	 */
	#writeData(index: number, data: ComponentEditValue): void {
		if (data !== undefined) {
			const values = (this.data ??= []);
			values[index] = data;
		} else if (this.data) {
			this.data[index] = undefined;
		}
	}
}
