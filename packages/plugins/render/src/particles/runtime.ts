import type { AssetStore } from '@dark-star/assets';
import { Entity, query, read, type ComponentData, type EntityId } from '@dark-star/ecs';
import {
	Hidden,
	ParticleEmitter,
	ParticleSpace,
	RenderLayers,
	Tint,
	type DirectionalParticleBurst2,
	type DirectionalParticleBurst3,
	type ParticleBurst2,
	type ParticleBurst3
} from '@dark-star/graphics';
import { Position2, Rotation2, Scale2 } from '@dark-star/transforms2';
import { Position3, Rotation3, Scale3 } from '@dark-star/transforms3';

import { compose } from '../matrix';

import { BurstQueue } from './bursts';
import { ALL_LAYERS, Emitter, type Origin } from './emission';
import { MAX_PAGE_CAPACITY, ParticlePage } from './page';
import { RibbonBatch } from './ribbons';
import type { ParticleSettings } from './settings';
import type { ParticleEffect, ParticleProgram } from './visual';

const INITIAL_CAPACITY = 128;
const IDLE_SECONDS = 2;
const FLAT_KEY = ALL_LAYERS + 1;

/**
 * @internal
 *
 * Read planar emitters and optional transform, tint and layer columns.
 *
 * @remarks
 * An entity with both position components belongs to the spatial query only. This avoids
 * advancing its emission clock twice per tick.
 */
export const emitters2 = query()
	.with(Position2, ParticleEmitter)
	.without(Hidden, Position3)
	.withAny(Position2, Rotation2, Scale2, Tint, RenderLayers)
	.select(
		Entity,
		read(Position2),
		read(ParticleEmitter),
		read(Rotation2),
		read(Scale2),
		read(Tint),
		read(RenderLayers)
	);

/**
 * @internal
 *
 * Collect visible 3D emitters and their optional transform and appearance columns.
 */
export const emitters3 = query()
	.with(Position3, ParticleEmitter)
	.without(Hidden)
	.withAny(Position3, Rotation3, Scale3, Tint, RenderLayers)
	.select(
		Entity,
		read(Position3),
		read(ParticleEmitter),
		read(Rotation3),
		read(Scale3),
		read(Tint),
		read(RenderLayers)
	);

/**
 * @internal
 *
 * Keep hidden sources alive without emitting or connecting motion across the hidden interval.
 */
export const hiddenEmitters = query().with(ParticleEmitter, Hidden).select(Entity);

/**
 * @internal
 *
 * Group pages for a single effect layer and coordinate space.
 *
 * @remarks
 * World-space sources with the same camera mask and dimension can share pages. Each local
 * source needs a separate batch because the renderer applies its current transform when
 * drawing. Ribbons use these pages for completed spans and keep their moving tips separately.
 */
export class ParticleBatch implements Disposable {
	public readonly pages: ParticlePage[] = [];
	public readonly ribbons?: RibbonBatch;

	public idle = 0;

	#tail?: ParticlePage;

	public constructor(
		public readonly effect: ParticleEffect,
		public readonly program: ParticleProgram,
		public readonly flat: boolean,
		public readonly key: number | Emitter
	) {
		if (program.layer.minDistance && typeof key === 'number') {
			this.ribbons = new RibbonBatch(this, key >>> 0);
		}
	}

	/**
	 * Find room for the next records, reusing an empty page before allocating a new one.
	 *
	 * @remarks
	 * The requested count guides capacity growth. A recycled page may be smaller, so callers
	 * must limit the write to the space left at its end.
	 */
	public acquire(count: number, mask: number): ParticlePage {
		let page = this.#tail;

		if (!page || page.end === page.capacity) {
			const capacity = Math.min(
				MAX_PAGE_CAPACITY,
				Math.max(INITIAL_CAPACITY, count, (page?.capacity ?? 0) * 2)
			);
			page = undefined;

			for (let i = 0, length = this.pages.length; i < length; i++) {
				if (!this.pages[i].end) {
					page = this.pages[i];
					break;
				}
			}

			if (!page) {
				page = new ParticlePage(
					this.program,
					capacity,
					this.flat,
					typeof this.key === 'number' ? undefined : this.key
				);
				page.mask = mask;
				this.pages.push(page);
			}

			this.#tail = page;
		}

		return page;
	}

	/**
	 * Split one launch across pages while keeping sample ordinals relative to the whole
	 * launch.
	 */
	public append(now: number, count: number, origin: Origin): void {
		this.idle = 0;

		let offset = 0;

		while (count > 0) {
			const page = this.acquire(count, origin.mask);
			const births = Math.min(count, page.capacity - page.end);
			page.append(now, births, origin, offset);
			offset += births;
			count -= births;
		}
	}

	public [Symbol.dispose](): void {
		for (const page of this.pages) {
			page.storage?.[Symbol.dispose]();
		}

		this.ribbons?.[Symbol.dispose]();
	}
}

/**
 * @internal
 *
 * Owns one world's emitter state, transient burst batches and GPU page lifetimes.
 * Extraction runs once per tick, independent of the number of views. Expired
 * cohorts free budget before the next births. Missed births never accumulate
 * into a deferred burst when the budget or quality setting increases.
 */
export class ParticleRuntime implements Disposable {
	public readonly pages: ParticlePage[] = [];

	/**
	 * Whether the frame contains layers that require a separate depth order per 3D view.
	 */
	public hasSorted = false;

	/**
	 * Occupied slots across all cameras, including live ribbon segments and pending
	 * retirement.
	 */
	public count = 0;

	/** Elapsed simulation seconds with paused intervals removed. */
	public now = 0;

	/** Seconds available for particle motion in this update. Zero while paused. */
	public delta = 0;

	readonly #emitters = new Map<EntityId, Emitter>();
	readonly #effects: AssetStore<ParticleEffect>;
	readonly #bursts: BurstQueue;
	readonly #batches = new Map<ParticleProgram, Map<number | Emitter, ParticleBatch>>();

	#tick = 0;
	#limit = 0;
	#scale = 1;
	#pausedSeconds = 0;
	#paused = false;

	public constructor(effects: AssetStore<ParticleEffect>) {
		this.#effects = effects;
		this.#bursts = new BurstQueue(effects, this.#append.bind(this));
	}

	/**
	 * Prepare each visible emitter and consume the world's burst streams once per tick.
	 *
	 * @remarks
	 * Retire expired records before distributing the shared budget. Pausing freezes the
	 * particle clock while observing source positions. Disabling releases every page. Both
	 * states consume transient events so resuming cannot replay missed bursts.
	 */
	public update(
		now: number,
		delta: number,
		settings: Readonly<ComponentData<typeof ParticleSettings>>,
		rows2: ReturnType<typeof emitters2.resolve>,
		rows3: ReturnType<typeof emitters3.resolve>,
		hidden: ReturnType<typeof hiddenEmitters.resolve>,
		bursts2: ReturnType<typeof ParticleBurst2.resolve>,
		bursts3: ReturnType<typeof ParticleBurst3.resolve>,
		directional2: ReturnType<typeof DirectionalParticleBurst2.resolve>,
		directional3: ReturnType<typeof DirectionalParticleBurst3.resolve>
	): void {
		this.#paused = settings.paused;

		if (settings.paused) {
			this.#pausedSeconds += delta;
		}

		this.now = now - this.#pausedSeconds;
		this.delta = settings.paused ? 0 : delta;
		this.#tick++;
		this.#limit = settings.maxParticles;
		this.#scale = settings.paused ? 0 : Math.max(0, settings.emissionScale);

		if (!settings.enabled) {
			this[Symbol.dispose]();
		} else {
			this.#retire();
			this.#collect3(rows3);
			this.#collect2(rows2);
			this.#sweep(hidden);

			if (!this.#paused) {
				this.#bursts.update(
					this.now,
					this.#scale,
					this.#limit,
					bursts2,
					bursts3,
					directional2,
					directional3
				);
			}

			this.#publishPages();
		}

		if (bursts2.count) {
			bursts2.clear();
		}

		if (bursts3.count) {
			bursts3.clear();
		}

		if (directional2.count) {
			directional2.clear();
		}

		if (directional3.count) {
			directional3.clear();
		}
	}

	public [Symbol.dispose](): void {
		for (const groups of this.#batches.values()) {
			for (const batch of groups.values()) {
				batch[Symbol.dispose]();
			}
		}

		this.pages.length = this.count = 0;
		this.hasSorted = false;
		this.#batches.clear();
		this.#emitters.clear();
		this.#bursts.clear();
	}

	/**
	 * Collects occupied pages in draw order and records whether a camera needs to sort them.
	 *
	 * @remarks
	 * Completed ribbon segments share the batch history. Their moving tips have a separate
	 * upload range that can change every tick, even when no new segment has been completed. A
	 * paused world keeps the previous tips.
	 */
	#publishPages(): void {
		let active = 0;
		let sorted = false;

		for (const groups of this.#batches.values()) {
			for (const batch of groups.values()) {
				for (const page of batch.pages) {
					if (page.end) {
						this.pages[active++] = page;
						sorted ||= page.sorted;
					}
				}

				if (batch.ribbons) {
					if (!this.#paused) {
						batch.ribbons.pack(this.now);
					}

					for (const page of batch.ribbons.pages) {
						if (page.end) {
							this.pages[active++] = page;
						}
					}
				}
			}
		}

		this.pages.length = active;
		this.hasSorted = sorted;
	}

	/**
	 * Read each 3D source once per tick. Missing rotation, scale, tint and layer columns use
	 * identity values.
	 */
	#collect3(rows3: ReturnType<typeof emitters3.resolve>): void {
		for (const [count, ids, positions, emitters, rotations, scales, tints, layers] of rows3) {
			const { x: positionsX, y: positionsY, z: positionsZ } = positions;
			const { effect, emitting, rateScale, seed, motionRevision } = emitters;
			const rotationsX = rotations?.x;
			const rotationsY = rotations?.y;
			const rotationsZ = rotations?.z;
			const rotationsW = rotations?.w;
			const scalesX = scales?.x;
			const scalesY = scales?.y;
			const scalesZ = scales?.z;
			const tintsR = tints?.r;
			const tintsG = tints?.g;
			const tintsB = tints?.b;
			const tintsA = tints?.a;
			const masks = layers?.mask;

			for (let i = 0; i < count; i++) {
				const owner = this.#owner(ids[i], effect[i], false);

				if (!owner) {
					continue;
				}

				const sx = scalesX?.[i] ?? 1;
				const sy = scalesY?.[i] ?? 1;
				const sz = scalesZ?.[i] ?? 1;

				compose(
					owner.matrix,
					positionsX[i],
					positionsY[i],
					positionsZ[i],
					rotationsX?.[i] ?? 0,
					rotationsY?.[i] ?? 0,
					rotationsZ?.[i] ?? 0,
					rotationsW?.[i] ?? 1,
					sx,
					sy,
					sz
				);

				owner.scale = Math.max(Math.abs(sx), Math.abs(sy), Math.abs(sz));
				owner.mask = masks?.[i] ?? ALL_LAYERS;
				owner.setTint(
					tintsR?.[i] ?? 1,
					tintsG?.[i] ?? 1,
					tintsB?.[i] ?? 1,
					tintsA?.[i] ?? 1
				);

				if (
					owner.advance(
						!!emitting[i],
						seed[i],
						motionRevision[i],
						this.delta,
						this.#paused
					)
				) {
					this.#emit(owner, rateScale[i]);
				}
			}
		}
	}

	/**
	 * Rotate planar emitters around Z and keep the original angle for sprite orientation.
	 */
	#collect2(rows2: ReturnType<typeof emitters2.resolve>): void {
		for (const [count, ids, positions, emitters, rotations, scales, tints, layers] of rows2) {
			const { x: positionsX, y: positionsY } = positions;
			const { effect, emitting, rateScale, seed, motionRevision } = emitters;
			const rotationsRadians = rotations?.radians;
			const scalesX = scales?.x;
			const scalesY = scales?.y;
			const tintsR = tints?.r;
			const tintsG = tints?.g;
			const tintsB = tints?.b;
			const tintsA = tints?.a;
			const masks = layers?.mask;

			for (let i = 0; i < count; i++) {
				const owner = this.#owner(ids[i], effect[i], true);

				if (!owner) {
					continue;
				}

				const sx = scalesX?.[i] ?? 1;
				const sy = scalesY?.[i] ?? 1;
				const angle = rotationsRadians?.[i] ?? 0;

				compose(
					owner.matrix,
					positionsX[i],
					positionsY[i],
					0,
					0,
					0,
					Math.sin(angle / 2),
					Math.cos(angle / 2),
					sx,
					sy
				);

				owner.angle = angle;
				owner.scale = Math.max(Math.abs(sx), Math.abs(sy));
				owner.mask = masks?.[i] ?? ALL_LAYERS;
				owner.setTint(
					tintsR?.[i] ?? 1,
					tintsG?.[i] ?? 1,
					tintsB?.[i] ?? 1,
					tintsA?.[i] ?? 1
				);

				if (
					owner.advance(
						!!emitting[i],
						seed[i],
						motionRevision[i],
						this.delta,
						this.#paused
					)
				) {
					this.#emit(owner, rateScale[i]);
				}
			}
		}
	}

	/**
	 * Distinguish hidden sources from removed entities after both position queries have run.
	 *
	 * @remarks
	 * Hidden sources keep their sampling state. Removing the owner releases the lookup entry
	 * while the batch retains any records that are still alive.
	 */
	#sweep(hidden: ReturnType<typeof hiddenEmitters.resolve>): void {
		if (this.#emitters.size) {
			for (const [count, ids] of hidden) {
				for (let i = 0; i < count; i++) {
					const owner = this.#emitters.get(ids[i]);

					if (owner && !owner.effect.released) {
						owner.hidden = true;
						owner.seen = this.#tick;
					}
				}
			}

			for (const owner of this.#emitters.values()) {
				if (owner.seen !== this.#tick) {
					this.#emitters.delete(owner.id);
				}
			}
		}
	}

	/**
	 * Reclaim expired page ranges and ribbon tips, then release unloaded or idle batches.
	 *
	 * @remarks
	 * Unloading an effect invalidates its visual dependencies immediately. Subtract the
	 * remaining occupied slots even if some records have yet to expire.
	 */
	#retire(): void {
		for (const [program, groups] of this.#batches) {
			for (const batch of groups.values()) {
				let occupied = 0;

				if (batch.ribbons) {
					this.count -= batch.ribbons.retire(this.now);
					occupied = batch.ribbons.count;
				}

				for (const page of batch.pages) {
					this.count -= page.retire(this.now);
					occupied += page.end - page.first;
				}

				if (
					!batch.effect.released &&
					(occupied || (batch.idle += this.delta) < IDLE_SECONDS)
				) {
					continue;
				}

				batch[Symbol.dispose]();
				this.count -= occupied;
				groups.delete(batch.key);
			}

			if (groups.size === 0) {
				this.#batches.delete(program);
			}
		}
	}

	/**
	 * Track a source by its full entity ID. Changing its effect or dimension starts a new
	 * timeline.
	 */
	#owner(id: EntityId, asset: number, flat: boolean): Emitter | undefined {
		const effect = this.#effects.get(asset);

		if (!effect || effect.released) {
			return;
		}

		let owner = this.#emitters.get(id);

		if (!owner || owner.effect !== effect || owner.flat !== flat) {
			owner = new Emitter(id, effect, flat);
			this.#emitters.set(id, owner);
		}

		owner.seen = this.#tick;

		return owner;
	}

	/**
	 * Schedule ordinary births and ribbon segments against the same remaining world budget.
	 */
	#emit(owner: Emitter, rate: number): void {
		const programs = owner.effect.programs;

		for (let i = 0, length = programs.length; i < length; i++) {
			const spacing = programs[i].layer.minDistance;

			if (spacing) {
				const density = rate * this.#scale;

				if (density > 0 && Number.isFinite(density) && owner.connected) {
					const batch = this.#batch(owner.effect, programs[i], owner.flat, owner);
					this.count += batch.ribbons!.trace(
						owner,
						this.now,
						this.delta,
						spacing / density,
						this.#limit - this.count
					);
					batch.idle = 0;
				}

				continue;
			}

			const births = owner.schedule(i, Math.max(0, rate), this.#scale);

			if (births > 0) {
				this.#append(owner.effect, programs[i], owner.flat, births, owner);
			}
		}
	}

	/**
	 * Clamp the launch to free slots after the emitter has advanced its sampling sequence.
	 */
	#append(
		effect: ParticleEffect,
		program: ParticleProgram,
		flat: boolean,
		requested: number,
		origin: Origin
	): void {
		const count = Math.min(requested, this.#limit - this.count);

		if (!(count > 0)) {
			return;
		}

		this.#batch(effect, program, flat, origin).append(this.now, count, origin);
		this.count += count;
	}

	/**
	 * Group local records by owner and world records by layer mask plus a separate 2D bit.
	 */
	#batch(
		effect: ParticleEffect,
		program: ParticleProgram,
		flat: boolean,
		origin: Origin
	): ParticleBatch {
		let groups = this.#batches.get(program);

		if (!groups) {
			groups = new Map();
			this.#batches.set(program, groups);
		}

		const key =
			program.layer.space === ParticleSpace.Local && origin instanceof Emitter
				? origin
				: origin.mask + (flat ? FLAT_KEY : 0);
		let batch = groups.get(key);

		if (!batch) {
			batch = new ParticleBatch(effect, program, flat, key);
			groups.set(key, batch);
		}

		return batch;
	}
}
