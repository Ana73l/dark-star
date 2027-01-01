import type { AssetId, AssetStore } from '@dark-star/assets';
import { Entity, query, read, type EntityId } from '@dark-star/ecs';
import {
	ActiveCamera,
	Animation,
	CameraViewport,
	DrawOrder2,
	Hidden,
	OrthographicCamera2,
	RenderLayers,
	Sprite2,
	Tint
} from '@dark-star/graphics';
import { Position2, Rotation2, Scale2 } from '@dark-star/transforms2';

import type { SpriteSequence } from '../loaders/animation-clips';
import type { TextureAsset } from '../model';

/** Float offsets shared by the CPU packer and both GPU vertex layouts. */
export const SpriteOffset = {
	Origin: 0,
	Right: 2,
	Down: 4,
	Region: 6,
	Tint: 10
} as const;

export const SPRITE_FLOATS = SpriteOffset.Tint + 4;
export const SPRITE_STRIDE = SPRITE_FLOATS * Float32Array.BYTES_PER_ELEMENT;
export const SPRITE_ATTRIBUTES = [
	{ offset: SpriteOffset.Origin, size: 4 },
	{ offset: SpriteOffset.Down, size: 2 },
	{ offset: SpriteOffset.Region, size: 4 },
	{ offset: SpriteOffset.Tint, size: 4 }
] as const;

const INITIAL_CAPACITY = 256;
const ALL_LAYERS = 0xffff_ffff;

export const spriteCameras = query()
	.with(ActiveCamera, OrthographicCamera2, Position2)
	.withAny(Position2, Rotation2, RenderLayers, CameraViewport)
	.select(
		Entity,
		read(Position2),
		read(OrthographicCamera2),
		read(Rotation2),
		read(RenderLayers),
		read(CameraViewport)
	);

export const sprites = query()
	.with(Sprite2, Position2)
	.without(Hidden)
	.withAny(Position2, Rotation2, Scale2, Tint, DrawOrder2, RenderLayers, Animation)
	.select(
		read(Sprite2),
		read(Position2),
		read(Rotation2),
		read(Scale2),
		read(Tint),
		read(DrawOrder2),
		read(RenderLayers),
		read(Animation)
	);

export type SpriteCameraRows = ReturnType<typeof spriteCameras.resolve>;
export type SpriteRows = ReturnType<typeof sprites.resolve>;

/** Pixel measurements converted once per asset, shared by every matching entity. */
export interface SpriteFrame {
	readonly texture: TextureAsset;
	readonly width: number;
	readonly height: number;
	readonly pivotX: number;
	readonly pivotY: number;
	readonly u: number;
	readonly v: number;
	readonly du: number;
	readonly dv: number;
	revision: number;
	count: number;
}

export interface SpriteView {
	entity: EntityId;
	order: number;
	x: number;
	y: number;
	width: number;
	height: number;
	centerX: number;
	centerY: number;
	angle: number;
	span: number;
	layers: number;
}

interface SpriteRun {
	view: SpriteView;
	texture: TextureAsset;
	first: number;
	count: number;
}

const compareViews = (a: SpriteView, b: SpriteView): number =>
	a.order - b.order || Number(a.entity - b.entity);

/**
 * Packs visible quads in painter's order. Adjacent frames of the same sheet
 * share a draw, including frames with different pivots, colors or rotations.
 * Each camera contributes a disjoint range to one upload for the whole frame.
 */
export class SpriteBatches {
	public data = new Float32Array(0);
	public count = 0;

	public readonly runs: SpriteRun[] = [];

	readonly #frames: AssetStore<SpriteFrame>;
	readonly #clips: readonly (SpriteSequence | undefined)[];
	readonly #views: SpriteView[] = [];
	#revision = 0;
	#assets = new Uint32Array(0);
	#orders = new Int32Array(0);
	#indices = new Uint32Array(0);
	#scratch = new Float32Array(0);
	readonly #compare = (a: number, b: number): number => this.#orders[a] - this.#orders[b];

	public constructor(
		frames: AssetStore<SpriteFrame>,
		clips: readonly (SpriteSequence | undefined)[] = []
	) {
		this.#frames = frames;
		this.#clips = clips;
	}

	public get views(): readonly SpriteView[] {
		return this.#views;
	}

	/** Counts all visible frames of this base sprite across the current views. */
	public countInstances(id: AssetId): number {
		const frame = this.#frames.get(id);

		return frame?.revision === this.#revision ? frame.count : 0;
	}

	/**
	 * Rebuild visible runs for the active views at one simulation time.
	 * All cameras see the same animation phase, even when layers differ.
	 *
	 * @returns Whether a valid camera needs a frame, even when the last sprite disappeared.
	 */
	public collect(
		cameras: SpriteCameraRows,
		rows: SpriteRows,
		width: number,
		height: number,
		now = 0
	): boolean {
		this.#revision++;
		this.count = 0;
		let active = 0;

		for (const [count, entities, position, lens, rotation, layers, viewport] of cameras) {
			for (let row = 0; row < count; row++) {
				const span = lens.height[row];
				if (!(span > 0) || !Number.isFinite(span)) {
					continue;
				}

				const view = (this.#views[active] ??= {} as SpriteView);
				if (viewport) {
					const left = viewport.x[row];
					const top = viewport.y[row];
					view.x = Math.max(0, Math.round(left * width));
					view.y = Math.max(0, Math.round(top * height));
					view.width =
						Math.min(width, Math.round((left + viewport.width[row]) * width)) - view.x;
					view.height =
						Math.min(height, Math.round((top + viewport.height[row]) * height)) -
						view.y;
					if (!(view.width > 0 && view.height > 0)) {
						continue;
					}
				} else {
					view.x = view.y = 0;
					view.width = width;
					view.height = height;
				}

				view.entity = entities[row];
				view.order = viewport?.order[row] ?? 0;
				view.centerX = position.x[row];
				view.centerY = position.y[row];
				view.angle = rotation?.radians[row] ?? 0;
				view.span = span;
				view.layers = layers?.mask[row] ?? ALL_LAYERS;
				active++;
			}
		}

		this.#views.length = active;
		if (active > 1) {
			this.#views.sort(compareViews);
		}

		let runs = 0;
		for (const view of this.#views) {
			runs = this.#pack(view, rows, runs, now);
		}

		this.runs.length = runs;
		return active > 0;
	}

	#pack(view: SpriteView, rows: SpriteRows, runs: number, now: number): number {
		const start = this.count;
		const sy = 2 / view.span;
		const sx = (sy * view.height) / view.width;
		const cos = Math.cos(view.angle);
		const sin = Math.sin(view.angle);
		const clips = this.#clips;
		let ordered = true;

		for (const [
			count,
			sprite,
			position,
			rotation,
			scale,
			tint,
			order,
			layers,
			animation
		] of rows) {
			this.#reserve(this.count + count);

			const data = this.data;
			const ids = sprite.asset;
			const { x, y } = position;

			for (let row = 0; row < count; row++) {
				if (!(view.layers & (layers?.mask[row] ?? ALL_LAYERS))) {
					continue;
				}

				const frame = this.#frames.get(ids[row]);
				if (!frame) {
					continue;
				}

				const angle = rotation ? rotation.radians[row] - view.angle : 0;
				const c = rotation ? Math.cos(angle) : cos;
				const s = rotation ? Math.sin(angle) : -sin;
				const w = frame.width * (scale?.x[row] ?? 1);
				const h = frame.height * (scale?.y[row] ?? 1);
				const rightX = c * w * sx;
				const rightY = s * w * sy;
				const downX = s * h * sx;
				const downY = -c * h * sy;
				const dx = x[row] - view.centerX;
				const dy = y[row] - view.centerY;
				const left =
					(dx * cos + dy * sin) * sx - frame.pivotX * rightX - frame.pivotY * downX;
				const top =
					(dy * cos - dx * sin) * sy - frame.pivotX * rightY - frame.pivotY * downY;

				// Compare twice the projected center against the clip rectangle plus half-extents.
				if (
					!w ||
					!h ||
					Math.abs(2 * left + rightX + downX) >= 2 + Math.abs(rightX) + Math.abs(downX) ||
					Math.abs(2 * top + rightY + downY) >= 2 + Math.abs(rightY) + Math.abs(downY)
				) {
					continue;
				}

				const index = this.count++;
				const offset = index * SPRITE_FLOATS;
				data[offset] = left;
				data[offset + 1] = top;
				data[offset + SpriteOffset.Right] = rightX;
				data[offset + SpriteOffset.Right + 1] = rightY;
				data[offset + SpriteOffset.Down] = downX;
				data[offset + SpriteOffset.Down + 1] = downY;

				// Uniform sheet frames share bounds, pivot and texture with the base
				// sprite. Only the UV origin depends on playback, after view rejection.
				let u = frame.u;
				let v = frame.v;
				if (animation) {
					const sequence = clips[animation.activeClip[row]];
					if (sequence && sequence.asset === ids[row]) {
						const { startOffset, startTime, speed, loop } = animation;
						const seconds = startOffset[row] + (now - startTime[row]) * speed[row];
						const length = sequence.u.length;
						let cell = Math.floor(seconds * sequence.fps);

						if (loop[row]) {
							cell %= length;
							if (cell < 0) {
								cell += length;
							}
						} else {
							cell = Math.max(0, Math.min(cell, length - 1));
						}

						u = sequence.u[cell];
						v = sequence.v;
					}
				}

				data[offset + SpriteOffset.Region] = u;
				data[offset + SpriteOffset.Region + 1] = v;
				data[offset + SpriteOffset.Region + 2] = frame.du;
				data[offset + SpriteOffset.Region + 3] = frame.dv;
				data[offset + SpriteOffset.Tint] = tint?.r[row] ?? 1;
				data[offset + SpriteOffset.Tint + 1] = tint?.g[row] ?? 1;
				data[offset + SpriteOffset.Tint + 2] = tint?.b[row] ?? 1;
				data[offset + SpriteOffset.Tint + 3] = tint?.a[row] ?? 1;

				const key = order?.order[row] ?? 0;
				this.#orders[index] = key;
				this.#assets[index] = ids[row];
				ordered &&= index === start || key >= this.#orders[index - 1];

				if (frame.revision !== this.#revision) {
					frame.revision = this.#revision;
					frame.count = 0;
				}
				frame.count++;
			}
		}

		if (!ordered) {
			this.#sort(start);
		}

		let run: SpriteRun | undefined;
		let previous: AssetId | undefined;
		for (let i = start; i < this.count; i++) {
			const asset = this.#assets[ordered ? i : this.#indices[i]];
			if (previous !== asset) {
				const texture = this.#frames.get(asset)!.texture;
				if (run?.texture !== texture) {
					run = this.runs[runs++] ??= { texture, view, first: i, count: 0 };
					run.texture = texture;
					run.view = view;
					run.first = i;
					run.count = 0;
				}
				previous = asset;
			}
			run!.count++;
		}

		return runs;
	}

	/** Only out-of-order views need an index sort and a second copy of their instance data. */
	#sort(start: number): void {
		if (this.#indices.length < this.count) {
			this.#indices = new Uint32Array(this.#assets.length);
			this.#scratch = new Float32Array(this.data.length);
		}

		for (let i = start; i < this.count; i++) {
			this.#indices[i] = i;
		}
		this.#indices.subarray(start, this.count).sort(this.#compare);

		let write = 0;
		for (let i = start; i < this.count; i++) {
			const read = this.#indices[i] * SPRITE_FLOATS;
			for (let field = 0; field < SPRITE_FLOATS; field++) {
				this.#scratch[write++] = this.data[read + field];
			}
		}
		this.data.set(this.#scratch.subarray(0, write), start * SPRITE_FLOATS);
	}

	#reserve(required: number): void {
		if (required <= this.#assets.length) {
			return;
		}

		const capacity = Math.max(required, INITIAL_CAPACITY, this.#assets.length * 2);
		const data = new Float32Array(capacity * SPRITE_FLOATS);
		const assets = new Uint32Array(capacity);
		const orders = new Int32Array(capacity);
		data.set(this.data);
		assets.set(this.#assets);
		orders.set(this.#orders);
		this.data = data;
		this.#assets = assets;
		this.#orders = orders;
	}
}
