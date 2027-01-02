import { Assets, AssetsPlugin } from '@dark-star/assets/ecs';
import { Entity, EntityCommands, createWorld, query, system, write } from '@dark-star/ecs';
import {
	DirectionalParticleBurst2,
	DirectionalParticleBurst3,
	Graphics,
	Hidden,
	ParticleBurst2,
	ParticleBurst3,
	ParticleEmitter,
	ParticleSort,
	ParticleSpace,
	RenderLayers,
	Tint,
	colorRange,
	mesh,
	overLifetime,
	particleBox,
	range,
	particleEffect,
	sprite,
	spriteSheet
} from '@dark-star/graphics';
import { Position2 } from '@dark-star/transforms2';
import { Position3 } from '@dark-star/transforms3';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ParticleSettings, Render } from '../src';
import { ViewUniformOffset, type ViewFrame } from '../src/graphics/frame';
import { Origin } from '../src/particles/emission';
import { ParticleOrder, advanceOrdered } from '../src/particles/order';
import { PARTICLE_FLOATS, ParticlePage } from '../src/particles/page';
import { ParticleUniforms, Slot } from '../src/particles/uniforms';
import type { Renderer } from '../src/renderer.resource';

const visual = mesh().box().build();
const emitters = query().with(ParticleEmitter).select(write(ParticleEmitter));
const marker = particleEffect().burst(2, { mesh: visual, lifetime: 1 }).build();

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('renderer particle extraction', () => {
	it('orders live particles across page epochs without disturbing birth order or packed tint', async () => {
		const render = Render();
		await using world = await createWorld()
			.addPlugin(AssetsPlugin)
			.addPlugin(Graphics)
			.addPlugin(render)
			.build();
		const runtime = (render.stats(world) as Renderer).particles;
		const smoke = particleEffect()
			.burst(128, { mesh: visual, lifetime: 5, sort: ParticleSort.BackToFront })
			.build();
		const { effect } = await world.resources.get(Assets).preload({ effect: smoke });

		for (let i = 0; i < 2; i++) {
			await world.execute([write(ParticleBurst3)], (events) => {
				events.emit({ effect, x: i, y: 0, z: 0 });
			});
			await world.tick(0.5);
		}

		const pages = runtime.pages;

		expect(pages).toHaveLength(2);
		expect(runtime.hasSorted).toBe(true);

		let next = 0;
		const expected: { row: number; depth: number; birth: number }[] = [];

		for (const page of pages) {
			expect(page.sorted).toBe(true);

			for (let i = 0; i < page.end; i++) {
				const offset = i * PARTICLE_FLOATS;
				const row = next++;
				const depth = ((row * 19) % 37) - 18;
				page.staging[offset] = row;
				page.staging[offset + 2] = depth;
				page.words[offset + 11] = 0xffc0_0000 + row;

				if (i === 4) {
					page.staging[offset + 7] = 0;
				} else {
					expected.push({ row, depth, birth: page.epoch - runtime.now });
				}
			}
		}

		const order = new ParticleOrder();
		const camera = { view: new Float32Array(ViewUniformOffset.Ray + 4) } as ViewFrame;

		for (const direction of [1, -1, 1]) {
			camera.view[ViewUniformOffset.Ray + 2] = direction;

			const count = order.sort(pages, 0, pages.length, camera, runtime.now);

			expect(count).toBe(expected.length);
			expected.sort((a, b) => direction * (b.depth - a.depth) || a.row - b.row);

			const records = order.gather(pages, 0, count, runtime.now);
			const tint = new Uint32Array(records.buffer);

			for (let i = 0; i < count; i++) {
				const offset = i * PARTICLE_FLOATS;

				expect(records[offset]).toBe(expected[i].row);
				expect(records[offset + 3]).toBe(expected[i].birth);
				expect(tint[offset + 11]).toBe(0xffc0_0000 + expected[i].row);
			}
		}

		expect(pages[0].staging[0]).toBe(0);
		expect(pages[1].staging[0]).toBe(128);
		expect(order.sort(pages, 0, pages.length, { ...camera, layers: 0 }, runtime.now)).toBe(0);

		await world.tick(5);

		expect(runtime.hasSorted).toBe(false);
	});

	it('orders small local batches by their current world depth and ignores sorting for 2D views', async () => {
		const render = Render();
		await using world = await createWorld()
			.addPlugin(AssetsPlugin)
			.addPlugin(Graphics)
			.addPlugin(render)
			.build();
		const mist = particleEffect()
			.burst(3, { mesh: visual, lifetime: 3, sort: ParticleSort.BackToFront })
			.build();
		const { effect } = await world.resources.get(Assets).preload({ effect: mist });

		await world.execute([write(ParticleBurst3)], (events) => {
			events.emit({ effect, x: 0, y: 0, z: 0 });
		});
		await world.tick(0);

		const { program } = (render.stats(world) as Renderer).particles.pages[0];
		const origin = new Origin();
		const page = new ParticlePage(program, 3, false, origin);
		page.append(0, 3, origin, 0);

		expect(new ParticlePage(program, 3, true).sorted).toBe(false);

		// Rotate local X onto +Z. One particle overtakes the other two after a second.
		origin.matrix[0] = origin.matrix[10] = 0;
		origin.matrix[2] = 1;
		origin.matrix[8] = -1;
		page.staging[4] = 4;
		page.staging[PARTICLE_FLOATS] = 2;
		page.staging[2 * PARTICLE_FLOATS] = 1;

		const camera = { view: new Float32Array(ViewUniformOffset.Ray + 4) } as ViewFrame;
		camera.view[ViewUniformOffset.Ray + 2] = 1;

		const order = new ParticleOrder();

		expect(order.sort([page], 0, 1, camera, 0)).toBe(3);
		expect(order.gather([page], 0, 3, 0)[0]).toBe(2);
		expect(order.sort([page], 0, 1, camera, 1)).toBe(3);
		expect(order.gather([page], 0, 3, 1)[0]).toBe(0);
		expect(order.gather([page], 1, 2, 1)[0]).toBe(2);
	});

	it('updates ordered forces once and reuses the result for opposing cameras', async () => {
		const render = Render();
		await using world = await createWorld()
			.addPlugin(AssetsPlugin)
			.addPlugin(Graphics)
			.addPlugin(render)
			.build();
		const runtime = (render.stats(world) as Renderer).particles;
		const steam = particleEffect()
			.burst(1, {
				mesh: visual,
				lifetime: 2,
				velocity: { z: 4 },
				drag: 2,
				sort: ParticleSort.BackToFront
			})
			.build();
		const { effect } = await world.resources.get(Assets).preload({ effect: steam });

		await world.execute([write(ParticleBurst3)], (events) => {
			events.emit({ effect, x: 0, y: 0, z: 0 });
		});
		await world.tick(0);
		await world.tick(0.5);

		const page = runtime.pages[0];
		advanceOrdered(page, runtime);

		expect(page.staging[6]).toBe(2);

		const order = new ParticleOrder();
		const camera = { view: new Float32Array(ViewUniformOffset.Ray + 4) } as ViewFrame;

		for (const direction of [1, -1]) {
			camera.view[ViewUniformOffset.Ray + 2] = direction;

			expect(order.sort(runtime.pages, 0, 1, camera, runtime.now)).toBe(1);
			expect(order.gather(runtime.pages, 0, 1, runtime.now)[2]).toBe(1);
		}
	});

	it('keeps ribbon joints continuous across uploads and breaks the strip at a teleport', async () => {
		vi.stubGlobal('fetch', async () => new Response('sprite'));
		vi.stubGlobal('createImageBitmap', async () => ({ width: 8, height: 8, close: vi.fn() }));

		const render = Render();
		await using world = await createWorld()
			.addPlugin(AssetsPlugin)
			.addPlugin(Graphics)
			.addPlugin(render)
			.build();
		const runtime = (render.stats(world) as Renderer).particles;
		const trail = particleEffect()
			.ribbon({
				sprite: sprite('https://example.test/trail.png'),
				lifetime: 2,
				minDistance: 1
			})
			.build();
		const { effect } = await world.resources.get(Assets).preload({ effect: trail });

		await world.execute([EntityCommands, write(ParticleBurst3)], (commands, events) => {
			events.emit({ effect, x: 99, y: 0, z: 0 });
			commands.spawn([Position3, ParticleEmitter], (_, e) => {
				e.effect = effect;
				e.emitting = true;
				e.rateScale = 1;
			});
		});
		await world.tick(0);

		const selection = query()
			.with(Position3, ParticleEmitter)
			.select(write(Position3), write(ParticleEmitter));
		const move = async (x: number, y: number, teleport = false) => {
			await world.execute([selection], (rows) => {
				for (const [, position, emitter] of rows) {
					position.x[0] = x;
					position.y[0] = y;

					if (teleport) {
						emitter.motionRevision[0]++;
					}
				}
			});
			await world.tick(0.25);
		};

		expect(runtime.count).toBe(0);
		await move(3, 0);

		const [history, tips] = runtime.pages;

		expect(runtime.count).toBe(3);
		expect(history.end).toBe(1);
		expect(history.staging[9]).toBe(tips.staging[8]);
		expect(history.staging[7] + history.epoch).toBeCloseTo(1 / 12);

		// Once the first span reaches the GPU, only newly finalized spans are staged.
		history.uploaded = history.end;
		await move(3, 1);

		expect(history.end).toBe(2);
		expect(history.staging[0]).toBe(1);
		expect(history.staging[4]).toBe(2);
		expect(history.staging[9]).toBe(tips.staging[8]);
		expect(tips.staging[9]).toBe(tips.staging[PARTICLE_FLOATS + 8]);
		await move(30, 0, true);

		expect(runtime.count).toBe(4);
		await move(30.25, 0);
		await move(30.5, 0);

		expect(runtime.count).toBe(5);
		expect(tips.staging[2 * PARTICLE_FLOATS]).toBe(30);
		expect(tips.staging[2 * PARTICLE_FLOATS + 4]).toBe(30.5);
		tips.uploaded = tips.end;

		await world.tick(0.25);

		expect(tips.uploaded).toBe(tips.end);
		expect(runtime.count).toBe(5);

		await world.tick(1.75);

		expect(runtime.count).toBe(0);
		expect(runtime.pages).toHaveLength(0);

		// Reuse the drained pages and cross the first page boundary in a single step.
		const distance = history.capacity + 4;
		await move(30.5 + distance, 0);

		expect(runtime.count).toBe(distance);

		const [first, second, head] = runtime.pages;

		expect(first).toBe(history);
		expect(first.end).toBe(first.capacity);

		const last = (first.end - 1) * PARTICLE_FLOATS;

		expect(first.staging[last + 4]).toBe(second.staging[0]);
		expect(first.staging[last + 9]).toBe(second.staging[8]);
		expect(second.end).toBe(2);
		expect(head.end).toBe(2);
		expect(head.staging[PARTICLE_FLOATS + 4]).toBe(30.5 + distance);
	});

	it('limits ribbon segments across sources, follows a fractional last step and skips paused movement', async () => {
		vi.stubGlobal('fetch', async () => new Response('sprite'));
		vi.stubGlobal('createImageBitmap', async () => ({ width: 8, height: 8, close: vi.fn() }));

		const render = Render();
		await using world = await createWorld()
			.addPlugin(AssetsPlugin)
			.addPlugin(Graphics)
			.addPlugin(render)
			.build();
		const runtime = (render.stats(world) as Renderer).particles;
		const trail = particleEffect()
			.ribbon({
				sprite: sprite('https://example.test/trail.png'),
				lifetime: 1,
				minDistance: 1
			})
			.build();
		const { effect } = await world.resources.get(Assets).preload({ effect: trail });

		await world.execute([EntityCommands, write(ParticleSettings)], (commands, settings) => {
			settings.maxParticles = 2;
			commands.spawn(2, [Position2, ParticleEmitter], (position, emitter, index) => {
				position.y = index * 10;
				emitter.effect = effect;
				emitter.emitting = true;
				emitter.rateScale = 1;
			});
		});

		const selection = query().with(Position2, ParticleEmitter).select(write(Position2));
		const step = async (x: number, pause = false) => {
			await world.execute([selection, write(ParticleSettings)], (rows, settings) => {
				settings.paused = pause;

				for (const [count, positions] of rows) {
					positions.x.fill(x, 0, count);
				}
			});
			await world.tick(0.25);
		};

		await world.tick(0);
		await step(0.2);
		await step(0.5);

		expect(runtime.count).toBe(2);

		const page = runtime.pages[0];

		expect(page.end).toBe(2);
		expect(page.staging[4]).toBe(0.5);
		expect(page.staging[PARTICLE_FLOATS + 1]).toBe(10);
		expect(page.staging[PARTICLE_FLOATS + 5]).toBe(10);
		await step(50, true);

		expect(page.staging[4]).toBe(0.5);
		await step(51);

		expect(runtime.count).toBe(2);

		await world.tick(1);
		await step(5000);

		expect(runtime.count).toBe(2);
		expect(page.staging[0]).toBe(51);
		expect(page.staging[4]).toBe(5000);
	});

	it('interpolates distance births and avoids bridging teleports, pauses and hidden movement', async () => {
		const render = Render();
		await using world = await createWorld()
			.addPlugin(AssetsPlugin)
			.addPlugin(Graphics)
			.addPlugin(render)
			.build();
		const stats = render.stats(world) as Renderer;
		const trail = particleEffect().perDistance(2, { mesh: visual, lifetime: 10 }).build();
		const { effect } = await world.resources.get(Assets).preload({ effect: trail });
		let id = 0n;

		await world.execute([EntityCommands], (commands) => {
			commands.spawn([Position3, ParticleEmitter], (_, e) => {
				e.effect = effect;
				e.emitting = true;
				e.rateScale = 1;
			});
		});
		await world.tick(0);

		const selection = query()
			.with(Position3, ParticleEmitter)
			.select(Entity, write(Position3), write(ParticleEmitter));
		const move = async (x: number, teleport = false) => {
			await world.execute([selection], (rows) => {
				for (const [, ids, position, emitter] of rows) {
					id = ids[0];
					position.x[0] = x;

					if (teleport) {
						emitter.motionRevision[0]++;
					}
				}
			});
			await world.tick(1);
		};
		await move(0.25);

		expect(stats.particleCount).toBe(0);
		await move(2.25);

		const page = stats.particles.pages[0];

		expect(stats.particleCount).toBe(4);

		for (let i = 0; i < 4; i++) {
			expect(page.staging[i * PARTICLE_FLOATS]).toBe((i + 1) / 2);
			expect(page.staging[i * PARTICLE_FLOATS + 3]).toBe(-0.875 + i / 4);
		}

		await move(100, true);

		await world.execute([write(ParticleSettings)], (settings) => {
			settings.paused = true;
		});
		await move(200);

		await world.execute([write(ParticleSettings)], (settings) => {
			settings.paused = false;
		});
		await move(200);

		await world.execute([EntityCommands], (commands) => {
			commands.attach(id, Hidden);
		});
		await move(300);

		await world.execute([EntityCommands], (commands) => {
			commands.detach(id, Hidden);
		});
		await move(400);

		expect(stats.particleCount).toBe(4);
		await move(400.5);

		expect(stats.particleCount).toBe(5);
	});

	it('preserves active windows and exact burst boundaries across a long step', async () => {
		const render = Render();
		await using world = await createWorld()
			.addPlugin(AssetsPlugin)
			.addPlugin(Graphics)
			.addPlugin(render)
			.build();
		const stats = render.stats(world) as Renderer;
		const pulse = particleEffect()
			.continuous(4, { mesh: visual, lifetime: 4, delay: 0.25, duration: 0.5 })
			.burst(2, { mesh: visual, lifetime: 4, delay: 0.25 })
			.loop(1)
			.build();
		const { effect } = await world.resources.get(Assets).preload({ effect: pulse });

		await world.execute([EntityCommands], (commands) => {
			commands.spawn([Position2, ParticleEmitter], (_, e) => {
				e.effect = effect;
				e.emitting = true;
				e.rateScale = 1;
			});
		});
		await world.tick(2.25);

		const [continuous, burst] = stats.particles.pages;

		expect(continuous.end).toBe(4);
		expect(burst.end).toBe(6);

		const births = (data: Float32Array, count: number) =>
			Array.from({ length: count }, (_, i) => data[i * PARTICLE_FLOATS + 3]);

		expect(births(continuous.staging, 4)).toEqual([-1.75, -1.5, -0.75, -0.5]);
		expect(births(burst.staging, 6)).toEqual([-2, -2, -1, -1, 0, 0]);

		await world.tick(0);

		expect(stats.particleCount).toBe(10);

		await world.tick(1000);

		expect(stats.particleCount).toBe(16);
	});

	it('repeats seeded attributes across activation, page boundaries and tick subdivisions', async () => {
		const render = Render();
		await using world = await createWorld()
			.addPlugin(AssetsPlugin)
			.addPlugin(Graphics)
			.addPlugin(render)
			.build();
		const stats = render.stats(world) as Renderer;
		const sparks = particleEffect()
			.continuous(256, {
				mesh: visual,
				lifetime: range(1, 2),
				rotation: range(-1, 1),
				angularVelocity: range(-2, 2),
				color: colorRange(0xff0000, 0x00ff00),
				shape: particleBox(2, 4, 6),
				size: overLifetime(1, 0),
				sizeScale: range(1, 3)
			})
			.build();
		const { effect } = await world.resources.get(Assets).preload({ effect: sparks });

		await world.execute([EntityCommands], (commands) => {
			commands.spawn([Position3, ParticleEmitter], (_, e) => {
				e.effect = effect;
				e.emitting = true;
				e.rateScale = 1;
				e.seed = 123;
			});
		});

		const records = () =>
			stats.particles.pages.flatMap((page) => {
				const words = new Uint32Array(page.staging.buffer);

				return Array.from(words.slice(0, page.end * PARTICLE_FLOATS)).filter(
					(_, i) => i % PARTICLE_FLOATS !== 3
				);
			});

		await world.tick(0.25);
		await world.tick(0.75);

		expect(stats.particles.pages).toHaveLength(2);
		expect(stats.particles.hasSorted).toBe(false);

		const first = records();

		expect(stats.particles.pages[0].staging[10]).toBeGreaterThan(1);

		const [[, emitter]] = emitters.resolve(world);
		emitter.emitting[0] = 0;

		await world.tick(2);
		emitter.emitting[0] = 1;

		await world.tick(1);

		expect(records()).toEqual(first);
		emitter.emitting[0] = 0;

		await world.tick(2);
		emitter.seed[0]++;
		emitter.emitting[0] = 1;

		await world.tick(1);

		expect(records()).not.toEqual(first);
	});

	it('rotates delayed bursts from +Y, preserves their pose and consumes each stream once', async () => {
		const render = Render();
		await using world = await createWorld()
			.addPlugin(AssetsPlugin)
			.addPlugin(Graphics)
			.addPlugin(render)
			.build();
		const stats = render.stats(world) as Renderer;
		const splash = particleEffect()
			.burst(1, { mesh: visual, velocity: { y: 3 }, lifetime: 2, delay: 0.5 })
			.loop(1)
			.build();
		const { effect } = await world.resources.get(Assets).preload({ effect: splash });

		await world.execute(
			[write(DirectionalParticleBurst2), write(DirectionalParticleBurst3)],
			(flat, spatial) => {
				flat.emit({ effect, x: 8, directionX: -5 });
				spatial.emit({ effect, x: 1, directionZ: 2 });
				spatial.emit({ effect, x: 2, directionY: -1 });
				spatial.emit({ effect, x: 3 });
			}
		);
		await world.tick(0);

		expect(stats.particleCount).toBe(0);
		expect(DirectionalParticleBurst2.resolve(world).count).toBe(0);
		expect(DirectionalParticleBurst3.resolve(world).count).toBe(0);

		await world.tick(0.75);

		expect(stats.particleCount).toBe(4);

		const [flat, spatial] = stats.particles.pages;

		expect(flat.staging[0]).toBe(8);
		expect(flat.staging[4]).toBe(-3);
		expect(spatial.staging[3]).toBe(-0.25);
		expect(spatial.staging[6]).toBe(3);
		expect(spatial.staging[PARTICLE_FLOATS + 5]).toBe(-3);
		expect(spatial.staging[PARTICLE_FLOATS * 2 + 5]).toBe(3);

		await world.tick(1);

		expect(stats.particleCount).toBe(4);

		await world.tick(0.75);

		expect(stats.particleCount).toBe(0);
	});

	it('keeps delayed launches bounded, freezes their clocks and cancels them when disabled', async () => {
		const render = Render();
		await using world = await createWorld()
			.addPlugin(AssetsPlugin)
			.addPlugin(Graphics)
			.addPlugin(render)
			.build();
		const stats = render.stats(world) as Renderer;
		const marker = particleEffect()
			.burst(1, { mesh: visual, lifetime: 0.25, delay: 1 })
			.build();
		const { effect } = await world.resources.get(Assets).preload({ effect: marker });

		await world.execute(
			[write(ParticleSettings), write(ParticleBurst3)],
			(settings, events) => {
				settings.maxParticles = 1;
				events.emit({ effect, x: 1 });
			}
		);
		await world.tick(0);
		await world.execute([write(ParticleBurst3)], (events) => {
			events.emit({ effect, x: 2 });
		});
		await world.tick(0.5);
		await world.execute([write(ParticleSettings)], (settings) => {
			settings.paused = true;
		});
		await world.tick(10);

		expect(stats.particleCount).toBe(0);

		await world.execute([write(ParticleSettings)], (settings) => {
			settings.paused = false;
		});
		await world.tick(0.5);

		expect(stats.particles.pages[0].staging[0]).toBe(1);

		await world.tick(0.5);

		expect(stats.particleCount).toBe(0);

		await world.execute([write(ParticleBurst3)], (events) => {
			events.emit({ effect, x: 3 });
		});
		await world.tick(0);
		await world.execute([write(ParticleSettings)], (settings) => {
			settings.enabled = false;
		});
		await world.tick(0);
		await world.execute([write(ParticleSettings)], (settings) => {
			settings.enabled = true;
		});
		await world.tick(1);

		expect(stats.particleCount).toBe(0);
	});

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
		const plume = particleEffect().continuous(2048, { mesh: visual, lifetime: 1 }).build();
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
			commands.spawn(
				[Position3, ParticleEmitter, Tint, RenderLayers],
				(p, e, tint, layers) => {
					p.x = 2;
					e.effect = effect;
					e.emitting = true;
					e.rateScale = 0.5;
					tint.r = tint.a = 1;
					layers.mask = 4;
				}
			);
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

		const sheet = spriteSheet('https://example.test/heat.png', {
			frameWidth: 4,
			frameHeight: 4
		});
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
