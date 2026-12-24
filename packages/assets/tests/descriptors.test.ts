import { describe, expect, expectTypeOf, it, vi } from 'vitest';

import { AssetManager, AssetStatus, assetType, isAssetDescriptor, type AssetStore } from '../src';

const Tile = assetType<{ height: number }>('terrain/tile');
type TileDescriptor = ReturnType<typeof Tile>;

interface TerrainInputs {
	base: TileDescriptor;
	layers?: readonly TileDescriptor[];
}

const Terrain = assetType<{ scale: number }, TerrainInputs>('terrain/map');

describe('assetType', () => {
	it('publishes the assigned ID only for current loads and removes it before disposal', async () => {
		using assets = new AssetManager();
		const events: string[] = [];
		const { id } = assets.register({ id: Tile({ height: 7 }) });
		const pending = Promise.withResolvers<number>();
		const started = Promise.withResolvers<void>();
		let first = true;
		assets.addLoader(Tile, {
			load: ({ height }) => {
				if (first) {
					first = false;
					started.resolve();

					return pending.promise;
				}

				return height;
			},
			onChange: (asset, value) => events.push(`${asset}=${value}`),
			dispose: (value) => events.push(`disposed ${value}`)
		});

		const cancelled = assets.load(id);
		await started.promise;
		assets.unload(id);
		await assets.load(id);
		pending.resolve(8);
		await expect(cancelled).rejects.toThrow('invalidated');
		assets.unload(id);
		expect(events).toEqual([`${id}=7`, 'disposed 8', `${id}=undefined`, 'disposed 7']);
	});

	it('releases decoded values when a publication hook fails', async () => {
		using assets = new AssetManager();
		const dispose = vi.fn();
		const store = assets.addLoader(Tile, {
			load: ({ height }) => height,
			onChange: () => {
				throw new Error('Rejected publication');
			},
			dispose
		});
		const { id } = assets.register({ id: Tile({ height: 2 }) });

		await expect(assets.load(id)).rejects.toThrow('Rejected publication');
		expect(store.get(id)).toBeUndefined();
		expect(assets.status(id)).toBe(AssetStatus.Failed);
		expect(dispose).toHaveBeenCalledWith(2);
	});

	it('keeps the factory and its declarations immutable without freezing caller-owned objects', () => {
		const options = { height: 7 };
		const base = Tile(options);
		const layers = [base];
		const inputs = { base, layers };
		const terrain = Terrain({ scale: 2 }, inputs);
		options.height++;
		layers.length = 0;
		inputs.base = Tile(options);

		expect(Tile.type).toBe('terrain/tile');
		expect(base).toEqual({ type: Tile.type, data: { height: 7 } });
		expect(terrain.dependencies?.base).toBe(base);
		expect(terrain.dependencies?.layers).toEqual([base]);
		expect(terrain.dependencies?.layers?.[0]).toBe(base);
		for (const value of [Tile, base, base.data, terrain.dependencies, terrain.dependencies?.layers]) {
			expect(Object.isFrozen(value)).toBe(true);
		}
		expect(isAssetDescriptor(base)).toBe(true);
		expect(isAssetDescriptor({ type: Tile.type, data: base.data })).toBe(false);
		expect(isAssetDescriptor(null)).toBe(false);
	});

	it('rejects invalid names and malformed dependencies at declaration time', () => {
		expect(() => assetType('  ')).toThrow('name');
		// @ts-expect-error Data must have the declared shape.
		expect(() => Tile(null)).toThrow('data');
		const base = Tile({ height: 1 });
		// @ts-expect-error A dependency must be an asset descriptor.
		expect(() => Terrain({ scale: 1 }, { base: 123 })).toThrow('base');
		// @ts-expect-error Lists must contain descriptors.
		expect(() => Terrain({ scale: 1 }, { base, layers: [base, undefined] })).toThrow('layers');
		expectTypeOf(Terrain).toBeCallableWith({ scale: 1 }, { base });
		expectTypeOf<[{ scale: number }]>().not.toMatchTypeOf<Parameters<typeof Terrain>>();
		expectTypeOf<[{ height: number }, { base: TileDescriptor }]>().not.toMatchTypeOf<Parameters<typeof Tile>>();
	});
});

describe('descriptor loading', () => {
	it('registers mixed groups lazily and treats configuration as opaque data', async () => {
		using assets = new AssetManager('https://example.com/');
		const Data = assetType<{ samples: Float32Array; reference: TileDescriptor }>('bin');
		const samples = new Float32Array([1, 2]);
		const shape = Data({ samples, reference: Tile({ height: 4 }) });
		const load = vi.fn(async () => 'file');
		const files = assets.addLoaders({ bin: { load } });
		const values = assets.addLoader(Data, { load: (data) => data.samples });
		const ids = assets.register({
			shape,
			nested: { type: '/type.bin', data: '/data.bin', shape }
		});

		expectTypeOf(ids.nested.shape).toEqualTypeOf<number>();
		expect(ids.shape).toBe(ids.nested.shape);
		expect(ids.nested.type).not.toBe(ids.nested.data);
		expect(load).not.toHaveBeenCalled();
		expect(assets.status(ids.shape)).toBe(AssetStatus.Unloaded);
		await expect(assets.preload(ids)).resolves.toBeUndefined();
		expect(values.get(ids.shape)).toBe(samples);
		expect(files.get(ids.nested.type)).toBe('file');
		expect(load).toHaveBeenCalledTimes(2);
	});

	it('loads inputs once and supplies their IDs in order, even for repeated entries', async () => {
		using assets = new AssetManager();
		const base = Tile({ height: 4 });
		const overlay = Tile({ height: 2 });
		const terrain = Terrain({ scale: 3 }, { base, layers: [overlay, base, overlay] });
		const tiles = assets.addLoader(Tile, { load: async ({ height }) => height });
		const maps = assets.addLoader(Terrain, {
			load({ scale }, { base, layers }) {
				expectTypeOf(base).toEqualTypeOf<number>();
				expectTypeOf(layers).toEqualTypeOf<readonly number[] | undefined>();
				expect(layers?.map((id) => tiles.get(id))).toEqual([2, 4, 2]);
				return tiles.get(base)! * scale;
			}
		});
		expectTypeOf(tiles).toEqualTypeOf<AssetStore<number>>();
		expectTypeOf(maps).toEqualTypeOf<AssetStore<number>>();
		const ids = await assets.preload({ levels: { terrain } });
		expectTypeOf(ids.levels.terrain).toEqualTypeOf<number>();
		expect(maps.get(ids.levels.terrain)).toBe(12);
		expect(tiles.revision).toBe(2);
		assets.unload(ids.levels.terrain);
		expect(tiles.revision).toBe(4);
	});

	it('keeps shared inputs alive for other parents and independent direct requests', async () => {
		using assets = new AssetManager();
		const base = Tile({ height: 3 });
		const a = Terrain({ scale: 1 }, { base });
		const b = Terrain({ scale: 1 }, { base });
		const ids = assets.register({ a, b, base });
		expect(ids.a).not.toBe(ids.b);
		const tiles = assets.addLoader(Tile, { load: ({ height }) => height });
		const maps = assets.addLoader(Terrain, {
			load: (_, { base }) => base,
			dispose(id) {
				expect(tiles.get(id)).toBe(3);
			}
		});
		await assets.preload([ids.a, ids.b]);
		expect(maps.get(ids.a)).toBe(ids.base);
		assets.unload(ids.base);
		assets.unload(ids.a);
		expect(tiles.get(ids.base)).toBe(3);
		assets.unload(ids.b);
		expect(tiles.get(ids.base)).toBeUndefined();

		await assets.load(ids.a);
		await assets.load(ids.base);
		assets.unload(ids.a);
		expect(tiles.get(ids.base)).toBe(3);
		assets.unload(ids.base);
		expect(tiles.get(ids.base)).toBeUndefined();
	});

	it('uses manager-local stores and permits retry after installing a missing loader', async () => {
		using first = new AssetManager();
		using second = new AssetManager();
		const base = Tile({ height: 5 });
		const source = Terrain({ scale: 3 }, { base });
		const { id } = first.register({ id: source });
		const load = vi.fn(() => 'map');
		first.addLoader(Terrain, { load });
		await expect(first.load(id)).rejects.toThrow(Tile.type);
		expect(first.status(id)).toBe(AssetStatus.Failed);
		expect(load).not.toHaveBeenCalled();
		const tiles = first.addLoader(Tile, { load: ({ height }) => height });
		expect(() => first.addLoader(Tile, { load: () => 1 })).toThrow('already registered');
		await first.load(id);
		const other = second.addLoader(Tile, { load: () => 'preview' });
		const ids = await second.preload({ base });
		expect(other.get(ids.base)).toBe('preview');
		expect(tiles.get(first.register({ base }).base)).toBe(5);
		expect(load).toHaveBeenCalledTimes(1);
	});

	it('releases inputs after a failed parent and retries with the same IDs', async () => {
		using assets = new AssetManager();
		const base = Tile({ height: 2 });
		const ids = assets.register({ base, terrain: Terrain({ scale: 1 }, { base }) });
		const dispose = vi.fn();
		assets.addLoader(Tile, { load: () => 2, dispose });
		const load = vi.fn<() => Promise<string>>()
			.mockRejectedValueOnce(new Error('failed'))
			.mockResolvedValueOnce('map');
		const maps = assets.addLoader(Terrain, { load });
		await expect(assets.load(ids.terrain)).rejects.toThrow('failed');
		expect(dispose).toHaveBeenCalledOnce();
		expect(assets.status(ids.base)).toBe(AssetStatus.Unloaded);
		await assets.load(ids.terrain);
		expect(maps.get(ids.terrain)).toBe('map');
	});

	it('retains shared inputs until an invalidated asynchronous decoder finishes', async () => {
		using assets = new AssetManager();
		const base = Tile({ height: 4 });
		const ids = assets.register({ base, terrain: Terrain({ scale: 1 }, { base }) });
		const decoding = Promise.withResolvers<void>();
		const result = Promise.withResolvers<string>();
		const released: string[] = [];
		const tiles = assets.addLoader(Tile, { load: () => 'tile', dispose: (v) => released.push(v) });
		const maps = assets.addLoader(Terrain, {
			load() {
				decoding.resolve();
				return result.promise;
			},
			dispose: (v) => released.push(v)
		});
		const pending = assets.load(ids.terrain);
		expect(assets.load(ids.terrain)).toBe(pending);
		await decoding.promise;
		assets.dispose();
		expect(tiles.get(ids.base)).toBe('tile');
		result.resolve('obsolete');
		await expect(pending).rejects.toThrow('invalidated');
		expect(released).toEqual(['obsolete', 'tile']);
		expect(maps.get(ids.terrain)).toBeUndefined();
		expect(tiles.get(ids.base)).toBeUndefined();
	});

	it('releases inputs independently as pending decoders finish after disposal', async () => {
		using assets = new AssetManager();
		const low = Tile({ height: 1 });
		const high = Tile({ height: 2 });
		const ids = assets.register({
			low,
			first: Terrain({ scale: 1 }, { base: low }),
			high,
			second: Terrain({ scale: 1 }, { base: high })
		});
		const tiles = assets.addLoader(Tile, { load: ({ height }) => height });
		const first = Promise.withResolvers<string>();
		const second = Promise.withResolvers<string>();
		const started = Promise.withResolvers<void>();
		let count = 0;
		assets.addLoader(Terrain, {
			load(_, { base }) {
				if (++count === 2) {
					started.resolve();
				}
				return base === ids.low ? first.promise : second.promise;
			}
		});

		const firstLoad = assets.load(ids.first);
		const secondLoad = assets.load(ids.second);
		await started.promise;
		assets.dispose();
		expect(assets.status(ids.high)).toBeUndefined();
		expect(tiles.get(ids.high)).toBe(2);

		second.resolve('second');
		await expect(secondLoad).rejects.toThrow('invalidated');
		expect(tiles.get(ids.high)).toBeUndefined();
		expect(tiles.get(ids.low)).toBe(1);

		first.resolve('first');
		await expect(firstLoad).rejects.toThrow('invalidated');
		expect(tiles.get(ids.low)).toBeUndefined();
		expect(tiles.revision).toBe(4);
	});

	it('discards an invalidated input without running its parent loader', async () => {
		using assets = new AssetManager();
		const started = Promise.withResolvers<void>();
		const result = Promise.withResolvers<number>();
		const dispose = vi.fn();
		const tiles = assets.addLoader(Tile, {
			load() {
				started.resolve();
				return result.promise;
			},
			dispose
		});
		const load = vi.fn(() => 'terrain');
		assets.addLoader(Terrain, { load });
		const base = Tile({ height: 7 });
		const ids = assets.register({ base, terrain: Terrain({ scale: 1 }, { base }) });
		const pending = assets.load(ids.terrain);
		await started.promise;
		assets.dispose();
		result.resolve(7);
		await expect(pending).rejects.toThrow('invalidated');
		expect(dispose).toHaveBeenCalledWith(7);
		expect(tiles.revision).toBe(0);
		expect(load).not.toHaveBeenCalled();
	});

	it('releases the remaining inputs if a dependency throws during cleanup', async () => {
		using assets = new AssetManager();
		const released: number[] = [];
		assets.addLoader(Tile, {
			load: ({ height }) => height,
			dispose(height) {
				released.push(height);
				if (height === 1) {
					throw new Error('Failed to release tile');
				}
			}
		});
		assets.addLoader(Terrain, { load: () => 'terrain' });
		const base = Tile({ height: 1 });
		const overlay = Tile({ height: 2 });
		const ids = await assets.preload({
			terrain: Terrain({ scale: 1 }, { base, layers: [overlay] })
		});
		expect(() => assets.unload(ids.terrain)).toThrow(AggregateError);
		expect(released).toEqual([1, 2]);
		expect(assets.status(ids.terrain)).toBe(AssetStatus.Unloaded);
	});
});
