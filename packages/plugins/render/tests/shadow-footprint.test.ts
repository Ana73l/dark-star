import { describe, expect, it } from 'vitest';

import { VIEW_FLOATS, ViewUniformOffset } from '../src/graphics/frame';
import { identity } from '../src/matrix';
import type { CameraView } from '../src/scene/camera-view';
import { ShadowFilter, ShadowQuality } from '../src/shadow-settings3.singleton';
import { DirectionalShadows } from '../src/shadows/directional-shadows';

const cameraSlice = (perspective: boolean) => {
	const view = new Float32Array(VIEW_FLOATS);
	view[ViewUniformOffset.Ray + 2] = -1;
	const projection = identity();
	projection[0] = 0.25;
	return {
		view,
		projection,
		lodProjection: { perspective, view: identity(), pixelsPerUnit: 1080 },
		layers: 1,
		padding: 0,
		near: 1,
		far: 10
	} as unknown as CameraView;
};

const settings = { ...ShadowQuality.Medium, cascades: 1 };
const sun = { size: 0, depthBias: 0, normalBias: 0 };
const forward = new Float32Array([0, 0, 1]);

// Four vec4s follow the matrices, in the same order as the shader uniform blocks.
const shadowRanges = ({ uniforms }: DirectionalShadows) => ({
	splits: uniforms.subarray(-16, -12),
	starts: uniforms.subarray(-8, -4),
	steps: uniforms.subarray(-4)
});

describe('Directional shadow receiver coverage', () => {
	it('keeps the depth origin stable across cascades until the camera leaves the guard band', () => {
		const camera = cameraSlice(false);
		const shadows = new DirectionalShadows();
		const update = (z: number) => {
			camera.view[ViewUniformOffset.Eye + 2] = z;
			shadows.prepare(camera, forward, sun, ShadowQuality.Ultra, []);
		};

		update(0);
		const initial = shadows.cascades[0].matrix.slice();
		update(0.25);
		for (const { matrix } of shadows.cascades) {
			expect(matrix[14]).toBe(initial[14]);
		}

		update(3);
		const origin = shadows.cascades[0].matrix[14];
		expect(origin).not.toBe(initial[14]);
		for (const { matrix } of shadows.cascades) {
			expect(matrix[14]).toBe(origin);
			expect(matrix[10]).toBe(initial[10]);
			expect(Math.abs(matrix[10] * (3 - camera.far) + origin)).toBeLessThan(1);
		}
	});

	it('keeps stationary receivers on the same texel grid while walking with one map', () => {
		const camera = cameraSlice(true);
		const shadows = new DirectionalShadows();
		const light = Float32Array.of(1, 2, 1);
		const options = { ...settings, mapSize: 2048 };
		shadows.prepare(camera, light, sun, options, []);
		const [cascade] = shadows.cascades;
		const { lodDistance, matrix } = cascade;
		const texel = 2 / shadows.size;
		const x = matrix[12];
		const y = matrix[13];

		// Track the origin while crossing the depth of the two-map split.
		for (const distance of [7, 5.25, 3.25, 2.9, 1.5]) {
			camera.view[ViewUniformOffset.Eye + 2] = distance;
			shadows.prepare(camera, light, sun, options, []);
			const dx = (matrix[12] - x) / texel;
			const dy = (matrix[13] - y) / texel;

			expect(dx).toBeCloseTo(Math.round(dx), 5);
			expect(dy).toBeCloseTo(Math.round(dy), 5);
			expect(cascade.lodDistance).toBe(lodDistance);
			expect(cascade.receivers.intersects(0, 0, 0, 0)).toBe(true);
		}
	});

	it('matches the world-space filter width across splits and resets the final map', () => {
		const camera = cameraSlice(true);
		const shadows = new DirectionalShadows();

		for (const preset of [ShadowQuality.Ultra, ShadowQuality.High, ShadowQuality.Medium]) {
			shadows.prepare(camera, forward, sun, preset, []);
			const { steps } = shadowRanges(shadows);
			const maps = shadows.cascades;
			const bilinear = preset.filter === ShadowFilter.PCF2x2;

			for (let i = 0; i < maps.length - 1; i++) {
				const ratio = maps[i + 1].diameter / maps[i].diameter;
				if (bilinear) {
					expect(1 / 6 + (steps[i] / 2) ** 2).toBeCloseTo(ratio ** 2 / 6);
				} else {
					expect(steps[i]).toBeCloseTo(ratio);
				}
			}

			expect(steps[maps.length - 1]).toBe(bilinear ? 0 : 1);
		}

		shadows.prepare(camera, forward, sun, { ...ShadowQuality.High, filter: ShadowFilter.Hard }, []);
		expect(shadowRanges(shadows).steps.every((step) => step === 1)).toBe(true);
	});

	it('uses each receiver midpoint for orthographic LODs, including the overlap', () => {
		const shadows = new DirectionalShadows();
		shadows.prepare(cameraSlice(false), forward, sun, ShadowQuality.Medium, []);
		const [near, far] = shadows.cascades;
		const { starts, splits } = shadowRanges(shadows);

		expect(near.lodDistance).toBeCloseTo((1 + splits[0]) / 2);
		expect(far.lodDistance).toBeCloseTo((starts[0] + splits[1]) / 2);
		expect(shadowRanges(shadows).steps[1]).toBe(0);
	});

	it.each([true, false])(
		'keeps a distant caster in both maps as the camera approaches (perspective=%s)',
		(perspective) => {
			const camera = cameraSlice(perspective);
			camera.projection[0] = 1;
			const shadows = new DirectionalShadows();
			const light = Float32Array.of(1, 0, 0);
			const settings = { ...ShadowQuality.Medium, distance: 10 };
			// The blocker projects onto the origin along the X axis. It lies
			// beyond the first slice's own radius plus the shadow distance.
			const casterX = perspective ? 18 : 14;
			for (const distance of [7, 1.5]) {
				camera.view[ViewUniformOffset.Eye + 2] = distance;
				shadows.prepare(camera, light, sun, settings, []);
				const index = distance > shadowRanges(shadows).splits[0] ? 1 : 0;
				const { receivers, matrix } = shadows.cascades[index];

				expect(receivers.intersects(casterX, 0, 0, 0)).toBe(true);
				expect(Math.abs(matrix[2] * casterX + matrix[14])).toBeLessThan(1);
			}
		}
	);

	it.each([true, false])('covers both sides of each blend with perspective=%s', (perspective) => {
		const camera = cameraSlice(perspective);
		const shadows = new DirectionalShadows();
		// Looking along X makes the receiver footprint sensitive to camera depth.
		const light = new Float32Array([1, 0, 0]);
		shadows.prepare(camera, light, sun, ShadowQuality.Ultra, []);

		const { splits, starts } = shadowRanges(shadows);
		let near = camera.near;
		const last = ShadowQuality.Ultra.cascades - 1;

		for (let i = 0; i < last; i++) {
			const fraction = (i + 1) / ShadowQuality.Ultra.cascades;
			const far =
				camera.near + (camera.far - camera.near) * (perspective ? fraction ** 2 : fraction);
			expect(splits[i]).toBeCloseTo(far);
			expect(starts[i]).toBeCloseTo(far - (far - near) / 3);

			for (const depth of [starts[i], far]) {
				for (const cascade of [shadows.cascades[i], shadows.cascades[i + 1]]) {
					expect(cascade.receivers.intersects(0, 0, -depth, 0)).toBe(true);
					const m = cascade.matrix;
					expect(Math.abs(m[12] - depth * m[8])).toBeLessThan(1);
				}
			}
			near = far;
		}

		expect(starts[last]).toBeCloseTo(camera.far - (camera.far - camera.near) / 4);
	});

	it('keeps the final fade independent of cascade count and respects the nearer limit', () => {
		const camera = cameraSlice(true);
		const shadows = new DirectionalShadows();

		for (const cascades of [4, 2, 1, 3]) {
			shadows.prepare(camera, forward, sun, { ...settings, cascades, distance: 9 }, []);
			const { splits, starts } = shadowRanges(shadows);
			expect(starts[cascades - 1]).toBe(7);
			expect(splits.subarray(cascades - 1).every((depth) => depth === 9)).toBe(true);
		}
	});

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

	it('rejects a tall caster only when the entire box misses the receivers', () => {
		const shadows = new DirectionalShadows();
		shadows.prepare(cameraSlice(false), forward, sun, settings, []);
		const { receivers } = shadows.cascades[0];
		const box = { min: [-0.1, 0, -0.1], max: [0.1, 5, 0.1] } as const;

		expect(receivers.intersects(0, 3, -4, 5.1)).toBe(true);
		expect(receivers.intersects(0, 3, -4, 5.1, box)).toBe(false);
		expect(receivers.intersects(0, -3, -4, 5.1, box)).toBe(true);
		expect(receivers.intersects(0, -3, 5, 5.1, box)).toBe(true);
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
