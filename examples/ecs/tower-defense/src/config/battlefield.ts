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
	/** Send one oversized enemy and show its remaining health in the wave banner. */
	readonly boss?: boolean;
	readonly delay: number;
	readonly count: number;
	readonly rate: number;
	readonly firstPath: number;
	readonly lanes: number;
	readonly health: number;
	readonly speed: number;
	readonly reward: number;
}

/** An orbit pose restored by the sector menu or the reset control. */
export interface CameraSector {
	readonly name: string;
	readonly x: number;
	readonly z: number;
	/** Omit to open at the map's maximum zoom distance, including after a resize. */
	readonly zoom?: number;
	readonly yaw: number;
	readonly pitch: number;
}

/** Extents on the ground plane, including any scenery needed to frame the route. */
export interface CameraBounds {
	readonly minX: number;
	readonly maxX: number;
	readonly minZ: number;
	readonly maxZ: number;
}

/** A map-wide view where selecting a location returns to a closer view of the ground. */
export interface CameraOverview {
	readonly x: number;
	readonly z: number;
	readonly zoom: number;
	/** Above this distance, a click navigates instead of selecting or building a tower. */
	readonly threshold: number;
	/** Camera pose when inspecting a point selected in the overview. */
	readonly focus: Pick<CameraSector, 'yaw' | 'pitch'> & { readonly zoom: number };
}

/** Camera capabilities shared by pointer controls, framing and the HUD. */
export interface CameraLayout {
	readonly sectors: readonly CameraSector[];
	readonly initialSector: number;
	readonly groundHeight: number;
	/** Closest orbit distance, measured before portrait framing. */
	readonly minZoom: number;
	/** Omit to fit the bounds at the current aspect ratio. */
	readonly maxZoom?: number;
	/** Fixed views constrain the visible ground. Free orbits constrain the pivot. */
	readonly bounds: CameraBounds;
	/** Enables rotation by dragging. Fixed views use the sector's yaw and pitch. */
	readonly orbit: boolean;
	/** Pan continuously while the mouse is near a window edge, including over the HUD. */
	readonly edgeScroll: boolean;
	/** Omit to offer a reset to the initial sector instead of a separate overview. */
	readonly overview?: CameraOverview;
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
	/** Ground routes from each enemy entrance to the stronghold, in world coordinates. */
	readonly routes: readonly (readonly BuildSite[])[];
	/** Grove centers in world coordinates, when the map has fixed woodland landmarks. */
	readonly groves?: readonly BuildSite[];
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
