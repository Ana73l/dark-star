import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';
import { chromium } from 'playwright';

const app = `
import { Assets, AssetsPlugin } from '@dark-star/assets/ecs';
import { createWorld, EntityCommands, write } from '@dark-star/ecs';
import {
	ActiveCamera, Graphics, OrthographicCamera2, OrthographicCamera3, ParticleBurst2, ParticleBurst3,
	box, mesh, particleEffect, spriteSheet, unlit
} from '@dark-star/graphics';
import { Position2, Transforms2 } from '@dark-star/transforms2';
import { Position3, Rotation3 } from '@dark-star/transforms3';
import { Render, RenderBackend } from './src/index.ts';

const canvas = document.querySelector('canvas');
const backend = new URL(location.href).searchParams.get('backend');
const renderer = Render({ canvas, backend: RenderBackend[backend], clearColor: [0, 0, 0] });
const world = await createWorld()
	.addPlugin(AssetsPlugin)
	.addPlugin(Transforms2)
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
const ids = await world.resources.get(Assets).preload({
	free: particleEffect().burst(1, { sprite: sheet.frame(0, 0), velocity: { x: 2 }, lifetime: 1 }).build(),
	drag: particleEffect().burst(1, { sprite: sheet.frame(1, 0), velocity: { x: 4 }, drag: 2, lifetime: 1 }).build(),
	atlas: particleEffect().burst(1, { clip: clips.burn, lifetime: 1 }).build(),
	debris: particleEffect().burst(1, { mesh: cube, lifetime: 1 }).build()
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

window.spawn = () => world.execute([write(ParticleBurst3)], (bursts) => {
	bursts.emit({ effect: ids.drag, x: -3, y: 1, z: 0 });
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
					return pixels.map(([x, y]) => [...context.getImageData(x, y, 1, 1).data].slice(0, 3));
				},
				{ image, pixels }
			);

			assert.deepEqual(errors, []);
			for (const [i, [x, y, ...expected]] of pixels.entries()) {
				assert.ok(
					actual[i].every((v, j) => Math.abs(v - expected[j]) <= 3),
					backend + ' ' + name + ' at ' + [x, y] + ' got ' + actual[i] + ', expected ' + expected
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
		await page.evaluate(() => window.dispose());
		assert.deepEqual(errors, []);
		await page.close();
		console.log(backend + ' particle motion, mesh, atlas and expiry checks passed');
	}
} finally {
	await browser.close();
}
