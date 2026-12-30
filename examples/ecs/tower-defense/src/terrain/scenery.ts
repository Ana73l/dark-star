import { model, type AutoLodLevel } from '@dark-star/graphics';

import type { SceneryBatch } from '../config/battlefield';

import { DEFENSE_HEIGHT } from './defense-terrain';

const TREES = ['pine', 'fir', 'oak', 'birch'] as const;

/** Both maps refer to scenery by model name, independent of the asset directory. */
const SCENERY_FOLDERS = {
	arch: 'buildings',
	castle: 'buildings',
	gate: 'buildings',
	wall: 'buildings',
	watchtower: 'buildings',
	cottages: 'buildings',
	farm: 'buildings',
	mill: 'buildings',
	meadow: 'terrain',
	path: 'terrain',
	bend: 'terrain',
	bridge: 'terrain',
	mountain: 'terrain',
	birch: 'props',
	fir: 'props',
	oak: 'props',
	pine: 'props',
	shrub: 'props',
	grass: 'props',
	boulders: 'props',
	stone: 'props'
} as const;

type SceneryModel = keyof typeof SCENERY_FOLDERS;

/**
 * Collect static models by asset for a single bulk spawn per group. The layout
 * uses distances east and north of the map origin, with Y measuring elevation.
 */
export const createScenery = (
	seed: number,
	{ west = 0, south = 0, propLod }: { west?: number; south?: number; propLod?: AutoLodLevel }
) => {
	const batches = new Map<SceneryModel, SceneryBatch>();

	// A local seed keeps the forest identical across restarts without sharing game randomness.
	const random = () => {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		return seed / 0x1_0000_0000;
	};

	const place = (
		name: SceneryModel,
		x: number,
		north: number,
		scale: number,
		yaw = 0,
		y = DEFENSE_HEIGHT,
		brightness = 1,
		ground = false
	) => {
		let batch = batches.get(name);
		if (!batch) {
			const folder = SCENERY_FOLDERS[name];
			const asset = model(new URL(`../../assets/${folder}/${name}.glb`, import.meta.url).href);
			// Ground tiles keep their matching edges at every zoom level.
			const source = !ground && propLod ? asset.autoLods(propLod) : asset;
			batch = { source, instances: [], ground };
			batches.set(name, batch);
		}
		batch.instances.push({ x: west + x, y, z: -south - north, yaw, scale, brightness });
	};

	const trees = (x: number, north: number, radius: number, height: number, y = DEFENSE_HEIGHT) => {
		const angle = random() * Math.PI * 2;
		for (let index = 0; index < 3; index++) {
			const direction = angle + index * Math.PI * 2 / 3;
			const species = TREES[Math.floor(random() * TREES.length)];
			const size = height * (1 - 0.21 * index);
			place(
				species,
				x + Math.cos(direction) * radius,
				north + Math.sin(direction) * radius,
				size, direction, y, 0.62 + random() * 0.38
			);
		}
		place('shrub', x, north, radius * 1.5, angle, y);
		place('boulders', x - radius, north - radius, radius * 0.75, angle, y);
		return angle;
	};

	return { random, place, trees, build: () => [...batches.values()] };
};
