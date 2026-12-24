import { query, read } from '@dark-star/ecs';
import {
	DirectionalLight3, Light3, LightShadow3, PointLight3, RenderLayers, SpotLight3
} from '@dark-star/graphics';
import { sphereInFrustum } from '@dark-star/spatial';
import { Position3, Rotation3 } from '@dark-star/transforms3';

import {
	DIRECTIONAL_LIGHT_FLOATS,
	LOCAL_LIGHT_FLOATS,
	MAX_DIRECTIONAL_LIGHTS,
	MAX_LOCAL_LIGHTS,
	ViewUniformOffset as Offset
} from '../graphics/frame';
import { ALL_PLANES } from '../matrix';
import type { CameraView } from './camera-view';

/** Directional lights share a direction across all surfaces and require no position. */
export const directionalLights = query()
	.with(DirectionalLight3, Light3, Rotation3)
	.withAny(Light3, LightShadow3, RenderLayers)
	.select(read(Light3), read(Rotation3), read(LightShadow3), read(RenderLayers));

/** Point and spot lights share range culling and the same per-view budget. */
export const localLights = query()
	.with(Light3, Position3)
	.withAny(PointLight3, SpotLight3, Rotation3, RenderLayers)
	.select(read(Light3), read(Position3), read(PointLight3), read(SpotLight3), read(Rotation3), read(RenderLayers));

export type DirectionalRows = ReturnType<typeof directionalLights.resolve>;
export type LocalRows = ReturnType<typeof localLights.resolve>;

type LightView = Pick<CameraView, 'layers' | 'planes' | 'view' | 'viewRevision' | 'lightFloats'>;

// Outside the cosine domain, so even a spot with a half-angle of PI is unambiguous.
const POINT_CONE = -2;

/** The shader uses the direction toward the source. Light travels along local -Z. */
const writeAxis = (
	data: Float32Array, offset: number, x: number, y: number, z: number, w: number
): void => {
	const scale = 2 / (x * x + y * y + z * z + w * w || 1);
	data[offset] = scale * (x * z + w * y);
	data[offset + 1] = scale * (y * z - w * x);
	data[offset + 2] = 1 - scale * (x * x + y * y);
};

/** Compare after float32 rounding so a stationary light does not trigger uploads. */
const publish = (
	view: LightView, offset: number, source: Float32Array, start: number, length: number
): void => {
	const target = view.view;
	for (let i = 0; i < length; i++) {
		if (target[offset + i] !== source[start + i]) {
			for (; i < length; i++) {
				target[offset + i] = source[start + i];
			}
			view.viewRevision++;
			return;
		}
	}
};

/**
 * Collects direct lighting for one camera at a time. Each view retains its own
 * uniform values. Scratch space and the current shadow source are reused as
 * soon as that camera's cascades have been prepared.
 */
export class SceneLights {
	public readonly directions = new Float32Array(MAX_DIRECTIONAL_LIGHTS * DIRECTIONAL_LIGHT_FLOATS);
	public readonly sun = { size: 0, depthBias: 0, normalBias: 0 };
	public casts = false;

	readonly #local = new Float32Array(MAX_LOCAL_LIGHTS * LOCAL_LIGHT_FLOATS);
	readonly #distances = new Float64Array(MAX_LOCAL_LIGHTS);

	/** Publish only active records. Counts in the first two vec4s hide stale slots. */
	public update(view: LightView, directions: DirectionalRows, local: LocalRows): void {
		const count = this.#collectDirections(view.layers, directions);
		const lamps = this.#collectLocal(view, local);
		const data = this.directions;
		if (!count) {
			data.fill(0, 0, DIRECTIONAL_LIGHT_FLOATS);
		}
		data[3] = count;
		data[7] = lamps;
		publish(view, Offset.LightDirection, data, 0, DIRECTIONAL_LIGHT_FLOATS);

		view.lightFloats = 0;
		if (count > 1) {
			const length = (count - 1) * DIRECTIONAL_LIGHT_FLOATS;
			publish(view, Offset.ExtraDirections, data, DIRECTIONAL_LIGHT_FLOATS, length);
			view.lightFloats = Offset.ExtraDirections + length;
		}
		if (lamps) {
			const length = lamps * LOCAL_LIGHT_FLOATS;
			publish(view, Offset.LocalLights, this.#local, 0, length);
			view.lightFloats = Offset.LocalLights + length;
		}
	}

	/** Reserve slot zero for the first active shadow source, even if a fill light came first. */
	#collectDirections(mask: number, rows: DirectionalRows): number {
		const data = this.directions;
		let used = 0;
		this.casts = false;
		data[3] = data[7] = 0;

		for (const [count, color, q, shadow, layers] of rows) {
			for (let row = 0; row < count; row++) {
				const intensity = color.intensity[row];
				if (!(intensity > 0) || (layers && !(layers.mask[row] & mask))) {
					continue;
				}

				let offset = used * DIRECTIONAL_LIGHT_FLOATS;
				if (shadow && !this.casts) {
					if (used) {
						const last = Math.min(used, MAX_DIRECTIONAL_LIGHTS - 1);
						data.copyWithin(last * DIRECTIONAL_LIGHT_FLOATS, 0, DIRECTIONAL_LIGHT_FLOATS);
					}
					offset = 0;
					this.casts = true;
					this.sun.size = shadow.mapSize[row];
					this.sun.depthBias = shadow.depthBias[row];
					this.sun.normalBias = shadow.normalBias[row];
				} else if (used === MAX_DIRECTIONAL_LIGHTS) {
					continue;
				}

				writeAxis(data, offset, q.x[row], q.y[row], q.z[row], q.w[row]);
				data[offset + 4] = color.r[row] * intensity;
				data[offset + 5] = color.g[row] * intensity;
				data[offset + 6] = color.b[row] * intensity;
				used = Math.min(used + 1, MAX_DIRECTIONAL_LIGHTS);
				if (used === MAX_DIRECTIONAL_LIGHTS && this.casts) {
					return used;
				}
			}
		}

		return used;
	}

	/**
	 * Test the whole range sphere so lamps outside the image can light visible
	 * surfaces. Keep the nearest origins if more lights overlap than fit in the
	 * forward pass. Only search for a replacement slot on overflow.
	 */
	#collectLocal(view: LightView, rows: LocalRows): number {
		const { planes, layers: mask, view: camera } = view;
		const data = this.#local;
		const distances = this.#distances;
		let used = 0;
		let farthest = -1;

		for (const [count, color, p, point, spot, q, layers] of rows) {
			if ((!point && !spot) || (spot && !q)) {
				continue;
			}
			const ranges = (spot ?? point)!.range;
			for (let row = 0; row < count; row++) {
				const range = ranges[row];
				const intensity = color.intensity[row];
				if (!(range > 0 && intensity > 0) || (layers && !(layers.mask[row] & mask))) {
					continue;
				}

				const x = p.x[row];
				const y = p.y[row];
				const z = p.z[row];
				if (!sphereInFrustum(planes, ALL_PLANES, x, y, z, range)) {
					continue;
				}

				const dx = x - camera[Offset.Eye];
				const dy = y - camera[Offset.Eye + 1];
				const dz = z - camera[Offset.Eye + 2];
				const distance = dx * dx + dy * dy + dz * dz;
				let slot = used;
				if (used === MAX_LOCAL_LIGHTS) {
					if (farthest < 0) {
						farthest = 0;
						for (let i = 1; i < used; i++) {
							if (distances[i] > distances[farthest]) {
								farthest = i;
							}
						}
					}
					if (distance >= distances[farthest]) {
						continue;
					}
					slot = farthest;
					farthest = -1;
				} else {
					used++;
				}

				distances[slot] = distance;
				const offset = slot * LOCAL_LIGHT_FLOATS;
				data[offset] = x;
				data[offset + 1] = y;
				data[offset + 2] = z;
				data[offset + 3] = 1 / (range * range);
				data[offset + 4] = color.r[row] * intensity;
				data[offset + 5] = color.g[row] * intensity;
				data[offset + 6] = color.b[row] * intensity;
				if (spot && q) {
					data[offset + 7] = Math.cos(spot.outerCone[row]);
					writeAxis(data, offset + 8, q.x[row], q.y[row], q.z[row], q.w[row]);
					data[offset + 11] = Math.cos(spot.innerCone[row]);
				} else {
					data[offset + 7] = POINT_CONE;
					data.fill(0, offset + 8, offset + LOCAL_LIGHT_FLOATS);
				}
			}
		}

		return used;
	}
}
