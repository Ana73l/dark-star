import { assert } from '@dark-star/misc';
import {
    alignmentOf,
    normalizeSchema,
    sizeOf,
    createMutableSchemaViewClassAoS,
    createReadonlySchemaViewClassAoS
} from '@dark-star/schema';
import type {
    Field,
    Schema,
    SchemaViewConstructorAoS,
    MutableSchemaViewAoS,
    ReadonlySchemaViewAoS
} from '@dark-star/schema';

import { ComponentStorageType } from './component';
import type { Component, DescriptorMetadata } from './component';
import { SoAComponent } from './component-soa';

/**
 * Array-of-Structs component descriptor.
 *
 * @remarks
 * Provides DataView-backed row access for AoS storage.
 *
 * @example
 * ```ts
 * import { AoSComponent } from '@dark-star/entities';
 * import { int16 } from '@dark-star/schema';
 *
 * const Position = new AoSComponent({ x: int16, y: int16 });
 * const buffer = new ArrayBuffer(Position.bytes * 2);
 * const view = Position.createInstance(new DataView(buffer), 0);
 * view.x = 1;
 * view.y = 2;
 * ```
 *
 * @typeParam T - Schema describing the component fields.
 */
export class AoSComponent<T extends Schema = Schema> implements Component<T, typeof ComponentStorageType.AoS> {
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
    public readonly storage: typeof ComponentStorageType.AoS = ComponentStorageType.AoS;
    /**
     * Normalized component schema.
     */
    public readonly schema: Readonly<T>;

	#name?: string;
	#displayName?: string;
	#description?: string;

    /**
     * @private
     *
     * Constructor for mutable schema views.
     */
    readonly #MutableClass: SchemaViewConstructorAoS<T, false>;
    /**
     * @private
     *
     * Constructor for readonly schema views.
     */
    readonly #ReadonlyClass: SchemaViewConstructorAoS<T, true>;

    /**
     * Creates an AoS component descriptor.
     *
     * @param schema - Schema describing the component fields and types.
     */
    constructor(schema: T) {
        this.schema = normalizeSchema(schema);

        this.bytes = sizeOf(this.schema);
        this.alignment = alignmentOf(this.schema);

        this.#MutableClass = createMutableSchemaViewClassAoS(this.schema);
        this.#ReadonlyClass = createReadonlySchemaViewClassAoS(this.schema);
    }

	public get name(): string | undefined {
		return this.#name;
	}

	public get displayName(): string | undefined {
		return this.#displayName;
	}

	public get description(): string | undefined {
		return this.#description;
	}

	public meta(patch: Partial<DescriptorMetadata>): this {
		if ('name' in patch) {
			const { name } = patch;
			assert(
				name === undefined || (typeof name === 'string' && name.trim().length > 0),
				'Component name must be a non-blank string'
			);
			this.#name = name;
		}
		if ('displayName' in patch) {
			this.#displayName = patch.displayName;
		}
		if ('description' in patch) {
			this.#description = patch.description;
		}
		return this;
	}

    /**
     * Creates a mutable view into the provided DataView at the given byte offset.
     *
     * @param dataView - DataView that contains the component rows.
     * @param offset - Byte offset to the row within the DataView.
     * @returns Mutable schema view.
     */
    public createInstance(dataView: DataView, offset: number = 0): MutableSchemaViewAoS<T> {
        return new this.#MutableClass(dataView, offset);
    }

    /**
     * Creates a readonly view into the provided DataView at the given byte offset.
     *
     * @param dataView - DataView that contains the component rows.
     * @param offset - Byte offset to the row within the DataView.
     * @returns Readonly schema view.
     */
    public createReadonlyInstance(dataView: DataView, offset: number = 0): ReadonlySchemaViewAoS<T> {
        return new this.#ReadonlyClass(dataView, offset);
    }

    /**
     * Returns a new AoS component with an additional field.
     *
     * @param key - Name of the field to add.
     * @param field - Field descriptor describing the field type.
     * @returns New AoS component.
     * @typeParam V - Value type of the field or view.
     * @typeParam K - Property name selected or added by the operation.
     */
    public define<V, K extends string = string>(key: K, field: Field<V>): AoSComponent<T & Record<K, Field<V>>> {
        return new AoSComponent({ ...this.schema, [key]: field });
    }

    /**
     * Returns a cloned component with the same schema.
     *
     * @returns New AoS component.
     */
    public clone(): AoSComponent<T> {
        return new AoSComponent(this.schema);
    }

    /**
     * Returns a new AoS component with merged schema.
     *
     * @param schema - Additional schema fields to merge.
     * @returns New AoS component.
     * @typeParam U - Additional schema or component shape supplied by the operation.
     */
    public extend<U extends Schema>(schema: U): AoSComponent<T & U> {
        return new AoSComponent({ ...this.schema, ...schema });
    }

    /**
     * Converts this component descriptor to a SoA descriptor.
     *
     * @returns SoA component descriptor.
     */
    public asSoA(): SoAComponent<T> {
		return new SoAComponent(this.schema).meta({
			name: this.name,
			displayName: this.displayName,
			description: this.description
		});
    }
}
