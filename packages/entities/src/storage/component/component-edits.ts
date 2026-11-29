import type { ComponentId, ComponentWriteData } from '../../component';

/**
 * @internal
 *
 * Optional field payload for one component attachment.
 */
export type ComponentEditValue = ComponentWriteData<any> | undefined;

/**
 * @internal
 *
 * Ordered, coalesced component edits passed to the registry.
 */
export type ComponentEdits = {
	/**
	 * Number of active entries in the edit list.
	 */
	readonly size: number;
	/**
	 * Component IDs in the active prefix of the list.
	 */
	readonly ids: readonly ComponentId[];
	/**
	 * Optional values aligned with the component IDs.
	 */
	readonly data?: readonly ComponentEditValue[];
	/**
	 * Optional map of component edits for larger lists.
	 */
	readonly overflow?: ReadonlyMap<ComponentId, ComponentEditValue>;
};

/**
 * @internal
 *
 * Finds the active position of a component edit in the list.
 *
 * @param edits - Component IDs to search, which may be sorted.
 * @param id - World-local component ID to locate.
 * @returns The active edit index or a negative value when absent.
 */
export const componentEditIndex = (edits: ComponentEdits, id: ComponentId): number => {
	for (let i = 0; i < edits.size; i++) {
		if (edits.ids[i] === id) {
			return i;
		}
	}

	return -1;
};

/**
 * @internal
 *
 * Tests whether the edit list contains a given component ID.
 *
 * @param edits - Coalesced component edit list.
 * @param id - Component ID to find.
 * @returns True when an active entry covers the component.
 */
export const hasComponentEdit = (edits: ComponentEdits, id: ComponentId): boolean =>
	edits.overflow ? edits.overflow.has(id) : componentEditIndex(edits, id) >= 0;

/**
 * @internal
 *
 * Finds the payload supplied for a component's edit.
 *
 * @param edits - Coalesced component edit list.
 * @param id - Component ID whose write payload is requested.
 * @returns The payload or undefined when no write data was supplied.
 */
export const getComponentEdit = (edits: ComponentEdits, id: ComponentId): ComponentEditValue =>
	edits.overflow ? edits.overflow.get(id) : edits.data?.[componentEditIndex(edits, id)];
