import { describe, expect, it } from 'vitest';

import { VIEW_FLOATS, ViewUniformOffset as Offset } from '../src/graphics/frame';
import { ViewProfiles } from '../src/graphics/view-features';
import { ShadowFilter } from '../src/shadow-settings3.singleton';
import { DirectionalShadows, ShadowCascade } from '../src/shadows/directional-shadows';

describe('Camera shader profiles', () => {
	it('reuses equivalent lighting across cameras without baking animated values into shaders', () => {
		const profiles = new ViewProfiles();
		const view = new Float32Array(VIEW_FLOATS);
		const empty = profiles.resolve({ view });
		view[Offset.LightDirection + 3] = 1;
		const sun = profiles.resolve({ view });
		expect(sun).toMatchObject({ sun: true, additional: false });
		view[Offset.LightDirection] = 0.75;
		view[Offset.LightRadiance] = 10;
		expect(profiles.resolve({ view: view.slice() })).toBe(sun);
		view[Offset.LightDirection + 3] = 2;
		const fill = profiles.resolve({ view });
		expect(fill).toMatchObject({ sun: true, additional: true });
		view[Offset.LightDirection + 3] = 1;
		view[Offset.LightRadiance + 3] = 2;
		expect(profiles.resolve({ view })).toBe(fill);
		view[Offset.LightDirection + 3] = 0;
		expect(profiles.resolve({ view })).toMatchObject({ sun: false, additional: true });
		view[Offset.LightRadiance + 3] = 0;
		expect(profiles.resolve({ view })).toBe(empty);
	});

	it('specializes a single axis-aligned fog box and keeps rotations and spheres on the general path', () => {
		const profiles = new ViewProfiles();
		const view = new Float32Array(VIEW_FLOATS);
		view[Offset.Eye + 3] = 1;
		view[Offset.Ray + 3] = 1;
		view[Offset.AmbientSky + 3] = 1;
		view[Offset.AmbientGround + 3] = 1;
		view[Offset.AmbientHorizon + 3] = 1;
		const box = profiles.resolve({ view });
		expect(box).toMatchObject({
			hemisphere: true,
			zUp: true,
			orthographic: true,
			layers: 1,
			volumes: 1,
			axisAligned: true
		});
		view[Offset.FogVolumes + 8] = 0.5;
		const rotated = profiles.resolve({ view });
		expect(rotated?.axisAligned).toBe(false);
		view[Offset.FogVolumes + 8] = 0;
		view[Offset.FogVolumes + 3] = 3;
		expect(profiles.resolve({ view })).toBe(rotated);
		view[Offset.AmbientHorizon + 3] = 2;
		const multiple = profiles.resolve({ view });
		expect(multiple).not.toBe(rotated);
		view[Offset.AmbientHorizon + 3] = 3;
		expect(profiles.resolve({ view })).toBe(multiple);
	});

	it('switches on active cascade count and filter even when mesh batches stay unchanged', () => {
		const profiles = new ViewProfiles();
		const frame = { view: new Float32Array(VIEW_FLOATS), shadows: new DirectionalShadows() };
		const { shadows } = frame;
		const off = profiles.resolve(frame);
		shadows.active = true;
		shadows.cascades.push(new ShadowCascade());
		shadows.filter = ShadowFilter.Hard;
		const hard = profiles.resolve(frame);
		shadows.filter = ShadowFilter.PCF2x2;
		const soft = profiles.resolve(frame);
		expect(soft).not.toBe(hard);
		shadows.cascades.push(new ShadowCascade());
		expect(profiles.resolve(frame)).not.toBe(soft);
		shadows.active = false;
		expect(profiles.resolve(frame)).toBe(off);
	});

	it('uses the generic shader after the profile budget without invalidating existing cameras', () => {
		const profiles = new ViewProfiles();
		const view = new Float32Array(VIEW_FLOATS);
		const first = profiles.resolve({ view });
		for (let layers = 0; layers < 3; layers++) {
			for (let volumes = 0; volumes < 3; volumes++) {
				view[Offset.AmbientGround + 3] = layers;
				view[Offset.AmbientHorizon + 3] = volumes;
				view[Offset.LightDirection + 3] = 0;
				profiles.resolve({ view });
				view[Offset.LightDirection + 3] = 1;
				profiles.resolve({ view });
			}
		}
		expect(profiles.resolve({ view })).toBeUndefined();
		view.fill(0);
		expect(profiles.resolve({ view })).toBe(first);
	});
});
