import { component, uint8 } from '@dark-star/ecs';

export const MeshAsset = {
	Terrain: 0,
	TowerBase: 1,
	Turret: 2,
	Pad: 3,
	Enemy: 4,
	EnemyDistant: 5,
	Projectile: 6,
	Impact: 7,
	BuildGrid: 8,
	BuildCursor: 9
} as const;

export const Mesh = component({ asset: uint8 });
