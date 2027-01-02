import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';
import { chromium } from 'playwright';

const app = `
import { Assets, AssetsPlugin } from '@dark-star/assets/ecs';
import { createWorld, Entity, EntityCommands, query, write } from '@dark-star/ecs';
import {
	ActiveCamera, CameraViewport, Fog3, FogMode, Graphics, Mesh, ParticleBlend, ParticleEmitter, ParticleSort, PerspectiveCamera3,
	DirectionalLight3, Light3, LightShadow3, ShadowCaster3, ShadowReceiver3, OrthographicCamera2, OrthographicCamera3, ParticleBurst2, ParticleBurst3,
	DirectionalParticleBurst2, ParticleAlignment, gradient, box, mesh, particleEffect, spriteSheet, unlit
} from '@dark-star/graphics';
import { Position2, Transforms2 } from '@dark-star/transforms2';
import { Position3, Rotation3, Transforms3 } from '@dark-star/transforms3';
import { Render, RenderBackend } from './src/index.ts';
import { verifyParticleOrder } from './tests/particle-order.browser.mjs';

const canvas = document.querySelector('canvas');
const backend = new URL(location.href).searchParams.get('backend');
if (backend === 'WebGPU') {
	await verifyParticleOrder();
}
const renderer = Render({ canvas, backend: RenderBackend[backend], clearColor: [0, 0, 0] });
const world = await createWorld()
	.addPlugin(AssetsPlugin)
	.addPlugin(Transforms2)
	.addPlugin(Transforms3)
	.addPlugin(Graphics)
	.addPlugin(renderer)
	.build();

const paint = new OffscreenCanvas(2, 1).getContext('2d');
paint.fillStyle = 'red';
paint.fillRect(0, 0, 1, 1);
paint.fillStyle = 'lime';
paint.fillRect(1, 0, 1, 1);
const url = URL.createObjectURL(await paint.canvas.convertToBlob());
const sheet = spriteSheet(url, { frameWidth: 1, frameHeight: 1 });
const { clips } = sheet.clips({ burn: { row: 0, frames: 2, fps: 2 } });
const cube = mesh().add(box(), unlit({ color: 0x0000ff })).build();
const red = { sprite: sheet.frame(0, 0), lifetime: 1 };
const ids = await world.resources.get(Assets).preload({
	black: mesh().add(box(), unlit({ color: 0 })).build(),
	ribbon3: particleEffect().ribbon({
		...red, width: 0.5, minDistance: 0.5, softDistance: 0.1,
		color: gradient({ at: 0, value: 0xffffff }, { at: 1, value: 0xff0000 })
	}).build(),
	ribbon2: particleEffect().ribbon({
		sprite: sheet.frame(1, 0), width: 0.5, lifetime: 1, minDistance: 1, blend: ParticleBlend.Additive
	}).build(),
	soft: particleEffect().burst(1, { ...red, softDistance: 1 }).build(),
	fog: particleEffect().burst(1, { ...red, fog: true }).build(),
	glow: particleEffect().burst(1, { ...red, fog: true, blend: ParticleBlend.Additive }).build(),
	overlay: particleEffect()
		.burst(1, { ...red, fog: true, softDistance: 1, receiveShadows: true, sort: ParticleSort.BackToFront })
		.build(),
	shadow: particleEffect().burst(1, { ...red, receiveShadows: true }).build(),
	sorted: particleEffect()
		.burst(1, { clip: clips.burn, lifetime: 1, softDistance: 0.1, sort: ParticleSort.BackToFront })
		.build(),
	streak: particleEffect()
		.burst(1, {
			sprite: sheet.frame(1, 0), velocity: { y: 2 }, lifetime: 1, size: 0.25,
			alignment: ParticleAlignment.Velocity, stretch: 1,
			color: gradient({ at: 0, value: 0 }, { at: 0.5, value: 0xffffff }, { at: 1, value: 0 })
		})
		.build(),
	delayed: particleEffect()
		.burst(1, { sprite: sheet.frame(0, 0), lifetime: 1, size: 0.25, delay: 0.25, drag: 4, velocity: { x: 8 } })
		.build(),
	free: particleEffect().burst(1, { sprite: sheet.frame(0, 0), velocity: { x: 2 }, lifetime: 1 }).build(),
	drag: particleEffect().burst(1, { sprite: sheet.frame(1, 0), velocity: { x: 4 }, drag: 2, lifetime: 1 }).build(),
	atlas: particleEffect().burst(1, { clip: clips.burn, lifetime: 1 }).build(),
	debris: particleEffect().burst(1, { mesh: cube, lifetime: 1, sort: ParticleSort.BackToFront }).build(),
	stream: particleEffect().burst(128, {
		sprite: sheet.frame(1, 0), velocity: { x: 4 }, drag: 2, lifetime: 2, sort: ParticleSort.BackToFront
	}).build()
});

await world.execute([EntityCommands, write(ParticleBurst3), write(ParticleBurst2)], (commands, spatial, flat) => {
	commands.spawn([ActiveCamera, Position2, OrthographicCamera2], (_, camera) => {
		camera.height = 4;
	});
	commands.spawn([ActiveCamera, Position3, Rotation3, OrthographicCamera3], (p, q, camera) => {
		p.z = 4;
		q.w = 1;
		camera.height = 4;
		camera.near = 0.1;
		camera.far = 10;
	});
	spatial.emit({ effect: ids.free, x: -3, y: 1, z: 0 });
	spatial.emit({ effect: ids.drag, x: 0, y: 1, z: 0 });
	spatial.emit({ effect: ids.debris, x: 2, y: -1, z: 0 });
	flat.emit({ effect: ids.atlas, x: -2, y: -1 });
});

window.step = async (delta) => {
	await new Promise(requestAnimationFrame);
	await world.tick(delta);
	return renderer.stats(world).particleCount;
};

window.launch = () => world.execute([write(DirectionalParticleBurst2), write(ParticleBurst3)], (flat, spatial) => {
	flat.emit({ effect: ids.streak, x: -1, y: -1, directionX: 2, directionY: 0 });
	spatial.emit({ effect: ids.delayed, x: 0, y: 1, z: 0 });
});

window.spawn = () => world.execute([write(ParticleBurst3)], (bursts) => {
	bursts.emit({ effect: ids.drag, x: -3, y: 1, z: 0 });
});

const cameras = query().with(ActiveCamera, Position3).select(Entity);
window.environment = () => world.execute(
	[cameras, EntityCommands, write(ParticleBurst3), write(ParticleBurst2)],
	(views, commands, bursts, flat) => {
		for (const [, ids] of views) {
			commands.attach(ids[0], Fog3, { mode: FogMode.Linear, start: 0, end: 2, b: 1 });
		}
		commands.spawn([Mesh, Position3, ShadowReceiver3], (part, position) => {
			part.asset = ids.black;
			position.x = -2;
			position.y = 1;
		});
		commands.spawn([Mesh, Position3, ShadowCaster3], (part, position) => {
			part.asset = ids.black;
			position.x = 2;
			position.y = -1;
			position.z = 2;
		});
		commands.spawn([DirectionalLight3, Light3, Rotation3, LightShadow3], (light, rotation, shadow) => {
			light.r = light.g = light.b = 1;
			light.intensity = 4;
			rotation.y = Math.sin(Math.PI / 8);
			rotation.w = Math.cos(Math.PI / 8);
			shadow.mapSize = 512;
			shadow.depthBias = 0.0005;
		});
		bursts.emit({ effect: ids.soft, x: -2, y: 1, z: 1 });
		bursts.emit({ effect: ids.soft, x: 0, y: 1, z: 1 });
		bursts.emit({ effect: ids.fog, x: 2, y: 1, z: 0 });
		bursts.emit({ effect: ids.shadow, x: 0, y: -1, z: 0 });
		bursts.emit({ effect: ids.shadow, x: -2, y: -1, z: 0 });
		bursts.emit({ effect: ids.glow, x: 3, y: -1, z: 0 });
		flat.emit({ effect: ids.overlay, x: -3, y: 0 });
	}
);

window.blockersReady = () => renderer.stats(world).countInstances(ids.black) === 2;
window.perspective = () => world.execute([cameras, EntityCommands], (views, commands) => {
	for (const [, ids] of views) {
		commands.detach(ids[0], OrthographicCamera3);
		commands.attach(ids[0], PerspectiveCamera3, { near: 0.1, far: 10, fovY: 2 * Math.atan(2 / 3) });
	}
});

window.oppositeViews = () => world.execute([cameras, EntityCommands, write(ParticleBurst3)], (views, commands, bursts) => {
	for (const [, ids] of views) {
		commands.detach(ids[0], ActiveCamera);
	}
	for (let side = 0; side < 2; side++) {
		commands.spawn(
			[ActiveCamera, CameraViewport, Position3, Rotation3, OrthographicCamera3],
			(viewport, position, rotation, lens) => {
				viewport.x = side * 0.5;
				viewport.width = 0.5;
				viewport.height = 1;
				viewport.order = side;
				position.z = side ? -4 : 4;
				rotation.w = 1 - side;
				rotation.y = side;
				lens.height = 4;
				lens.near = 0.1;
				lens.far = 10;
			}
		);
	}
	bursts.emit({ effect: ids.sorted, x: 0, y: 0, z: 1 });
});
window.behind = () => world.execute([write(ParticleBurst3)], (bursts) => {
	bursts.emit({ effect: ids.sorted, x: 0, y: 0, z: -1 });
});
window.stream = () => world.execute([write(ParticleBurst3)], (bursts) => {
	bursts.emit({ effect: ids.stream, x: -1, y: 0, z: 0 });
});

window.trails = () => world.execute([EntityCommands], (commands) => {
	for (const position of [Position2, Position3]) {
		commands.spawn([position, ParticleEmitter], (p, emitter) => {
			p.x = -1.5;
			p.y = position === Position2 ? -0.75 : 0.75;
			emitter.effect = position === Position2 ? ids.ribbon2 : ids.ribbon3;
			emitter.rateScale = 1;
			emitter.emitting = true;
		});
	}
});
const trails = [Position2, Position3].map(position =>
	query().with(position, ParticleEmitter).select(Entity, write(position))
);
window.moveTrails = (remove) => world.execute([EntityCommands, ...trails], (commands, ...queries) => {
	for (const rows of queries) {
		for (const [count, entities, positions] of rows) {
			for (let i = 0; i < count; i++) {
				if (remove) {
					commands.destroy(entities[i]);
				} else {
					positions.x[i] = 1.5;
				}
			}
		}
	}
});

window.dispose = async () => {
	await world.dispose();
	URL.revokeObjectURL(url);
};
`;

const bundle = await build({
	stdin: { contents: app, resolveDir: fileURLToPath(new URL('../', import.meta.url)) },
	bundle: true,
	write: false,
	format: 'esm',
	platform: 'browser',
	tsconfigRaw: { compilerOptions: {} }
});

const browser = await chromium.launch({
	executablePath: process.env.DARK_STAR_TEST_BROWSER,
	args: ['--enable-unsafe-webgpu', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']
});

try {
	for (const backend of ['WebGL2', 'WebGPU']) {
		const page = await browser.newPage({ viewport: { width: 128, height: 64 } });
		const errors = [];
		page.on('pageerror', (error) => errors.push(error.message));
		page.on('console', (message) => {
			if (message.type() === 'error' || message.text().includes('GPUValidationError')) {
				errors.push(message.text());
			}
		});
		await page.route('http://localhost:47295/**', (route) =>
			route.fulfill({
				contentType: 'text/html',
				body: '<body style="margin:0"><canvas width="128" height="64"></canvas></body>'
			})
		);
		await page.goto('http://localhost:47295/?backend=' + backend);
		await page.addScriptTag({ type: 'module', content: bundle.outputFiles[0].text });
		await page
			.waitForFunction(() => window.step !== undefined, null, { timeout: 10000 })
			.catch((error) => {
				throw new Error(errors.join('\n') || error.message);
			});

		const check = async (name, pixels) => {
			const stats = await page.evaluate((name) => window.step(name), name);
			const image = (await page.screenshot()).toString('base64');
			const actual = await page.evaluate(
				async ({ image, pixels }) => {
					const picture = new Image();
					picture.src = 'data:image/png;base64,' + image;
					await picture.decode();

					const context = new OffscreenCanvas(128, 64).getContext('2d');
					context.drawImage(picture, 0, 0);

					return pixels.map(([x, y]) =>
						[...context.getImageData(x, y, 1, 1).data].slice(0, 3)
					);
				},
				{ image, pixels }
			);

			assert.deepEqual(errors, []);

			for (const [i, [x, y, ...expected]] of pixels.entries()) {
				assert.ok(
					actual[i].every((v, j) => Math.abs(v - expected[j]) <= 3),
					backend +
						' ' +
						name +
						' at ' +
						[x, y] +
						' got ' +
						actual[i] +
						', expected ' +
						expected
				);
			}

			return stats;
		};

		// Each world unit covers 16 pixels. Check the edges of the atlas cell too.
		assert.equal(
			await check(0, [
				[16, 16, 255, 0, 0],
				[64, 16, 0, 255, 0],
				[38, 48, 255, 0, 0],
				[96, 48, 0, 0, 255]
			]),
			4
		);

		// Drag halves the initial velocity for this step. A second birth starts at age zero.
		await page.evaluate(() => window.spawn());
		assert.equal(
			await check(0.5, [
				[16, 16, 0, 255, 0],
				[32, 16, 255, 0, 0],
				[64, 16, 0, 0, 0],
				[80, 16, 0, 255, 0],
				[26, 48, 0, 255, 0],
				[96, 48, 0, 0, 255]
			]),
			5
		);

		// Retiring the first birth leaves a nonzero offset in the simulation and draw buffers.
		assert.equal(
			await check(0.5, [
				[16, 16, 0, 0, 0],
				[32, 16, 0, 255, 0],
				[32, 48, 0, 0, 0],
				[96, 48, 0, 0, 0]
			]),
			1
		);
		assert.equal(await check(0.5, [[32, 16, 0, 0, 0]]), 0);

		// The streak grows along +X. The delayed red particle sees only 0.25 seconds of drag.
		await page.evaluate(() => window.launch());
		assert.equal(await check(0, [[48, 48, 0, 0, 0]]), 1);
		assert.equal(
			await check(0.5, [
				[49, 48, 0, 255, 0],
				[79, 48, 0, 255, 0],
				[64, 42, 0, 0, 0],
				[80, 16, 255, 0, 0],
				[64, 16, 0, 0, 0]
			]),
			2
		);
		await check(1, []);
		await page.evaluate(() => window.environment());
		await page.evaluate(async () => {
			for (let i = 0; i < 60 && !window.blockersReady(); i++) {
				await window.step(0);
			}
		});
		await check(0, [
			[32, 16, 188, 0, 188],
			[64, 16, 255, 0, 0],
			[96, 16, 0, 0, 255],
			[64, 48, 0, 0, 0],
			[32, 48, 255, 0, 0],
			// Fog removes additive light without painting the fog color into the background.
			[112, 48, 0, 0, 0],
			// The same environment options leave the 2D overlay unaffected.
			[16, 32, 255, 0, 0]
		]);
		await page.evaluate(() => window.perspective());
		await check(0, [[32, 16, 188, 0, 188]]);
		await check(1, []);

		// The older green frame is nearer the left camera. The right camera sees the red birth first.
		await page.evaluate(() => window.oppositeViews());
		await check(0, [[32, 32, 255, 0, 0]]);
		await page.evaluate(() => window.behind());
		await check(0.5, [
			[32, 32, 0, 255, 0],
			[96, 32, 255, 0, 0]
		]);

		// Fill the first page, advance it, then grow the layer. The older cohort
		// keeps its integrated velocity while the new cohort starts at age zero.
		await check(1, []);
		await page.evaluate(() => window.stream());
		await check(0, [[16, 32, 0, 255, 0]]);
		await check(0.5, [
			[32, 32, 0, 255, 0],
			[96, 32, 0, 255, 0]
		]);
		await page.evaluate(() => window.stream());
		await check(0.5, [
			[16, 32, 0, 255, 0],
			[42, 32, 0, 255, 0],
			[86, 32, 0, 255, 0],
			[112, 32, 0, 255, 0]
		]);
		await check(2, []);
		await page.evaluate(() => window.trails());
		assert.equal(await check(0, []), 0);
		await page.evaluate(() => window.moveTrails(false));
		assert.equal(
			await check(0.5, [
				[16, 20, 255, 0, 0],
				[32, 20, 255, 0, 0],
				[96, 20, 255, 0, 0],
				[112, 20, 255, 0, 0],
				[64, 44, 0, 255, 0],
				[32, 26, 0, 0, 0]
			]),
			9
		);
		await page.evaluate(() => window.moveTrails(true));
		await check(0.75, [
			[16, 20, 0, 0, 0],
			[48, 20, 255, 0, 0],
			[80, 20, 255, 0, 0],
			[112, 20, 0, 0, 0],
			[48, 44, 0, 0, 0],
			[80, 44, 0, 255, 0]
		]);
		assert.equal(await check(0.25, [[80, 44, 0, 0, 0]]), 0);
		await page.evaluate(() => window.dispose());
		assert.deepEqual(errors, []);
		await page.close();
		console.log(
			backend + ' particle motion, atlas, mesh, depth, environment and ordering checks passed'
		);
	}
} finally {
	await browser.close();
}
