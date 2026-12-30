import type { SceneryBatch } from '../config/battlefield';
import {
	BATTLEFIELD_DEPTH,
	BATTLEFIELD_WIDTH,
	ROAD_HALF_WIDTH,
	STRESS_ROADS,
	STRONGHOLD,
	type PathWaypoint
} from '../enemy-ai/path-data';

import {
	BANK_OUTSET,
	COURTYARD_HEIGHT,
	DEFENSE_HEIGHT,
	MEADOW_HEIGHT,
	MOAT_HALF_WIDTH,
	TERRACE_OUTSET,
	roadEdge,
	roadGate
} from './defense-terrain';
import { createScenery } from './scenery';

const QUARTER_TURN = Math.PI / 2;
const MEADOW_SCALE = 2;
const TILE_WIDTH = 60 * MEADOW_SCALE;
const GROVE_SPACING = 64;
const FOREST_MARGIN = 2 * TILE_WIDTH;

/** Sample the nearest point on any approach, including the ends of the hairpins. */
const roadDistance = (x: number, z: number) => {
	let nearest = Infinity;
	for (const { waypoints: road } of STRESS_ROADS) {
		for (let index = 1; index < road.length; index++) {
			const a = road[index - 1];
			const b = road[index];
			const dx = b.x - a.x;
			const dz = b.z - a.z;
			const along = ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz);
			const t = Math.max(0, Math.min(1, along));
			const east = x - a.x - t * dx;
			const south = z - a.z - t * dz;
			nearest = Math.min(nearest, east * east + south * south);
		}
	}
	return Math.sqrt(nearest);
};

type Scenery = ReturnType<typeof createScenery>;

/** Keep the tile grid centered so all four shores of the moat land on tile boundaries. */
const landscape = ({ random, place, trees }: Scenery) => {
	const turn = () => Math.floor(random() * 4) * QUARTER_TURN;
	const columns = Math.ceil((BATTLEFIELD_WIDTH / 2 + FOREST_MARGIN) / TILE_WIDTH);
	const rows = Math.ceil((BATTLEFIELD_DEPTH / 2 + FOREST_MARGIN) / TILE_WIDTH);
	for (let column = -columns; column < columns; column++) {
		for (let row = -rows; row < rows; row++) {
			const x = (column + 0.5) * TILE_WIDTH;
			const north = (row + 0.5) * TILE_WIDTH;
			if (Math.max(Math.abs(x), Math.abs(north)) < MOAT_HALF_WIDTH) {
				continue;
			}

			place('meadow', STRONGHOLD.x + x, -STRONGHOLD.z + north,
				MEADOW_SCALE, turn(), MEADOW_HEIGHT, 0.9 + random() * 0.08, true);
		}
	}

	for (let column = -FOREST_MARGIN; column < BATTLEFIELD_WIDTH + FOREST_MARGIN; column += GROVE_SPACING) {
		for (let row = -FOREST_MARGIN; row < BATTLEFIELD_DEPTH + FOREST_MARGIN; row += GROVE_SPACING) {
			const x = column + random() * 24;
			const north = row + random() * 24;
			const shore = Math.max(Math.abs(x - STRONGHOLD.x), Math.abs(north + STRONGHOLD.z)) - MOAT_HALF_WIDTH;
			if (shore < 20) {
				continue;
			}

			const clearance = Math.min(shore, roadDistance(x, -north) - BANK_OUTSET);
			if (clearance < 25) {
				continue;
			}

			const border = Math.min(x, BATTLEFIELD_WIDTH - x, north, BATTLEFIELD_DEPTH - north);
			if (border < -80 && clearance > 100 && random() < 0.4) {
				place('mountain', x, north, 124 + random() * 95, turn(), MEADOW_HEIGHT);
			} else if (clearance > 80 && random() < 0.06) {
				place('mill', x - 12, north + 38, 35, -0.5, MEADOW_HEIGHT);
				place('cottages', x, north - 31, 45, 0.35, MEADOW_HEIGHT);
				place('farm', x + 12, north + 9, 33, -0.2, MEADOW_HEIGHT);
			} else if (clearance > 35 && random() < 0.78) {
				trees(x, north, 11, 28 + random() * 23, MEADOW_HEIGHT);
			} else {
				place('shrub', x, north, 12, turn(), MEADOW_HEIGHT);
				place('boulders', x - 10, north - 4, 9, turn(), MEADOW_HEIGHT);
			}
		}
	}
};

/** A mill and cottages flank each stretch of the courtyard between corner groves. */
const courtyard = ({ place, trees }: Scenery) => {
	const { x, z, halfWidth } = STRONGHOLD;
	const inset = halfWidth - 68;
	place('castle', x, -z, 290, 0, COURTYARD_HEIGHT);

	for (let face = 0; face < 4; face++) {
		const yaw = face * QUARTER_TURN;
		const dx = Math.sin(yaw);
		const dz = Math.cos(yaw);
		const east = x + dx * inset;
		const north = -z - dz * inset;
		place('cottages', east + dz * 67, north + dx * 67, 68, yaw, COURTYARD_HEIGHT);
		place('mill', east - dz * 64, north - dx * 64, 46, yaw, COURTYARD_HEIGHT);
		trees(east + dz * inset, north + dx * inset, 21, 65, COURTYARD_HEIGHT);
		trees(east, north, 10, 30, COURTYARD_HEIGHT);
	}
};

/** The gatehouses meet at the corner and midpoint towers of one continuous curtain wall. */
const fortify = ({ place, trees }: Scenery, road: readonly PathWaypoint[]) => {
	const last = road.length - 1;
	const portal = roadGate(road[0], road[1]);
	const gate = roadGate(road[last], road[last - 1]);
	const span = 2 * ROAD_HALF_WIDTH / 3;
	const wallWidth = STRONGHOLD.halfWidth / 2 - ROAD_HALF_WIDTH;

	for (const group of [-1, 0, 1]) {
		const arch = portal.at(group * span);
		place('arch', arch.x, -arch.z, span, portal.yaw, portal.height);
	}

	const entrance = gate.at(0);
	place('gate', entrance.x, -entrance.z, 2 * ROAD_HALF_WIDTH, gate.yaw, gate.height);
	for (const side of [-1, 1]) {
		const tower = portal.at(side * TERRACE_OUTSET);
		const grove = portal.at(side * TERRACE_OUTSET, 47);
		place('watchtower', tower.x, -tower.z, 24, portal.yaw, MEADOW_HEIGHT);
		trees(grove.x, -grove.z, 16, 51, MEADOW_HEIGHT);

		const wall = gate.at(side * (ROAD_HALF_WIDTH + wallWidth / 2));
		place('wall', wall.x, -wall.z, wallWidth, gate.yaw, COURTYARD_HEIGHT);
	}

	// Each gate owns one tower, shared with the next stretch of wall.
	const tower = gate.at(STRONGHOLD.halfWidth / 2);
	place('watchtower', tower.x, -tower.z, 42, gate.yaw, COURTYARD_HEIGHT);
};

/** Build the villages, castle and roadsides once, keeping the gun platforms clear. */
export const createStressScenery = (): SceneryBatch[] => {
	const scenery = createScenery(817, {
		propLod: { maxProjectedDiameter: 24, ratio: 0.15 }
	});
	const { random, place, build } = scenery;
	landscape(scenery);
	courtyard(scenery);

	for (const { waypoints: road } of STRESS_ROADS) {
		fortify(scenery, road);
		for (const side of [-1, 1]) {
			const rim = roadEdge(road, side * (TERRACE_OUTSET - 4));
			for (let index = 1; index < rim.length; index++) {
				const a = rim[index - 1];
				const b = rim[index];
				const length = Math.hypot(b.x - a.x, b.z - a.z);
				for (let distance = GROVE_SPACING / 2; distance < length; distance += GROVE_SPACING) {
					const t = distance / length;
					const x = a.x + (b.x - a.x) * t;
					const north = -a.z - (b.z - a.z) * t;
					if (Math.max(Math.abs(x - STRONGHOLD.x), Math.abs(north + STRONGHOLD.z)) < MOAT_HALF_WIDTH) {
						continue;
					}
					const species = random() < 0.4 ? 'shrub' : 'grass';
					place(species, x, north, 4 + random() * 2, random() * Math.PI, DEFENSE_HEIGHT);
				}
			}
		}
	}

	return build();
};
