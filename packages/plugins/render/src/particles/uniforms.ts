import { MAX_PARTICLE_KEYS } from '@dark-star/graphics';

import type { ViewFrame } from '../graphics/frame';
import { identity } from '../matrix';
import type { SpriteView } from '../scene/sprite-batches';

import { ALL_LAYERS, type ParticlePage } from './page';
import type { ParticleRuntime } from './runtime';
import type { ParticleSurface } from './visual';

/** @internal Shared vec4 slots for GLSL, WGSL and the compute update. */
export const Slot = {
	Projection: 0,
	Local: 4,
	Right: 8,
	Up: 9,
	Color: 10,
	Region: 11,
	Pivot: 12,
	Time: 13,
	Acceleration: 14,
	Noise: 15,
	Field: 16,
	Simulation: 17,
	Lengths: 18,
	Keys: 19
} as const;

export const UNIFORM_SLOTS = Slot.Keys + MAX_PARTICLE_KEYS;
export const UNIFORM_BYTES = UNIFORM_SLOTS * 4 * Float32Array.BYTES_PER_ELEMENT;

const CHANNEL_MAX = 255;

/** @internal A single reusable scratch block, copied by the graphics API before the next submission. */
export class ParticleUniforms {
	public readonly data = new Float32Array(UNIFORM_SLOTS * 4);
	readonly #identity = identity();

	/** A 2D layer shares the viewport origin, rotation and vertical span of Sprite2. */
	public orthographic(view: SpriteView): void {
		const data = this.data;
		const sy = 2 / view.span;
		const sx = (sy * view.height) / view.width;
		const cos = Math.cos(view.angle);
		const sin = Math.sin(view.angle);
		data.set(this.#identity);
		data[0] = sx * cos;
		data[1] = -sy * sin;
		data[4] = sx * sin;
		data[5] = sy * cos;
		// 2D meshes are painter-ordered. Their local depth must not clip the silhouette.
		data[10] = 0;
		data[12] = -(data[0] * view.centerX + data[4] * view.centerY);
		data[13] = -(data[1] * view.centerX + data[5] * view.centerY);
		this.#basis(this.#identity);
	}

	/** Copy only the projection product and camera basis needed to face a billboard toward this view. */
	public camera(view: ViewFrame): void {
		for (let i = 0, length = this.#identity.length; i < length; i++) {
			this.data[i] = view.view[i];
		}
		this.#basis(view.particleCamera ?? this.#identity);
	}

	public motion(page: ParticlePage, runtime: ParticleRuntime): void {
		const data = this.data;
		const { acceleration, drag, turbulence, attractor } = page.program.layer;
		const time = Slot.Time * 4;
		data[time] = runtime.now - page.epoch;
		data[time + 1] = runtime.delta;
		const force = Slot.Acceleration * 4;
		data[force] = acceleration[0];
		data[force + 1] = acceleration[1];
		data[force + 2] = page.flat ? 0 : acceleration[2];
		data[force + 3] = drag;
		const noise = Slot.Noise * 4;
		data[noise] = turbulence.strength;
		data[noise + 1] = turbulence.frequency;
		data[noise + 2] = turbulence.speed;
		data[noise + 3] = runtime.now * turbulence.speed;
		const field = Slot.Field * 4;
		data[field] = attractor.position[0];
		data[field + 1] = attractor.position[1];
		data[field + 2] = page.flat ? 0 : attractor.position[2];
		data[field + 3] = attractor.strength;
		const simulation = Slot.Simulation * 4;
		data[simulation] = attractor.softening ** 2;
		data[simulation + 1] = page.first;
		data[simulation + 2] = page.uploaded;
		data[simulation + 3] = Number(page.flat);
	}

	public layer(page: ParticlePage, runtime: ParticleRuntime): void {
		this.motion(page, runtime);
		const { data } = this;
		const { size, opacity, color } = page.program.layer;
		const local = page.local;
		data.set(local?.matrix ?? this.#identity, Slot.Local * 4);
		// Mesh vertices use the full local matrix. Billboards retain the camera basis.
		const billboard = !!page.program.surfaces[0]?.sprite;
		data[Slot.Right * 4 + 3] = billboard && local ? local.scale : 1;
		data[Slot.Up * 4 + 3] = billboard && local ? local.angle : 0;
		const tint = local?.tint ?? ALL_LAYERS;
		for (let i = 0; i < 4; i++) {
			data[Slot.Color * 4 + i] = (color[i] * ((tint >>> (8 * i)) & CHANNEL_MAX)) / CHANNEL_MAX;
		}
		data[Slot.Lengths * 4] = size.length;
		data[Slot.Lengths * 4 + 1] = opacity.length;
		data[Slot.Lengths * 4 + 2] = Number(page.program.stateful);
		for (let i = 0, k = Slot.Keys * 4, length = size.length; i < length; i++, k += 4) {
			data[k] = size[i].at;
			data[k + 1] = size[i].value;
		}
		for (let i = 0, k = Slot.Keys * 4 + 2, length = opacity.length; i < length; i++, k += 4) {
			data[k] = opacity[i].at;
			data[k + 1] = opacity[i].value;
		}
	}

	public surface({ sprite, clip }: ParticleSurface): void {
		if (!sprite) {
			return;
		}
		const data = this.data;
		const region = Slot.Region * 4;
		// Keep bilinear samples inside each atlas cell, even for one-pixel frames.
		const insetX = sprite.du < 1 ? 0.5 / sprite.texture.image.width : 0;
		const insetY = sprite.dv < 1 ? 0.5 / sprite.texture.image.height : 0;
		data[region] = (clip?.u[0] ?? sprite.u) + insetX;
		data[region + 1] = (clip?.v ?? sprite.v) + insetY;
		data[region + 2] = sprite.du - 2 * insetX;
		data[region + 3] = sprite.dv - 2 * insetY;
		const pivot = Slot.Pivot * 4;
		data[pivot] = sprite.pivotX;
		data[pivot + 1] = sprite.pivotY;
		data[pivot + 2] = sprite.height / sprite.width;
		data[pivot + 3] = clip && clip.u.length > 1 ? clip.u[1] - clip.u[0] : 0;
		data[Slot.Time * 4 + 2] = clip?.u.length ?? 1;
		data[Slot.Time * 4 + 3] = clip?.fps ?? 0;
	}

	#basis(matrix: Float32Array): void {
		for (let i = 0; i < 3; i++) {
			this.data[Slot.Right * 4 + i] = matrix[i];
			this.data[Slot.Up * 4 + i] = matrix[i + 4];
		}
	}
}
