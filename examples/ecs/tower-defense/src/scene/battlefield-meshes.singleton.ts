import { singleton, u32 } from '@dark-star/ecs';

/** World-local asset IDs shared with the systems that spawn battlefield entities on workers. */
export const BattlefieldMeshes = singleton({
	terrain: u32,
	towerBase: u32,
	turret: u32,
	reinforcedTurret: u32,
	heavyTurret: u32,
	pad: u32,
	projectile: u32,
	flash: u32,
	smoke: u32,
	spark: u32,
	buildGrid: u32,
	buildCursor: u32
});
