import { AssetManager } from '@dark-star/assets';
import { describe, expect, it, vi } from 'vitest';

import {
	cubemap,
	model,
	panorama,
	registerGraphicsLoaders,
	SkyProjection,
	texture,
	TextureType
} from '../src';

describe('Sky texture descriptors', () => {
	it('keeps face order independent of object key order and shares texture dependencies', async () => {
		using assets = new AssetManager();
		const { skies } = registerGraphicsLoaders(assets);
		const load = vi.fn(({ url }) => url);
		const dispose = vi.fn();
		assets.addLoader(TextureType, { load, dispose });

		const sky = texture('sky.jpg');
		const faces = {
			negativeZ: 'nz.jpg',
			positiveZ: 'pz.jpg',
			positiveX: sky,
			negativeX: 'nx.jpg',
			negativeY: 'ny.jpg',
			positiveY: 'py.jpg'
		};
		const cube = cubemap(faces);
		faces.negativeY = 'changed.jpg';
		const shared = cubemap({ ...faces, positiveX: sky, negativeX: sky });
		expect(load).not.toHaveBeenCalled();
		expect(Object.isFrozen(cube.dependencies?.images)).toBe(true);
		expect(cube.dependencies?.images.map((image) => image.data.url)).toEqual([
			'sky.jpg',
			'nx.jpg',
			'py.jpg',
			'ny.jpg',
			'pz.jpg',
			'nz.jpg'
		]);

		const ids = await assets.preload({ cube, shared, dome: panorama('dome.png') });
		const first = skies.get(ids.cube)!;
		const second = skies.get(ids.shared)!;
		expect(first.projection).toBe(SkyProjection.Cubemap);
		expect(first.images).toHaveLength(6);
		expect(second.images.slice(0, 2)).toEqual([first.images[0], first.images[0]]);
		expect(skies.get(ids.dome)?.projection).toBe(SkyProjection.Panorama);
		expect(skies.get(ids.dome)?.images).toHaveLength(1);

		assets.unload(ids.cube);
		expect(skies.get(ids.cube)).toBeUndefined();
		expect(dispose).not.toHaveBeenCalledWith('sky.jpg');
		assets.unload(ids.shared);
		expect(dispose).toHaveBeenCalledWith('sky.jpg');
	});

	it('rejects empty locations, missing faces and non-image descriptors before loading', () => {
		expect(() => panorama('   ')).toThrow('texture URL');
		// @ts-expect-error Exercise the JavaScript API with a missing face.
		expect(() => cubemap({ positiveX: 'right.jpg' })).toThrow('sky texture');
		// @ts-expect-error A model is not a texture.
		expect(() => panorama(model('sky.glb'))).toThrow('sky texture');
	});
});
