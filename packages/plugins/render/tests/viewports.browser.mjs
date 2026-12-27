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
import { createWorld, Entity, EntityCommands, query, read, resource, Startup, system, write } from '@dark-star/ecs';
import { ActiveCamera, CameraViewport, Graphics, Mesh, OrbitCamera3, OrthographicCamera3, Tint, mesh, model, quad, texture, unlit } from '@dark-star/graphics';
import { PackedGrid3, Spatial3, spatialIndex3 } from '@dark-star/spatial';
import { Position3, Rotation3, Transforms3 } from '@dark-star/transforms3';

import { MeshSpatialSource, Render, RenderBackend } from './src/index.ts';

const canvas = document.querySelector('canvas');
const backend = new URL(location.href).searchParams.get('backend');
const registered = resource([Assets], (assets) => assets.register({
	opaque: '/opaque.gltf', blended: '/blended.gltf'
}));
const cameras = query()
	.with(CameraViewport, Position3)
	.select(Entity, write(CameraViewport), write(Position3));
let procedural;

try {
	const spatial = spatialIndex3(PackedGrid3, {
		cellSize: 2,
		bounds: { minX: -8, minY: -8, minZ: -8, maxX: 8, maxY: 8, maxZ: 8 }
	}, MeshSpatialSource);
	const renderer = Render({
		canvas, spatial, backend: RenderBackend[backend], opaqueDepthOrder: true,
		clearColor: [0.01, 0.02, 0.1], profile: true
	});
	const setupScene = system([write(Assets), read(registered), EntityCommands], async (assets, ids, commands) => {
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
	});

	const world = await createWorld()
		.addPlugin(AssetsPlugin)
		.addPlugin(Transforms3)
		.addPlugin(Graphics)
		.addPlugin(Spatial3([spatial]))
		.addPlugin(renderer)
		.registerResource(registered)
		.registerSystem(setupScene, Startup)
		.build();
	const stats = renderer.stats(world);
	window.opaqueCount = () => stats.countInstances(world.resources.get(registered).opaque);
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
	// Parallel shader compilation can outlast the first frames of a model upload.
	// Wait for the near camera to select the procedural model over its fallback.
	const waitForProcedural = async () => {
		const deadline = performance.now() + 10000;
		do {
			await tick();
			if (performance.now() > deadline) {
				throw new Error('Timed out waiting for the procedural model to draw');
			}
		} while (stats.countInstances(procedural) === 0);
	};
	window.testViewports = async (step) => {
		switch (step) {
			case 'first':
				return tick(40);
			case 'resize':
				canvas.width = 129;
				canvas.height = 101;
				break;
			case 'orbit':
				await world.execute([EntityCommands], (commands) => {
					commands.attach(right, OrbitCamera3, { targetX: -4, distance: 4 });
				});
				break;
			case 'manual':
				await world.execute([cameras, EntityCommands], (rows, commands) => {
					rows.each((entity, _viewport, position) => {
						if (entity.id === right) {
							commands.detach(right, OrbitCamera3);
							position.x = 4;
						}
					});
				});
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
			case 'procedural': {
				const image = document.createElement('canvas');
				image.width = image.height = 2;
				const ctx = image.getContext('2d');
				ctx.fillStyle = '#00ffff';
				ctx.fillRect(0, 0, 2, 2);

				const panel = quad({ width: 0.46, height: 0.85 });
				const sign = mesh()
					.add(panel.translate(-0.26, 0, 0), unlit({ baseColorTexture: texture(image.toDataURL()) }))
					.add(panel.translate(0.26, 0, 0), unlit({ color: 0xff0000 }))
					.lods({ distance: 5, model: model('/opaque.gltf') })
					.build();

				await world.execute([write(Assets), cameras, EntityCommands], async (assets, rows, commands) => {
					const ids = await assets.preload({ sign });
					procedural = ids.sign;

					for (const [count, , viewport, position] of rows) {
						for (let row = 0; row < count; row++) {
							position.x[row] = 0;
							position.z[row] = viewport.order[row] === 0 ? 3 : 8;
						}
					}

					commands.spawn([Mesh, Position3], (part) => {
						part.asset = ids.sign;
					});
				});
				return waitForProcedural();
			}
			case 'reverse-detail':
				await world.execute([cameras], (rows) => {
					for (const [count, , viewport, position] of rows) {
						for (let row = 0; row < count; row++) {
							position.z[row] = viewport.order[row] === 0 ? 8 : 3;
						}
					}
				});
				return tick();
			case 'unload-procedural':
			case 'reload-procedural':
				await world.execute([write(Assets)], async (assets) => {
					if (step === 'unload-procedural') {
						assets.unload(procedural);
					} else {
						await assets.load(procedural);
					}
				});
				return step === 'reload-procedural' ? waitForProcedural() : tick(40);
			case 'automatic': {
				const beacon = mesh()
					.sphere({ radius: 0.4 }, unlit({ color: 0x00ff00 }))
					.autoLods()
					.build();
				await world.execute([write(Assets), EntityCommands], async (assets, commands) => {
					assets.unload(procedural);
					const ids = await assets.preload({ beacon });
					procedural = ids.beacon;
					window.beaconCount = () => stats.countInstances(ids.beacon);
					commands.spawn([Mesh, Position3], (part) => {
						part.asset = ids.beacon;
					});
				});
				return waitForProcedural();
			}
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

const white = ([r, g, b]) => r > 230 && g > 230 && b > 230;
const red = ([r, g, b]) => r > 230 && g < 30 && b < 30;
const green = ([r, g, b]) => g > 230 && r < 30 && b < 30;
const cyan = ([r, g, b]) => r < 30 && g > 140 && b > 140;
const background = ([r, g, b]) => Math.abs(r - 25) < 3 && Math.abs(g - 39) < 3 && Math.abs(b - 89) < 3;

try {
	for (const backend of ['WebGPU', 'WebGL2']) {
		const page = await browser.newPage();
		const errors = [];
		page.on('pageerror', (error) => {
			console.error(error);
			errors.push(error.message);
		});
		page.on('console', (msg) => {
			if (msg.type() === 'error') {
				console.error(msg.text());
			}
		});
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
		assert.equal(await page.evaluate(() => window.opaqueCount()), 2);
		await check('resize', split);
		await check('orbit', [[0.25, 0.5, red], [0.75, 0.5, red]]);
		await check('manual', split);
		await check('disable', [[0.25, 0.5, red], [0.75, 0.5, background]]);
		assert.equal(await page.evaluate(() => window.opaqueCount()), 1);
		await check('enable', split);
		await check('unload', [[0.25, 0.5, background], [0.75, 0.5, background]]);
		assert.equal(await page.evaluate(() => window.opaqueCount()), 0);
		await check('reload', split);
		assert.equal(await page.evaluate(() => window.opaqueCount()), 2);
		await check('overlap', [[0.4, 0.5, red], [0.65, 0.5, green], [0.65, 0.29, background]]);
		await check('reverse', [[0.65, 0.5, red]]);
		await check('blend', [[0.25, 0.5, red], [0.75, 0.5, cyan]]);
		await check('procedural', [[0.15, 0.5, cyan], [0.35, 0.5, red], [0.75, 0.5, white]]);
		const reversed = [[0.25, 0.5, white], [0.65, 0.5, cyan], [0.85, 0.5, red]];
		await check('reverse-detail', reversed);
		await check('unload-procedural', [[0.25, 0.5, background], [0.65, 0.5, background]]);
		await check('reload-procedural', reversed);
		const beacons = [[0.25, 0.5, green], [0.75, 0.5, green]];
		await check('automatic', beacons);
		assert.equal(await page.evaluate(() => window.beaconCount()), 2);
		await check('unload-procedural', [[0.25, 0.5, background], [0.75, 0.5, background]]);
		assert.equal(await page.evaluate(() => window.beaconCount()), 0);
		await check('reload-procedural', beacons);
		assert.equal(await page.evaluate(() => window.beaconCount()), 2);
		assert.deepEqual(errors, []);
		await page.evaluate(() => window.disposeWorld());
		await page.close();
		console.log(`${backend} split-screen, overlapping viewports, camera activation, asset reload, blending, textured meshes and per-camera LODs passed`);
	}
} finally {
	await browser.close();
}
