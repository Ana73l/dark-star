import { assert } from '@dark-star/ecs';

/**
 * @internal
 *
 * Maximum number of independent categories in a spatial category mask.
 */
const MAX_SPATIAL_CATEGORIES = 32;

/**
 * Common values for unsigned 32-bit spatial category masks.
 *
 * @remarks
 * A query includes an entity when its category mask shares at least one set
 * bit with the requested mask. Use {@link spatialCategories} to declare named
 * categories and {@link addCategory} to combine their masks.
 */
export const SpatialMask = {
    /** Matches no categories. */
    None: 0,
    /** Includes every category with at least one set bit. */
    All: 0xffff_ffff
} as const;

/**
 * Category filter for a batch of spatial queries.
 *
 * @remarks A numeric mask applies to every input row. An indexed column
 * supplies a separate mask for each row, using the query's active count.
 */
export type SpatialQueryMasks = number | { readonly [index: number]: number };

/**
 * Defines a set of named spatial categories with independent unsigned 32-bit masks.
 *
 * @remarks
 * Each name receives one bit according to its position in the declaration.
 * Define the categories in a shared module so systems and workers use the
 * same mapping. Use the same category set wherever masks are combined or
 * compared within an index. Up to 32 distinct names are supported.
 *
 * @typeParam TNames - Tuple of literal category names.
 * @param names - Unique names in category bit order.
 * @returns Named numeric masks suitable for component storage and spatial queries.
 * @throws If more than 32 names are supplied or a name is repeated.
 *
 * @example
 * ```ts
 * const Categories = spatialCategories('Enemy', 'Building', 'Terrain');
 * const attackable = addCategory(Categories.Enemy, Categories.Building);
 * ```
 */
export const spatialCategories = <const TNames extends readonly string[]>(
    ...names: TNames
): Readonly<Record<TNames[number], number>> => {
    assert(
        names.length <= MAX_SPATIAL_CATEGORIES,
        'A spatial category set supports at most 32 categories'
    );

    const categories = {} as Record<TNames[number], number>;
    for (let index = 0; index < names.length; index++) {
        const name = names[index];
        assert(!Object.hasOwn(categories, name), 'Spatial category names must be unique');

        Object.defineProperty(categories, name, {
            value: (1 << index) >>> 0,
            enumerable: true
        });
    }

    return categories;
};

/**
 * Adds the supplied category bits to a spatial mask.
 *
 * @remarks
 * Repeated additions are idempotent. The result is an unsigned 32-bit number
 * suitable for direct assignment to a spatial category column or for use as
 * a combined query mask.
 *
 * @param mask - Existing category mask.
 * @param category - Category bits to include.
 * @returns Mask containing the original and supplied category bits.
 */
export const addCategory = (mask: number, category: number): number => (mask | category) >>> 0;

/**
 * Removes the supplied category bits from a spatial mask.
 *
 * @remarks Bits outside the supplied category are preserved. Removing a
 * category that is already absent leaves the mask unchanged.
 *
 * @param mask - Existing category mask.
 * @param category - Category bits to exclude.
 * @returns Unsigned 32-bit mask with the supplied bits cleared.
 */
export const removeCategory = (mask: number, category: number): number => (mask & ~category) >>> 0;

/**
 * Tests whether a spatial mask contains the supplied category.
 *
 * @remarks If a combined mask is supplied as the category, the test succeeds
 * when at least one of its bits is present. This matches the category filter
 * used by spatial queries.
 *
 * @param mask - Existing category mask.
 * @param category - Category bits to test.
 * @returns True when the masks share at least one set bit.
 */
export const hasCategory = (mask: number, category: number): boolean => (mask & category) !== 0;
