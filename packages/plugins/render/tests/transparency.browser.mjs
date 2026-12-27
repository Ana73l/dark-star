import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';
import { chromium } from 'playwright';

const origin = 'http://localhost:47291';
const canvasSize = 96;
const quad = new Float32Array([-0.75, -0.75, 0, 0.75, -0.75, 0, 0.75, 0.75, 0, -0.75, 0.75, 0]);
const indices = new Uint16Array([0, 1, 2, 0, 2, 3]);
const vertices = new Float32Array(quad.length * 2);
vertices.set(quad);
vertices.set(quad, quad.length);

for (let offset = 2; offset < quad.length; offset += 3) {
	vertices[offset] = 0.25;
	vertices[quad.length + offset] = -0.25;
}

const geometry = Buffer.concat([Buffer.from(vertices.buffer), Buffer.from(indices.buffer)]);

const blended = (color) => ({
	alphaMode: 'BLEND',
	doubleSided: true,
	extensions: { KHR_materials_unlit: {} },
	pbrMetallicRoughness: { baseColorFactor: color }
});

const model = (reversed) => ({
	asset: { version: '2.0' },
	extensionsUsed: ['KHR_materials_unlit'],
	buffers: [
		{
			byteLength: geometry.byteLength,
			uri: `data:application/octet-stream;base64,${geometry.toString('base64')}`
		}
	],
	bufferViews: [
		{ buffer: 0, byteLength: quad.byteLength },
		{ buffer: 0, byteOffset: quad.byteLength, byteLength: quad.byteLength },
		{ buffer: 0, byteOffset: vertices.byteLength, byteLength: indices.byteLength }
	],
	accessors: [
		...[0.25, -0.25].map((z, bufferView) => ({
			bufferView,
			componentType: 5126,
			count: quad.length / 3,
			type: 'VEC3',
			min: [-0.75, -0.75, z],
			max: [0.75, 0.75, z]
		})),
		{ bufferView: 2, componentType: 5123, count: indices.length, type: 'SCALAR' }
	],
	materials: [blended([1, 0, 0, 0.5]), blended([0, 0, 1, 0.5])],
	meshes: [
		{ primitives: [{ attributes: { POSITION: 0 }, indices: 2, material: 0 }] },
		{ primitives: [{ attributes: { POSITION: 1 }, indices: 2, material: 1 }] }
	],
	// Each node's origin has the opposite depth order to its actual geometry.
	nodes: [
		{ mesh: 0, translation: [0, 0, -0.1] },
		{ mesh: 1, translation: [0, 0, 0.1] }
	],
	scenes: [{ nodes: reversed ? [1, 0] : [0, 1] }],
	scene: 0
});

const darkModel = () => {
	const scene = model(false);
	scene.materials[0] = {
		...blended([0.0018, 0.0018, 0.0018, 1]),
		alphaMode: 'OPAQUE'
	};
	scene.scenes[0].nodes = [0];
	return scene;
};

const textureModel = (compressed) => {
	const scene = model(false);
	const uv = new Float32Array([0, 0, 64, 0, 64, 64, 0, 64]);
	const bytes = Buffer.concat([geometry, Buffer.from(uv.buffer)]);
	scene.buffers[0] = {
		byteLength: bytes.byteLength,
		uri: `data:application/octet-stream;base64,${bytes.toString('base64')}`
	};
	scene.bufferViews.push({
		buffer: 0,
		byteOffset: geometry.byteLength,
		byteLength: uv.byteLength
	});
	scene.accessors.push({ bufferView: 3, componentType: 5126, count: 4, type: 'VEC2' });
	scene.meshes[0].primitives[0].attributes.TEXCOORD_0 = 3;
	scene.materials[0] = blended([1, 1, 1, 0.8]);
	scene.materials[0].pbrMetallicRoughness.baseColorTexture = { index: 0 };
	scene.scenes[0].nodes = [0];
	scene.samplers = [{ minFilter: 9987 }];
	scene.images = [{ uri: '/blue.png' }];
	scene.textures = [{ source: 0, sampler: 0 }];

	if (compressed) {
		scene.extensionsUsed.push('MSFT_texture_dds');
		scene.textures[0].extensions = { MSFT_texture_dds: { source: 1 } };
		scene.images.push({ uri: '/mips.dds' });
	}

	return scene;
};

const dds = Buffer.alloc(128 + 7 * 8);
for (const [offset, value] of [
	[0, 0x2053_4444],
	[4, 124],
	[12, 8],
	[16, 8],
	[28, 4],
	[76, 32],
	[80, 4],
	[84, 0x3154_5844]
]) {
	dds.writeUInt32LE(value, offset);
}
// Level zero is red. All three lower levels are green.
for (let block = 0; block < 7; block++) {
	dds.writeUInt16LE(block < 4 ? 0xf800 : 0x07e0, 128 + block * 8);
}
const blue = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAEUlEQVR4nGNgYPj/Hz8eEQoAQ1d/gZtbdTsAAAAASUVORK5CYII=',
	'base64'
);

const app = `
import { Assets, AssetsPlugin } from '@dark-star/assets/ecs';
import { createWorld, EntityCommands, query, read, resource, Startup, system, write } from '@dark-star/ecs';
import { ActiveCamera, Graphics, Mesh, OrthographicCamera3 } from '@dark-star/graphics';
import { Position3, Rotation3, Scale3, Transforms3 } from '@dark-star/transforms3';

import { Render, RenderBackend } from './src/index.ts';

const backend = new URL(location.href).searchParams.get('backend');
const canvas = document.querySelector('canvas');
const Ids = resource([Assets], (assets) => assets.register({
	nearFirst: '/near-first.gltf',
	farFirst: '/far-first.gltf',
	compressed: '/compressed.gltf',
	bitmap: '/bitmap.gltf',
	bitmapVariant: '/bitmap-variant.gltf',
	dark: '/dark.gltf'
}));
const meshes = query().with(Mesh).select(write(Mesh));
const transforms = query().with(Mesh, Rotation3, Scale3).select(write(Rotation3), write(Scale3));
const positionedMeshes = query().with(Mesh, Position3).select(write(Mesh), write(Position3));
let draws = 0;
let instances = 0;
let screenDraws = 0;
let mipmaps = 0;
let compressedUploads = 0;
let bitmaps = 0;
let bitmapReleases = 0;
let clampedSamplers = 0;
let materialSamplers = 0;
const bitmapTextures = new WeakSet();
const specializedPipelines = new WeakSet();
let specializedDraws = 0;
let allowSpecializations;
const [encoder, drawMethod] = backend === 'WebGPU'
	? [GPURenderPassEncoder.prototype, 'drawIndexed']
	: [WebGL2RenderingContext.prototype, 'drawElementsInstanced'];
const draw = encoder[drawMethod];
encoder[drawMethod] = function (...args) {
	draws++;
	instances += args[backend === 'WebGPU' ? 1 : 4];
	return draw.apply(this, args);
};

if (backend === 'WebGPU') {
	const gate = new Promise((resolve) => { allowSpecializations = resolve; });
	const createPipeline = GPUDevice.prototype.createRenderPipelineAsync;
	GPUDevice.prototype.createRenderPipelineAsync = function (descriptor) {
		const pipeline = createPipeline.call(this, descriptor);
		if (descriptor.vertex.buffers?.[2]?.attributes.length !== 2) return pipeline;
		return pipeline.then(async (result) => {
			await gate;
			specializedPipelines.add(result);
			return result;
		});
	};
	const setPipeline = GPURenderPassEncoder.prototype.setPipeline;
	GPURenderPassEncoder.prototype.setPipeline = function (pipeline) {
		if (specializedPipelines.has(pipeline)) specializedDraws++;
		return setPipeline.call(this, pipeline);
	};
	const create = GPUDevice.prototype.createTexture;
	GPUDevice.prototype.createTexture = function (descriptor) {
		const texture = create.call(this, descriptor);
		if (descriptor.format.startsWith('bc1')) {
			compressedUploads++;
		} else if (descriptor.format === 'rgba8unorm-srgb') {
			bitmapTextures.add(texture);
			bitmaps++;
			if (descriptor.mipLevelCount > 1) mipmaps++;
		}
		return texture;
	};
	const destroy = GPUTexture.prototype.destroy;
	GPUTexture.prototype.destroy = function () {
		if (bitmapTextures.has(this)) bitmapReleases++;
		return destroy.call(this);
	};
	const createSampler = GPUDevice.prototype.createSampler;
	GPUDevice.prototype.createSampler = function (descriptor) {
		if (descriptor.addressModeU !== undefined) materialSamplers++;
		if (descriptor.addressModeU === 'clamp-to-edge' && descriptor.lodMaxClamp === 0) clampedSamplers++;
		return createSampler.call(this, descriptor);
	};
} else {
	const drawArrays = WebGL2RenderingContext.prototype.drawArrays;
	WebGL2RenderingContext.prototype.drawArrays = function (...args) {
		screenDraws++;
		return drawArrays.apply(this, args);
	};
	const createSampler = WebGL2RenderingContext.prototype.createSampler;
	WebGL2RenderingContext.prototype.createSampler = function () {
		materialSamplers++;
		return createSampler.call(this);
	};
	const bitmap = WebGL2RenderingContext.prototype.texImage2D;
	WebGL2RenderingContext.prototype.texImage2D = function (...args) {
		if (args.at(-1) instanceof ImageBitmap) {
			bitmapTextures.add(this.getParameter(this.TEXTURE_BINDING_2D));
			bitmaps++;
		}
		return bitmap.apply(this, args);
	};
	const destroy = WebGL2RenderingContext.prototype.deleteTexture;
	WebGL2RenderingContext.prototype.deleteTexture = function (texture) {
		if (bitmapTextures.has(texture)) bitmapReleases++;
		return destroy.call(this, texture);
	};
	const generate = WebGL2RenderingContext.prototype.generateMipmap;
	WebGL2RenderingContext.prototype.generateMipmap = function (target) {
		mipmaps++;
		return generate.call(this, target);
	};
	const upload = WebGL2RenderingContext.prototype.compressedTexImage2D;
	WebGL2RenderingContext.prototype.compressedTexImage2D = function (...args) {
		compressedUploads++;
		return upload.apply(this, args);
	};
	const samplers = new WeakSet();
	const samplerParameter = WebGL2RenderingContext.prototype.samplerParameteri;
	WebGL2RenderingContext.prototype.samplerParameteri = function (sampler, parameter, value) {
		if (parameter === this.TEXTURE_WRAP_S && value === this.CLAMP_TO_EDGE) samplers.add(sampler);
		if (parameter === this.TEXTURE_MIN_FILTER && value === this.LINEAR && samplers.has(sampler)) clampedSamplers++;
		return samplerParameter.call(this, sampler, parameter, value);
	};
}

try {
	const setupScene = system([write(Assets), read(Ids), EntityCommands], async (assets, ids, commands) => {
		await assets.preload(ids);
		commands.spawn([ActiveCamera, Position3, Rotation3, OrthographicCamera3], (position, rotation, camera) => {
			position.z = 4;
			rotation.w = 1;
			camera.height = 2;
			camera.near = 0.1;
			camera.far = 20;
		});
		commands.spawn([Mesh, Position3, Rotation3, Scale3], (mesh) => { mesh.asset = ids.nearFirst; });
	});

	const world = await createWorld()
		.addPlugin(AssetsPlugin)
		.addPlugin(Transforms3)
		.addPlugin(Graphics)
		.addPlugin(Render({ canvas, backend: RenderBackend[backend] }))
		.registerResource(Ids)
		.registerSystem(setupScene, Startup)
		.build();

	let previousOrder = false;
	window.renderPose = async ({ reversed, yaw, scaleZ }) => {
		if (reversed !== previousOrder) {
			await world.execute([read(Ids), meshes], (ids, rows) => {
				rows.each((mesh) => { mesh.asset = reversed ? ids.farFirst : ids.nearFirst; });
			});
			previousOrder = reversed;
		}
		await world.execute([transforms], (rows) => {
			rows.each((rotation, scale) => {
				rotation.y = Math.sin(yaw / 2);
				rotation.w = Math.cos(yaw / 2);
				scale.x = 1;
				scale.y = 1;
				scale.z = scaleZ;
			});
		});

		for (let frame = 0; frame < 60; frame++) {
			await new Promise(requestAnimationFrame);
			draws = 0;
			await world.tick();
			if (draws === 2) return;
		}
		throw new Error('Expected two transparent draws');
	};
	let added = false;
	window.finishSpecializations = async () => {
		allowSpecializations();
		for (let frame = 0; frame < 60 && specializedDraws === 0; frame++) {
			await new Promise(requestAnimationFrame);
			await world.tick();
		}
		return specializedDraws;
	};
	const drawTextures = async (count) => {
		for (let frame = 0; frame < 60; frame++) {
			await new Promise(requestAnimationFrame);
			draws = instances = 0;
			await world.tick();
			if (instances === count) return { draws, mipmaps, compressedUploads, bitmaps, bitmapReleases, clampedSamplers, materialSamplers };
		}
		throw new Error('Unexpected number of textured instances');
	};
	window.renderTexture = async (compressed) => {
		await world.execute([read(Ids), meshes, transforms, EntityCommands], (ids, rows, poses, commands) => {
			const asset = compressed ? ids.compressed : ids.bitmap;
			rows.each((mesh) => { mesh.asset = asset; });
			poses.each((rotation, scale) => {
				rotation.y = 0;
				rotation.w = 1;
				scale.x = scale.y = scale.z = 1;
			});
			if (!added) {
				commands.spawn([Mesh, Position3, Rotation3, Scale3], (mesh, position) => {
					mesh.asset = asset;
					position.z = 0.2;
				});
				added = true;
			}
		});
		return drawTextures(2);
	};
	window.renderSharedTexture = async () => {
		await world.execute([write(Assets), read(Ids), meshes], (assets, ids, rows) => {
			assets.unload(ids.compressed);
			let row = 0;
			rows.each((mesh) => { mesh.asset = row++ === 0 ? ids.bitmap : ids.bitmapVariant; });
		});
		return drawTextures(2);
	};
	window.unloadBitmap = async (variant) => {
		await world.execute([write(Assets), read(Ids)], (assets, ids) => {
			assets.unload(variant ? ids.bitmapVariant : ids.bitmap);
		});
		return drawTextures(variant ? 0 : 1);
	};
	window.reloadBitmap = async () => {
		await world.execute([write(Assets), read(Ids)], (assets, ids) => assets.load(ids.bitmapVariant));
		return drawTextures(1);
	};
	window.renderDark = async (blended) => {
		await world.execute([read(Ids), positionedMeshes], (ids, rows) => {
			let row = 0;
			rows.each((mesh, position) => {
				const dark = row++ === 0;
				mesh.asset = dark ? ids.dark : ids.nearFirst;
				position.x = dark ? 0 : blended ? 1.25 : 3;
			});
		});
		for (let frame = 0; frame < 60; frame++) {
			await new Promise(requestAnimationFrame);
			draws = screenDraws = 0;
			await world.tick();
			if (draws === (blended ? 3 : 1) && screenDraws === Number(blended)) return;
		}
		throw new Error('Expected the WebGL2 ' + (blended ? 'blend' : 'direct') + ' pass');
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

try {
	for (const backend of ['WebGPU', 'WebGL2']) {
		const page = await browser.newPage();
		let bitmapRequests = 0;
		await page.route(`${origin}/**`, async (route) => {
			const { pathname } = new URL(route.request().url());

			if (pathname === '/app.js') {
				await route.fulfill({
					contentType: 'text/javascript',
					body: bundle.outputFiles[0].text
				});
			} else if (pathname === '/compressed.gltf' || pathname === '/bitmap.gltf') {
				await route.fulfill({ json: textureModel(pathname === '/compressed.gltf') });
			} else if (pathname === '/bitmap-variant.gltf') {
				const variant = textureModel(false);
				variant.samplers[0] = { minFilter: 9729, wrapS: 33071 };
				await route.fulfill({ json: variant });
			} else if (pathname === '/blue.png' || pathname === '/mips.dds') {
				if (pathname === '/blue.png') {
					bitmapRequests++;
				}
				await route.fulfill({ body: pathname === '/blue.png' ? blue : dds });
			} else if (pathname === '/dark.gltf') {
				await route.fulfill({ json: darkModel() });
			} else if (pathname.endsWith('.gltf')) {
				await route.fulfill({ json: model(pathname === '/far-first.gltf') });
			} else {
				await route.fulfill({
					contentType: 'text/html',
					body: `<canvas width="${canvasSize}" height="${canvasSize}"></canvas><script src="/app.js" type="module"></script>`
				});
			}
		});
		await Promise.race([
			page.waitForEvent('pageerror').then((error) => {
				throw error;
			}),
			(async () => {
				await page.goto(`${origin}/?backend=${backend}`);
				await page.waitForFunction(() => window.renderPose || window.startupError);
			})()
		]);
		assert.equal(await page.evaluate(() => window.startupError), undefined);

		const pixel = async () => {
			const image = (await page.locator('canvas').screenshot()).toString('base64');

			return page.evaluate(async (data) => {
				const image = new Image();
				image.src = `data:image/png;base64,${data}`;
				await image.decode();
				const canvas = document.createElement('canvas');
				canvas.width = image.width;
				canvas.height = image.height;
				const ctx = canvas.getContext('2d');
				ctx.drawImage(image, 0, 0);
				return [...ctx.getImageData(image.width / 2, image.height / 2, 1, 1).data];
			}, image);
		};

		let reversed = false;
		for (const pose of [
			{ yaw: 0, scaleZ: 1, redInFront: true },
			{ yaw: (2 * Math.PI) / 3, scaleZ: 1, redInFront: false },
			{ yaw: 0, scaleZ: -1.5, redInFront: false }
		]) {
			await page.evaluate((pose) => window.renderPose(pose), { ...pose, reversed });
			const first = await pixel();
			reversed = !reversed;
			await page.evaluate((pose) => window.renderPose(pose), { ...pose, reversed });
			const second = await pixel();
			assert.deepEqual(
				first,
				second,
				`${backend} changes the blend when node order reverses`
			);
			assert.equal(
				first[0] > first[2],
				pose.redInFront,
				`${backend} blends the layers out of order`
			);
		}

		if (backend === 'WebGPU') {
			assert.ok(await page.evaluate(() => window.finishSpecializations()));
		}

		const bitmap = await page.evaluate(() => window.renderTexture(false));
		const bitmapPixel = await pixel();
		assert.equal(bitmap.draws, 1);
		assert.ok(bitmap.mipmaps > 0);
		assert.ok(bitmapPixel[2] > bitmapPixel[1]);
		const compressed = await page.evaluate(() => window.renderTexture(true));
		const compressedPixel = await pixel();
		assert.equal(compressed.draws, 1);
		assert.equal(compressed.materialSamplers, 1);
		if (compressed.compressedUploads > 0) {
			assert.ok(compressedPixel[1] > Math.max(compressedPixel[0], compressedPixel[2]));
		} else {
			assert.ok(compressedPixel[2] > compressedPixel[1]);
		}

		const shared = await page.evaluate(() => window.renderSharedTexture());
		assert.equal(shared.draws, 2);
		assert.equal(shared.bitmaps, 1);
		assert.equal(shared.mipmaps, 1);
		assert.equal(shared.clampedSamplers, 1);
		assert.equal(shared.materialSamplers, 2);
		assert.equal(bitmapRequests, 1);
		const remaining = await page.evaluate(() => window.unloadBitmap(false));
		assert.equal(remaining.bitmapReleases, 0);
		const remainingPixel = await pixel();
		assert.ok(remainingPixel[2] > remainingPixel[1]);
		const released = await page.evaluate(() => window.unloadBitmap(true));
		assert.equal(released.bitmapReleases, 1);
		const reloaded = await page.evaluate(() => window.reloadBitmap());
		assert.equal(reloaded.bitmaps, 2);
		assert.equal(reloaded.mipmaps, 1);
		assert.equal(bitmapRequests, 2);

		if (backend === 'WebGL2') {
			await page.evaluate(() => window.renderDark(false));
			const direct = await pixel();
			await page.evaluate(() => window.renderDark(true));
			const composited = await pixel();
			assert.ok(direct[0] >= 5, 'Expected visible shadow detail');
			for (let channel = 0; channel < 3; channel++) {
				assert.ok(
					Math.abs(composited[channel] - direct[channel]) <= 1,
					`WebGL2 changes opaque color between passes: ${direct} -> ${composited}`
				);
			}
		}

		await page.evaluate(() => window.disposeWorld());
		await page.close();
		console.log(
			`${backend} transparency, mipmaps, and texture reuse passed (${compressed.compressedUploads > 0 ? 'BC uploads' : 'bitmap fallback'})`
		);
	}
} finally {
	await browser.close();
}
