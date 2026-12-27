import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';
import { chromium } from 'playwright';

const app = `
import { Assets, AssetsPlugin } from '@dark-star/assets/ecs';
import { createWorld, Entity, EntityCommands, query, Startup, system, write } from '@dark-star/ecs';
import { Aabb3, Box3, Geometry3, Sphere3 } from '@dark-star/geometry3';
import {
	ActiveCamera, AmbientHorizon3, AmbientLight3, CameraViewport, Environment3, EnvironmentVolume3,
	Fog3, FogMode, FogVolume3, Graphics, HeightFog3, HemisphereLight3, Light3, Mesh,
	OrthographicCamera3, material, mesh, quad
} from '@dark-star/graphics';
import { Position3, Rotation3, Transforms3 } from '@dark-star/transforms3';
import { Render, RenderBackend } from './src/index.ts';

const canvas = document.querySelector('canvas');
const backend = new URL(location.href).searchParams.get('backend');
const renderer = Render({ canvas, backend: RenderBackend[backend] });
let panel;

const setupScene = system([write(Assets), EntityCommands], async (assets, commands) => {
	const ids = await assets.preload({
		panel: mesh().add(quad({ width: 3, height: 3 }), material()).build()
	});
	panel = ids.panel;
	commands.spawn([Mesh, Position3], (part) => {
		part.asset = panel;
	});
	const camera = [ActiveCamera, Position3, Rotation3, OrthographicCamera3, CameraViewport];
	commands.spawn(camera, (p, q, lens, viewport) => {
		p.z = 4;
		q.w = 1;
		lens.height = 2;
		lens.near = 0.1;
		lens.far = 10;
		viewport.width = 0.5;
		viewport.height = 1;
	});
	commands.spawn([...camera, AmbientLight3, Light3, Fog3], (p, q, lens, viewport, light, fog) => {
		p.z = 4;
		q.w = 1;
		lens.height = 2;
		lens.near = 0.1;
		lens.far = 10;
		viewport.x = 0.5;
		viewport.width = 0.5;
		viewport.height = 1;
		light.g = light.intensity = 1;
		fog.mode = FogMode.Disabled;
	});
});

const world = await createWorld()
	.addPlugin(AssetsPlugin)
	.addPlugin(Transforms3)
	.addPlugin(Geometry3)
	.addPlugin(Graphics)
	.addPlugin(renderer)
	.registerSystem(setupScene, Startup)
	.build();

const stats = renderer.stats(world);
const regions = query().with(Environment3).select(Entity);
const fogs = query().with(Environment3, Fog3).select(write(Fog3));
const tick = async () => {
	await new Promise(requestAnimationFrame);
	await world.tick();
};

window.step = async (step) => {
	if (step === 'initial') {
		const deadline = performance.now() + 15000;
		while (!stats.countInstances(panel)) {
			await tick();
			if (performance.now() > deadline) {
				throw new Error('Panel did not upload');
			}
		}
		return;
	}
	await world.execute([regions, fogs, EntityCommands], (rows, settings, commands) => {
		if (step === 'ambient') {
			commands.spawn([Environment3, Light3, AmbientLight3], (region, light) => {
				region.weight = 1;
				light.r = light.intensity = 1;
			});
			return;
		}
		const [[, ids]] = rows;
		const id = ids[0];
		switch (step) {
			case 'hemisphere':
				commands.attach(id, HemisphereLight3, { groundB: 1 });
				break;
			case 'horizon':
				commands.attach(id, AmbientHorizon3, { r: 1 });
				break;
			case 'linear':
				commands.attach(id, Fog3, { mode: FogMode.Linear, start: 2, end: 6, b: 1 });
				break;
			case 'exponential':
			case 'squared':
				for (const [, fog] of settings) {
					fog.mode[0] = step === 'squared' ? FogMode.ExponentialSquared : FogMode.Exponential;
					fog.density[0] = 0.25;
				}
				break;
			case 'height':
				commands.attach(id, HeightFog3, { baseHeight: 0, falloff: 2 });
				break;
			case 'mist':
				commands.spawn([Sphere3, Position3, FogVolume3], (sphere, p, mist) => {
					sphere.radius = 0.5;
					p.z = 2;
					mist.b = 1;
					mist.density = 2;
				});
				break;
			case 'box':
				commands.spawn([Box3, Position3, Rotation3, FogVolume3], (box, p, q, mist) => {
					box.halfWidth = 0.1;
					box.halfHeight = 1;
					box.halfDepth = 0.9;
					p.z = 1;
					q.y = q.w = Math.SQRT1_2;
					mist.g = 1;
					mist.density = 25;
				});
				break;
			case 'region':
				commands.detach(id, Fog3);
				commands.detach(id, HeightFog3);
				commands.spawn([Environment3, EnvironmentVolume3, Aabb3, Light3, AmbientLight3],
					(region, volume, bounds, light) => {
						region.weight = 1;
						region.priority = 2;
						volume.blendDistance = 2;
						bounds.minX = bounds.minY = -1;
						bounds.maxX = bounds.maxY = 1;
						bounds.maxZ = 3;
						light.b = light.intensity = 1;
					});
				break;
		}
	});
	await tick();
};
window.dispose = () => world.dispose();
window.redraw = tick;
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
			if (message.type() === 'error' || message.text().includes('Could not specialize')) {
				errors.push(message.text());
			}
		});
		await page.route('http://localhost:47292/**', (route) =>
			route.fulfill({
				contentType: 'text/html',
				body: '<body style="margin:0"><canvas width="256" height="128"></canvas></body>'
			})
		);
		await page.goto('http://localhost:47292/?backend=' + backend);
		await page.addScriptTag({ type: 'module', content: bundle.outputFiles[0].text });
		await page.waitForFunction(() => window.step !== undefined);

		const check = async (step, expected, x = 64, y = 64, other = [0, 255, 0]) => {
			await page.evaluate(async (name) => {
				await window.step(name);
				// Let asynchronous shader compilation finish without changing the camera or meshes.
				await window.redraw();
				await window.redraw();
			}, step);
			const image = (await page.screenshot()).toString('base64');
			const [actual, override] = await page.evaluate(
				async ({ image, x, y }) => {
					const picture = new Image();
					picture.src = 'data:image/png;base64,' + image;
					await picture.decode();
					const context = new OffscreenCanvas(256, 128).getContext('2d');
					context.drawImage(picture, 0, 0);
					const pixel = (column) =>
						[...context.getImageData(column, y, 1, 1).data].slice(0, 3);
					return [pixel(x), pixel(128 + x)];
				},
				{ image, x, y }
			);
			const matches = (rgb, target) =>
				rgb.every((value, i) => Math.abs(value - target[i]) <= 4);
			assert.ok(
				matches(actual, expected),
				backend + ' ' + step + ' got ' + actual + ', expected ' + expected
			);
			assert.ok(matches(override, other), backend + ' override ' + step + ' got ' + override);
		};

		await check('initial', [80, 80, 80]);
		await check('ambient', [255, 0, 0]);
		await check('hemisphere', [188, 0, 188]);
		await check('horizon', [255, 0, 0]);
		await check('linear', [188, 0, 188]);
		await check('exponential', [204, 0, 168]);
		await check('squared', [228, 0, 129]);
		await check('height', [254, 0, 17], 64, 4);
		await check('region', [188, 0, 188]);
		// Disabling distance fog on the right camera still leaves physical mist visible.
		await check('mist', [74, 0, 247], 64, 64, [0, 103, 239]);
		await check('box', [11, 254, 11], 112, 64);
		assert.deepEqual(errors, []);
		await page.evaluate(() => window.dispose());
		await page.close();
		console.log(backend + ' environment pixels passed');
	}
} finally {
	await browser.close();
}
