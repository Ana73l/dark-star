import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';
import { chromium } from 'playwright';

// The right half of the mesh survives the alpha cutoff. The overlapping blended
// primitive must leave the other half clear in the shadow map.
const positions = new Float32Array([
	-0.35, -0.35, 0, 0.35, -0.35, 0, 0.35, 0.35, 0, -0.35, 0.35, 0
]);
const colors = new Float32Array([1, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0]);
const indices = new Uint16Array([0, 1, 2, 0, 2, 3]);
const geometry = Buffer.concat(
	[positions, colors, indices].map((array) => Buffer.from(array.buffer))
);
const cutout = {
	asset: { version: '2.0' },
	buffers: [
		{
			byteLength: geometry.byteLength,
			uri: 'data:application/octet-stream;base64,' + geometry.toString('base64')
		}
	],
	bufferViews: [
		{ buffer: 0, byteLength: positions.byteLength },
		{ buffer: 0, byteOffset: positions.byteLength, byteLength: colors.byteLength },
		{
			buffer: 0,
			byteOffset: positions.byteLength + colors.byteLength,
			byteLength: indices.byteLength
		}
	],
	accessors: [
		{
			bufferView: 0,
			componentType: 5126,
			count: 4,
			type: 'VEC3',
			min: [-0.35, -0.35, 0],
			max: [0.35, 0.35, 0]
		},
		{ bufferView: 1, componentType: 5126, count: 4, type: 'VEC4' },
		{ bufferView: 2, componentType: 5123, count: indices.length, type: 'SCALAR' }
	],
	materials: [{ alphaMode: 'MASK', alphaCutoff: 0.5 }, { alphaMode: 'BLEND' }],
	meshes: [
		{
			primitives: [
				{ attributes: { POSITION: 0, COLOR_0: 1 }, indices: 2, material: 0 },
				{ attributes: { POSITION: 0 }, indices: 2, material: 1 }
			]
		}
	],
	nodes: [{ mesh: 0 }],
	scenes: [{ nodes: [0] }],
	scene: 0
};

const app = `
import { Assets, AssetsPlugin } from '@dark-star/assets/ecs';
import { createWorld, Entity, EntityCommands, query, Startup, system, write } from '@dark-star/ecs';
import {
	ActiveCamera, CameraViewport, DirectionalLight3, Graphics, Hidden, Light3, LightShadow3,
	Mesh, OrthographicCamera3, PointLight3, ShadowCaster3, ShadowReceiver3, SpotLight3, Tint,
	geometry, material, mesh, quad, texture
} from '@dark-star/graphics';
import { SpatialStatic } from '@dark-star/spatial';
import { Position3, Rotation3, Scale3, Transforms3 } from '@dark-star/transforms3';
import { Render, RenderBackend, ShadowQuality, ShadowSettings3 } from './src/index.ts';

const canvas = document.querySelector('canvas');
const backend = new URL(location.href).searchParams.get('backend');
const renderer = Render({ canvas, backend: RenderBackend[backend] });
let panel;

// Tilt the normal away from the sun. Small UV gradients must produce the
// same lighting as ordinary UVs, while collapsed UVs retain the face normal.
const image = document.createElement('canvas');
image.width = image.height = 2;
const context = image.getContext('2d');
context.fillStyle = '#1480b2';
context.fillRect(0, 0, 2, 2);
const surface = material({ normalTexture: texture(image.toDataURL()) });
const patch = (size) => geometry({
	positions: Float32Array.of(-0.2, -0.2, 0, 0.2, -0.2, 0, 0.2, 0.2, 0, -0.2, 0.2, 0),
	uvs: Float32Array.of(0, 0, size, 0, size, size, 0, size),
	indices: Uint16Array.of(0, 1, 2, 0, 2, 3)
});

const setupScene = system([write(Assets), EntityCommands], async (assets, commands) => {
	const ids = await assets.preload({
		cutout: '/cutout.gltf',
		panel: mesh().add(quad({ width: 2, height: 2 }), material()).build(),
		blocker: mesh().add(quad({ width: 0.7, height: 0.7 }), material()).build(),
		normals: mesh()
			.add(patch(1).translate(-0.5, 0, 0), surface)
			.add(patch(0.001), surface)
			.add(patch(0).translate(0.5, 0, 0), surface)
			.build()
	});
	panel = ids.panel;
	commands.spawn([Mesh, Position3, ShadowReceiver3], (part) => {
		part.asset = panel;
	});
	commands.spawn([Mesh, Position3, ShadowReceiver3], (part, position) => {
		part.asset = panel;
		position.y = 2;
	});
	commands.spawn([Mesh, Position3], (part, position) => {
		part.asset = panel;
		position.x = 6;
	});
	commands.spawn([Mesh, Position3], (part, position) => {
		part.asset = ids.normals;
		position.x = 6;
		position.y = 0.65;
		position.z = 0.1;
	});
	// Both blockers are entirely outside their camera's frustum.
	commands.spawn(2, [Mesh, Position3, ShadowCaster3, SpatialStatic, Scale3, Tint], (part, p, scale, tint, row) => {
		part.asset = ids.cutout;
		p.x = 2;
		p.y = row ? 2 : -0.65;
		p.z = 2;
		scale.x = scale.y = scale.z = 1;
		tint.a = 1;
	});
	for (const x of [0, 6]) {
		commands.spawn([Mesh, Position3, ShadowCaster3], (part, p) => {
			part.asset = ids.blocker;
			p.x = x + 2;
			p.z = 2;
		});
		commands.spawn([ActiveCamera, Position3, Rotation3, OrthographicCamera3, CameraViewport],
			(p, q, lens, viewport) => {
				p.x = x;
				p.z = 4;
				q.w = 1;
				lens.height = 2;
				lens.near = 0.1;
				lens.far = 10;
				viewport.x = x ? 0.5 : 0;
				viewport.width = 0.5;
				viewport.height = 1;
			}
		);
	}
	commands.spawn([DirectionalLight3, Light3, Rotation3, LightShadow3], (l, q, shadow) => {
		l.r = l.g = l.b = 1;
		l.intensity = 4;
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
const casters = query().with(ShadowCaster3, Position3).without(SpatialStatic).select(write(Position3));
const cameras = query().with(ActiveCamera, Position3).select(write(Position3));
const [[, fixedIds]] = query().with(ShadowCaster3, SpatialStatic).select(Entity).resolve(world);
const fixedId = fixedIds[0];
const cutouts = query().with(ShadowCaster3, SpatialStatic, Scale3, Tint).select(write(Scale3), write(Tint));
window.step = async (name) => {
	if (name === 'initial') {
		const deadline = performance.now() + 10000;
		while (!stats.countInstances(panel) && performance.now() < deadline) {
			await new Promise(requestAnimationFrame);
			await world.tick();
		}
	} else if (name === 'mirror' || name === 'transparent' || name === 'restore') {
		await world.execute([cutouts], (rows) => {
			for (const [count, scale, tint] of rows) {
				scale.x.fill(name === 'restore' ? 1 : -1, 0, count);
				tint.a.fill(name === 'transparent' ? 0 : 1, 0, count);
			}
		});
	} else if (name === 'hide') {
		await world.execute([EntityCommands], (commands) => commands.attach(fixedId, Hidden));
	} else if (name === 'show') {
		await world.execute([EntityCommands], (commands) => commands.detach(fixedId, Hidden));
	} else if (name === 'far' || name === 'near' || name === 'reset') {
		// The blocker stays eight units above and beside the panel while
		// the camera approaches. Its shadow must survive the cascade change.
		await world.execute([cameras, casters, write(ShadowSettings3)], (views, blockers, settings) => {
			Object.assign(settings, ShadowQuality.Medium, { distance: 9 });
			for (const [count, positions] of views) {
				positions.z.fill(name === 'far' ? 7 : name === 'near' ? 1.5 : 4, 0, count);
			}
			for (const [count, positions] of blockers) {
				const offset = name === 'reset' ? 2 : 8;
				for (let row = 0; row < count; row++) {
					positions.x[row] += offset - positions.z[row];
					positions.z[row] = offset;
				}
			}
		});
	} else if (name === 'walk' || name === 'back') {
		await world.execute([cameras], (rows) => {
			for (const [count, positions] of rows) {
				positions.y.fill(name === 'walk' ? 2 : 0, 0, count);
			}
		});
	} else if (name === 'move' || name === 'return') {
		await world.execute([casters], (rows) => {
			for (const [count, positions] of rows) {
				for (let row = 0; row < count; row++) {
					positions.y[row] = name === 'move' ? 0.7 : 0;
				}
			}
		});
	} else {
		await world.execute([write(ShadowSettings3)], (settings) => {
			Object.assign(settings, ShadowQuality[name] ?? ShadowQuality.Low);
			if (name === 'short') {
				settings.distance = 2;
			} else if (name === 'fade') {
				// The panel sits at depth 4, halfway through the last quarter.
				settings.distance = 0.1 + (4 - 0.1) / 0.875;
			} else if (name === 'overlap') {
				// Both cascades must contain the off-screen blocker at this split.
				settings.cascades = 2;
				settings.distance = 8.22;
			}
		});
	}
	await world.tick();
};
const suns = query()
	.with(DirectionalLight3, Light3)
	.select(write(Light3));
const lamps = query()
	.with(PointLight3, Position3)
	.select(write(Position3));
const spots = query()
	.with(SpotLight3, Rotation3)
	.select(write(Rotation3));

window.changeLights = async (step) => {
	if (step === 'combined') {
		await world.execute([suns, EntityCommands], (rows, commands) => {
			for (const [, light] of rows) {
				light.g[0] = light.b[0] = 0;
			}
			commands.spawn([DirectionalLight3, Light3, Rotation3], (light, rotation) => {
				light.g = light.intensity = rotation.w = 1;
			});
			commands.spawn([PointLight3, Light3, Position3], (point, light, p) => {
				point.range = 0.8;
				light.b = 1;
				light.intensity = 0.4;
				p.z = 0.5;
			});
		});
	} else if (step === 'spot') {
		await world.execute([suns, lamps, EntityCommands], (directions, points, commands) => {
			for (const [count, light] of directions) {
				for (let row = 0; row < count; row++) {
					light.intensity[row] = 0;
				}
			}
			for (const [, p] of points) {
				p.x[0] = 6;
			}
			commands.spawn([SpotLight3, Light3, Position3, Rotation3], (spot, light, p, q) => {
				spot.range = 3;
				spot.innerCone = 0.1;
				spot.outerCone = 0.5;
				light.r = light.intensity = p.z = q.w = 1;
			});
		});
	} else {
		await world.execute([spots], (rows) => {
			for (const [, q] of rows) {
				q.y[0] = Math.sin(0.31);
				q.w[0] = Math.cos(0.31);
			}
		});
	}
	await world.tick();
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
		await page.route('http://localhost:47292/**', (route) =>
			route.fulfill({
				contentType: 'text/html',
				body: '<body style="margin:0"><canvas width="256" height="128"></canvas></body>'
			})
		);
		await page.route('http://localhost:47292/cutout.gltf', (route) =>
			route.fulfill({ json: cutout })
		);
		await page.goto('http://localhost:47292/?backend=' + backend);
		await page.addScriptTag({ type: 'module', content: bundle.outputFiles[0].text });
		await page
			.waitForFunction(() => window.step !== undefined, undefined, { timeout: 10000 })
			.catch((error) => {
				throw errors.length ? new Error(errors.join('\n')) : error;
			});

		const sample = async (step, lighting = false) => {
			await page.evaluate(
				({ step, lighting }) => lighting ? window.changeLights(step) : window.step(step),
				{ step, lighting }
			);
			const image = (await page.screenshot()).toString('base64');
			const pixels = await page.evaluate(async (image) => {
				const picture = new Image();
				picture.src = 'data:image/png;base64,' + image;
				await picture.decode();
				const context = new OffscreenCanvas(256, 128).getContext('2d');
				context.drawImage(picture, 0, 0);
				return [
					[64, 64],
					[18, 64],
					[192, 64],
					[77, 105],
					[51, 105],
					[64, 20],
					[84, 64],
					[51, 64],
					[160, 22],
					[192, 22],
					[224, 22]
				].map(([x, y]) => Array.from(context.getImageData(x, y, 1, 1).data));
			}, image);
			assert.deepEqual(errors, []);
			return pixels;
		};

		const check = async (step, shaded) => {
			let pixels = (await sample(step)).map(([red]) => red);
			if (step === 'initial') {
				// The panel can finish uploading before the two off-screen caster models.
				const deadline = Date.now() + 10000;
				while (pixels[0] >= pixels[1] - 40 || pixels[3] >= pixels[1] - 40) {
					assert.ok(Date.now() < deadline, backend + ' missing initial shadows ' + pixels);
					pixels = (await sample(step)).map(([red]) => red);
				}
			}
			const [center, edge, other, fixed, hole, moved] = pixels;
			if (step === 'mirror' || step === 'transparent' || step === 'restore') {
				assert.equal(fixed < edge - 40, step === 'restore', backend + ' right cutout ' + pixels);
				assert.equal(hole < edge - 40, step === 'mirror', backend + ' left cutout ' + pixels);
			}
			if (step === 'hide' || step === 'show') {
				assert.equal(fixed < edge - 40, step === 'show', backend + ' fixed shadow ' + pixels);
			}
			if (step === 'move' || step === 'return') {
				assert.ok(Math.abs(hole - edge) < 5, backend + ' filled alpha cutout ' + pixels);
				assert.ok(fixed < edge - 40, backend + ' lost fixed shadow ' + pixels);
				assert.equal(
					moved < edge - 40,
					step === 'move',
					backend + ' stale depth ' + pixels
				);
			}
			assert.ok(
				edge > 130 && Math.abs(other - edge) < 5,
				backend + ' ' + step + ' lit ' + pixels
			);
			assert.ok(
				shaded ? center < edge - 40 : Math.abs(center - edge) < 5,
				backend + ' ' + step + ' center ' + pixels
			);
		};

		await check('initial', true);
		await check('mirror', true);
		await check('transparent', true);
		await check('restore', true);
		await check('hide', true);
		await check('show', true);
		await check('Disabled', false);
		await check('short', false);
		await check('Low', true);

		// Move beyond the moving blocker and expose another instance of the same
		// cutout. Walk back and check both the original depth and the moving layer.
		await check('move', false);
		await check('return', true);
		for (let visit = 0; visit < 2; visit++) {
			const [, edge, , , , , solid, hole] = await sample('walk');
			assert.ok(solid[0] < edge[0] - 40, backend + ' missing new fixed shadow');
			assert.ok(Math.abs(hole[0] - edge[0]) < 5, backend + ' stale moving shadow');
			const [center, lit, , fixed] = await sample('back');
			assert.ok(center[0] < lit[0] - 40, backend + ' missing moving shadow on return');
			assert.ok(fixed[0] < lit[0] - 40, backend + ' lost original fixed shadow');
		}

		const overlap = await sample('overlap');
		const [dark, lit] = overlap;
		const [mapped, tiny, collapsed] = overlap.slice(-3);
		assert.ok(dark[0] < lit[0] - 40, backend + ' missing caster in overlap');
		assert.ok(Math.abs(mapped[0] - tiny[0]) < 5, backend + ' normal map lost at small UV scale');
		assert.ok(collapsed[0] > mapped[0] + 40, backend + ' invalid fallback for collapsed UVs');

		const [fading] = await sample('fade');
		assert.ok(fading[0] > dark[0] + 10 && fading[0] < lit[0] - 10, backend + ' range fade');

		await check('far', true);
		await check('near', true);
		await check('reset', true);
		await check('Medium', true);
		await check('High', true);
		await check('Ultra', true);
		// Revisit cached cascade and filter variants on stationary meshes.
		await check('Low', true);
		await check('Medium', true);
		await check('High', true);
		await check('Ultra', true);
		await check('move', false);
		await check('return', true);
		await check('move', false);
		await check('Disabled', false);

		// Red sunlight is shadowed. Green fill and blue lamplight remain independent.
		await check('Low', false);
		await check('return', true);
		const [center, edge, other] = await sample('combined', true);
		assert.ok(center[0] < edge[0] - 40, backend + ' missing sun shadow');
		assert.ok(center[1] > 130 && Math.abs(center[1] - edge[1]) < 5, backend + ' shadowed fill');
		assert.ok(center[2] > edge[2] + 50 && Math.abs(edge[2] - other[2]) < 5, backend + ' lamp range');

		// Turn off all directional lights and move the point light into the second view.
		const [inside, outside, moved, , , , penumbra] = await sample('spot', true);
		assert.ok(inside[0] > penumbra[0] + 10 && penumbra[0] > outside[0] + 10, backend + ' spot falloff');
		assert.ok(moved[2] > inside[2] + 50, backend + ' stale lamp');
		assert.ok(inside[1] < center[1] - 50, backend + ' stale directional');
		const [away, toward] = await sample('rotate', true);
		assert.ok(toward[0] > away[0] + 30, backend + ' spotlight rotation');
		assert.deepEqual(errors, []);
		await page.evaluate(() => window.dispose());
		await page.close();
		console.log(backend + ' direct lighting and shadow pixels passed');
	}
} finally {
	await browser.close();
}
