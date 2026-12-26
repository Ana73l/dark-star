import type { ComponentData } from '@dark-star/ecs';
import type { FrustumQueryBatch3, FrustumView3 } from '@dark-star/spatial';

import { ViewUniformOffset } from '../graphics/frame';
import { FRUSTUM_PLANE_FLOATS, frustumPlanes, identity } from '../matrix';
import type { ModelAsset } from '../model';
import type { CameraView } from '../scene/camera-view';
import type { MeshPages } from '../scene/mesh-pages';
import { ShadowFilter, type ShadowSettings3 } from '../shadow-settings3.singleton';
import { ReceiverFootprint } from './receiver-footprint';
import { ShadowCasters } from './shadow-casters';

export type ShadowSettings = Readonly<ComponentData<typeof ShadowSettings3>>;

export const ShadowPass = { Off: 0, Depth: 1, Receive: 2 } as const;
export type ShadowPass = (typeof ShadowPass)[keyof typeof ShadowPass];

const MAX_CASCADES = 4;
const MAX_SIZE = 4096;
const FILTER_PADDING_TEXELS = 3;
// The first two perspective splits have the largest ratio (1/4 to 1).
const MAX_FILTER_SCALE = 4;
const SPLITS = MAX_CASCADES * 16;
const PARAMETERS = SPLITS + 4;
const BLEND_STARTS = PARAMETERS + 4;
const FILTER_STEPS = BLEND_STARTS + 4;
// Split each intermediate slice into three bands. Keep the native filter
// up close, widen it through the middle and blend maps over the last third.
// The outer fade fits even the shortest final slice (four equal splits).
const CASCADE_BLEND_FRACTION = 1 / 3;
const RANGE_FADE_FRACTION = 1 / MAX_CASCADES;
export const SHADOW_FLOATS = FILTER_STEPS + 4;

/**
 * Spacing between comparison taps on the finer side of a cascade boundary.
 * The wide kernels already have multiple taps. For bilinear PCF, spread
 * four copies of the original lookup until their combined filter has the
 * variance of the coarse bilinear kernel (one sixth of a texel squared).
 */
const filterStep = (filter: ShadowSettings['filter'], ratio: number): number => {
	const scale = Math.min(MAX_FILTER_SCALE, Math.max(1, ratio));

	if (filter === ShadowFilter.PCF2x2) {
		return 2 * Math.sqrt((scale * scale - 1) / 6);
	}

	return filter === ShadowFilter.Hard ? 1 : scale;
};

/** Enclose a camera slice with room for texel snapping and the widest filter on both sides. */
const sliceRadius = (
	camera: CameraView,
	near: number,
	far: number,
	size: number,
	padding = FILTER_PADDING_TEXELS
): number => {
	const extent = camera.lodProjection.perspective ? far : 1;
	const radius = Math.hypot(
		extent / camera.projection[0],
		extent / camera.projection[5],
		(far - near) * 0.5
	);

	return (radius * size) / Math.max(1, size - 2 * padding);
};

/**
 * Build the light axes and a common depth projection for the full receiver range.
 *
 * A tall caster can block sunlight across several camera slices. Fitting depth
 * independently to each slice can clip that caster from the nearest map as
 * the camera approaches its shadow. Extend the full range toward the light
 * once, so every map clips and compares depth against the same planes.
 */
const fitLightView = (
	out: Float32Array,
	camera: CameraView,
	light: Float32Array,
	distance: number,
	size: number
): void => {
	const length = Math.hypot(light[0], light[1], light[2]) || 1;
	const lx = light[0] / length;
	const ly = light[1] / length;
	const lz = light[2] / length;
	const horizontal = Math.hypot(lx, lz);
	const rx = horizontal ? lz / horizontal : 1;
	const rz = horizontal ? -lx / horizontal : 0;
	const radius = sliceRadius(camera, camera.near, distance, size);
	const texel = (2 * radius) / size;
	const mid = (camera.near + distance) * 0.5;
	const { Eye, Ray } = ViewUniformOffset;
	const x = camera.view[Eye] + camera.view[Ray] * mid;
	const y = camera.view[Eye + 1] + camera.view[Ray + 1] * mid;
	const z = camera.view[Eye + 2] + camera.view[Ray + 2] * mid;
	const center = Math.round((lx * x + ly * y + lz * z) / texel) * texel;
	const depth = radius + distance * 0.5;

	out[0] = rx;
	out[8] = rz;
	out[1] = ly * rz;
	out[5] = lz * rx - lx * rz;
	out[9] = -ly * rx;
	out[2] = -lx / depth;
	out[6] = -ly / depth;
	out[10] = -lz / depth;
	out[14] = (center + distance * 0.5) / depth;
};

/** One orthographic light view and its independent, compact caster streams. */
export class ShadowCascade implements FrustumView3 {
	public readonly matrix = identity();
	public readonly planes = new Float32Array(FRUSTUM_PLANE_FLOATS);
	public readonly fixed = new ShadowCasters();
	public readonly moving = new ShadowCasters();
	public readonly receivers = new ReceiverFootprint();
	public padding = 0;
	public index = 0;
	public changed = true;
	public dirty = true;
	/** Cache fixed depth only when moving casters keep invalidating a stable slice. */
	public cacheFixed = false;
	public diameter = 0;
	/** Camera distance whose pixel density matches this map's texel density. */
	public lodDistance = 0;

	/**
	 * Fit the map's width and height to this slice and snap its center to
	 * the texel grid. The spatial query and depth pass use the same matrix.
	 */
	public fit(
		camera: CameraView,
		lightView: Float32Array,
		near: number,
		far: number,
		size: number,
		filterPadding: number,
		uniforms: Float32Array,
		offset: number
	): void {
		const radius = sliceRadius(camera, near, far, size, filterPadding);
		this.diameter = radius * 2;
		const texel = this.diameter / size;
		const mid = (near + far) * 0.5;
		// Perspective pixel density falls with distance. Orthographic cameras
		// have no equivalent depth, so use the center of the receiver slice.
		const distance = camera.lodProjection.perspective
			? camera.lodProjection.pixelsPerUnit * texel * 0.5
			: mid;
		this.changed ||= distance !== this.lodDistance;
		this.lodDistance = distance;

		const { Eye, Ray } = ViewUniformOffset;
		const x = camera.view[Eye] + camera.view[Ray] * mid;
		const y = camera.view[Eye + 1] + camera.view[Ray + 1] * mid;
		const z = camera.view[Eye + 2] + camera.view[Ray + 2] * mid;
		const right = lightView[0] * x + lightView[8] * z;
		const up = lightView[1] * x + lightView[5] * y + lightView[9] * z;
		const m = this.matrix;

		m[0] = lightView[0] / radius;
		m[8] = lightView[8] / radius;
		m[12] = (-Math.round(right / texel) * texel) / radius;
		m[1] = lightView[1] / radius;
		m[5] = lightView[5] / radius;
		m[9] = lightView[9] / radius;
		m[13] = (-Math.round(up / texel) * texel) / radius;
		m[2] = lightView[2];
		m[6] = lightView[6];
		m[10] = lightView[10];
		m[14] = lightView[14];

		for (let i = 0, count = m.length; i < count; i++) {
			if (this.changed || uniforms[offset + i] !== m[i]) {
				this.changed = true;
				uniforms.set(m, offset);
				frustumPlanes(this.planes, m);
				break;
			}
		}

		this.changed = this.receivers.update(
			camera,
			m,
			near,
			far,
			radius,
			texel,
			filterPadding,
			uniforms[PARAMETERS + 1],
			this.changed
		);
	}
}

/** Per-camera state shared by the spatial query, depth passes and receiver shaders. */
export class DirectionalShadows {
	public readonly uniforms = new Float32Array(SHADOW_FLOATS);
	public readonly cascades: ShadowCascade[] = [];
	public size = 0;
	public filter = 0;
	public active = false;
	readonly #lightView = identity();
	#layers = 0;

	/**
	 * Append one light frustum per cascade after the camera queries.
	 *
	 * Each subsequent map starts inside the previous slice so both maps contain
	 * every caster needed during the transition. Derive the overlap from the
	 * original split depths to keep the bands independent. The last map fades
	 * over a fraction of the full shadow range regardless of cascade count.
	 */
	public prepare(
		camera: CameraView,
		light: Float32Array,
		sun: { size: number; depthBias: number; normalBias: number },
		settings: ShadowSettings,
		queries: FrustumView3[],
		limit = MAX_SIZE
	): void {
		const size = Math.min(limit, MAX_SIZE, settings.mapSize, sun.size || settings.mapSize);
		const count = Math.min(MAX_CASCADES, settings.cascades);
		const reset =
			size !== this.size || count !== this.cascades.length || camera.layers !== this.#layers;
		this.size = size;
		this.filter = settings.filter;
		this.#layers = camera.layers;
		this.cascades.length = count;
		const distance = Math.min(camera.far, settings.distance);
		const data = this.uniforms;
		data.fill(distance, SPLITS, PARAMETERS);
		data[PARAMETERS] = sun.depthBias;
		data[PARAMETERS + 1] = sun.normalBias;
		data[PARAMETERS + 2] = 1 / size;
		data[PARAMETERS + 3] = settings.filter;
		// Reserve the outer tap and a bilinear neighbor at the widest spacing.
		const padding = settings.filter === ShadowFilter.PCF5x5
			? 2 * MAX_FILTER_SCALE + 1
			: settings.filter === ShadowFilter.PCF3x3
				? MAX_FILTER_SCALE + 1
				: FILTER_PADDING_TEXELS;
		data.fill(filterStep(settings.filter, 1), FILTER_STEPS);
		const range = distance - camera.near;
		let near = camera.near;

		fitLightView(this.#lightView, camera, light, distance, size);

		for (let i = 0; i < count; i++) {
			const cascade = (this.cascades[i] ??= new ShadowCascade());
			const fraction = (i + 1) / count;
			const split = camera.lodProjection.perspective ? fraction * fraction : fraction;
			const far = camera.near + range * split;
			const width =
				i === count - 1
					? range * RANGE_FADE_FRACTION
					: (far - near) * CASCADE_BLEND_FRACTION;
			const start = i === 0 ? near : data[BLEND_STARTS + i - 1];

			data[SPLITS + i] = far;
			data[BLEND_STARTS + i] = far - width;
			cascade.changed ||= reset;
			const margin = i === count - 1 ? FILTER_PADDING_TEXELS : padding;
			cascade.fit(camera, this.#lightView, start, far, size, margin, data, i * 16);
			if (i > 0) {
				const ratio = cascade.diameter / this.cascades[i - 1].diameter;
				data[FILTER_STEPS + i - 1] = filterStep(settings.filter, ratio);
			}
			cascade.padding = camera.padding;
			cascade.index = queries.length;
			queries.push(cascade);
			near = far;
		}
	}

	/** Reuse depth while projection, receiver coverage and caster pages are unchanged. */
	public collect(source: MeshPages, camera: CameraView, visibility?: FrustumQueryBatch3): void {
		const available = source.casters > 0 && source.receivers > 0;
		for (const cascade of this.cascades) {
			const refresh = cascade.changed || !this.active;
			cascade.dirty = false;
			if (available) {
				const hits = visibility?.result(cascade.index);
				if (refresh || source.fixedCastersChanged) {
					cascade.fixed.collect(
						source,
						source.fixed.pages,
						cascade,
						camera,
						this.size,
						hits
					);
					cascade.dirty = true;
				}
				if (refresh || source.movingCastersChanged) {
					const previous = cascade.moving.batches.length;
					cascade.moving.collect(
						source,
						source.moving.pages,
						cascade,
						camera,
						this.size,
						hits
					);
					cascade.dirty ||= previous > 0 || cascade.moving.batches.length > 0;
				}
			}
			cascade.cacheFixed =
				!refresh &&
				!source.fixedCastersChanged &&
				cascade.fixed.batches.length > 0 &&
				cascade.moving.batches.length > 0;
			cascade.changed = false;
		}
		this.active = available;
	}

	public release(model: ModelAsset): void {
		for (const cascade of this.cascades) {
			cascade.fixed.release(model);
			cascade.moving.release(model);
			cascade.changed = true;
		}
	}
}
