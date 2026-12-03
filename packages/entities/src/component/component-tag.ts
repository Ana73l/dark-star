import { assert } from '@dark-star/misc';
import type { Field, Schema } from '@dark-star/schema';

import { ComponentStorageType } from './component';
import type { Component, DescriptorMetadata } from './component';
import { SoAComponent } from './component-soa';

/**
 * Tag component descriptor.
 *
 * @remarks
 * Tag components carry no data and are used purely for classification.
 *
 * @example
 * ```ts
 * import { TagComponent } from '@dark-star/entities';
 *
 * const Hidden = new TagComponent();
 * ```
 */
export class TagComponent implements Component<{}, typeof ComponentStorageType.Tag> {
	/**
	 * Total byte size for tag components (always zero).
	 */
	public readonly bytes: number = 0;
	/**
	 * Alignment requirement for tag components (always zero).
	 */
	public readonly alignment: number = 0;
	/**
	 * Storage kind for this component.
	 */
	public readonly storage: typeof ComponentStorageType.Tag = ComponentStorageType.Tag;
	/**
	 * Schema for tag components (empty object).
	 */
	public readonly schema: Readonly<{}> = {};

	#name?: string;
	#displayName?: string;
	#description?: string;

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
	 * Returns a data component with a single field.
	 *
	 * @param key - Name of the field to add.
	 * @param field - Field descriptor describing the field type.
	 * @returns SoA component descriptor.
	 * @typeParam V - Value type of the field or view.
	 * @typeParam K - Property name selected or added by the operation.
	 */
	public define<V, K extends string = string>(key: K, field: Field<V>): SoAComponent<Record<K, Field<V>>> {
		return new SoAComponent({ [key]: field } as Record<K, Field<V>>);
	}

	/**
	 * Returns a data component with the provided schema.
	 *
	 * @param schema - Schema describing the data fields.
	 * @returns SoA component descriptor.
	 * @typeParam U - Additional schema or component shape supplied by the operation.
	 */
	public extend<U extends Schema>(schema: U): SoAComponent<U> {
		return new SoAComponent(schema);
	}

	/**
	 * Returns a new tag component instance.
	 *
	 * @returns Tag component descriptor.
	 */
	public clone(): TagComponent {
		return new TagComponent();
	}
}
