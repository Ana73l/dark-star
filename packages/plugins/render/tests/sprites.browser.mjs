import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';
import { chromium } from 'playwright';

const app = `
import { Assets, AssetsPlugin } from '@dark-star/assets/ecs';
import { createWorld, Entity, EntityCommands, query, Startup, system, write } from '@dark-star/ecs';
import {
	ActiveCamera, Animation, CameraViewport, DrawOrder2, Graphics, Hidden, Mesh, OrthographicCamera2,
	OrthographicCamera3, RenderLayers, Sprite2, Tint, mesh, quad, sprite, spriteSheet, unlit
} from '@dark-star/graphics';
import { Position2, Rotation2, Scale2, Transforms2 } from '@dark-star/transforms2';
import { Position3, Rotation3 } from '@dark-star/transforms3';
import { Render, RenderBackend } from './src/index.ts';

const canvas = document.querySelector('canvas');
const backend = new URL(location.href).searchParams.get('backend');
const renderer = Render({ canvas, backend: RenderBackend[backend], clearColor: [0, 0, 0] });
const calls = [];
if (backend === 'WebGL2') {
	const gl = WebGL2RenderingContext.prototype;
	const draw = gl.drawArraysInstanced;
	gl.drawArraysInstanced = function (...args) {
		calls.push(args[3]);
		return draw.apply(this, args);
	};
} else {
	const pass = GPURenderPassEncoder.prototype;
	const draw = pass.draw;
	pass.draw = function (...args) {
		if (args[0] === 4) {
			calls.push(args[1]);
		}
		return draw.apply(this, args);
	};
}

const pixels = new OffscreenCanvas(2, 2).getContext('2d');
for (const [i, color] of ['red', 'lime', 'blue', 'white'].entries()) {
	pixels.fillStyle = color;
	pixels.fillRect(i % 2, i >> 1, 1, 1);
}
const url = URL.createObjectURL(await pixels.canvas.convertToBlob());
const sheet = spriteSheet(url, { frameWidth: 1, frameHeight: 1 });
let ids;
const setupScene = system([write(Assets), EntityCommands], async (assets, commands) => {
	ids = await assets.preload({
		red: sheet.frame(0, 0),
		green: sheet.frame(1, 0),
		blue: sheet.frame(0, 1),
		white: sheet.frame(1, 1),
		full: sprite(url, { pivot: { x: 0, y: 1 } })
	});
	commands.spawn([ActiveCamera, Position2, OrthographicCamera2, RenderLayers], (p, lens, layers) => {
		lens.height = 4;
		layers.mask = 1;
	});
	for (const [i, id] of [ids.red, ids.green, ids.blue, ids.white].entries()) {
		commands.spawn([Sprite2, Position2], (image, p) => {
			image.asset = id;
			p.x = i - 3.5;
			p.y = 1;
		});
	}
	commands.spawn([Sprite2, Position2, Scale2, Rotation2], (image, p, scale, angle) => {
		image.asset = ids.full;
		p.x = 2;
		p.y = -1;
		angle.radians = Math.PI / 2;
		scale.x = 1;
		scale.y = 0.5;
	});
	commands.spawn([Sprite2, Position2], (image, p) => {
		image.asset = ids.red;
		p.x = 20;
	});
});

const world = await createWorld()
	.addPlugin(AssetsPlugin)
	.addPlugin(Transforms2)
	.addPlugin(Graphics)
	.addPlugin(renderer)
	.registerSystem(setupScene, Startup)
	.build();

const actor = query().with(Sprite2, Animation).select(Entity);
const backdrop = query().with(Mesh).select(Entity);
window.step = async (step) => {
	if (step === 'hideActor' || step === 'hideBackdrop' || step === 'showBoth') {
		const [[, actors]] = actor.resolve(world);
		const [[, panels]] = backdrop.resolve(world);
		await world.execute([EntityCommands], (commands) => {
			if (step === 'hideActor') {
				commands.attach(actors[0], Hidden);
			} else if (step === 'hideBackdrop') {
				commands.attach(panels[0], Hidden);
			} else {
				commands.detach(panels[0], Hidden);
				commands.detach(actors[0], Hidden);
			}
		});
	}
	if (step === 'animate') {
		await world.execute([write(Assets), EntityCommands], async (assets, commands) => {
			const { hero } = await assets.preload({
				hero: sheet.clips({ walk: { row: 1, frames: 2, fps: 4 } })
			});
			commands.spawn([Sprite2, Position2, Animation], (image, p, animation) => {
				image.asset = hero.asset;
				p.x = 2;
				p.y = 1;
				animation.clip = hero.clips.walk;
				animation.speed = 1;
				animation.loop = true;
			});
		});
	}
	if (step === 'overlap') {
		await world.execute([EntityCommands], (commands) => {
			for (const order of [2, 1]) {
				commands.spawn([Sprite2, Position2, Tint, DrawOrder2], (image, p, tint, draw) => {
					image.asset = ids.white;
					tint.r = order === 1 ? 1 : 0;
					tint.b = order === 2 ? 1 : 0;
					tint.a = order === 2 ? 0.5 : 1;
					draw.order = order;
					p.y = -1;
				});
			}
		});
	}
	if (step === 'unload' || step === 'reload') {
		await world.execute([write(Assets)], async (assets) => {
			for (const id of Object.values(ids)) {
				if (step === 'unload') {
					assets.unload(id);
				} else {
					await assets.load(id);
				}
			}
		});
	}
	if (step === 'overlay') {
		await world.execute([EntityCommands], (commands) => {
			const camera = [ActiveCamera, Position2, OrthographicCamera2, CameraViewport, RenderLayers];
			commands.spawn(camera, (p, lens, viewport, layers) => {
				lens.height = 2;
				viewport.width = viewport.height = 0.5;
				viewport.order = 1;
				layers.mask = 2;
				p.x = 20;
			});
			commands.spawn([Sprite2, Position2, RenderLayers], (image, p, layers) => {
				image.asset = ids.green;
				p.x = 20;
				layers.mask = 2;
			});
		});
	}
	if (step === 'mesh') {
		let panel;
		await world.execute([write(Assets), EntityCommands], async (assets, commands) => {
			const background = mesh()
				.add(quad({ width: 10, height: 5 }), unlit({ color: 0xffff00 }))
				.build();
			panel = (await assets.preload({ background })).background;
			commands.spawn([Mesh, Position3], (part) => {
				part.asset = panel;
			});
			commands.spawn([ActiveCamera, Position3, Rotation3, OrthographicCamera3], (p, q, lens) => {
				p.z = 4;
				q.w = 1;
				lens.height = 4;
				lens.near = 0.1;
				lens.far = 10;
			});
		});
		const deadline = performance.now() + 10000;
		while (!renderer.stats(world).countInstances(panel)) {
			await new Promise(requestAnimationFrame);
			await world.tick();
			if (performance.now() > deadline) {
				throw new Error('Timed out preparing background mesh');
			}
		}
	}
	if (step === 'grow') {
		await world.execute([EntityCommands], (commands) => {
			commands.spawn(4096, [Sprite2, Position2], (image, p) => {
				image.asset = ids.blue;
				p.x = 3;
			});
		});
	}

	calls.length = 0;
	await new Promise(requestAnimationFrame);
	await world.tick(step === 'advance' ? 0.25 : 0);
	return { calls, red: renderer.stats(world).countInstances(ids.red) };
};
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

		const frames = [
			[8, 16, 255, 0, 0],
			[24, 16, 0, 255, 0],
			[40, 16, 0, 0, 255],
			[56, 16, 255, 255, 255],
			[84, 40, 255, 0, 0],
			[84, 24, 0, 255, 0],
			[92, 40, 0, 0, 255],
			[92, 24, 255, 255, 255]
		];
		assert.deepEqual(await check('sheet', frames), { calls: [4, 1], red: 1 });
		await check('overlap', [...frames, [64, 48, 188, 0, 188]]);
		assert.deepEqual(await check('unload', [[8, 16, 0, 0, 0]]), { calls: [], red: 0 });
		await check('reload', frames);
		await check('overlay', [
			[32, 16, 0, 255, 0],
			[8, 16, 255, 0, 0]
		]);
		await check('mesh', [
			[120, 8, 255, 255, 0],
			[8, 16, 255, 0, 0],
			[64, 48, 188, 0, 188]
		]);
		const grown = await check('grow', [
			[112, 32, 0, 0, 255],
			[64, 48, 188, 0, 188]
		]);
		assert.ok(grown.calls.some((count) => count >= 4096));
		await check('animate', [[96, 16, 0, 0, 255]]);
		await check('advance', [[96, 16, 255, 255, 255]]);
		await check('hold', [[96, 16, 255, 255, 255]]);
		await check('advance', [[96, 16, 0, 0, 255]]);
		// Hiding the sprite reveals the yellow mesh. Hiding both exposes the clear color.
		await check('hideActor', [[96, 16, 255, 255, 0]]);
		await check('advance', [[96, 16, 255, 255, 0]]);
		await check('hideBackdrop', [[96, 16, 0, 0, 0]]);
		await check('showBoth', [[96, 16, 255, 255, 255], [120, 8, 255, 255, 0]]);
		await page.evaluate(() => window.dispose());
		await page.close();
		console.log(backend + ' instanced sprites and sheet pixels passed');
	}
} finally {
	await browser.close();
}
