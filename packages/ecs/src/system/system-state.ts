import { assert } from '@dark-star/misc';
import type { TypedArray } from '@dark-star/misc';
import {
	calculatePadding, createMutableSchemaViewClassSoA, createReadonlySchemaViewClassSoA, normalizeSchema
} from '@dark-star/schema';
import type { DataFromSchema, Field, Schema, SchemaViewConstructorSoA, SoAContainer } from '@dark-star/schema';

import { AccessType, isAccess } from '../access';
import type { SharedParameter } from './system-parameter';
import type { WorldContext } from '../world/world';

/**
 * @internal
 *
 * Location of one schema field within a single system-state row.
 */
type StateField = {
	/** Name of the field exposed by the schema view. */
	name: string;
	/** Byte offset relative to the beginning of the state row. */
	offset: number;
	/** Schema field supplying the array constructor and element count. */
	field: Field<unknown>;
};

/**
 * Descriptor for schema-backed state private to one registered system parameter.
 *
 * @remarks The executor binds the state to a single row of SoA storage.
 * Multiple threads executing the same system see the same backing memory.
 * A bare descriptor declares write access. Wrap it in `read()` for a
 * readonly view. A writable state prevents concurrent shards of the system
 * because they would update the same row.
 *
 * @typeParam TSchema - Schema describing the state fields.
 */
export class SystemStateParameter<TSchema extends Schema> implements SharedParameter<DataFromSchema<TSchema>> {
	/** Allows resolution on main and on ECS workers. */
	public readonly mainThreadOnly = false as const;
	/** Schema used to construct the state views. */
	public readonly schema: Readonly<TSchema>;
	/** @internal Byte size of the aligned state row. */
	public readonly bytes: number;
	/** @internal Required alignment of the state row. */
	public readonly alignment: number;
	/** Aligned offsets and array types for each schema field. */
	readonly #layout: readonly StateField[];
	/** View constructor exposing mutable scalar fields. */
	readonly #mutable: SchemaViewConstructorSoA<TSchema, false>;
	/** View constructor exposing getter-only scalar fields. */
	readonly #readonly: SchemaViewConstructorSoA<TSchema, true>;
	/** Initial values applied to each binding by the owning main world. */
	readonly #initial?: Partial<DataFromSchema<TSchema>>;

	/**
	 * Defines the schema layout and optional initial field values.
	 *
	 * @param schema - Schema of the system-private data.
	 * @param initial - Initial field values applied by the main world.
	 */
	constructor(schema: TSchema, initial?: Partial<DataFromSchema<TSchema>>) {
		this.schema = normalizeSchema(schema);
		this.#initial = initial === undefined ? undefined : { ...initial };
		this.#mutable = createMutableSchemaViewClassSoA(this.schema);
		this.#readonly = createReadonlySchemaViewClassSoA(this.schema);

		const layout: StateField[] = [];
		let offset = 0;
		let alignment = 1;
		for (const name in this.schema) {
			const field = this.schema[name];
			const fieldAlignment = Math.max(field.alignment, field.typedArray.BYTES_PER_ELEMENT);
			alignment = Math.max(alignment, fieldAlignment);
			offset += calculatePadding(offset, fieldAlignment);
			layout.push({ name, offset, field });
			offset += field.bytes;
		}
		this.#layout = layout;
		this.alignment = alignment;
		this.bytes = offset + calculatePadding(offset, alignment);
	}

	/**
	 * @internal
	 *
	 * Creates a one-row schema view over an assigned region of a world buffer.
	 *
	 * @param buffer - Authoritative world-local or shared state storage.
	 * @param offset - Aligned starting byte of this state.
	 * @param readonly - Whether the returned view permits writes.
	 * @returns Scalar schema properties backed by typed arrays.
	 */
	public createView(buffer: ArrayBufferLike, offset: number, readonly = false): DataFromSchema<TSchema> {
		const arrays = {} as SoAContainer<TSchema>;
		for (const { name, offset: fieldOffset, field } of this.#layout) {
			const length = field.bytes / field.typedArray.BYTES_PER_ELEMENT;
			const ArrayType = field.typedArray as new (buffer: ArrayBufferLike, offset: number, length: number) => TypedArray;
			const array = new ArrayType(buffer, offset + fieldOffset, length);
			Object.defineProperty(arrays, name, { value: array, enumerable: true });
		}
		return readonly ? new this.#readonly(arrays, 0) : new this.#mutable(arrays, 0);
	}

	/**
	 * @internal
	 *
	 * Applies initial fields to the authoritative state storage once.
	 *
	 * @param buffer - Buffer allocated by the main world.
	 * @param offset - Starting byte of the state's region.
	 */
	public initialize(buffer: ArrayBufferLike, offset: number): void {
		if (this.#initial !== undefined) {
			const view = this.createView(buffer, offset);
			for (const name in this.schema) {
				const value = this.#initial[name];
				if (Object.hasOwn(this.#initial, name) && value !== undefined) {
					view[name] = value;
				}
			}
		}
	}

	/**
	 * Reports conflicts with other system parameters. Each system owns its
	 * own state bindings, even when it reuses a descriptor.
	 *
	 * @param _other - Parameter being compared.
	 * @returns False because state is private to the system.
	 */
	public conflictsWith(_other: unknown): boolean {
		return false;
	}

	/**
	 * Shared system state requires an owning system binding.
	 *
	 * @param _world - Context attempting direct parameter resolution.
	 * @throws Always, when called outside registered system argument binding.
	 */
	public resolve(_world: WorldContext): DataFromSchema<TSchema> {
		assert(false, 'SystemState must be declared as a registered system parameter');
	}
}

/**
 * Defines persistent schema-backed state shared by the workers of one system.
 *
 * @remarks The ECS allocates a single state row for each parameter slot in
 * the world. Each registered system owns its own row, including when systems
 * declare the same descriptor. The worker bootstrap binds local SoA views
 * to the same shared buffer. Single-threaded worlds use ordinary buffer
 * storage. Fields omitted from the initial data retain their zero-initialized
 * storage values.
 *
 * State retains its values between invocations, including when a system
 * changes executing threads or is paused. Bare state parameters and
 * `write()` declarations permit mutation. Writable state keeps the whole
 * system in one job instead of distributing parallel shards or regions.
 * Use `read()` for readonly state in a parallel system. For independent
 * scratch values on each executing thread, use {@link SystemLocal}.
 *
 * State is available to registered systems, without component or resource
 * registration. Each world creates fresh storage and releases its bindings
 * when disposed.
 *
 * @typeParam TSchema - Schema describing the state fields.
 * @param schema - Fields and their storage types.
 * @param initial - Optional initial field values, applied once when the world builds.
 * @returns Parameter supplying a scalar schema view to its system.
 *
 * @example
 * ```ts
 * import { SystemState, Time, f64, read, system, u32 } from '@dark-star/ecs';
 *
 * const count = system([SystemState({ elapsed: f64, ticks: u32 }), read(Time)], (state, time) => {
 * 	state.elapsed += time.deltaSeconds;
 * 	state.ticks++;
 * });
 * ```
 */
export const SystemState = <TSchema extends Schema>(
	schema: TSchema,
	initial?: Partial<DataFromSchema<TSchema>>
): SystemStateParameter<TSchema> => new SystemStateParameter(schema, initial);

/**
 * @internal
 *
 * Reports whether this parameter declares mutable shared system state.
 *
 * @param parameter - Parameter or explicit access declaration.
 * @returns True when multiple shards would write the same state row.
 */
export const isWritableSystemState = (parameter: unknown): boolean => {
	if (isAccess(parameter)) {
		return parameter.target instanceof SystemStateParameter && parameter.access === AccessType.Write;
	}
	return parameter instanceof SystemStateParameter;
};
