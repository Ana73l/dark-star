import { AssetManager } from '@dark-star/assets';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';

import {
	model,
	ModelType,
	registerGraphicsLoaders,
	sprite,
	spriteSheet,
	texture,
	TextureType
} from '../src';

describe('sprite descriptors', () => {
	it('keeps the sampling rate and LODs local to the configured model', () => {
		const source = model('knight.glb');
		const configured = source
			.bakeBones({ fps: 24 })
			.autoLods()
			.clips({ walk: 'Walk', march: 'Walk', idle: 'Idle' });

		expect(source.data.bake).toBeUndefined();
		expect(configured.asset.data.autoLods).toBeDefined();
		expect(configured.asset.data.bake).toEqual({ fps: 24, names: ['Walk', 'Idle'] });
		expect(configured.clips.march.dependencies?.asset).toBe(configured.asset);
		expect(source.clips({ walk: 'Walk' }).asset.data.bake?.fps).toBe(30);

		for (const fps of [0, -1, NaN, Infinity]) {
			expect(() => source.bakeBones({ fps })).toThrow();
		}
	});

	it('preserves clip keys, owner identity, LODs and sheet coordinates through preload', async () => {
		using assets = new AssetManager();
		const stores = registerGraphicsLoaders(assets);
		assets.addLoader(TextureType, { load: () => 'texture' });
		assets.addLoader(ModelType, { load: () => 'model' });
		const sheet = spriteSheet('knight.png', {
			frameWidth: 10,
			frameHeight: 8,
			spacing: 2,
			margin: 1
		});
		const walk = { row: 1, column: 2, frames: 4, fps: 10 };
		const knight = sheet.clips({ walk, idle: { row: 0, frames: 2, fps: 5 } });
		const archer = model('archer.glb').autoLods().clips({ run: 'Running' });
		walk.frames++;

		expect(Object.isFrozen(knight.clips)).toBe(true);
		expect(archer.asset.data.autoLods).toBeDefined();
		expect(archer.clips.run.dependencies?.asset).toBe(archer.asset);
		const ids = await assets.preload({ knight, archer });
		expectTypeOf(ids.knight.clips.walk).toEqualTypeOf<number>();
		expectTypeOf<keyof typeof ids.knight.clips>().toEqualTypeOf<'idle' | 'walk'>();
		expect(assets.register({ knight, archer })).toEqual(ids);
		expect(
			new Set([
				ids.knight.asset,
				ids.archer.asset,
				ids.knight.clips.walk,
				ids.knight.clips.idle,
				ids.archer.clips.run
			]).size
		).toBe(5);
		expect(stores.spriteClips.get(ids.knight.clips.walk)).toEqual({
			asset: ids.knight.asset,
			x: 25,
			y: 11,
			stride: 12,
			frames: 4,
			fps: 10
		});
		expect(stores.modelClips.get(ids.archer.clips.run)).toEqual({
			asset: ids.archer.asset,
			name: 'Running'
		});
	});

	it('rejects invalid clip positions, frame ranges, rates and names at declaration', () => {
		const sheet = spriteSheet('sheet.png', { frameWidth: 8, frameHeight: 8 });
		const valid = { row: 0, frames: 3, fps: 6 };
		for (const bad of [-1, 0.25, NaN, Infinity]) {
			expect(() => sheet.clips({ walk: { ...valid, row: bad } })).toThrow();
			expect(() => sheet.clips({ walk: { ...valid, column: bad } })).toThrow();
			expect(() => sheet.clips({ walk: { ...valid, frames: bad } })).toThrow();
		}
		for (const fps of [-1, 0, Number.MIN_VALUE, NaN, Infinity]) {
			expect(() => sheet.clips({ walk: { ...valid, fps } })).toThrow();
		}
		expect(() => sheet.clips({ walk: { ...valid, frames: 0 } })).toThrow();
		expect(() =>
			sheet.clips({ walk: { ...valid, frames: Number.MAX_SAFE_INTEGER } })
		).toThrow();
		expect(() => sheet.clips({ '': valid })).toThrow();
		expect(() => model('file.glb').clips({ walk: ' ' })).toThrow();
	});

	it('defaults to the complete image with a centered pivot and one pixel per world unit', () => {
		const image = sprite('/icon.png');

		expect(image.data).toEqual({ pivot: { x: 0.5, y: 0.5 }, pixelsPerUnit: 1 });
		expect(image.dependencies?.texture.data.url).toBe('/icon.png');
		expect(Object.isFrozen(image.data.pivot)).toBe(true);
	});

	it('snapshots arbitrary regions and permits a pivot outside the quad', () => {
		const region = { x: 8, y: 12, width: 24, height: 36 };
		const pivot = { x: -1, y: 0.75 };
		const image = sprite('/icon.png', { region, pivot, pixelsPerUnit: 12 });
		region.y = 0;
		pivot.x = 2;

		expect(image.data.region?.y).toBe(12);
		expect(image.data.pivot.x).toBe(-1);
		expect(Object.isFrozen(image.data.region)).toBe(true);
	});

	it('shares the image across frames and releases it after the last dependent unloads', async () => {
		using assets = new AssetManager();
		const { sprites } = registerGraphicsLoaders(assets);
		const load = vi.fn(() => 'decoded');
		const dispose = vi.fn();
		assets.addLoader(TextureType, { load, dispose });

		const map = texture('/actors.png');
		const pivot = { x: 0.5, y: 1 };
		const sheet = spriteSheet(map, {
			frameWidth: 12,
			frameHeight: 8,
			spacing: 2,
			margin: 1,
			pixelsPerUnit: 4,
			pivot
		});
		pivot.y = 0;
		const left = sheet.frame(0, 0);
		const right = sheet.frame(2, 1);
		const ids = assets.register({ left, right, map, again: left });
		expect(ids.again).toBe(ids.left);
		expect(load).not.toHaveBeenCalled();

		await assets.preload([ids.left, ids.right]);
		expect(load).toHaveBeenCalledOnce();
		expect(sprites.get(ids.left)?.texture).toBe(ids.map);
		expect(sprites.get(ids.right)).toEqual({
			texture: ids.map,
			pivot: { x: 0.5, y: 1 },
			pixelsPerUnit: 4,
			region: { x: 29, y: 11, width: 12, height: 8 }
		});

		assets.unload(ids.left);
		expect(dispose).not.toHaveBeenCalled();
		assets.unload(ids.right);
		expect(dispose).toHaveBeenCalledOnce();
	});

	it('rejects invalid coordinates, dimensions, sheet gaps and placement', () => {
		const grid = { frameWidth: 16, frameHeight: 32 };
		const sheet = spriteSheet('/tiles.png', grid);
		for (const bad of [-1, 0.25, NaN, Infinity]) {
			expect(() => sheet.frame(bad, 0)).toThrow();
			expect(() => sheet.frame(0, bad)).toThrow();
			expect(() => spriteSheet('/tiles.png', { ...grid, spacing: bad })).toThrow();
			expect(() => spriteSheet('/tiles.png', { ...grid, margin: bad })).toThrow();
			expect(() =>
				sprite('/tiles.png', { region: { x: bad, y: 0, width: 2, height: 2 } })
			).toThrow();
		}

		for (const bad of [-1, 0, NaN, Infinity]) {
			expect(() => sprite('/tiles.png', { pixelsPerUnit: bad })).toThrow();
			expect(() => spriteSheet('/tiles.png', { ...grid, frameHeight: bad })).toThrow();
		}
		expect(() => sprite('/tiles.png', { pivot: { x: Infinity, y: 1 } })).toThrow();
		expect(() => sheet.frame(Number.MAX_SAFE_INTEGER, 1)).toThrow();
	});
});
