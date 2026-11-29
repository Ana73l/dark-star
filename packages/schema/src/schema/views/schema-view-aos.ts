import { calculatePadding } from '../schema';
import type { Schema, SchemaViewConstructorAoS } from '../schema';
const createSchemaViewClassAoS = <S extends Schema, R extends boolean>(schema: S, readonly: R): SchemaViewConstructorAoS<S, R> => {
    const ViewClass = class {
        __view!: DataView;
        __offset!: number;

        constructor(view: DataView, offset: number = 0) {
            this.__view = view;
            this.__offset = offset;
        }
    };

    let offset = 0;

    for (const fieldName in schema) {
        const field = schema[fieldName];

        offset += calculatePadding(offset, field.alignment);
        const fieldOffset = offset;
        offset += field.bytes;

        const descriptor = field.createDescriptorAoS(fieldOffset, readonly);

        Object.defineProperty(ViewClass.prototype, fieldName, descriptor);
    }

    return ViewClass as SchemaViewConstructorAoS<S, R>;
};

/**
 * Creates a mutable AoS view class for a schema.
 *
 * The resulting class exposes schema fields as properties backed by a {@link DataView}.
 *
 * @param schema - Schema definition to bind.
 * @returns A view class constructor.
 *
 * @example
 * ```ts
 * import { createMutableSchemaViewClassAoS, float32 } from '@dark-star/schema';
 *
 * const PricePoint = { bid: float32, ask: float32 };
 * const PriceView = createMutableSchemaViewClassAoS(PricePoint);
 *
 * const buffer = new ArrayBuffer(8);
 * const view = new PriceView(new DataView(buffer));
 * view.bid = 100.5;
 * view.ask = 101.0;
 * ```
 */
export const createMutableSchemaViewClassAoS = <S extends Schema>(schema: S): SchemaViewConstructorAoS<S, false> =>
    createSchemaViewClassAoS(schema, false);

/**
 * Creates a readonly AoS view class for a schema.
 *
 * The resulting class exposes schema fields as readonly properties backed by a {@link DataView}.
 *
 * @param schema - Schema definition to bind.
 * @returns A view class constructor.
 *
 * @example
 * ```ts
 * import { createReadonlySchemaViewClassAoS, float32 } from '@dark-star/schema';
 *
 * const PricePoint = { bid: float32, ask: float32 };
 * const PriceView = createReadonlySchemaViewClassAoS(PricePoint);
 *
 * const buffer = new ArrayBuffer(8);
 * const view = new PriceView(new DataView(buffer));
 * console.log(view.bid, view.ask);
 * ```
 */
export const createReadonlySchemaViewClassAoS = <S extends Schema>(schema: S): SchemaViewConstructorAoS<S, true> =>
    createSchemaViewClassAoS(schema, true);
