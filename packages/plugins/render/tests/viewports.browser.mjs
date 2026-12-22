import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';
import { chromium } from 'playwright';

const origin = 'http://localhost:47291';
const vertices = new Float32Array([
	-0.65, -0.65, 0, 0.65, -0.65, 0, 0.65, 0.65, 0,
	-0.65, -0.65, 0, 0.65, 0.65, 0, -0.65, 0.65, 0
]);

const model = (blended) => ({
	asset: { version: '2.0' },
	extensionsUsed: ['KHR_materials_unlit'],
	buffers: [{
		byteLength: vertices.byteLength,
		uri: `data:application/octet-stream;base64,${Buffer.from(vertices.buffer).toString('base64')}`
	}],
	bufferViews: [{ buffer: 0, byteLength: vertices.byteLength }],
	accessors: [{
		bufferView: 0,
		componentType: 5126,
		count: 6,
		type: 'VEC3',
		min: [-0.65, -0.65, 0],
		max: [0.65, 0.65, 0]
	}],
	materials: [{
		alphaMode: blended ? 'BLEND' : 'OPAQUE',
		extensions: { KHR_materials_unlit: {} },
		pbrMetallicRoughness: { baseColorFactor: blended ? [0, 0, 1, 0.5] : [1, 1, 1, 1] }
	}],
	meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
	nodes: [{ mesh: 0 }],
	scenes: [{ nodes: [0] }],
	scene: 0
});

const app = `
import { Assets, AssetsPlugin } from '@dark-star/assets/ecs';
import { createWorld, Entity, EntityCommands, query, read, resource, write } from '@dark-star/ecs';
import { ActiveCamera, CameraViewport, Mesh, OrthographicCamera3, RenderComponents, Tint } from '@dark-star/render-components';
import { PackedGrid3, Spatial3, spatialIndex3 } from '@dark-star/spatial';
import { Position3, Rotation3, Transforms3 } from '@dark-star/transforms3';

import { MeshSpatialSource, Render, RenderBackend } from './src/index.ts';

const canvas = document.querySelector('canvas');
const backend = new URL(location.href).searchParams.get('backend');
const registered = resource([Assets], (assets) => assets.register({
	opaque: '/opaque.gltf', blended: '/blended.gltf'
}));
const cameras = query().with(CameraViewport).select(Entity, write(CameraViewport));

try {
	const spatial = spatialIndex3(PackedGrid3, {
		cellSize: 2,
		bounds: { minX: -8, minY: -8, minZ: -8, maxX: 8, maxY: 8, maxZ: 8 }
	}, MeshSpatialSource);
	const world = await createWorld()
		.addPlugin(AssetsPlugin)
		.addPlugin(Transforms3)
		.addPlugin(RenderComponents)
		.addPlugin(Spatial3([spatial]))
		.addPlugin(Render({ canvas, spatial, backend: RenderBackend[backend], opaqueDepthOrder: true }))
		.registerResource(registered)
		.onStartup([write(Assets), read(registered), EntityCommands], async (assets, ids, commands) => {
			await assets.preload(ids);
			const cameraShape = [ActiveCamera, CameraViewport, OrthographicCamera3, Position3, Rotation3];
			for (let index = 0; index < 2; index++) {
				const side = index === 0 ? -4 : 4;
				commands.spawn(cameraShape, (viewport, camera, position, rotation) => {
					viewport.x = index * 0.5;
					viewport.width = 0.5;
					viewport.height = 1;
					viewport.order = index;
					camera.height = 2;
					camera.near = 0.1;
					camera.far = 20;
					position.x = side;
					position.z = 4;
					rotation.w = 1;
				});
				commands.spawn([Mesh, Position3, Tint], (mesh, position, tint) => {
					mesh.asset = ids.opaque;
					position.x = side;
					position.z = index === 0 ? 1.5 : -0.5;
					tint.r = Number(index === 0);
					tint.g = Number(index === 1);
					tint.b = 0;
					tint.a = 1;
				});
			}
		})
		.build();
	const right = await world.execute([cameras], (rows) => {
		let result;
		rows.each((entity, viewport) => {
			if (viewport.order === 1) result = entity.id;
		});
		return result;
	});

	const tick = async (frames = 4) => {
		for (let i = 0; i < frames; i++) {
			await new Promise(requestAnimationFrame);
			await world.tick();
		}
	};
	window.testViewports = async (step) => {
		switch (step) {
			case 'first':
				return tick(40);
			case 'resize':
				canvas.width = 129;
				canvas.height = 101;
				break;
			case 'disable':
			case 'enable':
				await world.execute([EntityCommands], (commands) => {
					if (step === 'disable') commands.detach(right, ActiveCamera);
					else commands.attach(right, ActiveCamera);
				});
				break;
			case 'unload':
			case 'reload':
				await world.execute([write(Assets), read(registered)], async (assets, ids) => {
					if (step === 'unload') assets.unload(ids.opaque);
					else await assets.load(ids.opaque);
				});
				return tick(40);
			case 'overlap':
			case 'reverse':
				await world.execute([cameras], (rows) => {
					rows.each((entity, viewport) => {
						if (entity.id === right) {
							Object.assign(viewport, { x: 0.45, y: 0.25, width: 0.4, height: 0.5, order: 1 });
						} else {
							Object.assign(viewport, { x: 0, y: 0, width: 1, height: 1, order: step === 'reverse' ? 2 : 0 });
						}
					});
				});
				break;
			case 'blend':
				await world.execute([cameras, read(registered), EntityCommands], (rows, ids, commands) => {
					rows.each((entity, viewport) => {
						const second = entity.id === right;
						Object.assign(viewport, { x: second ? 0.5 : 0, y: 0, width: 0.5, height: 1, order: Number(second) });
					});
					commands.spawn([Mesh, Position3], (mesh, position) => {
						mesh.asset = ids.blended;
						position.x = 4;
						position.z = 0.5;
					});
				});
				return tick(40);
		}
		await tick();
	};
	window.disposeWorld = () => world.dispose();
} catch (error) {
	window.startupError = String(error.stack ?? error);
}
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

const red = ([r, g, b]) => r > 230 && g < 30 && b < 30;
const green = ([r, g, b]) => g > 230 && r < 30 && b < 30;
const cyan = ([r, g, b]) => r < 30 && g > 140 && b > 140;
const background = ([r, g, b]) => r > 25 && b > r && b > g && b < 100;

try {
	for (const backend of ['WebGPU', 'WebGL2']) {
		const page = await browser.newPage();
		const errors = [];
		page.on('pageerror', (error) => errors.push(error.message));
		await page.route(`${origin}/**`, async (route) => {
			const { pathname } = new URL(route.request().url());
			if (pathname === '/app.js') {
				await route.fulfill({ contentType: 'text/javascript', body: bundle.outputFiles[0].text });
			} else if (pathname.endsWith('.gltf')) {
				await route.fulfill({ json: model(pathname === '/blended.gltf') });
			} else {
				await route.fulfill({
					contentType: 'text/html',
					body: '<canvas width="128" height="96"></canvas><script src="/app.js" type="module"></script>'
				});
			}
		});
		await page.goto(`${origin}/?backend=${backend}`);
		await page.waitForFunction(() => window.testViewports || window.startupError);
		assert.equal(await page.evaluate(() => window.startupError), undefined);

		const check = async (step, probes) => {
			await page.evaluate((current) => window.testViewports(current), step);
			const image = (await page.locator('canvas').screenshot()).toString('base64');
			const samples = await page.evaluate(async ({ image, points }) => {
				const picture = new Image();
				picture.src = `data:image/png;base64,${image}`;
				await picture.decode();
				const ctx = new OffscreenCanvas(picture.width, picture.height).getContext('2d');
				ctx.drawImage(picture, 0, 0);
				return points.map(([x, y]) => [...ctx.getImageData(x * picture.width, y * picture.height, 1, 1).data]);
			}, { image, points: probes.map(([x, y]) => [x, y]) });
			for (let index = 0; index < probes.length; index++) {
				const [x, y, matches] = probes[index];
				const pixel = samples[index];
				assert.ok(matches(pixel), `${backend} ${step} at (${x}, ${y}): expected ${matches.name}, got ${pixel}`);
			}
		};

		const split = [[0.25, 0.5, red], [0.75, 0.5, green]];
		await check('first', split);
		await check('resize', split);
		await check('disable', [[0.25, 0.5, red], [0.75, 0.5, background]]);
		await check('enable', split);
		await check('unload', [[0.25, 0.5, background], [0.75, 0.5, background]]);
		await check('reload', split);
		await check('overlap', [[0.4, 0.5, red], [0.65, 0.5, green], [0.65, 0.29, background]]);
		await check('reverse', [[0.65, 0.5, red]]);
		await check('blend', [[0.25, 0.5, red], [0.75, 0.5, cyan]]);
		assert.deepEqual(errors, []);
		await page.evaluate(() => window.disposeWorld());
		await page.close();
		console.log(`${backend} split-screen, overlapping viewports, camera activation, asset reload, and blending passed`);
	}
} finally {
	await browser.close();
}
