import { AssetManager } from '@dark-star/assets';
import { createWorld, EntityCommands } from '@dark-star/ecs';
import {
	ActiveCamera,
	CameraViewport,
	DrawOrder2,
	Graphics,
	OrthographicCamera2,
	RenderLayers,
	Sprite2,
	sprite,
	spriteSheet
} from '@dark-star/graphics';
import { Position2, Rotation2, Scale2, Transforms2 } from '@dark-star/transforms2';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { registerRenderAssets } from '../src/loaders/render-assets';
import {
	SpriteBatches,
	spriteCameras,
	sprites,
	SPRITE_FLOATS,
	SpriteOffset
} from '../src/scene/sprite-batches';

const createScene = () => createWorld().addPlugin(Graphics).addPlugin(Transforms2).build();

const loadFrames = async (assets: AssetManager) => {
	vi.stubGlobal('fetch', async () => new Response('sheet'));
	vi.stubGlobal('createImageBitmap', async () => ({ width: 2, height: 1 }));
	const stores = registerRenderAssets(assets, vi.fn(), () => false);
	const sheet = spriteSheet('sheet.png', { frameWidth: 1, frameHeight: 1 });
	const ids = await assets.preload({
		left: sheet.frame(0, 0),
		right: sheet.frame(1, 0),
		other: sprite('other.png')
	});

	return { batches: new SpriteBatches(stores.sprites), ids };
};

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('2D instance extraction', () => {
	it('preserves stable painter order across textures, batches neighboring frames and drops unloaded IDs', async () => {
		await using world = await createScene();
		using assets = new AssetManager('https://example.test/');
		const { batches, ids } = await loadFrames(assets);
		const cameras = spriteCameras.resolve(world);
		const rows = sprites.resolve(world);
		expect(batches.collect(cameras, rows, 128, 128)).toBe(false);

		await world.execute([EntityCommands], (commands) => {
			commands.spawn([ActiveCamera, Position2, OrthographicCamera2], (_, camera) => {
				camera.height = 4;
			});
			const frames = [ids.left, ids.other, ids.right, ids.left, 0];
			const order = [1, 0, -2, -2, 0];
			commands.spawn(frames.length, [Sprite2, Position2, DrawOrder2], (image, _, draw, i) => {
				image.asset = frames[i];
				draw.order = order[i];
			});
		});

		expect(batches.collect(cameras, rows, 128, 128)).toBe(true);
		expect(batches.runs.map(({ first, count }) => [first, count])).toEqual([
			[0, 2],
			[2, 1],
			[3, 1]
		]);
		expect(batches.runs[0].texture).toBe(batches.runs[2].texture);
		expect(batches.data[SpriteOffset.Region]).toBe(0.5);
		expect(batches.data[SPRITE_FLOATS + SpriteOffset.Region]).toBe(0);
		expect(batches.countInstances(ids.left)).toBe(2);

		const buffer = batches.data;
		assets.unload(ids.other);
		batches.collect(cameras, rows, 128, 128);
		expect(batches.data).toBe(buffer);
		expect(batches.runs).toHaveLength(1);
		expect(batches.runs[0].count).toBe(3);
		assets.unload(ids.left);
		assets.unload(ids.right);
		expect(batches.collect(cameras, rows, 128, 128)).toBe(true);
		expect(batches.runs).toHaveLength(0);
		expect(batches.countInstances(ids.left)).toBe(0);
	});

	it('projects mirrored sprites relative to a rotating camera and filters each viewport separately', async () => {
		await using world = await createScene();
		using assets = new AssetManager('https://example.test/');
		const { batches, ids } = await loadFrames(assets);

		await world.execute([EntityCommands], (commands) => {
			const lens = [
				ActiveCamera,
				Position2,
				OrthographicCamera2,
				Rotation2,
				RenderLayers,
				CameraViewport
			] as const;
			commands.spawn(2, lens, (p, camera, angle, layers, viewport, index) => {
				p.x = 2;
				camera.height = 4;
				angle.radians = Math.PI / 2;
				layers.mask = index + 1;
				viewport.x = index / 2;
				viewport.width = 0.5;
				viewport.height = 1;
				viewport.order = -index;
			});
			const shape = [Sprite2, Position2, Rotation2, Scale2, RenderLayers] as const;
			commands.spawn(3, shape, (image, p, rotation, scale, layers, index) => {
				image.asset = ids.left;
				p.x = 2;
				p.y = index === 2 ? 10 : 1;
				scale.x = -1;
				scale.y = 2;
				rotation.radians = Math.PI / 2;
				layers.mask = index === 0 ? 1 : 3;
			});
		});

		batches.collect(spriteCameras.resolve(world), sprites.resolve(world), 256, 128);
		expect(batches.countInstances(ids.left)).toBe(3);
		expect(batches.runs.map(({ view, count }) => [view.x, count])).toEqual([
			[128, 1],
			[0, 2]
		]);
		expect(batches.data[0]).toBeCloseTo(0.75);
		expect(batches.data[1]).toBeCloseTo(0.5);
		expect(batches.data[SpriteOffset.Right]).toBeCloseTo(-0.5);
		expect(batches.data[SpriteOffset.Down + 1]).toBeCloseTo(-1);
	});
});
