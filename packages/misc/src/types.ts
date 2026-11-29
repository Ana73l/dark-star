/**
 * Picks only function-valued properties from an object type.
 *
 * Non-function properties become `never`. Pair with {@link RemoveNeverKeys}
 * to produce a clean function-only map.
 *
 * @example
 * ```ts
 * type Api = {
 * 	add(a: number, b: number): number;
 * 	version: string;
 * };
 *
 * type ApiFns = RemoveNeverKeys<PickFunctions<Api>>;
 * // { add: (a: number, b: number) => number }
 * ```
 */
export type PickFunctions<T extends object> = {
	[K in keyof T]: T[K] extends (...args: any[]) => any ? T[K] : never;
};

/**
 * Removes keys whose value type is `never`.
 *
 * @example
 * ```ts
 * type Raw = { a: number; b: never; c: string };
 * type Clean = RemoveNeverKeys<Raw>;
 * // { a: number; c: string }
 * ```
 */
export type RemoveNeverKeys<T> = {
	[K in keyof T as T[K] extends never ? never : K]: T[K];
};

/**
 * Converts a function map into Promise-returning functions while preserving
 * argument lists and return types.
 *
 * @example
 * ```ts
 * type Api = {
 * 	add(a: number, b: number): number;
 * 	load(id: string): Promise<{ id: string }>;
 * };
 *
 * type AsyncApi = Promisify<Api>;
 * // add: (a: number, b: number) => Promise<number>
 * // load: (id: string) => Promise<{ id: string }>
 * ```
 */
export type Promisify<T extends Record<string, (...args: any[]) => any>> = {
	[K in keyof T]: (...args: Parameters<T[K]>) => Promise<Awaited<ReturnType<T[K]>>>;
};

/**
 * Union of TypedArray constructor types.
 */
export type TypedArrayConstructor =
	| Int8ArrayConstructor
	| Uint8ArrayConstructor
	| Int16ArrayConstructor
	| Uint16ArrayConstructor
	| Int32ArrayConstructor
	| Uint32ArrayConstructor
	| BigInt64ArrayConstructor
	| BigUint64ArrayConstructor
	| Float16ArrayConstructor
	| Float32ArrayConstructor
	| Float64ArrayConstructor;
/**
 * Union of supported TypedArray instance types.
 */
export type TypedArray =
	| Int8Array
	| Uint8Array
	| Int16Array
	| Uint16Array
	| Int32Array
	| Uint32Array
	| BigInt64Array
	| BigUint64Array
	| Float16Array
	| Float32Array
	| Float64Array;
