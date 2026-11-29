import { assert } from '@dark-star/misc';
import {
	alignmentOf,
	sizeOf,
	normalizeSchema,
	hasSchemaFields,
	createMutableSchemaViewClassSoA,
	createReadonlySchemaViewClassSoA
} from '@dark-star/schema';
import type {
	Schema,
	SchemaViewConstructorSoA,
	SoAContainer,
	MutableSchemaViewSoA,
	ReadonlySchemaViewSoA
} from '@dark-star/schema';

import { AccessType, isAccess } from '../access';
import type { WorldContext } from '../world/world';
import type { SharedParameter } from '../system/system-parameter';

import type { EventStreamWriter } from './event-stream';

/**
 * Configures page allocation for an event stream.
 */
export type EventOptions = {
	/**
	 * Number of event rows reserved per page. The stream allocates another page when the current
	 * page fills.
	 */
	pageCapacity?: number;
};

/**
 * Default number of rows in an event buffer page.
 */
export const DEFAULT_EVENT_PAGE_CAPACITY = 1024;

/**
 * Declares an event schema and its system parameter behavior.
 *
 * @remarks Each world binds this descriptor to its registered stream. Modules should reuse the
 *   descriptor rather than create one per emitted event.
 * @typeParam T - Schema describing the fields of the stored data.
 */
export class EventDescriptor<T extends Schema = Schema> implements SharedParameter<EventStreamWriter<T>> {
	/**
	 * The byte count or view of the backing data.
	 */
	public readonly bytes: number;
	/**
	 * Alignment in bytes required for the event data layout.
	 */
	public readonly alignment: number;
	/**
	 * Field descriptors used to lay out the stored data.
	 */
	public readonly schema: Readonly<T>;
	/**
	 * Maximum number of entities or records per page.
	 */
	public readonly pageCapacity: number;
	/**
	 * Allows the registered event descriptor to resolve on a worker.
	 */
	public readonly mainThreadOnly = false;

	/**
	 * @private
	 *
	 * Generated schema view class used for writing event rows.
	 */
	readonly #MutableClass: SchemaViewConstructorSoA<T, false>;
	/**
	 * @private
	 *
	 * Generated schema view class used for reading event rows.
	 */
	readonly #ReadonlyClass: SchemaViewConstructorSoA<T, true>;

	/**
	 * Computes the storage layout and row view types for an event descriptor.
	 *
	 * @param schema - Fields stored for each event.
	 * @param options - Optional page capacity for buffering emitted events.
	 */
	constructor(schema: T, options: EventOptions = {}) {
		assert(hasSchemaFields(schema), 'Events must have a payload schema');

		const pageCapacity = options.pageCapacity ?? DEFAULT_EVENT_PAGE_CAPACITY;
		assert(Number.isSafeInteger(pageCapacity) && pageCapacity >= 0, 'Event page capacity must be a non-negative integer');

		this.schema = normalizeSchema(schema);
		this.bytes = sizeOf(this.schema);
		this.alignment = alignmentOf(this.schema);

		this.#MutableClass = createMutableSchemaViewClassSoA(this.schema);
		this.#ReadonlyClass = createReadonlySchemaViewClassSoA(this.schema);
		this.pageCapacity = pageCapacity;
	}

	/**
	 * Creates a writable event row view over a page.
	 *
	 * @param arrays - Field arrays of the page.
	 * @param index - Initial row bound to the view.
	 * @returns A writable view backed by the field arrays.
	 */
	public createInstance(arrays: SoAContainer<T>, index: number = 0): MutableSchemaViewSoA<T> {
		return new this.#MutableClass(arrays, index);
	}

	/**
	 * Creates a read-only event row view over a page.
	 *
	 * @param arrays - Field arrays of the page.
	 * @param index - Initial row bound to the view.
	 * @returns A read-only view backed by the field arrays.
	 */
	public createReadonlyInstance(arrays: SoAContainer<T>, index: number = 0): ReadonlySchemaViewSoA<T> {
		return new this.#ReadonlyClass(arrays, index);
	}

	/**
	 * Checks declared access to the same event stream.
	 *
	 * @param other - Another parameter or access descriptor.
	 * @param access - Mode used to access this event stream.
	 * @returns True when the declarations require conflicting access.
	 */
	public conflictsWith(other: unknown, access: AccessType = AccessType.Write): boolean {
		if (isAccess(other)) {
			return other.target === this && (access === AccessType.Write || other.access === AccessType.Write);
		}

		return other === this;
	}

	/**
	 * Gets the event writer registered in the current world.
	 *
	 * @param world - World whose registry and services resolve this operation.
	 * @returns The writer for this event descriptor.
	 */
	public resolve(world: WorldContext): EventStreamWriter<T> {
		return world.events.resolve(this);
	}
}

/**
 * Defines a buffer-backed event for registration and injection into systems.
 *
 * @typeParam T - Schema describing the fields of the stored data.
 * @param schema - Fields written by an event producer and read by consumers.
 * @param options - Optional page capacity for the stream.
 * @returns A descriptor that identifies this event in each registered world.
 */
export function event<T extends Schema>(schema: T, options?: EventOptions): EventDescriptor<T> {
	return new EventDescriptor(schema, options);
}

