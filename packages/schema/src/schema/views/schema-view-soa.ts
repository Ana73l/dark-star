import type { Schema, SchemaViewConstructorSoA, SoAContainer } from '../schema';

const createSchemaViewClassSoA = <S extends Schema, R extends boolean>(schema: S, readonly: R): SchemaViewConstructorSoA<S, R> => {
    const ViewClass = class {
        __arrays: SoAContainer<S>;
        __index: number;

        constructor(arrays: SoAContainer<S>, index: number = 0) {
            this.__arrays = arrays;
            this.__index = index;
        }
    }

    for (const fieldName in schema) {
        const descriptor = schema[fieldName].createDescriptorSoA(fieldName, readonly);

        Object.defineProperty(ViewClass.prototype, fieldName, descriptor);
    }

    return ViewClass as SchemaViewConstructorSoA<S, R>;
};

/**
 * Creates a mutable SoA view class for a schema.
 *
 * The resulting class exposes schema fields as properties backed by typed arrays.
 *
 * @param schema - Schema definition to bind.
 * @returns A view class constructor.
 *
 * @example
 * ```ts
 * import { createMutableSchemaViewClassSoA, float32 } from '@dark-star/schema';
 *
 * const Telemetry = { latencyMs: float32, cpuLoad: float32 };
 * const TelemetryView = createMutableSchemaViewClassSoA(Telemetry);
 *
 * const arrays = { latencyMs: new Float32Array(4), cpuLoad: new Float32Array(4) };
 * const view = new TelemetryView(arrays, 2);
 * view.latencyMs = 3;
 * view.cpuLoad = 4;
 * ```
 */
export const createMutableSchemaViewClassSoA = <S extends Schema>(schema: S): SchemaViewConstructorSoA<S, false> =>
    createSchemaViewClassSoA(schema, false);

/**
 * Creates a readonly SoA view class for a schema.
 *
 * The resulting class exposes schema fields as readonly properties backed by typed arrays.
 *
 * @param schema - Schema definition to bind.
 * @returns A view class constructor.
 *
 * @example
 * ```ts
 * import { createReadonlySchemaViewClassSoA, float32 } from '@dark-star/schema';
 *
 * const Telemetry = { latencyMs: float32, cpuLoad: float32 };
 * const TelemetryView = createReadonlySchemaViewClassSoA(Telemetry);
 *
 * const arrays = { latencyMs: new Float32Array(4), cpuLoad: new Float32Array(4) };
 * const view = new TelemetryView(arrays, 0);
 * console.log(view.latencyMs, view.cpuLoad);
 * ```
 */
export const createReadonlySchemaViewClassSoA = <S extends Schema>(schema: S): SchemaViewConstructorSoA<S, true> =>
    createSchemaViewClassSoA(schema, true);
