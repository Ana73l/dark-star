import { component, uint8 } from '@dark-star/ecs';

/** Index of a turret's purchased rank in the cannon upgrade tree. */
export const TowerLevel = component({ rank: uint8 });

export const TOWER_LEVELS = [
	{ cost: 75, damage: 14, range: 122, shotsPerSecond: 1.45, tint: [1, 1, 1] },
	{ cost: 120, damage: 24, range: 142, shotsPerSecond: 1.65, tint: [1, 0.85, 0.55] },
	{ cost: 190, damage: 38, range: 164, shotsPerSecond: 1.9, tint: [0.65, 0.95, 1] }
] as const;

export const TOWER_COST = TOWER_LEVELS[0].cost;
