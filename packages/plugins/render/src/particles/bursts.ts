import type { AssetStore } from '@dark-star/assets';
import type {
	DirectionalParticleBurst2,
	DirectionalParticleBurst3,
	ParticleBurst2,
	ParticleBurst3
} from '@dark-star/graphics';

import { compose } from '../matrix';

import { Origin, autoSeed, layerSeed } from './emission';
import type { ParticleEffect, ParticleProgram } from './visual';

type Launch = (
	effect: ParticleEffect,
	program: ParticleProgram,
	flat: boolean,
	count: number,
	origin: Origin
) => void;

class Pending extends Origin {
	public effect?: ParticleEffect;
	public layer = 0;
	public due = 0;
	public flat = false;
}

/**
 * @internal
 *
 * Consumes event columns while they are valid. Immediate bursts reuse one
 * origin. Delayed layers retain only their launch pose, seed and effect in
 * pooled slots, so the caller can clear the streams at the end of the tick.
 */
export class BurstQueue {
	readonly #origin = new Origin();
	readonly #directional = new Origin();
	readonly #pending: Pending[] = [];
	readonly #effects: AssetStore<ParticleEffect>;
	readonly #launch: Launch;
	#length = 0;
	#now = 0;
	#scale = 0;
	#limit = 0;

	public constructor(effects: AssetStore<ParticleEffect>, launch: Launch) {
		this.#effects = effects;
		this.#launch = launch;
	}

	public clear(): void {
		this.#pending.length = this.#length = 0;
	}

	/** Play event layers once, even when the persistent version of an effect loops. */
	public update(
		now: number,
		scale: number,
		limit: number,
		bursts2: ReturnType<typeof ParticleBurst2.resolve>,
		bursts3: ReturnType<typeof ParticleBurst3.resolve>,
		directional2: ReturnType<typeof DirectionalParticleBurst2.resolve>,
		directional3: ReturnType<typeof DirectionalParticleBurst3.resolve>
	): void {
		this.#now = now;
		this.#scale = scale;
		this.#limit = limit;
		this.#flush();
		if (!scale || !limit) {
			return;
		}
		if (bursts2.count) {
			for (const [count, events] of bursts2) {
				const { effect, x, y } = events;
				for (let i = 0; i < count; i++) {
					this.#burst(Number(effect[i]), true, Number(x[i]), Number(y[i]), 0);
				}
			}
		}
		if (bursts3.count) {
			for (const [count, events] of bursts3) {
				const { effect, x, y, z } = events;
				for (let i = 0; i < count; i++) {
					this.#burst(Number(effect[i]), false, Number(x[i]), Number(y[i]), Number(z[i]));
				}
			}
		}
		if (directional2.count) {
			for (const [count, events] of directional2) {
				const { effect, x, y, directionX, directionY } = events;
				for (let i = 0; i < count; i++) {
					this.#burst(
						Number(effect[i]),
						true,
						Number(x[i]),
						Number(y[i]),
						0,
						Number(directionX[i]),
						Number(directionY[i])
					);
				}
			}
		}
		if (directional3.count) {
			for (const [count, events] of directional3) {
				const { effect, x, y, z, directionX, directionY, directionZ } = events;
				for (let i = 0; i < count; i++) {
					this.#burst(
						Number(effect[i]),
						false,
						Number(x[i]),
						Number(y[i]),
						Number(z[i]),
						Number(directionX[i]),
						Number(directionY[i]),
						Number(directionZ[i])
					);
				}
			}
		}
	}

	#flush(): void {
		let active = 0;
		const pending = this.#pending;
		for (let i = 0; i < this.#length; i++) {
			const entry = pending[i];
			const effect = entry.effect;
			if (effect && !effect.released) {
				if (entry.due > this.#now) {
					pending[i] = pending[active];
					pending[active++] = entry;
					continue;
				}
				const program = effect.programs[entry.layer];
				entry.age = this.#now - entry.due;
				if (entry.age < program.layer.lifetime.max) {
					this.#launch(
						effect,
						program,
						entry.flat,
						Math.round(program.layer.count * this.#scale),
						entry
					);
				}
			}
			entry.effect = undefined;
		}
		this.#length = active;
	}

	#burst(asset: number, flat: boolean, x: number, y: number, z: number, dx = 0, dy = 0, dz = 0): void {
		const effect = this.#effects.get(asset);
		if (!effect || effect.released) {
			return;
		}
		const origin = dx || dy || dz ? this.#directional : this.#origin;
		if (origin === this.#origin) {
			origin.matrix[12] = x;
			origin.matrix[13] = y;
			origin.matrix[14] = z;
		} else {
			// Rotate +Y about the perpendicular axis. At -Y the axis is
			// ambiguous, so choose X for spatial bursts and Z for planar ones.
			const horizontal = Math.hypot(dx, dz);
			const half = Math.atan2(horizontal, dy) * 0.5;
			const factor = horizontal ? Math.sin(half) / horizontal : 0;
			origin.angle = flat && (dx || dy) ? Math.atan2(-dx, dy) : 0;
			const flip = !horizontal && dy < 0;
			compose(
				origin.matrix,
				x,
				y,
				z,
				flip && !flat ? 1 : dz * factor,
				0,
				flip && flat ? 1 : -dx * factor,
				flip ? 0 : Math.cos(half)
			);
		}

		const seed = autoSeed();
		const programs = effect.programs;
		for (let i = 0, length = programs.length; i < length; i++) {
			const program = programs[i];
			const { count, delay } = program.layer;
			if (!count) {
				continue;
			}
			origin.seed = layerSeed(seed, i);
			if (!delay) {
				this.#launch(effect, program, flat, Math.round(count * this.#scale), origin);
				continue;
			}
			// Bound queued layers independently of active GPU slots. A long
			// delay must never produce an unbounded queue of launch transforms.
			if (this.#length >= this.#limit) {
				continue;
			}
			const entry = (this.#pending[this.#length] ??= new Pending());
			this.#length++;
			entry.matrix.set(origin.matrix);
			entry.angle = origin.angle;
			entry.seed = origin.seed;
			entry.flat = flat;
			entry.effect = effect;
			entry.layer = i;
			entry.due = this.#now + delay;
		}
	}
}
