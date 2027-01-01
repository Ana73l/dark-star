import {
	resource,
	type BulkSpawnInitializer,
	type ComponentData,
	type EntityCommandBuffer,
	type EventBatch
} from '@dark-star/ecs';
import type { PerspectiveCamera3 } from '@dark-star/graphics';
import { CameraProjection3 } from '@dark-star/render';
import type { Position3, Rotation3, Scale3 } from '@dark-star/transforms3';

import { FlashPrefab, SmokePrefab, SparkPrefab, impactFields } from '../prefabs/impact.prefab';
import type { ProjectileHit } from '../projectiles/projectile-hit.event';

import type { BattlefieldMeshes } from './battlefield-meshes.singleton';
import type { Impact } from './impact.component';

const SMOKE_PER_HIT = 2;
const SPARKS_PER_HIT = 4;
const SPARK_SECTOR = 2 * Math.PI / SPARKS_PER_HIT;
// Lift the flash above the creature's center so its body doesn't hide the burst.
const IMPACT_HEIGHT = 2.25;
// Include nearby hits whose smoke or sparks can drift into the picture.
const BURST_RADIUS = 12;
const PAN_MARGIN = 1.25;

type InitializeParticle = BulkSpawnInitializer<typeof impactFields>;

const randomBetween = (min: number, max: number): number => min + Math.random() * (max - min);

/**
 * Each world owns its camera projection and three reusable spawn callbacks.
 * Copy visible hit positions into reusable slots so no event views outlive their batch.
 */
class CannonImpacts {
	readonly #view = new CameraProjection3();
	readonly #origins: ComponentData<typeof Position3>[] = [];
	#padding = 0;
	#flashAsset = 0;
	#smokeAsset = 0;
	#sparkAsset = 0;

	readonly #flash: InitializeParticle = (position, _velocity, mesh, scale, impact, index) => {
		this.#initialize(index, position, scale, impact, randomBetween(0.07, 0.09));
		mesh.asset = this.#flashAsset;
	};

	readonly #smoke: InitializeParticle = (position, velocity, mesh, scale, impact, index) => {
		const hit = Math.floor(index / SMOKE_PER_HIT);
		this.#initialize(hit, position, scale, impact, randomBetween(0.6, 0.9));
		mesh.asset = this.#smokeAsset;
		velocity.x = randomBetween(-2.5, 2.5);
		velocity.y = randomBetween(3, 7);
		velocity.z = randomBetween(-2.5, 2.5);
	};

	readonly #spark: InitializeParticle = (position, velocity, mesh, scale, impact, index) => {
		const hit = Math.floor(index / SPARKS_PER_HIT);
		this.#initialize(hit, position, scale, impact, randomBetween(0.2, 0.4));
		mesh.asset = this.#sparkAsset;

		// Jitter one direction per sector to spread sparks around the hit.
		const angle = (index % SPARKS_PER_HIT + Math.random()) * SPARK_SECTOR;
		const speed = randomBetween(9, 19);
		velocity.x = Math.cos(angle) * speed;
		velocity.y = randomBetween(6, 13);
		velocity.z = Math.sin(angle) * speed;
	};

	/** Capture the pose after the renderer has applied orbit controls. */
	public setCamera(
		position: ComponentData<typeof Position3>,
		rotation: ComponentData<typeof Rotation3>,
		lens: ComponentData<typeof PerspectiveCamera3>,
		aspect: number
	): void {
		this.#view.set(position, rotation, lens, aspect);
		this.#padding = BURST_RADIUS / (Math.tan(lens.fovY / 2) * Math.min(aspect, 1));
	}

	/** Queue each layer in one batch, using the same ordered list of hits for all three. */
	public emit(
		commands: EntityCommandBuffer,
		batch: EventBatch<typeof ProjectileHit.schema>,
		meshes: Readonly<ComponentData<typeof BattlefieldMeshes>>
	): void {
		const count = this.#collectVisibleHits(batch);
		if (count === 0) {
			return;
		}

		this.#flashAsset = meshes.flash;
		this.#smokeAsset = meshes.smoke;
		this.#sparkAsset = meshes.spark;
		commands.spawn(count, FlashPrefab, impactFields, this.#flash);
		commands.spawn(count * SMOKE_PER_HIT, SmokePrefab, impactFields, this.#smoke);
		commands.spawn(count * SPARKS_PER_HIT, SparkPrefab, impactFields, this.#spark);
	}

	/** Before the first frame and in a headless world, keep every hit. */
	#collectVisibleHits([count, hits]: EventBatch<typeof ProjectileHit.schema>): number {
		let visible = 0;
		for (let row = 0; row < count; row++) {
			const x = Number(hits.x[row]);
			const y = Number(hits.y[row]);
			const z = Number(hits.z[row]);
			if (this.#padding) {
				const point = this.#view.project(x, y, z);
				if (!point) {
					continue;
				}

				const limit = PAN_MARGIN + this.#padding / point.depth;
				if (Math.abs(point.x) > limit || Math.abs(point.y) > limit) {
					continue;
				}
			}

			this.#origins[visible] ??= { x: 0, y: 0, z: 0 };
			const origin = this.#origins[visible];
			origin.x = x;
			origin.y = y + IMPACT_HEIGHT;
			origin.z = z;
			visible++;
		}

		return visible;
	}

	#initialize(
		hit: number,
		position: ComponentData<typeof Position3>,
		scale: ComponentData<typeof Scale3>,
		impact: ComponentData<typeof Impact>,
		duration: number
	): void {
		const origin = this.#origins[hit];
		position.x = origin.x;
		position.y = origin.y;
		position.z = origin.z;

		const halfRoll = Math.random() * Math.PI;
		const size = randomBetween(0.85, 1.15);
		impact.cosHalfRoll = Math.cos(halfRoll);
		impact.sinHalfRoll = Math.sin(halfRoll);
		impact.duration = duration;
		impact.seconds = duration;
		impact.startSize *= size;
		impact.endSize *= size;
		scale.x = impact.startSize;
		scale.y = impact.startSize;
	}
}

export const ImpactEmitter = resource(() => new CannonImpacts(), { mainThreadOnly: true });
