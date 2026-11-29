import type { Field } from './field';
/**
 * A schema is a mapping from field names to {@link Field} definitions.
 *
 * Schemas describe how data is laid out in buffers and how to read/write it.
 *
 * @example
 * ```ts
 * import { float32, uint32 } from '@dark-star/schema';
 *
 * const UserRecord = {
 * 	id: uint32,
 * 	score: float32,
 * 	rating: float32
 * };
 * ```
 */
export type Schema = Record<string, Field<any>>;

/**
 * Extracts the numeric fields (number or bigint) from a {@link Schema}.
 *
 * Non-numeric fields become `never` and can be removed by
 * {@link RemoveNeverKeys} from `@dark-star/misc`.
 *
 * @example
 * ```ts
 * type NumericOnly = ExtractNumericFields<typeof UserRecord>;
 * 
 * ```
 */
export type ExtractNumericFields<T extends Schema> = {
	[K in keyof T]: T[K] extends Field<infer U>
		? U extends number | bigint
			? T[K]
			: never
		: never;
};

/**
 * Produces the runtime value shape of a schema.
 *
 * @example
 * ```ts
 * type UserData = DataFromSchema<typeof UserRecord>;
 * // { id: number; score: number; rating: number }
 * ```
 */
export type DataFromSchema<S extends Schema> = {
	[K in keyof S]: S[K] extends Field<infer T> ? T : never;
};

/**
 * Mutable array-of-structs view for a schema.
 *
 * Contains hidden view metadata used by field descriptors.
 */
export type MutableSchemaViewAoS<S extends Schema> = DataFromSchema<S> & {
	__view: DataView;
	__offset: number;
};
/**
 * Readonly array-of-structs view for a schema.
 *
 * Contains hidden view metadata used by field descriptors.
 */
export type ReadonlySchemaViewAoS<S extends Schema> = Readonly<DataFromSchema<S>> & {
	__view: DataView;
	__offset: number;
};
/**
 * Either a mutable or readonly AoS schema view.
 */
export type SchemaViewAoS<S extends Schema> = MutableSchemaViewAoS<S> | ReadonlySchemaViewAoS<S>;
/**
 * Constructor shape for AoS schema views.
 *
 * @typeParam R - True for readonly views, false for mutable.
 */
export type SchemaViewConstructorAoS<S extends Schema, R extends boolean> = R extends true
	? { new (dataView: DataView, offset?: number): ReadonlySchemaViewAoS<S> }
	: { new (dataView: DataView, offset?: number): MutableSchemaViewAoS<S> };

/**
 * Structure-of-arrays container for a schema.
 *
 * Each field name maps to the typed array for that field.
 */
export type SoAContainer<S extends Schema> = Readonly<{
	[K in keyof S]: S[K] extends Field<any> ? InstanceType<S[K]['typedArray']> : never;
}>;
/**
 * Mutable structure-of-arrays view for a schema.
 *
 * Contains hidden array/index metadata used by field descriptors.
 */
export type MutableSchemaViewSoA<S extends Schema> = DataFromSchema<S> & {
	__arrays: SoAContainer<S>;
	__index: number;
};
/**
 * Readonly structure-of-arrays view for a schema.
 *
 * Contains hidden array/index metadata used by field descriptors.
 */
export type ReadonlySchemaViewSoA<S extends Schema> = DataFromSchema<S> & {
	__arrays: SoAContainer<S>;
	__index: number;
};
/**
 * Either a mutable or readonly SoA schema view.
 */
export type SchemaViewSoA<S extends Schema> = MutableSchemaViewSoA<S> | ReadonlySchemaViewSoA<S>;
/**
 * Constructor shape for SoA schema views.
 *
 * @typeParam R - True for readonly views, false for mutable.
 */
export type SchemaViewConstructorSoA<S extends Schema, R extends boolean> = R extends true
	? { new (arrays: SoAContainer<S>, index?: number): ReadonlySchemaViewSoA<S> }
	: { new (arrays: SoAContainer<S>, index?: number): MutableSchemaViewSoA<S> };

/**
 * Calculates the padding needed to align the next field.
 *
 * @param offset - Current byte offset.
 * @param alignment - Required alignment in bytes.
 * @returns The number of padding bytes to add.
 *
 * @example
 * ```ts
 * const padding = calculatePadding(3, 4); // 1
 * ```
 */
export const calculatePadding = (offset: number, alignment: number): number =>
	alignment === 0 ? alignment : (alignment - (offset % alignment)) % alignment;

/**
 * Returns the maximum alignment in a schema.
 *
 * This is used to pad the total struct size to a safe alignment boundary.
 *
 * @param schema - The schema to analyze.
 * @returns The largest alignment value in the schema.
 */
export const alignmentOf = <S extends Schema>(schema: S): number => {
	let maxAlignment = 0;

	for (const fieldName in schema) {
		const alignment = schema[fieldName].alignment;
		if (alignment > maxAlignment) {
			maxAlignment = alignment;
		}
	}

	return maxAlignment;
};

/**
 * Computes the byte size of a schema when laid out in AoS form.
 *
 * This includes per-field padding and final struct padding.
 *
 * @param schema - The schema to analyze.
 * @returns The size in bytes for a single struct instance.
 */
export const sizeOf = <S extends Schema>(schema: S): number => {
	let offset = 0;
	let maxAlignment = 0;
	let hasFields = false;

	for (const fieldName in schema) {
		const field = schema[fieldName];
		hasFields = true;

		if (field.alignment > maxAlignment) {
			maxAlignment = field.alignment;
		}

		offset += calculatePadding(offset, field.alignment) + field.bytes;
	}

	if (!hasFields) {
		return 0;
	}

	return offset + calculatePadding(offset, maxAlignment);
};

/**
 * Returns a schema with fields ordered by alignment and size.
 *
 * Reduces padding in AoS layouts by placing larger/aligned fields first.
 *
 * @param schema - The schema to normalize.
 * @returns A new schema object with sorted entries.
 */
export const normalizeSchema = <S extends Schema>(schema: S): S =>
	Object.fromEntries(
		Object.entries(schema).sort(([, a], [, b]) =>
			b.alignment - a.alignment || b.bytes - a.bytes)
	) as S;

/**
 * Checks whether a schema has any fields.
 *
 * @param schema - Optional schema value.
 * @returns `true` when the schema is defined and has at least one field.
 */
export const hasSchemaFields = (schema?: Schema): schema is Schema => {
	if (!schema) {
		return false;
	}

	return Object.keys(schema).length > 0;
};
