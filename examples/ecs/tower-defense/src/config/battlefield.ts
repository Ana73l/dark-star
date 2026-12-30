import type { ComponentData } from '@dark-star/ecs';
import type { MeshDescriptor, ModelDescriptor } from '@dark-star/graphics';
import type { ShadowSettings3 } from '@dark-star/render';

import type { Creature } from './creatures';

/**
 * Spawn enemies round-robin across consecutive paths starting at firstPath.
 * The delay is measured in simulation seconds and the rate in enemies per second.
 * A count of Infinity keeps a wave running until the match ends.
 */
export interface Wave {
	/** Repeating spawn order. Repeat a creature to increase its share of a mixed wave. */
	readonly creatures: readonly [Creature, ...Creature[]];
	readonly delay: number;
	readonly count: number;
	readonly rate: number;
	readonly firstPath: number;
	readonly lanes: number;
	readonly health: number;
	readonly speed: number;
	readonly reward: number;
}

/** The map supplies the orbit views offered by its sector menu and overview button. */
export interface CameraLayout {
	readonly sectors: readonly {
		readonly name: string;
		readonly x: number;
		readonly z: number;
		readonly zoom: number;
		readonly yaw: number;
		readonly pitch: number;
	}[];
	readonly initialSector: number;
	readonly overview: { readonly x: number; readonly z: number; readonly zoom: number };
	readonly overviewThreshold: number;
	readonly groundHeight: number;
}

/** Cells inside this rectangle are buildable unless the terrain reserves them. */
export interface BuildArea {
	readonly column: number;
	readonly row: number;
	readonly columns: number;
	readonly rows: number;
	readonly blocked: (column: number, row: number) => boolean;
}

/** A construction site in world coordinates on the battlefield's defense platform. */
export interface BuildSite {
	readonly x: number;
	readonly z: number;
}

export interface TowerSite extends BuildSite {
	/** Starting rotation around the Y axis in radians. */
	readonly yaw: number;
}

/** Group static placements by model so one asset and one batch spawn supply all copies. */
export interface SceneryBatch {
	readonly source: ModelDescriptor;
	readonly ground: boolean;
	readonly instances: {
		x: number;
		y: number;
		z: number;
		yaw: number;
		scale: number;
		brightness: number;
	}[];
}

/** Immutable starting conditions. Each world owns its live match, economy and wave state. */
export interface BattlefieldPreset {
	readonly name: string;
	readonly objective: string;
	readonly startingGold: number;
	readonly baseHealth: number;
	readonly loseOnBreach: boolean;
	readonly initialEnemies: number;
	readonly waves: readonly [Wave, ...Wave[]];
	readonly camera: CameraLayout;
	readonly terrain: () => MeshDescriptor;
	readonly scenery: () => SceneryBatch[];
	readonly shadows: ComponentData<typeof ShadowSettings3>;
	/** Fixed defenses and empty construction pads are independent of grid placement. */
	readonly towers: readonly TowerSite[];
	readonly pads: readonly BuildSite[];
	readonly buildArea?: BuildArea;
}
