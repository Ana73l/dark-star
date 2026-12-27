import { AssetManager } from '@dark-star/assets';
import { Assets, AssetsPlugin } from '@dark-star/assets/ecs';
import { createWorld, Entity, EntityCommands, query, read, Startup, system, write } from '@dark-star/ecs';
import {
	ActiveCamera,
	Animation,
	Graphics,
	Hidden,
	OrthographicCamera2,
	Sprite2,
	spriteSheet
} from '@dark-star/graphics';
import { Position2, Transforms2 } from '@dark-star/transforms2';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AnimationClips, Render, RenderPhase, updateAnimations } from '../src';
import { ClipLibrary } from '../src/animation/animation-clips.resource';
import { registerRenderAssets } from '../src/loaders/render-assets';
import { SpriteBatches, SpriteOffset, spriteCameras, sprites } from '../src/scene/sprite-batches';

const hero = spriteSheet('https://example.test/hero.png', {
	frameWidth: 2,
	frameHeight: 2,
	margin: 1,
	spacing: 1
}).clips({
	walk: { row: 1, frames: 4, fps: 4 },
	idle: { row: 0, column: 1, frames: 2, fps: 2 }
});

const fakeSheet = () => {
	vi.stubGlobal('fetch', async () => new Response('sprite'));
	vi.stubGlobal('createImageBitmap', async () => ({ width: 16, height: 8, close: vi.fn() }));
};

const animate = query().with(Sprite2, Animation).select(write(Sprite2), write(Animation));

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('animation transitions', () => {
	it('starts offscreen, preserves a repeated selection and resets only on effective changes', async () => {
		fakeSheet();
		await using world = await createWorld()
			.addPlugin(AssetsPlugin)
			.addPlugin(Graphics)
			.addPlugin(Render())
			.build();

		const ids = await world.execute(
			[write(Assets), EntityCommands],
			async (assets, commands) => {
				const { hero: ids } = await assets.preload({ hero });
				commands.spawn([Sprite2, Animation], (sprite, animation) => {
					sprite.asset = ids.asset;
					animation.clip = ids.clips.walk;
				});

				return ids;
			}
		);

		const clips = world.resources.get(AnimationClips);
		const { walk, idle } = ids.clips;
		expect(clips.owner(walk)).toBe(ids.asset);
		expect(clips.duration(walk)).toBe(1);
		expect(clips.has(ids.asset)).toBe(false);
		expect(clips.owner(0)).toBe(0);
		expect(clips.duration(9999)).toBe(0);

		const [[, sprite, animation]] = animate.resolve(world);
		await world.tick(0.25);
		expect(animation.activeClip[0]).toBe(walk);
		expect(animation.startTime[0]).toBe(0.25);

		animation.clip[0] = walk;
		animation.startOffset[0] = 0.5;
		await world.tick(2);
		expect(animation.startTime[0]).toBe(0.25);
		expect(animation.startOffset[0]).toBe(0.5);

		animation.clip[0] = idle;
		await world.tick(0);
		expect(animation.activeClip[0]).toBe(idle);
		expect(animation.startTime[0]).toBe(2.25);
		expect(animation.startOffset[0]).toBe(0);

		sprite.asset[0] = ids.asset + 100;
		await world.tick(1);
		expect(animation.activeClip[0]).toBe(0);
		expect(animation.clip[0]).toBe(idle);

		sprite.asset[0] = ids.asset;
		await world.tick(1);
		expect(animation.activeClip[0]).toBe(idle);
		expect(animation.startTime[0]).toBe(4.25);

		await world.execute([write(Assets)], (assets) => assets.unload(idle));
		await world.tick(0.5);
		expect(clips.has(idle)).toBe(false);
		expect(clips.owner(idle)).toBe(0);
		expect(clips.duration(idle)).toBe(0);
		expect(animation.activeClip[0]).toBe(0);

		await world.execute([write(Assets)], (assets) => assets.load(idle));
		await world.tick(0.25);
		expect(animation.startTime[0]).toBe(5);
		expect(animation.activeClip[0]).toBe(idle);

		animation.clip[0] = 0;
		await world.tick();
		expect(animation.activeClip[0]).toBe(0);
	});

	it('honors renderer ordering even when gameplay registers last', async () => {
		fakeSheet();
		let request = 0;
		const choose = animate
			.system((pages) => {
				for (const [, , state] of pages) {
					state.clip[0] = request;
				}
			});
		const renderer = Render();

		const seen: number[] = [];
		const inspect = query()
			.with(Animation)
			.select(read(Animation))
			.system((pages) => {
				for (const [, state] of pages) {
					seen.push(state.activeClip[0]);
				}
			})
			.after(updateAnimations);

		expect(renderer.prepare.afterSystems.has(updateAnimations)).toBe(true);
		expect(updateAnimations.afterSystems.has(choose)).toBe(false);
		expect(updateAnimations.beforeSystems.has(renderer.prepare)).toBe(false);
		expect(updateAnimations.beforeSystems.has(inspect)).toBe(false);

		const spawnHero = system([write(Assets), EntityCommands], async (assets, commands) => {
			const ids = await assets.preload({ hero });
			request = ids.hero.clips.idle;
			commands.spawn([Sprite2, Animation], (sprite) => {
				sprite.asset = ids.hero.asset;
			});
		});

		await using world = await createWorld()
			.addPlugin(AssetsPlugin)
			.addPlugin(Graphics)
			.addPlugin(renderer)
			.registerSystem(inspect, RenderPhase)
			.registerSystem(choose)
			.registerSystem(spawnHero, Startup)
			.build();

		await world.tick();
		expect(seen).toEqual([request]);
	});

	it('publishes stable worker snapshots and isolates separate worlds and growth', () => {
		const main = new ClipLibrary();
		const worker = new ClipLibrary();
		ClipLibrary.set(main, 1, 2, 0.25);
		worker.applyChanges(structuredClone(main.drainChanges()!));
		expect(main.drainChanges()).toBeUndefined();
		expect(worker.duration(1)).toBe(0.25);

		ClipLibrary.set(main, 1, 0, 0);
		ClipLibrary.set(main, 1000, 8, 2);
		expect(worker.owner(1)).toBe(2);
		expect(worker.has(1000)).toBe(false);
		worker.applyChanges(structuredClone(main.drainChanges()!));
		expect(worker.has(1)).toBe(false);
		expect(worker.owner(1000)).toBe(8);
		expect(new ClipLibrary().has(1000)).toBe(false);
	});
});

describe('animated sprites', () => {
	it('starts playback while hidden and keeps the original clip time when revealed', async () => {
		fakeSheet();
		await using world = await createWorld()
			.addPlugin(AssetsPlugin)
			.addPlugin(Graphics)
			.addPlugin(Transforms2)
			.addPlugin(Render())
			.build();
		const { hero: ids } = await world.resources.get(Assets).preload({ hero });
		await world.execute([EntityCommands], (commands) => {
			commands.spawn([Sprite2, Position2, Animation, Hidden], (sprite, _, animation) => {
				sprite.asset = ids.asset;
				animation.clip = ids.clips.walk;
				animation.speed = 1;
			});
		});

		const rows = sprites.resolve(world);
		const actors = query().with(Sprite2, Animation).select(Entity, read(Animation));
		await world.tick(0.25);
		expect([...rows]).toHaveLength(0);
		const [[, entities, state]] = actors.resolve(world);
		const id = entities[0];
		expect(state.activeClip[0]).toBe(ids.clips.walk);

		await world.execute([EntityCommands], (commands) => commands.detach(id, Hidden));
		await world.tick(0.5);
		const [[count, sprite]] = rows;
		const [[, , animation]] = actors.resolve(world);
		expect(count).toBe(1);
		expect(sprite.asset[0]).toBe(ids.asset);
		expect(animation.startTime[0]).toBe(0.25);

		await world.execute([EntityCommands], (commands) => commands.attach(id, Hidden));
		expect([...rows]).toHaveLength(0);
	});

	it('samples the simulation clock after culling and handles loops, clamping, offsets and reverse playback', async () => {
		fakeSheet();
		using assets = new AssetManager();
		const stores = registerRenderAssets(assets, vi.fn(), () => false);
		const batches = new SpriteBatches(stores.sprites, stores.spriteClips);
		const { hero: ids } = await assets.preload({ hero });

		const spawnScene = system([EntityCommands], (commands) => {
			commands.spawn([ActiveCamera, Position2, OrthographicCamera2], (_, camera) => {
				camera.height = 10;
			});
			commands.spawn([Position2, Sprite2, Animation], (_, image, animation) => {
				image.asset = ids.asset;
				animation.activeClip = ids.clips.walk;
				animation.speed = 1;
				animation.startTime = 10;
				animation.loop = true;
			});
		});

		await using world = await createWorld()
			.addPlugin(Graphics)
			.addPlugin(Transforms2)
			.registerSystem(spawnScene, Startup)
			.build();

		const cameras = spriteCameras.resolve(world);
		const rows = sprites.resolve(world);
		const [[, , animation]] = animate.resolve(world);
		const [[, position]] = query()
			.with(Position2, Sprite2)
			.select(write(Position2))
			.resolve(world);
		const sample = (now: number) => {
			batches.collect(cameras, rows, 128, 128, now);
			expect(batches.count).toBe(1);

			return [batches.data[SpriteOffset.Region], batches.data[SpriteOffset.Region + 1]];
		};

		expect(sample(10)).toEqual([1 / 16, 4 / 8]);
		expect(sample(10.25)).toEqual([4 / 16, 4 / 8]);

		position.x[0] = 100;
		batches.collect(cameras, rows, 128, 128, 10.5);
		expect(batches.count).toBe(0);
		expect(batches.countInstances(ids.asset)).toBe(0);
		position.x[0] = 0;
		expect(sample(10.75)).toEqual([10 / 16, 4 / 8]);
		expect(sample(12)).toEqual([1 / 16, 4 / 8]);

		animation.loop[0] = 0;
		expect(sample(12)).toEqual([10 / 16, 4 / 8]);

		animation.speed[0] = -1;
		expect(sample(10.25)).toEqual([1 / 16, 4 / 8]);
		animation.loop[0] = 1;
		expect(sample(10.25)).toEqual([10 / 16, 4 / 8]);

		animation.speed[0] = 0;
		animation.startOffset[0] = 0.5;
		expect(sample(20)).toEqual([7 / 16, 4 / 8]);

		assets.unload(ids.clips.walk);
		expect(sample(20)).toEqual([1 / 16, 1 / 8]);
	});

	it('rejects a sequence that runs off either edge of the decoded texture', async () => {
		fakeSheet();
		using assets = new AssetManager();
		registerRenderAssets(assets, vi.fn(), () => false);
		const sheet = spriteSheet('https://example.test/sheet.png', {
			frameWidth: 4,
			frameHeight: 4
		});
		for (const [row, frames] of [
			[0, 5],
			[2, 1]
		]) {
			const bad = sheet.clips({ walk: { row, frames, fps: 4 } });
			await expect(assets.preload({ bad })).rejects.toThrow('Sprite clip exceeds');
		}
	});
});
