import { Assets, AssetsPlugin } from '@dark-star/assets/ecs';
import { EntityCommands, createWorld, query, system, write } from '@dark-star/ecs';
import {
	Graphics,
	Hidden,
	ParticleBurst2,
	ParticleBurst3,
	ParticleEmitter,
	ParticleSpace,
	RenderLayers,
	Tint,
	mesh,
	particleEffect,
	spriteSheet
} from '@dark-star/graphics';
import { Position2 } from '@dark-star/transforms2';
import { Position3 } from '@dark-star/transforms3';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ParticleSettings, Render } from '../src';
import { PARTICLE_FLOATS } from '../src/particles/page';
import { ParticleUniforms, Slot } from '../src/particles/uniforms';
import type { Renderer } from '../src/renderer.resource';

const visual = mesh().box().build();
const emitters = query().with(ParticleEmitter).select(write(ParticleEmitter));
const marker = particleEffect().burst(2, { mesh: visual, lifetime: 1 }).build();

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('renderer particle extraction', () => {
	it('groups burst events by effect and dimension, reuses drained slots and consumes each stream once', async () => {
		const render = Render();
		await using world = await createWorld()
			.addPlugin(AssetsPlugin)
			.addPlugin(Graphics)
			.addPlugin(render)
			.build();
		const stats = render.stats(world) as Renderer;
		const { effect } = await world.resources.get(Assets).preload({ effect: marker });
		await world.execute([write(ParticleBurst3), write(ParticleBurst2)], (spatial, flat) => {
			spatial.emit({ effect, x: 7, y: 8, z: 9 });
			spatial.emit({ effect, x: 3, y: 4, z: 5 });
			flat.emit({ effect, x: 2, y: 1 });
			flat.emit({ effect: 0 });
		});
		await world.tick(0);
		expect(stats.particleCount).toBe(6);
		expect(stats.particles.pages).toHaveLength(2);
		const page = stats.particles.pages.find((page) => !page.flat)!;
		expect(page.end).toBe(4);
		expect(Array.from(page.staging.slice(0, 3))).toEqual([7, 8, 9]);
		expect(page.staging[2 * PARTICLE_FLOATS]).toBe(3);
		expect(page.visible(new Float32Array([1, 0, 0, -100]))).toBe(false);
		expect(page.visible(new Float32Array([-1, 0, 0, 3]))).toBe(true);
		const flat = stats.particles.pages.find((page) => page.flat)!;
		const clip = new Float32Array(16);
		clip[1] = -1;
		clip[4] = 1;
		clip[13] = 2;
		expect(flat.visible2(clip)).toBe(true);
		clip[13] = 100;
		expect(flat.visible2(clip)).toBe(false);
		expect(ParticleBurst3.resolve(world).count).toBe(0);
		expect(ParticleBurst2.resolve(world).count).toBe(0);
		await world.tick(0.5);
		expect(stats.particleCount).toBe(6);
		await world.tick(0.5);
		expect(stats.particleCount).toBe(0);
		await world.execute([write(ParticleBurst3)], (bursts) => {
			bursts.emit({ effect, x: 12 });
		});
		await world.tick(0);
		expect(stats.particles.pages[0]).toBe(page);
		expect(page.staging[0]).toBe(12);
		expect(page.epoch).toBe(1);
	});

	it('bounds storage during sustained emission and releases the idle pages', async () => {
		const render = Render();
		await using world = await createWorld()
			.addPlugin(AssetsPlugin)
			.addPlugin(Graphics)
			.addPlugin(render)
			.build();
		const stats = render.stats(world) as Renderer;
		const plume = particleEffect()
			.continuous(2048, { mesh: visual, lifetime: 1 })
			.build();
		const { effect } = await world.resources.get(Assets).preload({ effect: plume });
		await world.execute([EntityCommands], (commands) => {
			commands.spawn([Position3, ParticleEmitter], (_, source) => {
				source.effect = effect;
				source.emitting = true;
				source.rateScale = 1;
			});
		});

		const allocations = new Set();
		for (let tick = 0; tick < 160; tick++) {
			await world.tick(1 / 8);
			expect(stats.particleCount).toBe(Math.min(tick + 1, 8) * 256);
			for (const page of stats.particles.pages) {
				allocations.add(page);
			}
		}
		expect(allocations.size).toBeLessThanOrEqual(8);
		const [[, source]] = emitters.resolve(world);
		source.emitting[0] = 0;
		const release = vi.fn();
		for (const page of stats.particles.pages) {
			page.storage = { [Symbol.dispose]: release };
		}
		const occupied = stats.particles.pages.length;
		await world.tick(1);
		expect(stats.particleCount).toBe(0);
		await world.tick(2);
		expect(release).toHaveBeenCalledTimes(occupied);
	});

	it('honors fractional rate, starts a burst once per activation and tracks local transforms', async () => {
		const render = Render();
		await using world = await createWorld()
			.addPlugin(AssetsPlugin)
			.addPlugin(Graphics)
			.addPlugin(render)
			.build();
		const stats = render.stats(world) as Renderer;
		const trail = particleEffect()
			.continuous(4, { mesh: visual, lifetime: 3 })
			.burst(1, { mesh: visual, lifetime: 3, space: ParticleSpace.Local, drag: 1 })
			.build();
		const { effect } = await world.resources.get(Assets).preload({ effect: trail });
		await world.execute([EntityCommands], (commands) => {
			commands.spawn([Position3, ParticleEmitter, Tint, RenderLayers], (p, e, tint, layers) => {
				p.x = 2;
				e.effect = effect;
				e.emitting = true;
				e.rateScale = 0.5;
				tint.r = tint.a = 1;
				layers.mask = 4;
			});
		});
		await world.tick(0.25);
		expect(stats.particleCount).toBe(1);
		const local = stats.particles.pages[0];
		expect(local.program.stateful).toBe(true);
		expect(local.local?.matrix[12]).toBe(2);
		expect(local.local?.mask).toBe(4);
		expect(local.staging[0]).toBe(0);
		await world.tick(0.25);
		expect(stats.particleCount).toBe(2);
		const fixed = stats.particles.pages.find((page) => !page.local)!;
		expect(fixed.staging[0]).toBe(2);
		expect(fixed.mask).toBe(4);
		const positions = query().with(Position3).select(write(Position3));
		const [[, position]] = positions.resolve(world);
		const [[, emitter]] = emitters.resolve(world);
		position.x[0] = 15;
		emitter.emitting[0] = 0;
		await world.tick(1);
		expect(local.local?.matrix[12]).toBe(15);
		expect(fixed.staging[0]).toBe(2);
		expect(stats.particleCount).toBe(2);
		emitter.emitting[0] = 1;
		await world.tick(0);
		expect(stats.particleCount).toBe(3);
	});

	it('consumes same-tick requests under a global budget, pauses time, drops overflow and clears disabled effects', async () => {
		const render = Render();
		let effect = 0;
		const producer = system([write(ParticleBurst3)], (bursts) => {
			bursts.emit({ effect });
		});
		await using world = await createWorld()
			.addPlugin(AssetsPlugin)
			.addPlugin(Graphics)
			.addPlugin(render)
			.registerSystem(producer)
			.build();
		const stats = render.stats(world);
		effect = (await world.resources.get(Assets).preload({ marker })).marker;
		await world.execute([write(ParticleSettings)], (settings) => {
			settings.maxParticles = 3;
		});
		await world.tick(0);
		expect(stats.particleCount).toBe(2);
		await world.tick(0);
		expect(stats.particleCount).toBe(3);
		await world.execute([write(ParticleSettings)], (settings) => {
			settings.paused = true;
		});
		await world.tick(5);
		expect(stats.particleCount).toBe(3);
		await world.execute([write(ParticleSettings)], (settings) => {
			settings.paused = false;
			settings.emissionScale = 0.5;
		});
		await world.tick(1);
		expect(stats.particleCount).toBe(1);
		await world.execute([write(ParticleSettings)], (settings) => {
			settings.enabled = false;
		});
		await world.tick(0);
		expect(stats.particleCount).toBe(0);
		expect(ParticleBurst3.resolve(world).count).toBe(0);
	});

	it('filters hidden sources, keeps sheet animation per birth and releases device storage when an asset unloads', async () => {
		vi.stubGlobal('fetch', async () => new Response('sprite'));
		vi.stubGlobal('createImageBitmap', async () => ({ width: 16, height: 8, close: vi.fn() }));
		const sheet = spriteSheet('https://example.test/heat.png', { frameWidth: 4, frameHeight: 4 });
		const { clips } = sheet.clips({ burn: { row: 1, frames: 4, fps: 12 } });
		const fire = particleEffect().burst(1, { clip: clips.burn, lifetime: 3 }).build();
		const render = Render();
		await using world = await createWorld()
			.addPlugin(AssetsPlugin)
			.addPlugin(Graphics)
			.addPlugin(render)
			.build();
		const stats = render.stats(world) as Renderer;
		const assets = world.resources.get(Assets);
		const { effect } = await assets.preload({ effect: fire });
		await world.execute([EntityCommands], (commands) => {
			commands.spawn([Position2, ParticleEmitter, Hidden], (_, emitter) => {
				emitter.effect = effect;
				emitter.emitting = true;
			});
			commands.spawn([Position2, ParticleEmitter], (_, emitter) => {
				emitter.effect = effect;
				emitter.emitting = true;
			});
		});
		await world.tick(0);
		expect(stats.particleCount).toBe(1);
		const page = stats.particles.pages[0];
		expect(page.flat).toBe(true);
		const uniforms = new ParticleUniforms();
		uniforms.layer(page, stats.particles);
		uniforms.surface(page.program.surfaces[0]);
		expect(uniforms.data[Slot.Region * 4 + 1]).toBe(0.5 + 0.5 / 8);
		expect(uniforms.data[Slot.Time * 4 + 2]).toBe(4);
		expect(uniforms.data[Slot.Pivot * 4 + 3]).toBe(0.25);
		const dispose = vi.fn();
		page.storage = { [Symbol.dispose]: dispose };
		assets.unload(effect);
		await world.tick(0);
		expect(stats.particleCount).toBe(0);
		expect(dispose).toHaveBeenCalledOnce();
	});
});
