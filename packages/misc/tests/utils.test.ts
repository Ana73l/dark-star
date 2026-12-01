import { describe, expect, it, vi } from 'vitest';
import {
	assert,
	BloomFilter,
	CORES_COUNT,
	createHashFromFingerprint,
	DenseMap,
	DenseMapInt16,
	DenseMapInt32,
	DenseMapNumeric,
	HAS_WORKER_GLOBAL,
	HAS_WORKER_SCOPE,
	IS_BROWSER,
	IS_DENO,
	IS_ELECTRON,
	IS_MAIN_THREAD,
	IS_NODE,
	IS_WORKER,
	getTypeFingerprint,
	mix64,
	Observable,
	seedForId,
	SparseSet
} from '@dark-star/misc';

describe('assert', () => {
	it('does not throw for truthy values', () => {
		assert(true);
		assert(1);
		assert('ok');
	});

	it('throws for falsy values', () => {
		expect(() => assert(false)).toThrow();
		expect(() => assert(0, 'message')).toThrow('message');
	});
});

describe('runtime flags', () => {
	it('recognizes a window with message handlers as the main thread', async () => {
		vi.stubGlobal('window', globalThis);
		vi.stubGlobal('document', {});
		vi.stubGlobal('postMessage', vi.fn());
		vi.stubGlobal('onmessage', null);
		vi.resetModules();

		try {
			const runtime = await import('../src/runtime');
			expect(runtime.IS_MAIN_THREAD).toBe(true);
			expect(runtime.HAS_WORKER_SCOPE).toBe(false);
		} finally {
			vi.unstubAllGlobals();
			vi.resetModules();
		}
	});

	it('reports main/worker inversion', () => {
		expect(IS_WORKER).toBe(!IS_MAIN_THREAD);
	});

	it('reports a non-zero core count', () => {
		expect(CORES_COUNT).toBeGreaterThanOrEqual(1);
	});

	it('matches browser globals when IS_BROWSER is true', () => {
		if (IS_BROWSER) {
			expect(typeof (globalThis as { window?: unknown }).window).toBe('object');
			expect(typeof (globalThis as { document?: unknown }).document).toBe('object');
		}
	});

	it('matches node globals when IS_NODE is true', () => {
		if (IS_NODE) {
			expect(typeof (globalThis as { process?: unknown }).process).toBe('object');
		}
	});

	it('exposes worker scope only in worker contexts', () => {
		if (!IS_WORKER) {
			expect(HAS_WORKER_SCOPE).toBe(false);
		}
	});

	it('has consistent platform flags', () => {
		if (IS_NODE) {
			expect(IS_BROWSER).toBe(false);
			expect(IS_DENO).toBe(false);
		}
		if (IS_BROWSER) {
			expect(IS_NODE).toBe(false);
			expect(IS_ELECTRON).toBe(false);
		}
	});

	it('reports a worker constructor when available', () => {
		if (HAS_WORKER_GLOBAL) {
			expect(typeof (globalThis as { Worker?: unknown }).Worker).toBe('function');
		}
	});
});

describe('hash64', () => {
	it('mix64 is deterministic', () => {
		expect(mix64(0n)).toBe(mix64(0n));
	});

	it('mix64 changes for different inputs', () => {
		expect(mix64(0n)).not.toBe(mix64(1n));
	});

	it('seedForId uses the mix function', () => {
		expect(seedForId(42n)).toBe(mix64(42n));
	});

	it('getTypeFingerprint is order independent', () => {
		const a = getTypeFingerprint([1n, 2n, 3n]);
		const b = getTypeFingerprint([3n, 2n, 1n]);
		expect(a).toBe(b);
	});

	it('createHashFromFingerprint changes with length', () => {
		const fp = getTypeFingerprint([1n, 2n, 3n]);
		const h1 = createHashFromFingerprint(fp, 3);
		const h2 = createHashFromFingerprint(fp, 4);
		expect(h1).not.toBe(h2);
	});
});

describe('BloomFilter', () => {
	it('returns false for empty filter', () => {
		const filter = new BloomFilter();
		expect(filter.mayHave(1n)).toBe(false);
		expect(filter.mayHave(123n)).toBe(false);
	});

	it('returns true after adding an id', () => {
		const filter = new BloomFilter();
		filter.add(123n);
		expect(filter.mayHave(123n)).toBe(true);
	});

	it('supports multiple ids and clear', () => {
		const filter = new BloomFilter(64);
		filter.add(1n);
		filter.add(2n);
		expect(filter.mayHave(1n)).toBe(true);
		expect(filter.mayHave(2n)).toBe(true);
		filter.clear();
		expect(filter.mayHave(1n)).toBe(false);
	});
});

describe('Observable', () => {
	it('notifies permanent observers', () => {
		const obs = new Observable<number>();
		let count = 0;
		obs.subscribe((value) => {
			count += value;
		});
		obs.notify(2);
		obs.notify(3);
		expect(count).toBe(5);
	});

	it('notifies once observers once', () => {
		const obs = new Observable<number>();
		let count = 0;
		obs.once(() => {
			count++;
		});
		obs.notify(1);
		obs.notify(1);
		expect(count).toBe(1);
	});

	it('once removes permanent subscription', () => {
		const obs = new Observable<number>();
		let count = 0;
		const handler = () => {
			count++;
		};
		obs.subscribe(handler);
		obs.once(handler);
		obs.notify(1);
		obs.notify(1);
		expect(count).toBe(1);
	});

	it('unsubscribe removes observers', () => {
		const obs = new Observable<number>();
		let count = 0;
		const handler = () => {
			count++;
		};
		obs.subscribe(handler);
		obs.notify(1);
		obs.unsubscribe(handler);
		obs.notify(1);
		expect(count).toBe(1);
	});
});

describe('SparseSet', () => {
	it('adds and finds ids', () => {
		const set = new SparseSet();
		const index = set.add(10);
		expect(set.has(10)).toBe(true);
		expect(set.indexOf(10)).toBe(index);
	});

	it('returns existing index when adding duplicate', () => {
		const set = new SparseSet();
		const a = set.add(5);
		const b = set.add(5);
		expect(a).toBe(b);
		expect(set.size).toBe(1);
	});

	it('removes ids and swaps dense entries', () => {
		const set = new SparseSet();
		set.add(1);
		set.add(2);
		set.add(3);
		set.remove(2);
		expect(set.has(2)).toBe(false);
		expect(set.size).toBe(2);
		expect(set.has(1)).toBe(true);
		expect(set.has(3)).toBe(true);
	});

	it('removeAt returns removed id', () => {
		const set = new SparseSet();
		set.add(7);
		set.add(8);
		const removed = set.removeAt(0);
		expect(removed).toBe(7);
	});

	it('clear resets size', () => {
		const set = new SparseSet();
		set.add(1);
		set.add(2);
		set.clear();
		expect(set.size).toBe(0);
	});
});

describe('DenseMap', () => {
	it('sets and gets values', () => {
		const map = new DenseMap<string>();
		map.set(1, 'a');
		map.set(2, 'b');
		expect(map.get(1)).toBe('a');
		expect(map.get(2)).toBe('b');
	});

	it('deletes entries and keeps size in sync', () => {
		const map = new DenseMap<number>();
		map.set(1, 10);
		map.set(2, 20);
		expect(map.delete(1)).toBe(true);
		expect(map.size).toBe(1);
		expect(map.has(1)).toBe(false);
	});

	it('iterates keys and values', () => {
		const map = new DenseMap<number>();
		map.set(1, 10);
		map.set(2, 20);
		let sum = 0;
		map.forEach((value) => {
			sum += value;
		});
		expect(sum).toBe(30);
		const keys = Array.from(map.keys()).sort();
		expect(keys).toEqual([1, 2]);
	});
});

describe('DenseMapNumeric', () => {
	it('keeps moved keys and values paired after deleting rows and reusing storage', () => {
		const map = new DenseMapInt32();
		map.set(2, 20).set(5, 0).set(9, -90);

		expect(map.delete(42)).toBe(false);
		expect(map.delete(2)).toBe(true);
		expect(map.get(2)).toBeUndefined();
		expect(map.get(5)).toBe(0);
		expect(map.get(9)).toBe(-90);
		expect(map.delete(5)).toBe(true);
		expect(map.size).toBe(1);

		map.clear();
		const entries: [number, number][] = [];
		map.set(2, 22).set(9, -1);
		map.forEach((value, key) => entries.push([key, value]));
		expect(entries).toEqual([[2, 22], [9, -1]]);
		expect(map.get(5)).toBeUndefined();
	});

	it('stores numeric values in typed arrays', () => {
		const map = new DenseMapNumeric(Int16Array);
		map.set(3, 123);
		expect(map.get(3)).toBe(123);
	});

	it('stores bigint values for bigint arrays', () => {
		const map = new DenseMapNumeric(BigUint64Array);
		map.set(1, 10n);
		expect(map.get(1)).toBe(10n);
	});

	it('grows capacity for larger ids', () => {
		const map = new DenseMapNumeric(Int32Array, 1);
		map.set(10, 999);
		expect(map.get(10)).toBe(999);
	});

	it('supports Int16 and Int32 convenience maps', () => {
		const m16 = new DenseMapInt16();
		m16.set(1, 50);
		expect(m16.get(1)).toBe(50);

		const m32 = new DenseMapInt32();
		m32.set(2, 5000);
		expect(m32.get(2)).toBe(5000);
	});
});
