import { bool, uint16, uint32, uint64 } from '@dark-star/schema';
import type { Field, Schema } from '@dark-star/schema';
import { assert } from '@dark-star/misc';

import { getGeneration, getIndex, getPairTargetIndex, getPairRelationIndex, Id, isPair } from '../id';

import { ComponentStorageType } from './component';
import type { Component, EntityViewShape } from './component';

/**
 * Schema for the built-in entity component.
 *
 * @remarks
 * The schema exposes derived fields of the underlying entity id:
 * `id`, `index`, `generation`, `isPair`, `first`, `second`.
 */
export const EntitySchema = Object.freeze({
    /**
     * Identifier assigned by the owning registry.
     */
    id: uint64,
    /**
     * Zero-based index of the item to access.
     */
    index: uint32,
    /**
     * Generation number used to distinguish recycled entity IDs.
     */
    generation: uint16,
    /**
     * Flags an ID that encodes a relationship pair.
     */
    isPair: bool,
    /**
     * First member or position of the active range.
     */
    first: uint32,
    /**
     * Target index extracted from a relationship pair ID.
     */
    second: uint32
});

/**
 * Built-in component that stores entity identifiers.
 *
 * @remarks
 * This component is always present in tables and is used to access entity
 * metadata via {@link EntityView}.
 *
 * @throws When attempting to define, extend, or clone the entity component.
 */
export const Entity: Component<typeof EntitySchema, typeof ComponentStorageType.Entity> = (() => {
	let name: string | undefined = '@dark-star/entities/Entity';
	let displayName: string | undefined = 'Entity';
	let description: string | undefined =
		'Stores entity IDs and exposes their index, generation, and relationship pair fields.';

	const descriptor: typeof Entity = {
		/**
		 * The byte count or view of the backing data.
		 */
		bytes: BigUint64Array.BYTES_PER_ELEMENT,
		/**
		 * Alignment in bytes of a stored entity ID.
		 */
		alignment: BigUint64Array.BYTES_PER_ELEMENT,
		/**
		 * Storage kind reserved for the built-in entity ID column.
		 */
		storage: ComponentStorageType.Entity,
		/**
		 * Field descriptors used to lay out the stored data.
		 */
		schema: EntitySchema,
		get name() {
			return name;
		},
		get displayName() {
			return displayName;
		},
		get description() {
			return description;
		},
		meta(patch) {
			if ('name' in patch) {
				const { name: nextName } = patch;
				assert(
					nextName === undefined || (typeof nextName === 'string' && nextName.trim().length > 0),
					'Component name must be a non-blank string'
				);
				name = nextName;
			}
			if ('displayName' in patch) {
				displayName = patch.displayName;
			}
			if ('description' in patch) {
				description = patch.description;
			}
			return this;
		},
		/**
		 * Unsupported on the entity component.
		 *
		 * @throws Always throws; entity components are fixed.
		 * @typeParam V - Value type of the field or view.
		 * @typeParam K - Property name selected or added by the operation.
		 * @param _key - Name of the unsupported field to add.
		 * @param _field - Unsupported field descriptor. Entity IDs have a fixed layout.
		 */
		define<V, K extends string = string>(_key: K, _field: Field<V>): never {
			assert(false, 'Entity component cannot have fields defined');
		},
		/**
		 * Unsupported on the entity component.
		 *
		 * @throws Always throws; entity components are fixed.
		 * @typeParam U - Additional schema or component shape supplied by the operation.
		 * @param _schema - Field descriptors used to lay out the stored data.
		 */
		extend<U extends Schema>(_schema: U): never {
			assert(false, 'Entity component cannot be extended');
		},
		/**
		 * Unsupported on the entity component.
		 *
		 * @throws Always throws; entity components are fixed.
		 */
		clone(): never {
			assert(false, 'Entity component cannot be cloned');
		}
	};

	return Object.freeze(descriptor);
})();

/**
 * Read-only, zero-copy access to a batch of entity IDs.
 */
export interface EntityIds extends ArrayLike<Id>, Iterable<Id>,
	Pick<BigUint64Array, 'at' | 'entries' | 'includes' | 'indexOf' | 'join' | 'keys' | 'lastIndexOf' | 'slice' | 'values'> {
	/**
	 * Creates a view over a range of IDs without copying the backing storage.
	 *
	 * @param begin - Index of the first ID in the range.
	 * @param end - Exclusive end index.
	 * @returns A read-only ID view over the requested range.
	 */
	subarray(begin?: number, end?: number): EntityIds;
}

/**
 * Read-only view over an entity id slot.
 *
 * @example
 * ```ts
 * import { EntityView, createId } from '@dark-star/entities';
 *
 * const ids = new BigUint64Array([createId(1, 0)]);
 * const view = new EntityView(ids, 0);
 * view.id; // bigint id
 * ```
 *
 * @see Entity
 */
export class EntityView implements EntityViewShape {
	/**
	 * @private
	 *
	 * Backing entity ID column to which the view is currently bound.
	 */
	#array: BigUint64Array;
	/**
	 * @private
	 *
	 * Zero-based index of the item to access.
	 */
	#index: number;

	/**
	 * @internal
	 *
	 * Retargets a row view during iteration.
	 *
	 * @param view - Reusable entity view to retarget.
	 * @param array - Entity ID column backing the view.
	 * @param index - Row whose ID the view now exposes.
	 */
	public static rebind(view: EntityView, array: BigUint64Array, index: number): void {
		view.#array = array;
		view.#index = index;
	}

    /**
     * Creates a view over the provided id array.
     *
     * @param array - Backing id array.
     * @param index - Row index within the array.
     */
    constructor(array: BigUint64Array, index: number) {
		this.#array = array;
		this.#index = index;
    }

    /**
     * Raw entity id stored at the view index.
     *
     * @returns Entity id as bigint.
     */
    get id(): Id {
		return this.#array[this.#index];
    }

    /**
     * Index portion of the entity id.
     *
     * @returns Index portion of the id.
     */
    get index(): number {
		return getIndex(this.id);
    }

    /**
     * Generation portion of the entity id.
     *
     * @returns Generation portion of the id.
     */
    get generation(): number {
		return getGeneration(this.id);
    }

    /**
     * True when the entity id represents a pair.
     *
     * @returns True when the id represents a pair.
     */
    get isPair(): boolean {
		return isPair(this.id);
    }

    /**
     * Relation index for pair ids.
     *
     * @returns Relation index.
     */
    get first(): number {
		return getPairRelationIndex(this.id);
    }

    /**
     * Object index for pair ids.
     *
     * @returns Object index.
     */
    get second(): number {
		return getPairTargetIndex(this.id);
    }
}
