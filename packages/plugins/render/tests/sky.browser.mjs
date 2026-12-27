import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';
import { chromium } from 'playwright';

const app = `
import { Assets, AssetsPlugin } from '@dark-star/assets/ecs';
import { createWorld, Entity, EntityCommands, query, Startup, system, write } from '@dark-star/ecs';
import {
	ActiveCamera, CameraViewport, Environment3, Graphics, Hidden, Mesh, PerspectiveCamera3,
	Skybox3, cubemap, mesh, panorama, quad, unlit
} from '@dark-star/graphics';
import { Position3, Rotation3, Transforms3 } from '@dark-star/transforms3';
import { Render, RenderBackend } from './src/index.ts';

const canvas = document.querySelector('canvas');
const backend = new URL(location.href).searchParams.get('backend');
const renderer = Render({ canvas, backend: RenderBackend[backend], clearColor: [0, 0, 0] });
const image = (color, wide = false) => {
	const source = document.createElement('canvas');
	source.width = wide ? 256 : 32;
	source.height = wide ? 128 : 32;
	const ctx = source.getContext('2d');
	ctx.fillStyle = color;
	ctx.fillRect(0, 0, source.width, source.height);
	if (wide) {
		ctx.fillStyle = '#00ff00';
		ctx.fillRect(96, 0, 64, 128);
		ctx.fillStyle = '#ff00ff';
		ctx.fillRect(160, 0, 64, 128);
		ctx.fillStyle = '#ffff00';
		ctx.fillRect(0, 0, 256, 40);
	}
	return source.toDataURL();
};

let ids;
const setupScene = system([write(Assets), EntityCommands], async (assets, commands) => {
	ids = await assets.preload({
		sky: panorama(image('#0000ff', true)),
		cube: cubemap({
			positiveX: image('#ff0000'), negativeX: image('#00ff00'),
			positiveY: image('#0000ff'), negativeY: image('#ffff00'),
			positiveZ: image('#00ffff'), negativeZ: image('#ff00ff')
		}),
		panel: mesh().add(quad(), unlit({ color: 0xffffff })).build(),
		glass: mesh().add(quad(), unlit({ color: [1, 0, 0, 0.5] })).build()
	});
	commands.spawn([Skybox3, Rotation3], (sky, rotation) => {
		sky.asset = ids.sky;
		sky.intensity = rotation.w = 1;
	});
	const camera = [ActiveCamera, Position3, Rotation3, PerspectiveCamera3, CameraViewport];
	const setup = (p, q, lens, viewport) => {
		q.w = 1;
		lens.fovY = Math.PI * 2 / 3;
		lens.near = 0.1;
		lens.far = 20;
		viewport.width = 0.5;
		viewport.height = 1;
	};
	commands.spawn(camera, setup);
	commands.spawn([...camera, Skybox3], (p, q, lens, viewport, sky) => {
		setup(p, q, lens, viewport);
		viewport.x = 0.5;
		sky.asset = ids.cube;
		sky.intensity = 1;
	});
});

const world = await createWorld()
	.addPlugin(AssetsPlugin)
	.addPlugin(Transforms3)
	.addPlugin(Graphics)
	.addPlugin(renderer)
	.registerSystem(setupScene, Startup)
	.build();

const globalSky = query().with(Skybox3, Rotation3).without(ActiveCamera, Environment3)
	.select(Entity, write(Skybox3), write(Rotation3));
const cameras = query().with(ActiveCamera, Position3, Rotation3).select(write(Position3), write(Rotation3));
window.step = async (step) => {
	await world.execute([globalSky, cameras, EntityCommands, write(Assets)], async (rows, views, commands, assets) => {
		const [[, entities, sky, rotation]] = rows;
		if (step === 'translate' || step === 'reset') {
			for (const [, p] of views) {
				p.x.fill(step === 'translate' ? 10000 : 0);
			}
		} else if (step === 'rotate') {
			rotation.y[0] = rotation.w[0] = Math.SQRT1_2;
		} else if (step === 'turn') {
			rotation.y[0] = 0;
			rotation.w[0] = 1;
			for (const [, , q] of views) {
				q.y.fill(1);
				q.w.fill(0);
			}
		} else if (step === 'hide') {
			commands.attach(entities[0], Hidden);
		} else if (step === 'show') {
			commands.detach(entities[0], Hidden);
			sky.intensity[0] = 0.5;
			for (const [, , q] of views) {
				q.y.fill(0);
				q.w.fill(1);
			}
		} else if (step === 'overlay') {
			sky.intensity[0] = 1;
			commands.spawn([Environment3, Skybox3], (region, sky) => {
				region.priority = 1;
				region.weight = 0.5;
				sky.asset = ids.cube;
				sky.intensity = 1;
			});
		} else if (step === 'unload') {
			assets.unload(ids.cube);
		} else if (step === 'reload') {
			await assets.load(ids.cube);
		} else if (step === 'panels') {
			for (const asset of [ids.panel, ids.glass]) {
				commands.spawn([Mesh, Position3], (mesh, p) => {
					mesh.asset = asset;
					p.x = asset === ids.panel ? -0.75 : 0.75;
					p.z = -2;
				});
			}
		}
	});

	const stats = renderer.stats(world);
	const deadline = performance.now() + 10000;
	do {
		await new Promise(requestAnimationFrame);
		await world.tick();
		if (performance.now() > deadline) {
			throw new Error('Sky frame did not finish loading');
		}
	} while (step === 'panels' && (!stats.countInstances(ids.panel) || !stats.countInstances(ids.glass)));
};
window.dispose = () => world.dispose();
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
		const page = await browser.newPage({ viewport: { width: 256, height: 128 } });
		const errors = [];
		page.on('pageerror', (error) => errors.push(error.message));
		page.on('console', (message) => {
			if (message.type() === 'error' || message.text().includes('validation')) {
				errors.push(message.text());
			}
		});
		await page.route('http://localhost:47295/**', (route) =>
			route.fulfill({
				contentType: 'text/html',
				body: '<body style="margin:0"><canvas width="256" height="128"></canvas></body>'
			})
		);
		await page.goto('http://localhost:47295/?backend=' + backend);
		await page.addScriptTag({ type: 'module', content: bundle.outputFiles[0].text });
		await page
			.waitForFunction(() => window.step !== undefined, undefined, { timeout: 10000 })
			.catch((error) => {
				assert.deepEqual(errors, []);
				throw error;
			});

		const check = async (step, samples) => {
			await page.evaluate((name) => window.step(name), step);
			const image = (await page.screenshot()).toString('base64');
			const pixels = await page.evaluate(
				async ({ image, samples }) => {
					const picture = new Image();
					picture.src = 'data:image/png;base64,' + image;
					await picture.decode();
					const context = new OffscreenCanvas(256, 128).getContext('2d');
					context.drawImage(picture, 0, 0);

					return samples.map(([x, y]) =>
						[...context.getImageData(x, y, 1, 1).data].slice(0, 3)
					);
				},
				{ image, samples }
			);
			assert.deepEqual(errors, []);
			for (const [i, [x, y, ...target]] of samples.entries()) {
				assert.ok(
					pixels[i].every((v, j) => Math.abs(v - target[j]) <= 4),
					backend +
						' ' +
						step +
						' at ' +
						[x, y] +
						' got ' +
						pixels[i] +
						', expected ' +
						target
				);
			}
		};

		const centers = [
			[64, 64, 0, 255, 0],
			[192, 64, 255, 0, 255]
		];
		await check('initial', [
			...centers,
			[120, 64, 255, 0, 255],
			[64, 8, 255, 255, 0],
			[248, 64, 255, 0, 0],
			[136, 64, 0, 255, 0],
			[192, 8, 0, 0, 255],
			[192, 120, 255, 255, 0]
		]);
		await check('translate', centers);
		await check('reset', centers);
		await check('rotate', [[64, 64, 255, 0, 255]]);
		await check('turn', [
			[64, 64, 0, 0, 255],
			[192, 64, 0, 255, 255]
		]);
		await check('hide', [[64, 64, 0, 0, 0]]);
		await check('show', [[64, 64, 0, 188, 0]]);
		await check('overlay', [[64, 64, 188, 188, 188], centers[1]]);
		await check('unload', [
			[64, 64, 0, 255, 0],
			[192, 64, 0, 255, 0]
		]);
		await check('reload', [[64, 64, 188, 188, 188], centers[1]]);
		await check('panels', [
			[50, 64, 255, 255, 255],
			[78, 64, 225, 137, 137]
		]);
		await page.evaluate(() => window.dispose());
		await page.close();
		console.log(backend + ' sky pixels passed');
	}
} finally {
	await browser.close();
}
