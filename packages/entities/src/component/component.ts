import type { DataFromSchema, Field, Schema } from '@dark-star/schema';

import type { Id } from '../id';

import type { AoSComponent } from './component-aos';
import type { SoAComponent } from './component-soa';
import type { EntityView as EntityViewClass } from './entity-component';

/**
 * Identifier for a registered component.
 *
 * @remarks
 * Component ids share the same encoding as entity ids. Registries assign
 * component ids when components are registered.
 */
export type ComponentId = Id;

/**
 * Runtime storage kind for component data.
 *
 * @remarks
 * - AoS: Array-of-Structs storage.
 * - SoA: Struct-of-Arrays storage.
 * - Tag: No data storage.
 * - Entity: Built-in entity id storage.
 */
export const ComponentStorageType = {
    /**
     * Numeric code identifying ao s.
     */
    AoS: 0,
    /**
     * Numeric code identifying so a.
     */
    SoA: 1,
    /**
     * Numeric code identifying tag.
     */
    Tag: 2,
    /**
     * Numeric code identifying entity.
     */
    Entity: 3
} as const;
/**
 * Union of all component storage kinds.
 */
export type ComponentStorageType = (typeof ComponentStorageType)[keyof typeof ComponentStorageType];
/**
 * Storage kinds that carry data rows.
 */
export type DataComponentStorage = typeof ComponentStorageType.AoS | typeof ComponentStorageType.SoA;

/**
 * Optional human-readable information exposed by component and system descriptors.
 */
export interface DescriptorMetadata {
	/** Descriptor name used in code and diagnostics. */
	readonly name: string | undefined;
	/** Human-readable label for tools. */
	readonly displayName: string | undefined;
	/** Description of the descriptor's purpose. */
	readonly description: string | undefined;
}

/**
 * Component descriptor contract.
 *
 * @remarks
 * Components describe their schema and storage, and provide cloning and
 * extension helpers. Data-bearing components expose row views via specialized
 * descriptors.
 *
 * @typeParam T - Schema or field definition describing the component data.
 * @typeParam S - Storage kind for the component data.
 */
export interface Component<T extends Schema | Field<any> = Schema, S extends ComponentStorageType = any>
	extends DescriptorMetadata {
    /**
     * Number of bytes required for one row of this component's data.
     */
    readonly bytes: number;
    /**
     * Alignment in bytes required by this component's storage layout.
     */
    readonly alignment: number;
    /**
     * Storage kind used to interpret this component's data.
     */
    readonly storage: S;
    /**
     * Field descriptors defining the component's data layout.
     */
    readonly schema: Readonly<T>;

	/**
	 * Updates the supplied metadata fields and returns this component for chaining.
	 *
	 * @remarks Queries and registries identify components by their descriptors.
	 * Storage conversions preserve metadata. Descriptors from `clone()`,
	 * `define()`, and `extend()` start with empty metadata. Set relationship
	 * metadata on the relationship descriptor.
	 * @param patch - Fields to update. An explicit `undefined` clears a field.
	 */
	meta(patch: Partial<DescriptorMetadata>): this;

    /**
     * Returns a new component with an additional field.
     *
     * @param key - Name of the field to add.
     * @param field - Field descriptor describing the field type.
     * @returns New component descriptor with the additional field.
     * @typeParam V - Value type of the field or view.
     * @typeParam K - Property name selected or added by the operation.
     */
    define<V, K extends string = string>(key: K, field: Field<V>): Component<T & Record<K, Field<V>>, any>;
    /**
     * Returns a cloned component descriptor.
     *
     * @returns New component descriptor with the same schema and storage.
     */
    clone(): Component<T, S>;
    /**
     * Returns a new component with the provided schema merged in.
     *
     * @param schema - Additional schema fields to merge.
     * @returns New component descriptor with merged schema.
     * @typeParam U - Additional schema or component shape supplied by the operation.
     */
    extend<U extends Schema>(schema: U): Component<T & U, any>;
}

/**
 * Shape of an entity view used in data contracts.
 *
 * @remarks
 * This interface is implemented by {@link EntityView} and describes the fields it exposes.
 */
export interface EntityViewShape {
    /**
     * Raw entity id stored at the slot.
     */
    readonly id: Id;
    /**
     * Index portion of the entity id.
     */
    readonly index: number;
    /**
     * Generation portion of the entity id.
     */
    readonly generation: number;
    /**
     * True when the id represents a pair.
     */
    readonly isPair: boolean;
    /**
     * Relation index for pair ids.
     */
    readonly first: number;
    /**
     * Object index for pair ids.
     */
    readonly second: number;
}

/**
 * @internal
 *
 * Internal alias for the entity view class used in conditional types.
 */
type EntityView = EntityViewClass;

/**
 * Component descriptor for the built-in entity component.
 */
export type EntityComponent = Component<Schema, typeof ComponentStorageType.Entity>;

/**
 * Component descriptor that provides data access for rows.
 *
 * @remarks
 * Data component descriptors expose methods for creating mutable and readonly
 * row views.
 *
 * @typeParam T - Schema describing the component fields.
 * @typeParam S - Storage kind for the component data.
 */
export type DataComponentDescriptor<
    T extends Schema = Schema,
    S extends DataComponentStorage = DataComponentStorage
> = Component<T, S> & {
    /**
     * Binds a writable component view to a row in its backing storage.
     *
     * @param data - Buffer or field arrays required by the component's storage kind.
     * @param index - Initial row in that storage.
     * @returns A writable view for the selected row.
     */
    createInstance(data: any, index?: number): any;
    /**
     * Binds a read-only component view to a row in its backing storage.
     *
     * @param data - Buffer or field arrays required by the component's storage kind.
     * @param index - Initial row in that storage.
     * @returns A read-only view for the selected row.
     */
    createReadonlyInstance(data: any, index?: number): any;
};

/**
 * Component descriptor that participates in data storage.
 *
 * @remarks
 * Includes the built-in entity component and data-bearing AoS/SoA components.
 */
export type DataComponent = EntityComponent | DataComponentDescriptor<Schema, DataComponentStorage>;

/**
 * @internal
 *
 * Extracts the schema type from a component descriptor.
 *
 * @typeParam T - Component descriptor type.
 */
type ComponentSchema<T> = T extends Component<infer S, any> ? S : never;
/**
 * @internal
 *
 * Extracts the storage kind from a component descriptor.
 *
 * @typeParam T - Component descriptor type.
 */
type ComponentStorage<T> = T extends Component<any, infer S> ? S : never;
/**
 * @internal
 *
 * Normalizes component schema to a {@link Schema} type.
 *
 * @typeParam T - Component descriptor type.
 */
type SchemaOf<T> = ComponentSchema<T> extends Schema ? ComponentSchema<T> : Schema;

/**
 * Component data view type produced by a component descriptor.
 *
 * @remarks
 * Tag components resolve to `never`. Entity components resolve to {@link EntityView}.
 *
 * @typeParam T - Component descriptor type.
 */
export type ComponentData<T> =
    ComponentStorage<T> extends typeof ComponentStorageType.Entity
        ? EntityView
        : ComponentStorage<T> extends typeof ComponentStorageType.Tag
          ? never
          : DataFromSchema<SchemaOf<T>>;

/**
 * Data accepted for component writes.
 *
 * @remarks
 * Tag components do not accept data. Entity components do not accept writes.
 *
 * @typeParam T - Component descriptor type.
 */
export type ComponentWriteData<T> =
    ComponentStorage<T> extends typeof ComponentStorageType.Entity | typeof ComponentStorageType.Tag
        ? never
        : Partial<DataFromSchema<SchemaOf<T>>>;

/**
 * Returns true when the component uses AoS storage.
 *
 * @param component - Component descriptor to check.
 * @returns True when the component uses AoS storage.
 */
export const isAoSComponent = (component: Component): component is AoSComponent<any> =>
    component.storage === ComponentStorageType.AoS;

/**
 * Returns true when the component uses SoA storage.
 *
 * @param component - Component descriptor to check.
 * @returns True when the component uses SoA storage.
 */
export const isSoAComponent = (component: Component): component is SoAComponent<any> =>
    component.storage === ComponentStorageType.SoA;

/**
 * Returns true when the component stores data (AoS/SoA/Entity).
 *
 * @param component - Component descriptor to check.
 * @returns True when the component stores data.
 */
export const isDataComponent = (component: unknown): component is DataComponent => {
    const storage = (component as Component | null | undefined)?.storage;
    return (
        storage === ComponentStorageType.AoS ||
        storage === ComponentStorageType.SoA ||
        storage === ComponentStorageType.Entity
    );
};

/**
 * Returns true when the component is the built-in entity component.
 *
 * @param component - Component descriptor to check.
 * @returns True when the component is the entity component.
 */
export const isEntityComponent = (component: Component): component is EntityComponent =>
    component.storage === ComponentStorageType.Entity;
