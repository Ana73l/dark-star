import { AssetManager } from '@dark-star/assets';
import { describe, expect, it, vi } from 'vitest';

import {
	ParticleAlignment,
	ParticleBlend,
	ParticleShape,
	ParticleSort,
	ParticleSpace,
	TextureType,
	colorRange,
	curve,
	gradient,
	mesh,
	overLifetime,
	particleBox,
	particleCone,
	particleDisk,
	particleEffect,
	particleSphere,
	range,
	registerGraphicsLoaders,
	sprite,
	spriteSheet
} from '../src';

describe('particle effect descriptors', () => {
	it('loads a ribbon as a world-space strip with its own spacing and fixed lifetime', async () => {
		using assets = new AssetManager();
		const stores = registerGraphicsLoaders(assets);
		const load = vi.fn(() => ({}));
		assets.addLoader(TextureType, { load });

		const image = sprite('trail.png');
		const options = { sprite: image, lifetime: 0.6 };
		const ribbon = particleEffect()
			.ribbon({
				...options,
				width: overLifetime(0.3, 0),
				minDistance: 0.05,
				blend: ParticleBlend.Additive
			})
			.ribbon(options)
			.perDistance(1, options)
			.build();
		const ids = await assets.preload({ ribbon });
		const layers = stores.particleEffects.get(ids.ribbon)!.layers;

		expect(load).toHaveBeenCalledTimes(1);
		expect(layers[0]).toMatchObject({
			lifetime: { min: 0.6, max: 0.6 },
			space: ParticleSpace.World,
			blend: ParticleBlend.Additive,
			minDistance: 0.05,
			size: overLifetime(0.3, 0)
		});
		expect(layers[1].minDistance).toBe(0.1);
		expect(layers[2].minDistance).toBe(0);
		expect(Object.isFrozen(layers[0])).toBe(true);

		for (const value of [0, -1, Infinity, NaN]) {
			expect(() => particleEffect().ribbon({ ...options, minDistance: value })).toThrow();
			expect(() => particleEffect().ribbon({ ...options, lifetime: value })).toThrow();
		}

		expect(() => particleEffect().ribbon({ ...options, width: -1 })).toThrow();
	});

	it('opts each layer into scene depth, environment and camera ordering independently', async () => {
		using assets = new AssetManager();
		const stores = registerGraphicsLoaders(assets);
		const layer = { mesh: mesh().box().build(), lifetime: 1 };
		const smoke = particleEffect()
			.burst(1, layer)
			.burst(1, {
				...layer,
				softDistance: 0.4,
				fog: true,
				receiveShadows: true,
				sort: ParticleSort.BackToFront
			})
			.build();
		const ids = await assets.preload({ smoke });
		const effect = stores.particleEffects.get(ids.smoke)!;

		expect(effect.layers[0]).toMatchObject({
			softDistance: 0,
			fog: false,
			receiveShadows: false,
			sort: ParticleSort.Submission
		});
		expect(effect.layers[1]).toMatchObject({
			softDistance: 0.4,
			fog: true,
			receiveShadows: true,
			sort: ParticleSort.BackToFront
		});

		for (const softDistance of [-1, Number.NaN, Infinity]) {
			expect(() => particleEffect().burst(1, { ...layer, softDistance })).toThrow();
		}

		expect(() => particleEffect().burst(1, { ...layer, sort: 42 as ParticleSort })).toThrow();
		expect(() =>
			particleEffect().burst(1, {
				...layer,
				blend: ParticleBlend.Additive,
				sort: ParticleSort.BackToFront
			})
		).toThrow();
	});

	it('snapshots distance and time windows, linear color stops and per-birth ranges', async () => {
		using assets = new AssetManager();
		const stores = registerGraphicsLoaders(assets);
		assets.addLoader(TextureType, { load: () => ({}) });

		const spark = sprite('spark.png');
		const middle: [number, number, number] = [1, 0.25, 0];
		const colors = gradient(
			{ at: 0, value: 0xffffff },
			{ at: 0.4, value: middle },
			{ at: 1, value: 0 }
		);
		middle[1] = 0;

		const trail = particleEffect()
			.perDistance(2, {
				sprite: spark,
				lifetime: 1,
				delay: 0.5,
				duration: 1,
				size: range(1, 2),
				color: colors,
				alignment: ParticleAlignment.Velocity,
				stretch: 0.1
			})
			.burst(3, { sprite: spark, lifetime: 1, color: colorRange(0xff0000, 0x0000ff) })
			.loop(3)
			.build();
		const ids = await assets.preload({ trail });
		const effect = stores.particleEffects.get(ids.trail)!;

		expect(effect.period).toBe(3);
		expect(effect.layers[0]).toMatchObject({
			perDistance: true,
			rate: 2,
			delay: 0.5,
			duration: 1,
			sizeRange: { min: 1, max: 2 },
			alignment: ParticleAlignment.Velocity,
			stretch: 0.1
		});

		const stops = effect.layers[0].gradient!.stops;

		expect(stops[1].value).toEqual([1, 0.25, 0, 1]);
		expect(Object.isFrozen(stops[1].value)).toBe(true);
		expect(effect.layers[1].colorRange).toEqual({ from: [1, 0, 0, 1], to: [0, 0, 1, 1] });
	});

	it('rejects invalid windows, gradients and billboard-only settings on meshes', () => {
		const layer = { mesh: mesh().box().build(), lifetime: 1 };

		expect(() => particleEffect().loop(0)).toThrow();
		expect(() => particleEffect().perDistance(-1, layer)).toThrow();
		expect(() => particleEffect().continuous(1, { ...layer, duration: 0 })).toThrow();
		expect(() => particleEffect().burst(1, { ...layer, duration: 1 })).toThrow();
		expect(() =>
			particleEffect()
				.burst(1, { ...layer, delay: 2 })
				.loop(2)
				.build()
		).toThrow();
		expect(() => particleEffect().burst(1, { ...layer, stretch: 1 })).toThrow();
		expect(() =>
			particleEffect().burst(1, { ...layer, alignment: ParticleAlignment.Velocity })
		).toThrow();
		expect(() => particleEffect().burst(1, { ...layer, sizeScale: range(-1, 0) })).toThrow();
		expect(() => gradient({ at: 0, value: 0 }, { at: 0.5, value: 0 })).toThrow();
		expect(() =>
			gradient({ at: 0, value: 0 }, { at: 0, value: 0 }, { at: 1, value: 1 })
		).toThrow();
	});

	it('captures a layer snapshot and shares dependencies when two layers reference the same sprite', async () => {
		using assets = new AssetManager();
		const stores = registerGraphicsLoaders(assets);
		const load = vi.fn(() => ({}));
		assets.addLoader(TextureType, { load });

		const puff = sprite('smoke.png');
		const speed = { min: 1, max: 2 };
		const color: [number, number, number, number] = [1, 0.5, 0, 0.25];
		const start = { at: 0, value: 1 };
		const builder = particleEffect().continuous(25, {
			sprite: puff,
			lifetime: range(1, 3),
			speed,
			color,
			space: ParticleSpace.Local,
			size: curve(start, { at: 1, value: 4 })
		});
		const single = builder.build();
		const both = builder
			.burst(3, { sprite: puff, lifetime: 1, blend: ParticleBlend.Additive })
			.build();
		start.value = speed.min = color[0] = 0;

		expect(load).not.toHaveBeenCalled();

		const ids = await assets.preload({ single, both });
		const effect = stores.particleEffects.get(ids.both)!;

		expect(stores.particleEffects.get(ids.single)!.layers).toHaveLength(1);
		expect(effect.layers).toHaveLength(2);
		expect(effect.layers[0]).toMatchObject({
			rate: 25,
			count: 0,
			lifetime: { min: 1, max: 3 },
			speed: { min: 1, max: 2 },
			color: [1, 0.5, 0, 0.25],
			space: ParticleSpace.Local,
			size: overLifetime(1, 4)
		});
		expect(effect.layers[1]).toMatchObject({
			rate: 0,
			count: 3,
			blend: ParticleBlend.Additive
		});
		expect(effect.visuals[0]).toBe(effect.visuals[1]);
		expect(load).toHaveBeenCalledOnce();
		expect(Object.isFrozen(effect.layers[0].velocity)).toBe(true);
	});

	it('retains individual clip and mesh assets with their own dimensions and forces', async () => {
		using assets = new AssetManager();
		const { particleEffects, meshes } = registerGraphicsLoaders(assets);
		assets.addLoader(TextureType, { load: () => ({}) });

		const sheet = spriteSheet('fire.png', { frameWidth: 16, frameHeight: 16 });
		const { clips } = sheet.clips({ burn: { row: 0, frames: 4, fps: 12 } });
		const fire = particleEffect()
			.continuous(4, { clip: clips.burn, lifetime: 2, shape: particleBox(2, 1) })
			.burst(3, { mesh: mesh().box().build(), lifetime: 1, shape: particleCone(0), drag: 1 })
			.build();
		const ids = await assets.preload({ fire });
		const effect = particleEffects.get(ids.fire)!;

		expect(effect.layers[0].shape).toEqual({ kind: ParticleShape.Box, x: 2, y: 1, z: 0 });
		expect(effect.layers[1].drag).toBe(1);
		expect(meshes.get(effect.visuals[1])?.parts).toHaveLength(1);
	});

	it('rejects invalid counts, incompatible visuals, invalid curves and nonfinite or unsafe motion', () => {
		const layer = { sprite: sprite('spark.png'), lifetime: 1 };
		const builder = particleEffect();

		expect(() => builder.build()).toThrow();
		expect(() => builder.continuous(0, layer)).toThrow();
		expect(() => builder.burst(1.5, layer)).toThrow();

		// @ts-expect-error JavaScript callers must still supply a visual.
		expect(() => builder.burst(1, { lifetime: 1 })).toThrow();

		// @ts-expect-error An emission layer cannot use two visuals.
		expect(() => builder.burst(1, { ...layer, mesh: mesh().box().build() })).toThrow();
		expect(() => builder.burst(1, { ...layer, lifetime: range(0, 1) })).toThrow();
		expect(() => builder.burst(1, { ...layer, opacity: 1.1 })).toThrow();
		expect(() => builder.burst(1, { ...layer, drag: -1 })).toThrow();
		expect(() => builder.burst(1, { ...layer, size: -1 })).toThrow();
		expect(() => builder.burst(1, { ...layer, velocity: { x: Infinity } })).toThrow();
		expect(() =>
			builder.burst(1, {
				...layer,
				attractor: { position: [0, 0, 0], softening: 0, strength: 1 }
			})
		).toThrow();
		expect(() => range(4, 1)).toThrow();
		expect(() => particleSphere(-1)).toThrow();
		expect(() => particleDisk(0)).toThrow();
		expect(() => particleCone(Math.PI + 1)).toThrow();
		expect(() =>
			curve({ at: 0, value: 0 }, { at: 0, value: 1 }, { at: 1, value: 0 })
		).toThrow();
		expect(() => curve({ at: 0.1, value: 0 }, { at: 1, value: 0 })).toThrow();
		expect(() => builder.build()).toThrow();
	});
});
