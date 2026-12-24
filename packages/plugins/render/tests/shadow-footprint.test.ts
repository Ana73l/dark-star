import { describe, expect, it } from 'vitest';

import { VIEW_FLOATS, ViewUniformOffset } from '../src/graphics/frame';
import { identity } from '../src/matrix';
import type { CameraView } from '../src/scene/camera-view';
import { ShadowQuality } from '../src/shadow-settings3.singleton';
import { DirectionalShadows } from '../src/shadows/directional-shadows';

const cameraSlice = (perspective: boolean) => {
	const view = new Float32Array(VIEW_FLOATS);
	view[ViewUniformOffset.Ray + 2] = -1;
	const projection = identity();
	projection[0] = 0.25;
	return {
		view,
		projection,
		lodProjection: { perspective, view: identity() },
		layers: 1,
		padding: 0,
		near: 1,
		far: 10
	} as unknown as CameraView;
};

const settings = { ...ShadowQuality.Medium, cascades: 1 };
const sun = { size: 0, depthBias: 0, normalBias: 0 };
const forward = new Float32Array([0, 0, 1]);

describe('Directional shadow receiver coverage', () => {
	it('keeps off-screen casters and refreshes a rolled camera with an unchanged light matrix', () => {
		const camera = cameraSlice(false);
		const shadows = new DirectionalShadows();
		shadows.prepare(camera, forward, sun, settings, []);
		const [cascade] = shadows.cascades;
		const { receivers } = cascade;
		const matrix = cascade.matrix.slice();
		expect(receivers.intersects(3, 0, 5, 0)).toBe(true);
		expect(receivers.intersects(0, 3, -4, 0.1)).toBe(false);
		expect(receivers.intersects(0, 3, -4, 2)).toBe(true);

		cascade.changed = false;
		shadows.prepare(camera, forward, sun, settings, []);
		expect(cascade.changed).toBe(false);

		const basis = camera.lodProjection.view;
		basis[0] = basis[5] = 0;
		basis[1] = 1;
		basis[4] = -1;
		shadows.prepare(camera, forward, sun, settings, []);
		expect(cascade.matrix).toEqual(matrix);
		expect(cascade.changed).toBe(true);
		expect(receivers.intersects(3, 0, 5, 0)).toBe(false);
		expect(receivers.intersects(0, 3, -4, 0)).toBe(true);
	});

	it('covers each perspective slice extruded toward an oblique sun', () => {
		const camera = cameraSlice(true);
		const shadows = new DirectionalShadows();
		const light = new Float32Array([-1, 2, 1]);
		shadows.prepare(camera, light, sun, ShadowQuality.Ultra, []);
		let near = camera.near;
		for (const [index, cascade] of shadows.cascades.entries()) {
			const fraction = (index + 1) / shadows.cascades.length;
			const far = camera.near + (camera.far - camera.near) * fraction ** 2;
			for (const distance of [near, far]) {
				for (const x of [-4, 4]) {
					for (const y of [-1, 1]) {
						const hit = cascade.receivers.intersects(
							x * distance - 2,
							y * distance + 4,
							-distance + 2,
							0
						);
						expect(hit).toBe(true);
					}
				}
			}
			near = far;
		}
	});

	it('preserves filter padding during sub-texel motion and includes increases in normal bias', () => {
		const camera = cameraSlice(false);
		const shadows = new DirectionalShadows();
		shadows.prepare(camera, forward, sun, settings, []);
		const [cascade] = shadows.cascades;
		const texel = cascade.diameter / shadows.size;
		cascade.changed = false;
		camera.view[ViewUniformOffset.Eye + 1] = texel * 0.4;
		shadows.prepare(camera, forward, sun, settings, []);
		expect(cascade.changed).toBe(false);
		expect(cascade.receivers.intersects(0, 1 + 5 * texel, 0, 0)).toBe(true);
		expect(cascade.receivers.intersects(0, 1.5, 0, 0)).toBe(false);

		shadows.prepare(camera, forward, { ...sun, normalBias: 0.5 }, settings, []);
		expect(cascade.changed).toBe(true);
		expect(cascade.receivers.intersects(0, 1.5, 0, 0)).toBe(true);
	});
});
