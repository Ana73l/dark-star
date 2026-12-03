import { assert } from '@dark-star/misc';
import { alignmentOf, normalizeSchema, sizeOf } from '@dark-star/schema';
import type {
	Field,
	Schema,
	SchemaViewConstructorSoA,
	SoAContainer,
	MutableSchemaViewSoA,
	ReadonlySchemaViewSoA
} from '@dark-star/schema';
import { createMutableSchemaViewClassSoA, createReadonlySchemaViewClassSoA } from '@dark-star/schema';

import { ComponentStorageType } from './component';
import type { Component } from './component';
import { AoSComponent } from './component-aos';

/**
 * Struct-of-Arrays component descriptor.
 *
 * @remarks
 * Provides array-backed row access for SoA storage.
 *
 * @example
 * ```ts
 * import { SoAComponent } from '@dark-star/entities';
 * import { int16 } from '@dark-star/schema';
 *
 * const Position = new SoAComponent({ x: int16, y: int16 });
 * const arrays = { x: new Int16Array(2), y: new Int16Array(2) };
 * const view = Position.createInstance(arrays, 0);
 * view.x = 1;
 * view.y = 2;
 * ```
 *
 * @typeParam T - Schema describing the component fields.
 */
export class SoAComponent<T extends Schema = Schema> implements Component<T, typeof ComponentStorageType.SoA> {
	/**
	 * Total byte size of one component row.
	 */
	public readonly bytes: number;
	/**
	 * Alignment requirement for the component schema.
	 */
	public readonly alignment: number;
	/**
	 * Storage kind for this component.
	 */
	public readonly storage: typeof ComponentStorageType.SoA = ComponentStorageType.SoA;
	/**
	 * Normalized component schema.
	 */
	public readonly schema: Readonly<T>;

	#name?: string;

	/**
	 * @private
	 *
	 * Constructor for mutable schema views.
	 */
	readonly #MutableClass: SchemaViewConstructorSoA<T, false>;
	/**
	 * @private
	 *
	 * Constructor for readonly schema views.
	 */
	readonly #ReadonlyClass: SchemaViewConstructorSoA<T, true>;

	/**
	 * Creates an SoA component descriptor.
	 *
	 * @param schema - Schema describing the component fields and types.
	 */
	constructor(schema: T) {
		this.schema = normalizeSchema(schema);

		this.bytes = sizeOf(this.schema);
		this.alignment = alignmentOf(this.schema);

		this.#MutableClass = createMutableSchemaViewClassSoA(this.schema);
		this.#ReadonlyClass = createReadonlySchemaViewClassSoA(this.schema);
	}

	public name(): string | undefined;
	public name(value: string): this;
	public name(value?: string): this | string | undefined {
		if (value === undefined) {
			return this.#name;
		}

		assert(typeof value === 'string' && value.trim().length > 0, 'Component name must be a non-blank string');
		this.#name = value;
		return this;
	}

	/**
	 * Creates a mutable view into the provided SoA arrays at the given index.
	 *
	 * @param arrays - SoA arrays containing the component data.
	 * @param index - Row index within the arrays.
	 * @returns Mutable schema view.
	 */
	public createInstance(arrays: SoAContainer<T>, index: number = 0): MutableSchemaViewSoA<T> {
		return new this.#MutableClass(arrays, index);
	}

	/**
	 * Creates a readonly view into the provided SoA arrays at the given index.
	 *
	 * @param arrays - SoA arrays containing the component data.
	 * @param index - Row index within the arrays.
	 * @returns Readonly schema view.
	 */
	public createReadonlyInstance(arrays: SoAContainer<T>, index: number = 0): ReadonlySchemaViewSoA<T> {
		return new this.#ReadonlyClass(arrays, index);
	}

	/**
	 * Returns a new SoA component with an additional field.
	 *
	 * @param key - Name of the field to add.
	 * @param field - Field descriptor describing the field type.
	 * @returns New SoA component.
	 * @typeParam V - Value type of the field or view.
	 * @typeParam K - Property name selected or added by the operation.
	 */
	public define<V, K extends string = string>(
		key: K,
		field: Field<V>
	): SoAComponent<T & Record<K, Field<V>>> {
		return new SoAComponent({ ...this.schema, [key]: field });
	}

	/**
	 * Returns a cloned component with the same schema.
	 *
	 * @returns New SoA component.
	 */
	public clone(): SoAComponent<T> {
		return new SoAComponent(this.schema);
	}

	/**
	 * Returns a new SoA component with merged schema.
	 *
	 * @param schema - Additional schema fields to merge.
	 * @returns New SoA component.
	 * @typeParam U - Additional schema or component shape supplied by the operation.
	 */
	public extend<U extends Schema>(schema: U): SoAComponent<T & U> {
		return new SoAComponent({ ...this.schema, ...schema });
	}

	/**
	 * Converts this component descriptor to an AoS descriptor.
	 *
	 * @returns AoS component descriptor.
	 */
	public asAoS(): AoSComponent<T> {
		const component = new AoSComponent(this.schema);
		const name = this.name();
		if (name !== undefined) {
			component.name(name);
		}
		return component;
	}
}
