import { MAX_PARTICLE_KEYS, ParticleAlignment } from '@dark-star/graphics';

import { ViewUniformOffset, type ViewFrame } from '../graphics/frame';
import { identity } from '../matrix';
import type { SpriteView } from '../scene/sprite-batches';

import { CHANNEL_MAX, WHITE_TINT } from './emission';
import type { ParticlePage } from './page';
import type { ParticleRuntime } from './runtime';
import type { ParticleSurface } from './visual';

/**
 * @internal
 *
 * Offsets measured in four-component vectors shared by the GLSL and WGSL particle programs.
 */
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
	Keys: 19,
	Gradient: 19 + MAX_PARTICLE_KEYS
} as const;

export type Slot = (typeof Slot)[keyof typeof Slot];

export const UNIFORM_SLOTS = Slot.Gradient;
// A stop stores a time and four linear channels, each aligned to a vec4 boundary.
export const GRADIENT_SLOTS = Slot.Gradient + MAX_PARTICLE_KEYS * 2;
export const UNIFORM_BYTES = GRADIENT_SLOTS * 4 * Float32Array.BYTES_PER_ELEMENT;

/**
 * @internal
 *
 * Packs camera, simulation and surface parameters into a reusable block.
 *
 * @remarks
 * The motion pass reads only the prefix through the simulation range. Draws without a color
 * gradient omit the final stop table. Each upload copies its range before the next page
 * overwrites the block.
 */
export class ParticleUniforms {
	public readonly data = new Float32Array(GRADIENT_SLOTS * 4);
	public readonly base = this.data.subarray(0, UNIFORM_SLOTS * 4);
	public readonly simulation = this.data.subarray(0, Slot.Lengths * 4);

	readonly #identity = identity();

	#range = 1;
	#depthOffset = 0;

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

		// Invert just the depth term of the camera projection. The fragment
		// also has 1/clip.w, so no inverse matrix or world reconstruction is needed.
		const projection = view.projection;

		if (projection) {
			const parallel = view.view[ViewUniformOffset.Eye + 3] !== 0;
			this.#range = parallel ? -2 / projection[10] : 1;
			this.#depthOffset = parallel ? 0 : (1 - projection[10]) * 0.5;
		}
	}

	/**
	 * Packs the page clock, forces and active row interval for integration.
	 *
	 * @remarks
	 * The optional offset addresses pages that share a WebGPU storage buffer. Birth times
	 * remain relative to each page's epoch regardless of its position in that buffer.
	 */
	public motion(page: ParticlePage, runtime: ParticleRuntime, offset = 0): void {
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
		data[simulation + 1] = offset + page.first;
		data[simulation + 2] = offset + page.uploaded;
		data[simulation + 3] = Number(page.flat);
	}

	/**
	 * Prepares the transform, tint and lifetime curves shared by all surfaces in the draw.
	 *
	 * @remarks
	 * Sorted particles use a common clock across pages, while ribbon endpoints carry separate
	 * timestamps. The draw reuses simulation slots for alignment, stretch and depth fading.
	 */
	public layer(page: ParticlePage, runtime: ParticleRuntime): void {
		this.motion(page, runtime);

		const { data } = this;

		if (page.program.layer.minDistance) {
			// Ribbon endpoints carry independent timestamps and share a fixed lifetime.
			data[Slot.Time * 4 + 1] = 1 / page.program.layer.lifetime.max;
		} else if (page.sorted) {
			// A sorted draw can contain births from several independent page clocks.
			data[Slot.Time * 4] = 0;
		}

		const { size, opacity, color, gradient, alignment, stretch, softDistance } =
			page.program.layer;
		const local = page.local;
		data.set(local?.matrix ?? this.#identity, Slot.Local * 4);

		// Mesh vertices use the full local matrix. Billboards retain the camera basis.
		const billboard = !!page.program.surfaces[0]?.sprite;
		data[Slot.Right * 4 + 3] = billboard && local ? local.scale : 1;
		data[Slot.Up * 4 + 3] =
			billboard && local && alignment !== ParticleAlignment.Velocity ? local.angle : 0;

		const tint = local?.tint ?? WHITE_TINT;

		for (let i = 0; i < 4; i++) {
			data[Slot.Color * 4 + i] =
				(color[i] * ((tint >>> (8 * i)) & CHANNEL_MAX)) / CHANNEL_MAX;
		}

		data[Slot.Lengths * 4] = size.length;
		data[Slot.Lengths * 4 + 1] = opacity.length;
		data[Slot.Lengths * 4 + 2] = Number(page.program.stateful);

		// During drawing, reuse the two simulation bounds for billboard parameters.
		data[Slot.Simulation * 4 + 1] = alignment;
		data[Slot.Simulation * 4 + 2] = stretch;

		if (softDistance) {
			data[Slot.Simulation * 4] = this.#range / softDistance;
			data[Slot.Simulation * 4 + 3] = this.#depthOffset;
		}

		if (gradient) {
			const stops = gradient.stops;
			data[Slot.Lengths * 4 + 3] = stops.length;

			for (let i = 0, k = Slot.Gradient * 4, length = stops.length; i < length; i++, k += 8) {
				data[k] = stops[i].at;
				data.set(stops[i].value, k + 4);
			}
		}

		for (let i = 0, k = Slot.Keys * 4, length = size.length; i < length; i++, k += 4) {
			data[k] = size[i].at;
			data[k + 1] = size[i].value;
		}

		for (let i = 0, k = Slot.Keys * 4 + 2, length = opacity.length; i < length; i++, k += 4) {
			data[k] = opacity[i].at;
			data[k + 1] = opacity[i].value;
		}
	}

	/**
	 * Selects the sprite region, pivot and optional animation sequence for a surface.
	 *
	 * @remarks
	 * Inset atlas coordinates by half a texel to keep bilinear filtering inside the frame.
	 * Mesh surfaces use the UVs already stored in their vertices.
	 */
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

	/**
	 * Copies the camera's right and up vectors for billboard expansion in the vertex shader.
	 */
	#basis(matrix: Float32Array): void {
		for (let i = 0; i < 3; i++) {
			this.data[Slot.Right * 4 + i] = matrix[i];
			this.data[Slot.Up * 4 + i] = matrix[i + 4];
		}
	}
}
