import type { ComponentData } from '@dark-star/ecs';
import type { FrustumQueryBatch3, FrustumView3 } from '@dark-star/spatial';

import { ViewUniformOffset } from '../graphics/frame';
import { FRUSTUM_PLANE_FLOATS, frustumPlanes, identity } from '../matrix';
import type { ModelAsset } from '../model';
import type { CameraView } from '../scene/camera-view';
import type { MeshPages } from '../scene/mesh-pages';
import type { ShadowSettings3 } from '../shadow-settings3.singleton';
import { ReceiverFootprint } from './receiver-footprint';
import { ShadowCasters } from './shadow-casters';

export type ShadowSettings = Readonly<ComponentData<typeof ShadowSettings3>>;

export const ShadowPass = { Off: 0, Depth: 1, Receive: 2 } as const;
export type ShadowPass = (typeof ShadowPass)[keyof typeof ShadowPass];

const MAX_CASCADES = 4;
const MAX_SIZE = 4096;
const SPLITS = MAX_CASCADES * 16;
const PARAMETERS = SPLITS + 4;
export const SHADOW_FLOATS = PARAMETERS + 4;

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

	/**
	 * Enclose the camera slice in a rotation-independent sphere and snap its
	 * center to the light's texel grid. Extend only the sunward end of the
	 * depth range so an object behind the viewer can still cast into the slice.
	 */
	public fit(
		camera: CameraView,
		light: Float32Array,
		near: number,
		far: number,
		reach: number,
		size: number,
		uniforms: Float32Array,
		offset: number
	): void {
		const length = Math.hypot(light[0], light[1], light[2]) || 1;
		const lx = light[0] / length;
		const ly = light[1] / length;
		const lz = light[2] / length;
		const horizontal = Math.hypot(lx, lz);
		const rx = horizontal ? lz / horizontal : 1;
		const rz = horizontal ? -lx / horizontal : 0;
		const ux = ly * rz;
		const uy = lz * rx - lx * rz;
		const uz = -ly * rx;
		const extent = camera.lodProjection.perspective ? far : 1;
		const half = (far - near) * 0.5;
		// Leave space for rounding the center and the widest PCF kernel.
		const radius =
			(Math.hypot(extent / camera.projection[0], extent / camera.projection[5], half) *
				size) /
			Math.max(1, size - 6);
		this.diameter = radius * 2;
		const texel = this.diameter / size;
		const mid = near + half;
		const { Eye, Ray } = ViewUniformOffset;
		const x = camera.view[Eye] + camera.view[Ray] * mid;
		const y = camera.view[Eye + 1] + camera.view[Ray + 1] * mid;
		const z = camera.view[Eye + 2] + camera.view[Ray + 2] * mid;
		const depth = radius + reach * 0.5;
		const m = this.matrix;
		m[0] = rx / radius;
		m[4] = 0;
		m[8] = rz / radius;
		m[12] = (-Math.round((rx * x + rz * z) / texel) * texel) / radius;
		m[1] = ux / radius;
		m[5] = uy / radius;
		m[9] = uz / radius;
		m[13] = (-Math.round((ux * x + uy * y + uz * z) / texel) * texel) / radius;
		m[2] = -lx / depth;
		m[6] = -ly / depth;
		m[10] = -lz / depth;
		m[14] = (Math.round((lx * x + ly * y + lz * z) / texel) * texel + reach * 0.5) / depth;

		for (let i = 0; i < m.length; i++) {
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
	#layers = 0;

	/** Append the light frustums after all camera queries, preserving their indices. */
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
		let near = camera.near;
		for (let i = 0; i < count; i++) {
			const cascade = (this.cascades[i] ??= new ShadowCascade());
			const fraction = (i + 1) / count;
			const split = camera.lodProjection.perspective ? fraction * fraction : fraction;
			const far = camera.near + (distance - camera.near) * split;
			cascade.changed ||= reset;
			cascade.fit(camera, light, near, far, distance, size, data, i * 16);
			data[SPLITS + i] = far;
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
