import { createWorld, read, resource, Startup, system, write } from '@dark-star/ecs';
import { describe, expect, it, vi } from 'vitest';

import { Assets, AssetsPlugin } from '../src/ecs';
import { AssetManager, AssetStatus } from '../src/index';

describe('AssetManager', () => {
	it('reuses IDs for matching URLs and loads values into their typed stores', async () => {
		const assets = new AssetManager('https://example.com/assets/');
		const loadModel = vi.fn(async (url: URL) => ({ url: url.href }));
		const models = assets.addLoaders({ glb: { load: loadModel } });
		const audio = assets.addLoaders({ ogg: { load: async () => 1 } });
		const ids = assets.register({ models: { tank: 'tank.GLB?v=2' }, sound: 'click.ogg' });

		expect(assets.register({ tank: './tank.GLB?v=2' }).tank).toBe(ids.models.tank);
		expect(assets.status(ids.models.tank)).toBe(AssetStatus.Unloaded);
		expect(loadModel).not.toHaveBeenCalled();

		const pending = assets.load(ids.models.tank);
		expect(assets.load(ids.models.tank)).toBe(pending);

		await assets.preload(ids);
		expect(loadModel).toHaveBeenCalledTimes(1);
		expect(assets.status(ids.models.tank)).toBe(AssetStatus.Ready);
		expect(models.get(ids.models.tank)).toEqual({ url: 'https://example.com/assets/tank.GLB?v=2' });
		expect(models.get(ids.sound)).toBeUndefined();
		expect(audio.get(ids.sound)).toBe(1);
	});

	it('isolates interleaved IDs and revisions across loader groups as the registry grows', async () => {
		using assets = new AssetManager('https://example.com/');
		const text = { load: async (url: URL) => url.pathname };
		const notes = assets.addLoaders({ txt: text, md: text });
		const { first } = await assets.preload({ first: 'first.txt' });
		const sounds = assets.addLoaders({ ogg: { load: async () => 0 } });
		const { sound, last } = await assets.preload({ sound: 'click.ogg', last: 'last.md' });

		expect([first, sound, last]).toEqual([1, 2, 3]);
		expect(notes.get(first)).toBe('/first.txt');
		expect(notes.get(sound)).toBeUndefined();
		expect(notes.get(last)).toBe('/last.md');
		expect(sounds.get(first)).toBeUndefined();
		expect(sounds.get(sound)).toBe(0);
		expect(sounds.get(last)).toBeUndefined();

		for (const id of [0, last + 1, 0xffff_ffff]) {
			expect(assets.status(id)).toBeUndefined();
			expect(notes.get(id)).toBeUndefined();
			await expect(assets.load(id)).rejects.toThrow('Unknown asset ID');
			assets.unload(id);
		}

		assets.unload(sound);
		expect(sounds.get(sound)).toBeUndefined();
		expect(notes.get(last)).toBe('/last.md');
		await assets.load(sound);
		expect(sounds.get(sound)).toBe(0);
		expect(sounds.revision).toBe(3);
		expect(notes.revision).toBe(2);
	});

	it('releases a published undefined value exactly once per load', async () => {
		const assets = new AssetManager('https://example.com/');
		const dispose = vi.fn();
		const store = assets.addLoaders({ bin: { load: async () => undefined, dispose } });
		const { empty } = await assets.preload({ empty: 'empty.bin' });

		expect(assets.status(empty)).toBe(AssetStatus.Ready);
		expect(store.revision).toBe(1);
		assets.unload(empty);
		assets.unload(empty);
		expect(store.revision).toBe(2);
		expect(dispose.mock.calls).toEqual([[undefined]]);

		await assets.load(empty);
		assets.dispose();
		expect(store.revision).toBe(4);
		expect(dispose.mock.calls).toEqual([[undefined], [undefined]]);
	});

	it('disposes a superseded decode without changing the new load', async () => {
		const assets = new AssetManager('https://example.com/');
		const first = Promise.withResolvers<string>();
		const second = Promise.withResolvers<string>();
		const load = vi.fn<(url: URL) => Promise<string>>()
			.mockReturnValueOnce(first.promise)
			.mockReturnValueOnce(second.promise);
		const dispose = vi.fn();
		const store = assets.addLoaders({ txt: { load, dispose } });
		const { note } = assets.register({ note: 'note.txt' });

		const stale = assets.load(note);
		const rejected = expect(stale).rejects.toThrow('Load invalidated');
		await Promise.resolve();
		expect(load).toHaveBeenCalledTimes(1);

		assets.unload(note);
		expect(assets.status(note)).toBe(AssetStatus.Unloaded);

		const current = assets.load(note);
		second.resolve('current');
		await current;
		first.resolve('stale');
		await rejected;

		expect(store.get(note)).toBe('current');
		expect(assets.status(note)).toBe(AssetStatus.Ready);
		expect(dispose.mock.calls).toEqual([['stale']]);

		assets.dispose();
		expect(store.get(note)).toBeUndefined();
		expect(dispose.mock.calls).toEqual([['stale'], ['current']]);
	});

	it('keeps loader registration atomic when an extension conflicts', async () => {
		const assets = new AssetManager('https://example.com/');
		const loader = { load: async () => 'value' };
		assets.addLoaders({ txt: loader });

		expect(() => assets.addLoaders({ md: loader, TXT: loader })).toThrow(
			'A loader is already registered for .txt'
		);

		const { note } = assets.register({ note: 'note.md' });
		await expect(assets.load(note)).rejects.toThrow('No loader registered');
		expect(assets.status(note)).toBe(AssetStatus.Failed);

		const store = assets.addLoaders({ md: loader });
		await assets.load(note);
		expect(store.get(note)).toBe('value');
	});

	it('releases ready values when a using scope exits', async () => {
		const dispose = vi.fn();

		{
			using assets = new AssetManager('https://example.com/');
			const store = assets.addLoaders({ txt: { load: async () => 'note', dispose } });
			const { note } = assets.register({ note: 'note.txt' });

			await assets.load(note);
			expect(store.get(note)).toBe('note');
			expect(dispose).not.toHaveBeenCalled();
		}

		expect(dispose.mock.calls).toEqual([['note']]);
	});
});

describe('AssetsPlugin', () => {
	it('preloads world-local IDs after resource factories install their loaders', async () => {
		const GameAssetIds = resource([Assets], (assets) =>
			assets.register({ briefing: 'https://example.com/briefing.txt' })
		);
		const TextAssets = resource([Assets], (assets) =>
			assets.addLoaders({ txt: { load: async () => 'Briefing' } })
		);

		const preloadAssets = system([write(Assets), read(GameAssetIds)], async (assets, ids) => {
			await assets.preload(ids);
		});

		const world = await createWorld()
			.addPlugin(AssetsPlugin)
			.registerResource(GameAssetIds)
			.registerResource(TextAssets)
			.registerSystem(preloadAssets, Startup)
			.build();

		const ids = world.resources.get(GameAssetIds);
		const text = world.resources.get(TextAssets);

		try {
			expect(Assets.mainThreadOnly).toBe(true);
			expect(text.get(ids.briefing)).toBe('Briefing');
		} finally {
			await world.dispose();
		}

		expect(text.get(ids.briefing)).toBeUndefined();
	});
});
