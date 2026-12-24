import { ViewUniformOffset as Offset, type ViewFrame } from './frame';

// Bound the number of shader permutations even when a camera repeatedly
// crosses regions with different combinations of lights and fog.
const MAX_PROFILES = 16;
const MULTIPLE = 2;
const RADIUS = Offset.FogVolumes + 3;
const ROTATION = Offset.FogVolumes + 8;

/** Compile-time choices shared by the GLSL and WGSL color passes. */
export interface ViewFeatures {
	readonly id: number;
	readonly sun: boolean;
	readonly additional: boolean;
	readonly hemisphere: boolean;
	readonly zUp: boolean;
	readonly orthographic: boolean;
	readonly layers: number;
	readonly volumes: number;
	readonly axisAligned: boolean;
	readonly cascades: number;
	readonly filter: number;
}

/**
 * Intern the active features of each camera on this device. The generic
 * pipeline handles new combinations once the cache is full. Intensities,
 * colors, distances and transforms remain uniforms, so animation reuses
 * the same programs. Multiple layers or volumes share a variable-length loop.
 */
export class ViewProfiles {
	readonly #profiles = new Map<number, ViewFeatures>();

	public resolve(frame: Pick<ViewFrame, 'view' | 'shadows'>): ViewFeatures | undefined {
		const { view, shadows } = frame;
		const directions = view[Offset.LightDirection + 3];
		const sun = directions > 0;
		const additional = directions > 1 || view[Offset.LightRadiance + 3] > 0;
		const hemisphere = view[Offset.AmbientSky + 3] !== 0;
		const layers = Math.min(MULTIPLE, view[Offset.AmbientGround + 3]);
		const volumes = Math.min(MULTIPLE, view[Offset.AmbientHorizon + 3]);
		const zUp = (hemisphere || layers > 0) && view[Offset.Ray + 3] !== 0;
		const orthographic = layers + volumes > 0 && view[Offset.Eye + 3] !== 0;
		const axisAligned =
			volumes === 1 &&
			view[RADIUS] === 0 &&
			view[ROTATION] === 0 &&
			view[ROTATION + 1] === 0 &&
			view[ROTATION + 2] === 0;
		const cascades = shadows?.active ? shadows.cascades.length : 0;
		const filter = shadows?.active ? shadows.filter : 0;
		const key =
			Number(sun) |
			(Number(additional) << 1) |
			(Number(hemisphere) << 2) |
			(Number(zUp) << 3) |
			(Number(orthographic) << 4) |
			(Number(axisAligned) << 5) |
			(layers << 6) |
			(volumes << 8) |
			(cascades << 10) |
			(filter << 13);
		let profile = this.#profiles.get(key);
		if (!profile && this.#profiles.size < MAX_PROFILES) {
			profile = {
				id: this.#profiles.size + 1,
				sun,
				additional,
				hemisphere,
				zUp,
				orthographic,
				layers,
				volumes,
				axisAligned,
				cascades,
				filter
			};
			this.#profiles.set(key, profile);
		}

		return profile;
	}
}

/** Fold the empty and single-item loops while retaining dynamic counts for larger sets. */
export const loopCount = (count: number | undefined, uniform: string): string =>
	count === undefined || count === MULTIPLE ? uniform : String(count);
