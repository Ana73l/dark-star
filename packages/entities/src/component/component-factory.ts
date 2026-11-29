import { hasSchemaFields } from '@dark-star/schema';
import type { Schema } from '@dark-star/schema';

import { SoAComponent } from './component-soa';
import { TagComponent } from './component-tag';

/**
 * Creates a tag component descriptor.
 *
 * @remarks
 * This overload is equivalent to calling {@link tag}.
 *
 * @returns Tag component descriptor.
 *
 * @example
 * ```ts
 * import { component } from '@dark-star/entities';
 *
 * const Hidden = component();
 * ```
 */
export function component(): TagComponent;
/**
 * Creates a tag component descriptor for an explicitly empty schema.
 *
 * @param schema - Explicitly empty schema object.
 * @returns Tag component descriptor.
 */
export function component(schema: Record<string, never>): TagComponent;
/**
 * Creates a data component descriptor for the given schema.
 *
 * @param schema - Schema describing the component fields and types.
 * @returns SoA component descriptor.
 *
 * @typeParam T - Schema describing the component fields.
 *
 * @example
 * ```ts
 * import { component } from '@dark-star/entities';
 * import { uint32 } from '@dark-star/schema';
 *
 * const Position = component({ x: uint32, y: uint32 });
 * ```
 */
export function component<T extends Schema>(schema: T): SoAComponent<T>;
/**
 * Implementation signature for component overloads.
 *
 * @param schema - Optional schema describing component fields.
 * @returns Component descriptor for the schema or a tag component when empty.
 *
 * @typeParam T - Schema describing the component fields.
 */
export function component<T extends Schema>(schema?: T): SoAComponent<any> | TagComponent {
	if (!hasSchemaFields(schema as Schema | undefined)) {
	    return new TagComponent();
	}

	return new SoAComponent(schema as Schema);
}

/**
 * Creates a tag component descriptor.
 *
 * @returns Tag component descriptor.
 *
 * @example
 * ```ts
 * import { tag } from '@dark-star/entities';
 *
 * const Disabled = tag();
 * ```
 */
export const tag = (): TagComponent => component();
