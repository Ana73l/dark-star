import type { AssetStore } from '@dark-star/assets';
import { Entity, entityLookup, query, read, type EntityId } from '@dark-star/ecs';
import { Aabb3, Box3, Sphere3 } from '@dark-star/geometry3';
import {
	ActiveCamera,
	AmbientHorizon3,
	AmbientLight3,
	CameraUp,
	Environment3,
	EnvironmentVolume3,
	FlyCamera3,
	Fog3,
	FogMode,
	FogVolume3,
	HeightFog3,
	HemisphereLight3,
	Hidden,
	Light3,
	OrbitCamera3,
	OrthographicCamera3,
	PerspectiveCamera3,
	RenderLayers,
	Skybox3
} from '@dark-star/graphics';
import { Position3, Rotation3 } from '@dark-star/transforms3';

import {
	FOG_LAYER_FLOATS,
	FOG_VOLUME_FLOATS,
	MAX_FOG_LAYERS,
	MAX_FOG_VOLUMES,
	ViewUniformOffset as Offset
} from '../graphics/frame';
import type { SkyImage } from '../loaders/sky';
import type { CameraView } from './camera-view';
import { VolumeShape } from './volume-shape';

/** Only skies, environments and local fog participate, regardless of mesh count. */
export const environments = query()
	.withAny(Environment3, FogVolume3, Skybox3)
	.select(Entity, read(Environment3), read(FogVolume3), read(Skybox3));

/** Optional effects and boundaries also participate in the scheduler's read dependencies. */
export const environmentAccess = entityLookup(
	read(EnvironmentVolume3),
	read(Skybox3),
	read(Light3),
	read(HemisphereLight3),
	read(AmbientHorizon3),
	read(Fog3),
	read(HeightFog3),
	read(RenderLayers),
	read(OrbitCamera3),
	read(FlyCamera3),
	read(Aabb3),
	read(Box3),
	read(Sphere3),
	read(Position3),
	read(Rotation3)
);

export type EnvironmentRows = ReturnType<typeof environments.resolve>;
export type EnvironmentAccess = ReturnType<typeof environmentAccess.resolve>;
type EnvironmentView = Pick<
	CameraView,
	'entity' | 'layers' | 'planes' | 'view' | 'environmentFloats' | 'viewRevision' | 'sky'
>;

interface Region {
	id: EntityId;
	priority: number;
	weight: number;
	skyOnly: boolean;
	asset: number;
	intensity: number;
}

/** Preserve the original material response in worlds without an ambient light. */
const DEFAULT_AMBIENT = 0.08;
const FIRST_ENVIRONMENT_FLOAT = Offset.Ray + 3;

/**
 * Resolves effects once per view, before mesh selection. The scratch buffer is shared
 * between cameras and only the active prefix is compared and uploaded. A weather change
 * can invalidate the view uniforms without invalidating visibility or instance data.
 */
export class SceneEnvironment {
	readonly #skies?: AssetStore<SkyImage>;
	readonly #data = new Float32Array(Offset.ExtraDirections);
	readonly #shape = new VolumeShape();
	readonly #regions: Region[] = [];
	readonly #distances = new Float64Array(MAX_FOG_VOLUMES);
	readonly #volumeIds = new BigUint64Array(MAX_FOG_VOLUMES);
	#regionCount = 0;
	#volumeCount = 0;
	#fogCount = 0;
	#ambientRemaining = 1;
	#fogRemaining = 1;

	public constructor(skies?: AssetStore<SkyImage>) {
		this.#skies = skies;
	}

	/** Camera overrides consume their effect first. Regions then fill any remaining weight. */
	public update(view: EnvironmentView, rows: EnvironmentRows, lookup: EnvironmentAccess): void {
		const data = this.#data;
		data.fill(0, FIRST_ENVIRONMENT_FLOAT, Offset.FogLayers);
		const axis =
			lookup.get(view.entity, OrbitCamera3)?.upAxis ??
			lookup.get(view.entity, FlyCamera3)?.upAxis;
		data[FIRST_ENVIRONMENT_FLOAT] = Number(axis === CameraUp.Z);
		this.#regionCount = this.#volumeCount = this.#fogCount = 0;
		this.#ambientRemaining = this.#fogRemaining = 1;
		const { sky } = view;
		sky.reset();
		const override = lookup.get(view.entity, Skybox3);
		if (override && !lookup.has(view.entity, Hidden)) {
			const image = this.#skies?.get(override.asset);
			if (image) {
				sky.add(image, override.intensity, 1);
			}
		}
		this.#apply(view.entity, 1, lookup);

		let hasSky = false;
		const x = view.view[Offset.Eye];
		const y = view.view[Offset.Eye + 1];
		const z = view.view[Offset.Eye + 2];
		for (const [count, ids, regions, mist, skies] of rows) {
			for (let row = 0; row < count; row++) {
				const id = ids[row];
				const layers = lookup.get(id, RenderLayers);
				if (layers && (layers.mask & view.layers) === 0) {
					continue;
				}

				// Deactivating a camera must never turn its private sky into a global one.
				const region =
					(regions ? regions.weight[row] > 0 : !!skies) &&
					!lookup.has(id, ActiveCamera) &&
					(!skies || (!lookup.has(id, PerspectiveCamera3) && !lookup.has(id, OrthographicCamera3)));
				const boundary = region && lookup.get(id, EnvironmentVolume3);
				const visibleMist = mist && mist.density[row] > 0;
				let distance = 0;
				if (boundary || visibleMist) {
					if (this.#shape.read(id, lookup)) {
						distance = this.#shape.distance(x, y, z);
						if (visibleMist && this.#shape.visible(view.planes)) {
							this.#addVolume(
								id,
								distance,
								mist.r[row],
								mist.g[row],
								mist.b[row],
								mist.density[row]
							);
						}
					} else if (boundary) {
						continue;
					}
				}

				if (region) {
					let weight = regions ? Math.min(1, regions.weight[row]) : 1;
					if (boundary && distance > 0) {
						if (!(distance < boundary.blendDistance)) {
							continue;
						}
						weight *= 1 - distance / boundary.blendDistance;
					}
					const entry = this.#addRegion(id, regions?.priority[row] ?? 0, weight, !regions);
					entry.asset = skies?.asset[row] ?? 0;
					entry.intensity = skies?.intensity[row] ?? 0;
					hasSky ||= entry.asset !== 0;
				}
			}
		}

		for (
			let i = 0;
			i < this.#regionCount && (this.#ambientRemaining || this.#fogRemaining || (hasSky && !sky.complete));
			i++
		) {
			const region = this.#regions[i];
			if (region.asset && !sky.complete && !lookup.has(region.id, Hidden)) {
				const image = this.#skies?.get(region.asset);
				if (image) {
					const rotation = lookup.get(region.id, Rotation3);
					sky.add(image, region.intensity, region.weight, rotation ?? undefined);
				}
			}
			if (!region.skyOnly) {
				this.#apply(region.id, region.weight, lookup);
			}
		}

		this.#publish(view);
	}

	/** Ignore unused uniform slots so a stationary view can keep its existing GPU buffer. */
	#publish(view: EnvironmentView): void {
		const data = this.#data;
		const fallback = this.#ambientRemaining * DEFAULT_AMBIENT;
		for (let channel = 0; channel < 3; channel++) {
			data[Offset.AmbientSky + channel] += fallback;
			data[Offset.AmbientGround + channel] += fallback;
			data[Offset.AmbientHorizon + channel] += fallback;
		}
		data[Offset.AmbientGround + 3] = this.#fogCount;
		data[Offset.AmbientHorizon + 3] = this.#volumeCount;

		const end =
			this.#volumeCount > 0
				? Offset.FogVolumes + this.#volumeCount * FOG_VOLUME_FLOATS
				: Offset.FogLayers + this.#fogCount * FOG_LAYER_FLOATS;
		if (this.#volumeCount > 0) {
			data.fill(0, Offset.FogLayers + this.#fogCount * FOG_LAYER_FLOATS, Offset.FogVolumes);
		}
		let changed = view.environmentFloats !== end;
		for (let i = FIRST_ENVIRONMENT_FLOAT; i < end; i++) {
			if (data[i] !== view.view[i]) {
				view.view[i] = data[i];
				changed = true;
			}
		}
		if (changed) {
			view.environmentFloats = end;
			view.viewRevision++;
		}
	}

	/** Reuse the high-water mark of overlapping regions, resolving ties by entity ID. */
	#addRegion(id: EntityId, priority: number, weight: number, skyOnly: boolean): Region {
		let i = this.#regionCount++;
		const region = this.#regions[i] ?? { id, priority, weight, skyOnly, asset: 0, intensity: 0 };
		while (i > 0) {
			const previous = this.#regions[i - 1];
			if (
				previous.priority > priority ||
				(previous.priority === priority && previous.id < id)
			) {
				break;
			}
			this.#regions[i--] = previous;
		}
		region.id = id;
		region.priority = priority;
		region.weight = weight;
		region.skyOnly = skyOnly;
		this.#regions[i] = region;

		return region;
	}

	/** Blend colors in linear space. A missing effect leaves its full weight available. */
	#apply(id: EntityId, weight: number, lookup: EnvironmentAccess): void {
		const data = this.#data;
		if (this.#ambientRemaining > 0 && lookup.has(id, AmbientLight3)) {
			const light = lookup.get(id, Light3);
			if (light) {
				const ground = lookup.get(id, HemisphereLight3);
				const horizon = ground && lookup.get(id, AmbientHorizon3);
				const strength = this.#ambientRemaining * weight * Math.max(0, light.intensity);
				this.#ambientRemaining *= 1 - weight;
				if (ground) {
					data[Offset.AmbientSky + 3] = 1;
				}
				this.#channel(0, strength, light.r, ground?.groundR ?? light.r, horizon?.r);
				this.#channel(1, strength, light.g, ground?.groundG ?? light.g, horizon?.g);
				this.#channel(2, strength, light.b, ground?.groundB ?? light.b, horizon?.b);
			}
		}

		if (!this.#fogRemaining || this.#fogCount === MAX_FOG_LAYERS) {
			return;
		}
		const fog = lookup.get(id, Fog3);
		if (!fog) {
			return;
		}

		const influence = weight * this.#fogRemaining;
		this.#fogRemaining *= 1 - weight;
		const linear = fog.mode === FogMode.Linear;
		const scale = linear ? 1 / (fog.end - fog.start) : fog.density;
		if (
			fog.mode === FogMode.Disabled ||
			fog.mode > FogMode.ExponentialSquared ||
			!(scale > 0) ||
			!Number.isFinite(scale)
		) {
			return;
		}

		const height = linear ? undefined : lookup.get(id, HeightFog3);
		const index = Offset.FogLayers + this.#fogCount++ * FOG_LAYER_FLOATS;
		data[index] = fog.r;
		data[index + 1] = fog.g;
		data[index + 2] = fog.b;
		data[index + 3] = influence;
		data[index + 4] = fog.mode;
		data[index + 5] = Math.max(0, fog.start);
		data[index + 6] = scale;
		data[index + 7] = Math.max(0, height?.falloff ?? 0);
		data[index + 8] = height?.baseHeight ?? 0;
	}

	#channel(index: number, strength: number, sky: number, ground: number, horizon?: number): void {
		const data = this.#data;
		data[Offset.AmbientSky + index] += strength * sky;
		data[Offset.AmbientGround + index] += strength * ground;
		data[Offset.AmbientHorizon + index] += strength * (horizon ?? (sky + ground) * 0.5);
	}

	/** Keep the nearest visible patches in front-to-back order without per-frame allocation. */
	#addVolume(
		id: EntityId,
		distance: number,
		r: number,
		g: number,
		b: number,
		density: number
	): void {
		const data = this.#data;
		let slot = this.#volumeCount;
		while (
			slot > 0 &&
			(distance < this.#distances[slot - 1] ||
				(distance === this.#distances[slot - 1] && id < this.#volumeIds[slot - 1]))
		) {
			slot--;
		}
		if (slot === MAX_FOG_VOLUMES) {
			return;
		}

		const index = Offset.FogVolumes + slot * FOG_VOLUME_FLOATS;
		const last = Math.min(this.#volumeCount, MAX_FOG_VOLUMES - 1);
		if (slot < last) {
			this.#distances.copyWithin(slot + 1, slot, last);
			this.#volumeIds.copyWithin(slot + 1, slot, last);
			data.copyWithin(
				index + FOG_VOLUME_FLOATS,
				index,
				Offset.FogVolumes + last * FOG_VOLUME_FLOATS
			);
		}
		this.#volumeCount = last + 1;
		this.#distances[slot] = distance;
		this.#volumeIds[slot] = id;

		const shape = this.#shape;
		data[index] = shape.x;
		data[index + 1] = shape.y;
		data[index + 2] = shape.z;
		data[index + 3] = shape.radius;
		data[index + 4] = shape.halfX;
		data[index + 5] = shape.halfY;
		data[index + 6] = shape.halfZ;
		data[index + 8] = shape.qx;
		data[index + 9] = shape.qy;
		data[index + 10] = shape.qz;
		data[index + 11] = shape.qw;
		data[index + 12] = r;
		data[index + 13] = g;
		data[index + 14] = b;
		data[index + 15] = density;
	}
}
