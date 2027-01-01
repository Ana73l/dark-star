import { AssetManager } from '@dark-star/assets';
import { describe, expect, it, vi } from 'vitest';

import {
	ParticleBlend,
	ParticleShape,
	ParticleSpace,
	TextureType,
	curve,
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
		const both = builder.burst(3, { sprite: puff, lifetime: 1, blend: ParticleBlend.Additive }).build();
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
		expect(effect.layers[1]).toMatchObject({ rate: 0, count: 3, blend: ParticleBlend.Additive });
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
			builder.burst(1, { ...layer, attractor: { position: [0, 0, 0], softening: 0, strength: 1 } })
		).toThrow();
		expect(() => range(4, 1)).toThrow();
		expect(() => particleSphere(-1)).toThrow();
		expect(() => particleDisk(0)).toThrow();
		expect(() => particleCone(Math.PI + 1)).toThrow();
		expect(() => curve({ at: 0, value: 0 }, { at: 0, value: 1 }, { at: 1, value: 0 })).toThrow();
		expect(() => curve({ at: 0.1, value: 0 }, { at: 1, value: 0 })).toThrow();
		expect(() => builder.build()).toThrow();
	});
});
