/**
 * @packageDocumentation
 *
 * Buffer-backed schema definitions and view builders.
 *
 * The schema package provides:
 * - Typed field definitions (numbers, bigints, booleans, fixed strings)
 * - AoS and SoA view class factories
 * - Layout helpers such as alignment and size calculations
 *
 * @example
 * ```ts
 * import { float32, uint32, createMutableSchemaViewClassAoS } from '@dark-star/schema';
 *
 * const InvoiceLine = { id: uint32, price: float32, tax: float32 };
 * const LineView = createMutableSchemaViewClassAoS(InvoiceLine);
 *
 * const buffer = new ArrayBuffer(12);
 * const view = new LineView(new DataView(buffer));
 * view.id = 101;
 * view.price = 19.99;
 * view.tax = 1.5;
 * ```
 *
 * @example
 * ```ts
 * import { float32, createMutableSchemaViewClassSoA } from '@dark-star/schema';
 *
 * const Sample = { x: float32, y: float32 };
 * const SampleView = createMutableSchemaViewClassSoA(Sample);
 *
 * const arrays = { x: new Float32Array(4), y: new Float32Array(4) };
 * const view = new SampleView(arrays, 2);
 * view.x = 5;
 * view.y = 7;
 * ```
 */
export * from './schema';
export * from './schema/views/schema-view-aos';
export * from './schema/views/schema-view-soa';
