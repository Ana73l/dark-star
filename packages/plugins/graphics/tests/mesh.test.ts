import { AssetManager, isAssetDescriptor } from '@dark-star/assets';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';

import {
	box,
	cylinder,
	defaultMaterial,
	material,
	mesh,
	model,
	ModelType,
	registerGraphicsLoaders,
	texture,
	TextureType,
	unlit,
	type MeshDescriptor
} from '../src';

describe('mesh composition', () => {
	it('supports every primitive in declaration order, sharing a single default material', async () => {
		using assets = new AssetManager();
		const stores = registerGraphicsLoaders(assets);

		const shapes = mesh()
			.box()
			.sphere()
			.cylinder()
			.cone()
			.capsule()
			.plane()
			.quad()
			.torus()
			.build();

		const ids = assets.register({ shapes, white: defaultMaterial });

		expectTypeOf(ids.shapes).toEqualTypeOf<number>();
		expect(stores.meshes.get(ids.shapes)).toBeUndefined();
		expect(stores.geometries.revision).toBe(0);

		await assets.load(ids.shapes);

		const { parts } = stores.meshes.get(ids.shapes)!;

		expect(parts).toHaveLength(8);
		expect(parts.every((part) => part.material === ids.white)).toBe(true);
		expect(
			parts.map(({ geometry }) => stores.geometries.get(geometry)?.indices?.length)
		).toEqual([36, 2880, 384, 192, 3072, 6, 6, 2304]);
		expect(stores.materials.get(ids.white)).toMatchObject({
			color: [1, 1, 1, 1],
			emissive: [0, 0, 0],
			metallic: 0,
			roughness: 1,
			unlit: false,
			doubleSided: false
		});
	});

	it('shares the source geometry across placements and flattens nested meshes in order', async () => {
		using assets = new AssetManager();
		const { meshes, geometries } = registerGraphicsLoaders(assets);

		const rim = cylinder({ height: 0.3 });
		const wheel = mesh(rim, material({ metallic: 0.8 })).rotateZ(Math.PI / 2);

		const axle = mesh()
			.add(wheel.translate(-1, 0, 0))
			.add(wheel.translate(1, 0, 0))
			.build();

		const vehicle = mesh()
			.add(axle.translate(0, 0, -2))
			.add(axle.translate(0, 0, 2))
			.build();

		const ids = await assets.preload({ vehicle });
		const parts = meshes.get(ids.vehicle)!.parts;

		expect(parts.map(({ transform }) => transform.slice(12, 15))).toEqual([
			[-1, 0, -2],
			[1, 0, -2],
			[-1, 0, 2],
			[1, 0, 2]
		]);
		expect(
			parts.every(
				(part) => part.geometry === parts[0].geometry && part.material === parts[0].material
			)
		).toBe(true);
		expect(geometries.revision).toBe(1);
		expect(geometries.get(parts[0].geometry)!.bounds.max[1]).toBeCloseTo(0.15);
		expect(parts[0].transform[1]).toBeCloseTo(1);
		expect(wheel.data.transforms[0].slice(12, 15)).toEqual([0, 0, 0]);
	});

	it('keeps transforms on parts when adding placed geometry, including non-unit quaternions', async () => {
		using assets = new AssetManager();
		const { meshes, geometries } = registerGraphicsLoaders(assets);

		const base = box();
		const object = mesh()
			.add(base.translate(1, 2, 3))
			.add(base.rotateX(Math.PI / 2))
			.box({ position: [1, 2, 3], rotation: [0, 0, 1, 1], scale: [2, 3, 4] })
			.build()
			.rotateY(Math.PI / 2)
			.scale(2);

		const { id } = await assets.preload({ id: object });
		const [first, second, third] = meshes.get(id)!.parts;

		expect(first.geometry).toBe(second.geometry);
		expect(geometries.revision).toBe(2);
		expect(first.transform[12]).toBeCloseTo(6);
		expect(first.transform[13]).toBeCloseTo(4);
		expect(first.transform[14]).toBeCloseTo(-2);
		expect(second.transform[4]).toBeCloseTo(2);
		expect(third.transform[1]).toBeCloseTo(4);
		expect(third.transform[6]).toBeCloseTo(6);
		expect(third.transform[8]).toBeCloseTo(8);
	});

	it('takes immutable snapshots when a builder or transform options are reused', () => {
		const position: [number, number, number] = [1, 2, 3];
		const builder = mesh().box({ position });
		const first = builder.build();

		position[1] = 50;

		const second = builder.sphere().build();

		expect(isAssetDescriptor(first)).toBe(true);
		expect(Object.isFrozen(first)).toBe(true);
		expect(Object.isFrozen(first.dependencies.materials)).toBe(true);
		expect(Object.isFrozen(first.data.transforms)).toBe(true);
		expect(Object.isFrozen(first.data.transforms[0])).toBe(true);
		expect(first.data.transforms[0].slice(12, 15)).toEqual([1, 2, 3]);
		expect(first.dependencies.geometries).toHaveLength(1);
		expect(second.dependencies.geometries).toHaveLength(2);
		expect(second.dependencies.geometries[0]).toBe(first.dependencies.geometries[0]);
	});

	it('rejects empty builders, invalid dependencies and ambiguous material overrides', () => {
		expect(() => mesh().build()).toThrow('at least one part');

		// @ts-expect-error A composite already has a material for each part.
		expect(() => mesh().add(mesh(box()), material())).toThrow('already defines');

		// @ts-expect-error A material cannot be used as geometry.
		expect(() => mesh().add(material())).toThrow('geometry');

		// @ts-expect-error The optional second argument is a material.
		expect(() => mesh(box(), texture('panel.png'))).toThrow('material descriptor');
	});
});

describe('materials and file dependencies', () => {
	it('converts packed sRGB once, preserving linear tuples, alpha and emissive RGB', async () => {
		using assets = new AssetManager();
		const { materials } = registerGraphicsLoaders(assets);
		const linear: [number, number, number, number] = [0.5, 0.25, 0, 0.6];
		const glass = unlit({ color: linear, doubleSided: true });

		linear[0] = 0;

		const metal = material({
			color: 0x800aff,
			metallic: 0.7,
			roughness: 0.2,
			emissive: [1, 0.5, 0]
		});

		const ids = await assets.preload({ glass, metal });
		const value = materials.get(ids.metal)!;

		expect(value.color[0]).toBeCloseTo(0.21586, 5);
		expect(value.color[1]).toBeCloseTo(10 / (255 * 12.92), 6);
		expect(value.color.slice(2)).toEqual([1, 1]);
		expect(value.emissive).toEqual([1, 0.5, 0]);
		expect(value.metallic).toBe(0.7);
		expect(value.roughness).toBe(0.2);
		expect(materials.get(ids.glass)).toMatchObject({
			unlit: true,
			doubleSided: true,
			color: [0.5, 0.25, 0, 0.6]
		});
	});

	it('retains shared buffers and textures until the last mesh unloads', async () => {
		using assets = new AssetManager();
		const stores = registerGraphicsLoaders(assets);
		const load = vi.fn(({ url }: { url: string }) => url);
		const dispose = vi.fn();
		const images = assets.addLoader(TextureType, { load, dispose });

		const map = texture('/paint.png');
		const shape = box();
		const paint = material({
			baseColorTexture: map,
			normalTexture: map,
			emissiveTexture: map,
			occlusionTexture: map,
			metallicRoughnessTexture: map
		});

		const ids = assets.register({
			a: mesh(shape, paint),
			b: mesh(shape, unlit({ baseColorTexture: map })),
			map,
			paint,
			shape
		});

		expect(load).not.toHaveBeenCalled();

		await assets.preload([ids.a, ids.b]);

		expect(load).toHaveBeenCalledTimes(1);
		expect(stores.materials.get(ids.paint)).toMatchObject({
			baseColorTexture: ids.map,
			normalTexture: ids.map,
			emissiveTexture: ids.map,
			occlusionTexture: ids.map,
			metallicRoughnessTexture: ids.map
		});

		assets.unload(ids.a);

		expect(stores.materials.get(ids.paint)).toBeUndefined();
		expect(stores.geometries.get(ids.shape)).toBeDefined();
		expect(images.get(ids.map)).toBe('/paint.png');
		expect(dispose).not.toHaveBeenCalled();

		assets.unload(ids.b);

		expect(stores.geometries.get(ids.shape)).toBeUndefined();
		expect(images.get(ids.map)).toBeUndefined();
		expect(dispose).toHaveBeenCalledTimes(1);
	});

	it('can retry loading a textured mesh after installing the missing decoder', async () => {
		using assets = new AssetManager();
		const { meshes } = registerGraphicsLoaders(assets);
		const panel = mesh(box(), unlit({ baseColorTexture: texture('/panel.png') }));
		const { id } = assets.register({ id: panel });

		await expect(assets.load(id)).rejects.toThrow();
		expect(meshes.get(id)).toBeUndefined();

		assets.addLoader(TextureType, { load: ({ url }) => url });
		await assets.load(id);

		expect(meshes.get(id)?.parts).toHaveLength(1);
	});

	it('keeps IDs local to each manager and dispatches model references to the installed loader', async () => {
		const vehicle = model('/vehicle.glb');
		const crate: MeshDescriptor = mesh(box());

		for (const offset of [false, true]) {
			using assets = new AssetManager();
			const { meshes } = registerGraphicsLoaders(assets);
			const models = assets.addLoader(ModelType, { load: ({ url }) => ({ url }) });

			if (offset) {
				assets.register({ marker: texture('/marker.png') });
			}

			const ids = await assets.preload({ vehicle, crate });

			expect(ids.vehicle).toBe(offset ? 2 : 1);
			expect(models.get(ids.vehicle)?.url).toBe('/vehicle.glb');
			expect(meshes.get(ids.crate)?.parts).toHaveLength(1);
		}
	});

	it('rejects invalid URLs, colors and texture slots at declaration time', () => {
		expect(() => model('')).toThrow();
		expect(() => texture(' ')).toThrow();
		expect(() => material({ metallic: -1 })).toThrow();
		expect(() => material({ roughness: NaN })).toThrow();
		expect(() => material({ color: 0x1000000 })).toThrow();
		expect(() => unlit({ color: [1, 1, 1, Infinity] })).toThrow();

		// @ts-expect-error Model assets cannot be bound as textures.
		expect(() => unlit({ baseColorTexture: model('/unit.glb') })).toThrow('texture descriptor');
	});
});
