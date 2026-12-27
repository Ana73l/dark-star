import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';
import { chromium } from 'playwright';

// The first joint moves four units while the second stays still. Equal
// influences move the red square two units. The blue rigid node follows
// the moving joint directly, without skinning, from a different palette.
const square = new Float32Array([-0.25, -0.25, 0, 0.25, -0.25, 0, 0.25, 0.25, 0, -0.25, 0.25, 0]);
const arrays = [
	square,
	new Uint8Array(Array(4).fill([1, 1, 1, 0]).flat()),
	new Float32Array(Array(4).fill([0, 0.5, 0, 0.5]).flat()),
	new Float32Array([0, 1]),
	new Float32Array([0, 0, 0, 4, 0, 0]),
	new Uint16Array([0, 1, 2, 0, 2, 3]),
	// A second square follows the moving joint using only the final slot.
	square.map((value, i) => (i % 3 === 1 ? value - 1 : value)),
	new Float32Array(Array(4).fill([0, 0, 0, 1]).flat())
];
const bytes = Buffer.concat(arrays.map((array) => Buffer.from(array.buffer)));
let offset = 0;
const fixture = {
	asset: { version: '2.0' },
	buffers: [
		{
			byteLength: bytes.length,
			uri: 'data:application/octet-stream;base64,' + bytes.toString('base64')
		}
	],
	bufferViews: arrays.map(({ byteLength }) => {
		const byteOffset = offset;
		offset += byteLength;

		return { buffer: 0, byteLength, byteOffset };
	}),
	accessors: [
		{ bufferView: 0, componentType: 5126, count: 4, type: 'VEC3' },
		{ bufferView: 1, componentType: 5121, count: 4, type: 'VEC4' },
		{ bufferView: 2, componentType: 5126, count: 4, type: 'VEC4' },
		{ bufferView: 3, componentType: 5126, count: 2, type: 'SCALAR' },
		{ bufferView: 4, componentType: 5126, count: 2, type: 'VEC3' },
		{ bufferView: 5, componentType: 5123, count: 6, type: 'SCALAR' },
		{ bufferView: 6, componentType: 5126, count: 4, type: 'VEC3' },
		{ bufferView: 7, componentType: 5126, count: 4, type: 'VEC4' }
	],
	nodes: [
		{ mesh: 0, skin: 0, translation: [0, 3, 0] },
		{ children: [3] },
		{},
		{ mesh: 1, translation: [0, 1, 0] }
	],
	skins: [{ joints: [1, 2] }],
	meshes: [
		{
			primitives: [
				{ attributes: { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 2 }, material: 0, indices: 5 },
				{ attributes: { POSITION: 6, JOINTS_0: 1, WEIGHTS_0: 7 }, material: 0, indices: 5 }
			]
		},
		{ primitives: [{ attributes: { POSITION: 0 }, material: 1, indices: 5 }] }
	],
	materials: [
		{ pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1] } },
		{
			pbrMetallicRoughness: { baseColorFactor: [0, 0, 1, 1] },
			extensions: { KHR_materials_unlit: {} }
		}
	],
	animations: [
		{
			name: 'Slide',
			samplers: [{ input: 3, output: 4 }],
			channels: [{ sampler: 0, target: { node: 1, path: 'translation' } }]
		}
	]
};

const app = `
import { Assets, AssetsPlugin } from '@dark-star/assets/ecs';
import { createWorld, EntityCommands, query, read, Startup, system, write } from '@dark-star/ecs';
import {
	ActiveCamera, Animation, DirectionalLight3, Graphics, Light3, LightShadow3,
	Mesh, OrthographicCamera3, ShadowCaster3, ShadowReceiver3, material, mesh, model, quad
} from '@dark-star/graphics';
import { SpatialStatic } from '@dark-star/spatial';
import { Position3, Rotation3, Transforms3 } from '@dark-star/transforms3';
import { Render, RenderBackend } from './src/index.ts';

const backend = new URL(location.href).searchParams.get('backend');
const renderer = Render({ canvas: document.querySelector('canvas'), backend: RenderBackend[backend] });
const actor = (fps) => model('/actor.gltf')
	.bakeBones({ fps })
	.clips({ slide: 'Slide' });

let ids;
const setupScene = system([write(Assets), EntityCommands], async (assets, commands) => {
	ids = await assets.preload({
		// Each pose spans nine texels. The first clip's rigid transform
		// starts at column 7 of the 8-wide atlas and wraps to the next row.
		// The same shader must also address the held actor's 32-wide atlas.
		actor: actor(1),
		held: actor(30),
		panel: mesh()
			.add(quad({ width: 8, height: 4 }), material())
			.build()
	});
	commands.spawn([Mesh, Position3, ShadowReceiver3], (part) => {
		part.asset = ids.panel;
	});
	commands.spawn(2, [Mesh, Animation, Position3, ShadowCaster3, SpatialStatic], (part, animation, p, row) => {
		const target = row ? ids.held : ids.actor;
		part.asset = target.asset;
		animation.clip = target.clips.slide;
		animation.speed = row ? 0 : 1;
		p.x = row ? 2 : -1.5;
		p.y = -0.5;
		p.z = 1.5;
	});
	commands.spawn([ActiveCamera, Position3, Rotation3, OrthographicCamera3], (p, q, lens) => {
		p.z = 5;
		q.w = 1;
		lens.height = 4;
		lens.near = 0.1;
		lens.far = 12;
	});
	commands.spawn([DirectionalLight3, Light3, Rotation3, LightShadow3], (light, q, shadow) => {
		light.r = light.g = light.b = 1;
		light.intensity = 4;
		q.y = Math.sin(Math.PI / 8);
		q.w = Math.cos(Math.PI / 8);
		shadow.mapSize = 512;
		shadow.depthBias = 0.0005;
	});
});

const world = await createWorld()
	.addPlugin(AssetsPlugin)
	.addPlugin(Transforms3)
	.addPlugin(Graphics)
	.registerComponent(SpatialStatic)
	.addPlugin(renderer)
	.registerSystem(setupScene, Startup)
	.build();

const stats = renderer.stats(world);
while (
	!stats.countInstances(ids.panel) ||
	!stats.countInstances(ids.actor.asset) ||
	!stats.countInstances(ids.held.asset)
) {
	await new Promise(requestAnimationFrame);
	await world.tick(0);
}

const animations = query()
	.with(Mesh, Animation)
	.select(read(Mesh), write(Animation));

window.select = async (play) => {
	await world.execute([animations], (rows) => {
		for (const [count, meshes, animation] of rows) {
			for (let row = 0; row < count; row++) {
				const target = meshes.asset[row] === ids.actor.asset ? ids.actor : ids.held;
				animation.clip[row] = play ? target.clips.slide : 0;
			}
		}
	});
};
window.step = async (delta) => {
	await new Promise(requestAnimationFrame);
	await world.tick(delta);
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
			if (
				message.type() === 'error' ||
				/validation|invalid|shader error|could not specialize/i.test(message.text())
			) {
				errors.push(message.text());
			}
		});
		await page.route('http://localhost:47296/**', (route) =>
			route.fulfill({
				contentType: 'text/html',
				body: '<body style="margin:0"><canvas width="256" height="128"></canvas></body>'
			})
		);
		await page.route('http://localhost:47296/actor.gltf', (route) =>
			route.fulfill({ json: fixture })
		);
		await page.goto('http://localhost:47296/?backend=' + backend);
		await page.addScriptTag({ type: 'module', content: bundle.outputFiles[0].text });
		await page
			.waitForFunction(() => window.step !== undefined, undefined, { timeout: 15000 })
			.catch((error) => {
				throw errors.length ? new Error(errors.join('\n')) : error;
			});

		for (const [delta, x, play] of [
			[0, 80],
			[0.5, 112],
			[0.5, 144],
			[1, 144],
			[0, 80, false],
			[0, 80, true],
			[0.5, 112]
		]) {
			if (play !== undefined) {
				await page.evaluate((play) => window.select(play), play);
			}

			await page.evaluate((delta) => window.step(delta), delta);
			const image = (await page.screenshot()).toString('base64');
			const pixels = await page.evaluate(
				async ({ image, x }) => {
					const picture = new Image();
					picture.src = 'data:image/png;base64,' + image;
					await picture.decode();
					const context = new OffscreenCanvas(256, 128).getContext('2d');
					context.drawImage(picture, 0, 0);

					return [
						[x, 80],
						[x * 2 - 80, 48],
						[192, 80],
						[x - 48, 80],
						[16, 80],
						[x * 2 - 80, 112],
						[x * 2 - 128, 112]
					].map(([x, y]) => [...context.getImageData(x, y, 1, 1).data]);
				},
				{ image, x }
			);

			assert.deepEqual(errors, []);
			const [skin, rigid, held, shadow, lit, single, singleShadow] = pixels;
			const label = backend + ' at ' + x + ' ' + JSON.stringify(pixels);
			assert.ok(skin[0] > 120 && skin[1] < 5, label);
			assert.ok(rigid[2] > 230 && rigid[0] < 5, label);
			assert.ok(held[0] > 120 && held[1] < 5, label);
			assert.ok(shadow[0] < lit[0] - 40, label);
			assert.ok(single[0] > 120 && single[1] < 5, label);
			assert.ok(singleShadow[0] < lit[0] - 40, label);
		}

		await page.evaluate(() => window.dispose());
		await page.close();
		console.log(backend + ' skeletal, rigid, interpolated and shadow pixels passed');
	}
} finally {
	await browser.close();
}
