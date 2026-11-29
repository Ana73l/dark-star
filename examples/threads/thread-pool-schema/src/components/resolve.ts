export type MaybeAccessor<T> = T | (() => T);

export const resolve = <T,>(value: MaybeAccessor<T>): T =>
	typeof value === 'function' ? (value as () => T)() : value;
