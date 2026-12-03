import type { Field, Schema } from '@dark-star/schema';

import type { Component } from './component';
import { ComponentStorageType } from './component';
import { AoSComponent } from './component-aos';
import { tag } from './component-factory';

/**
 * Tag component used to group singleton entities.
 */
export const EcsSingleton = tag().meta({
	displayName: 'EcsSingleton',
	name: '@dark-star/entities/EcsSingleton',
	description: 'Marks entities that hold singleton component data.'
});

/**
 * Component descriptor for singleton components.
 *
 * @remarks
 * Singleton components are intended to exist on exactly one entity, identified
 * by the component id itself.
 *
 * @typeParam T - Schema describing the singleton fields.
 */
export class SingletonComponent<T extends Schema = Schema>
    extends AoSComponent<T>
    implements Component<T, typeof ComponentStorageType.AoS>
{
	/**
	 * @private
	 *
	 * Distinguishes singleton descriptors from ordinary data component descriptors in the type
	 * system.
	 */
	readonly #singletonBrand!: void;

    /**
     * @override
     *
     * Returns a new singleton component with an additional field.
     *
     * @param key - Name of the field to add.
     * @param field - Field descriptor describing the field type.
     * @returns New singleton component descriptor.
     * @typeParam V - Value type of the field or view.
     * @typeParam K - Property name selected or added by the operation.
     */
    public override define<V, K extends string = string>(
        key: K,
        field: Field<V>
    ): SingletonComponent<T & Record<K, Field<V>>> {
        return new SingletonComponent({ ...this.schema, [key]: field });
    }

    /**
     * @override
     *
     * Returns a cloned singleton component.
     *
     * @returns New singleton component descriptor.
     */
    public override clone(): SingletonComponent<T> {
        return new SingletonComponent(this.schema);
    }

    /**
     * @override
     *
     * Returns a new singleton component with merged schema.
     *
     * @param schema - Schema fields to merge.
     * @returns New singleton component descriptor.
     * @typeParam U - Additional schema or component shape supplied by the operation.
     */
    public override extend<U extends Schema>(schema: U): SingletonComponent<T & U> {
        return new SingletonComponent({ ...this.schema, ...schema });
    }
}

/**
 * Creates a singleton component descriptor.
 *
 * @param schema - Schema describing the component fields and types.
 * @returns Singleton component descriptor.
 *
 * @example
 * ```ts
 * import { singleton, Registry } from '@dark-star/entities';
 * import { uint32 } from '@dark-star/schema';
 *
 * const registry = new Registry();
 * const Time = singleton({ tick: uint32 });
 * const timeId = registry.registerComponent(Time);
 * registry.createEntity([timeId]);
 * ```
 *
 * @typeParam T - Schema describing the singleton fields.
 */
export const singleton = <T extends Schema>(schema: T): SingletonComponent<T> => new SingletonComponent(schema);

/**
 * Returns true when the component is a singleton component.
 *
 * @param component - Component descriptor to check.
 * @returns True when the component is a singleton component.
 */
export const isSingletonComponent = (component: Component): component is SingletonComponent =>
    component instanceof SingletonComponent;
