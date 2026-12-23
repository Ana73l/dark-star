import { geometry, type GeometryDescriptor } from '@dark-star/graphics';

import { MUZZLE_LENGTH, TURRET_HEIGHT } from '../building/tower';
import {
	BATTLEFIELD_DEPTH,
	BATTLEFIELD_WIDTH,
	getRoad,
	offsetRoad,
	ROAD_HALF_WIDTH,
	SECTOR_NAMES
} from '../enemy-ai/path-data';
import type { PathWaypoint } from '../enemy-ai/path-data';
import {
	BUILD_CELL_SIZE,
	CAMPAIGN_AREA,
	CAMPAIGN_ROAD_ELEVATION,
	CAMPAIGN_ROAD_HALF_CELLS,
	getCampaignRoad,
	isCampaignRoadCell
} from '../terrain/campaign-terrain';
import { defenseTerraces, DEFENSE_HEIGHT, TERRACE_OUTSET } from '../terrain/defense-terrain';

import { toLinear } from './color';

type Vector = readonly [number, number, number];
const ROAD_SURFACE_OFFSET = -0.95;
// Darken the ends of the east-west terrain and the noses of +Z-facing models.
const TERRAIN_SHADE = { x: 0.47, z: 0.72 };
const MODEL_SHADE = { x: TERRAIN_SHADE.z, z: TERRAIN_SHADE.x };

class BattlefieldGeometry {
	readonly #positions: number[] = [];
	readonly #colors: number[] = [];

	public constructor(private readonly shade = TERRAIN_SHADE) {}

	public build(): GeometryDescriptor {
		return geometry({
			positions: new Float32Array(this.#positions),
			colors: new Float32Array(this.#colors)
		});
	}

	public quad(a: Vector, b: Vector, c: Vector, d: Vector, color: Vector): void {
		this.#positions.push(...a, ...b, ...c, ...a, ...c, ...d);
		const red = toLinear(color[0]);
		const green = toLinear(color[1]);
		const blue = toLinear(color[2]);
		for (let vertex = 0; vertex < 6; vertex++) {
			this.#colors.push(red, green, blue, 1);
		}
	}

	/** Start at the low column and row, then extend along +X and -Z. */
	public flatQuad(
		x: number,
		z: number,
		width: number,
		depth: number,
		elevation: number,
		color: Vector
	): void {
		this.quad(
			[x, elevation, z],
			[x + width, elevation, z],
			[x + width, elevation, z - depth],
			[x, elevation, z - depth],
			color
		);
	}

	public wall(
		x1: number,
		z1: number,
		x2: number,
		z2: number,
		bottom: number,
		top: number,
		color: Vector
	): void {
		this.quad([x1, bottom, z1], [x2, bottom, z2], [x2, top, z2], [x1, top, z1], color);
	}

	public rectangle(
		x: number,
		z: number,
		size: number,
		border: number,
		elevation: number,
		color: Vector
	): void {
		this.flatQuad(x, z, size, border, elevation, color);
		this.flatQuad(x, z - size + border, size, border, elevation, color);
		this.flatQuad(x, z - border, border, size - 2 * border, elevation, color);
		this.flatQuad(x + size - border, z - border, border, size - 2 * border, elevation, color);
	}

	public box(
		x: number,
		z: number,
		bottom: number,
		width: number,
		depth: number,
		top: number,
		color: Vector
	): void {
		const [red, green, blue] = color;
		const a: Vector = [x, bottom, z];
		const b: Vector = [x + width, bottom, z];
		const c: Vector = [x + width, bottom, z - depth];
		const d: Vector = [x, bottom, z - depth];
		const e: Vector = [x, top, z];
		const f: Vector = [x + width, top, z];
		const g: Vector = [x + width, top, z - depth];
		const h: Vector = [x, top, z - depth];
		const shadeX: Vector = [red * this.shade.x, green * this.shade.x, blue * this.shade.x];
		const shadeZ: Vector = [red * this.shade.z, green * this.shade.z, blue * this.shade.z];
		this.quad(a, e, h, d, shadeX);
		this.quad(b, c, g, f, shadeX);
		this.quad(a, b, f, e, shadeZ);
		this.quad(d, h, g, c, shadeZ);
		this.quad(e, f, g, h, color);
	}

	public roadStrip(
		left: readonly PathWaypoint[],
		right: readonly PathWaypoint[],
		lift: number,
		color: Vector
	): void {
		for (let index = 1; index < left.length; index++) {
			const a = left[index - 1];
			const b = left[index];
			const c = right[index];
			const d = right[index - 1];
			this.quad(
				[a.x, a.y + lift, a.z],
				[b.x, b.y + lift, b.z],
				[c.x, c.y + lift, c.z],
				[d.x, d.y + lift, d.z],
				color
			);
		}
	}
}

/**
 * Builds the stress battlefield terrain, ramps, and strongholds as one static mesh.
 *
 * @returns World geometry with linear vertex colors.
 */
export const createStressTerrainMesh = (): GeometryDescriptor => {
	const mesh = new BattlefieldGeometry();
	mesh.box(0, 0, -24, BATTLEFIELD_WIDTH, BATTLEFIELD_DEPTH, -0.35, [0.086, 0.139, 0.172]);
	for (let row = 0; row < BATTLEFIELD_DEPTH; row += 32) {
		for (let x = 0; x < BATTLEFIELD_WIDTH; x += 32) {
			const tone = 1 + 0.11 * Math.sin(x * 0.029 + row * 0.051) + ((x + row) % 64) * 0.0015;
			const color: Vector = [0.114 * tone, 0.166 * tone, 0.183 * tone];
			mesh.flatQuad(x, -row, 32, 32, 0, color);
		}
	}

	const edge: Vector = [0.35, 0.45, 0.5];
	const support: Vector = [0.105, 0.16, 0.19];
	for (let sector = 0; sector < SECTOR_NAMES.length; sector++) {
		const road = getRoad(sector);
		const left = offsetRoad(road, -ROAD_HALF_WIDTH);
		const right = offsetRoad(road, ROAD_HALF_WIDTH);
		mesh.roadStrip(left, right, ROAD_SURFACE_OFFSET, [0.2, 0.242, 0.262]);
		mesh.roadStrip(left, offsetRoad(road, -ROAD_HALF_WIDTH + 2.0), -0.81, edge);
		mesh.roadStrip(offsetRoad(road, ROAD_HALF_WIDTH - 2.0), right, -0.81, edge);
		for (const index of [0, road.length - 1]) {
			const a = left[index];
			const b = right[index];
			mesh.quad(
				[a.x, 0, a.z],
				[b.x, 0, b.z],
				[b.x, b.y + ROAD_SURFACE_OFFSET, b.z],
				[a.x, a.y + ROAD_SURFACE_OFFSET, a.z],
				support
			);
		}
		const entry = road[0];
		const exit = road[road.length - 1];
		for (const side of [-1, 1] as const) {
			const terraces = defenseTerraces(sector, side);
			const shoulder = side === -1 ? left : right;
			for (let index = 0; index < terraces.length; index++) {
				const corners = terraces[index];
				const top = corners.map(({ x, z }): Vector => [x, DEFENSE_HEIGHT, z]);
				const tone = 1 + (index % 3) * 0.035;
				mesh.quad(top[0], top[1], top[2], top[3], [0.23 * tone, 0.34 * tone, 0.27 * tone]);
				const start = shoulder[index];
				const end = shoulder[index + 1];
				const roadStart: Vector = [start.x, start.y + ROAD_SURFACE_OFFSET, start.z];
				const roadEnd: Vector = [end.x, end.y + ROAD_SURFACE_OFFSET, end.z];
				mesh.quad(roadStart, roadEnd, top[1], top[0], [0.29, 0.317, 0.271]);
				if (index === 0) {
					mesh.quad(
						[start.x, 0, start.z],
						[top[0][0], 0, top[0][2]],
						top[0],
						roadStart,
						support
					);
				}
				if (index === terraces.length - 1) {
					mesh.quad(
						[end.x, 0, end.z],
						[top[1][0], 0, top[1][2]],
						top[1],
						roadEnd,
						support
					);
				}
				for (let edge = 1; edge < corners.length; edge++) {
					if ((edge === 1 && index < terraces.length - 1) || (edge === 3 && index > 0)) {
						continue;
					}
					const next = (edge + 1) % corners.length;
					const a = corners[edge];
					const b = corners[next];
					mesh.quad(
						[a.x, 0, a.z],
						[b.x, 0, b.z],
						[b.x, 17, b.z],
						[a.x, 17, a.z],
						[0.2, 0.225, 0.21]
					);
					mesh.quad(
						[a.x, 17, a.z],
						[b.x, 17, b.z],
						top[next],
						top[edge],
						[0.29, 0.317, 0.271]
					);
				}
			}

			const flank = offsetRoad(road, side * (TERRACE_OUTSET + 15));
			for (let index = 1; index < flank.length; index++) {
				const from = flank[index - 1];
				const to = flank[index];
				for (let rock = 0; rock < 4; rock++) {
					const fraction = (rock + 0.5) / 4;
					const x = from.x + (to.x - from.x) * fraction;
					const z =
						from.z +
						(to.z - from.z) * fraction -
						side * ((index * 11 + rock * 17) % 21);
					if (z < -9 && z > 15 - BATTLEFIELD_DEPTH) {
						const height = 4 + ((index * 5 + sector * 3 + rock * 11) % 13);
						mesh.box(x - 7, z + 5, 0, 16, 13, height * 0.63, [0.18, 0.25, 0.25]);
						mesh.box(x - 4, z + 3, height * 0.63, 9, 7, height, [0.23, 0.3, 0.29]);
					}
				}
			}
		}
		mesh.box(
			22,
			entry.z + ROAD_HALF_WIDTH + 6,
			0,
			30,
			2 * ROAD_HALF_WIDTH + 12,
			entry.y + 5,
			[0.24, 0.38, 0.46]
		);
		const strongholdHeight = exit.y + 11;
		mesh.box(
			exit.x + 12,
			exit.z + ROAD_HALF_WIDTH + 9,
			0,
			38,
			2 * ROAD_HALF_WIDTH + 18,
			strongholdHeight,
			[0.36, 0.48, 0.54]
		);
		mesh.box(
			exit.x + 22,
			exit.z + 30,
			strongholdHeight,
			21,
			60,
			strongholdHeight + 13,
			[0.56, 0.76, 0.78]
		);
	}

	return mesh.build();
};

/** Builds Ironwood from the same grass and road cells used by the building system. */
export const createCampaignTerrainMesh = (): GeometryDescriptor => {
	const mesh = new BattlefieldGeometry();
	const { column: firstColumn, row: firstRow, columns, rows } = CAMPAIGN_AREA;
	const maxColumn = firstColumn + columns;
	const maxRow = firstRow + rows;
	const cell = BUILD_CELL_SIZE;
	const roadHeight = CAMPAIGN_ROAD_ELEVATION + ROAD_SURFACE_OFFSET;
	const cliff: Vector = [0.26, 0.31, 0.22];
	const foundationHeight = roadHeight - 0.3;
	mesh.flatQuad(0, 0, BATTLEFIELD_WIDTH, BATTLEFIELD_DEPTH, -0.1, [0.116, 0.15, 0.163]);
	mesh.box(
		firstColumn * cell,
		-firstRow * cell,
		0,
		columns * cell,
		rows * cell,
		foundationHeight,
		[0.2, 0.22, 0.2]
	);
	for (let row = firstRow; row < maxRow; row++) {
		for (let column = firstColumn; column < maxColumn; column++) {
			const left = column * cell;
			const z = -row * cell;
			const tone =
				1 + 0.07 * Math.sin(column * 0.72 + row * 0.46) + 0.04 * Math.cos(row * 1.13 - column * 0.28);
			if (isCampaignRoadCell(column, row)) {
				mesh.flatQuad(left, z, cell, cell, roadHeight, [
					0.41 * tone,
					0.36 * tone,
					0.28 * tone
				]);
				continue;
			}

			mesh.flatQuad(left, z, cell, cell, DEFENSE_HEIGHT, [
				0.23 * tone,
				0.37 * tone,
				0.24 * tone
			]);
			if (column === firstColumn || isCampaignRoadCell(column - 1, row)) {
				mesh.wall(left, z - cell, left, z, foundationHeight, DEFENSE_HEIGHT, cliff);
			}
			if (column === maxColumn - 1 || isCampaignRoadCell(column + 1, row)) {
				mesh.wall(
					left + cell,
					z,
					left + cell,
					z - cell,
					foundationHeight,
					DEFENSE_HEIGHT,
					cliff
				);
			}
			if (row === firstRow || isCampaignRoadCell(column, row - 1)) {
				mesh.wall(left, z, left + cell, z, foundationHeight, DEFENSE_HEIGHT, cliff);
			}
			if (row === maxRow - 1 || isCampaignRoadCell(column, row + 1)) {
				mesh.wall(
					left + cell,
					z - cell,
					left,
					z - cell,
					foundationHeight,
					DEFENSE_HEIGHT,
					cliff
				);
			}
		}
	}

	const road = getCampaignRoad();
	const entry = road[0];
	const exit = road[road.length - 1];
	const halfWidth = (CAMPAIGN_ROAD_HALF_CELLS + 0.5) * cell;
	for (const [x, z, height] of [
		[entry.x - 18, entry.z, 36],
		[exit.x, exit.z, 43]
	]) {
		mesh.box(x, z + halfWidth + 10, 0, 18, 10, height, [0.41, 0.475, 0.497]);
		mesh.box(x, z - halfWidth, 0, 18, 10, height, [0.41, 0.475, 0.497]);
		mesh.box(x, z + halfWidth, height - 9, 18, halfWidth * 2, height - 3, [0.38, 0.43, 0.45]);
	}

	return mesh.build();
};

/**
 * Builds the stationary tower foundation and bearing.
 *
 * @returns Mesh geometry with linear vertex colors.
 */
export const createTowerBaseMesh = (): GeometryDescriptor => {
	const mesh = new BattlefieldGeometry();
	mesh.box(-4.4, 4.4, 0.02, 8.8, 8.8, 0.75, [0.26, 0.45, 0.54]);
	mesh.box(-2.5, 2.5, 0.75, 5, 5, TURRET_HEIGHT - 0.9, [0.52, 0.68, 0.72]);
	mesh.box(-3.2, 3.2, TURRET_HEIGHT - 0.9, 6.4, 6.4, TURRET_HEIGHT - 0.35, [0.34, 0.48, 0.52]);

	return mesh.build();
};

/**
 * Builds the rotating head with its barrel along local positive Z.
 *
 * @returns Mesh geometry with linear vertex colors.
 */
export const createTurretMesh = (): GeometryDescriptor => {
	const mesh = new BattlefieldGeometry(MODEL_SHADE);
	mesh.box(-2, 2.3, -0.35, 4, 4.6, 1.65, [0.78, 0.83, 0.83]);
	mesh.box(-0.55, MUZZLE_LENGTH, -0.45, 1.1, MUZZLE_LENGTH - 1.2, 0.45, [0.99, 0.67, 0.26]);
	mesh.box(-0.75, MUZZLE_LENGTH, -0.55, 1.5, 1.1, 0.55, [0.88, 0.44, 0.17]);

	return mesh.build();
};

/**
 * Builds a low-poly enemy for the close camera.
 *
 * @returns Mesh geometry with linear vertex colors.
 */
export const createEnemyMesh = (): GeometryDescriptor => {
	const mesh = new BattlefieldGeometry(MODEL_SHADE);
	mesh.box(-0.73, 1.25, -0.89, 1.46, 2.5, -0.04, [0.26, 0.68, 0.37]);
	mesh.box(-0.51, 0.55, -0.04, 1.02, 1.34, 0.6, [0.56, 0.91, 0.38]);
	mesh.box(-0.25, 1.19, 0.03, 0.5, 0.76, 0.28, [0.86, 0.98, 0.56]);

	return mesh.build();
};

/** Builds a two-triangle enemy silhouette with its nose along local positive Z. */
export const createDistantEnemyMesh = (): GeometryDescriptor => {
	const mesh = new BattlefieldGeometry();
	mesh.quad(
		[-0.33, 0, 1.25],
		[0.33, 0, 1.25],
		[0.86, 0, -1.2],
		[-0.86, 0, -1.2],
		[0.44, 0.9, 0.37]
	);

	return mesh.build();
};

/**
 * Builds the marker for an empty tower pad.
 *
 * @returns Mesh geometry with linear vertex colors.
 */
export const createPadMesh = (): GeometryDescriptor => {
	const mesh = new BattlefieldGeometry();
	const edge: Vector = [0.43, 0.78, 0.9];
	mesh.box(-4.2, 4.2, 0.03, 8.4, 8.4, 0.38, [0.18, 0.34, 0.42]);
	mesh.box(-4.2, 4.2, 0.38, 8.4, 0.5, 0.55, edge);
	mesh.box(-4.2, -3.7, 0.38, 8.4, 0.5, 0.55, edge);
	mesh.box(-4.2, 3.7, 0.38, 0.5, 7.4, 0.55, edge);
	mesh.box(3.7, 3.7, 0.38, 0.5, 7.4, 0.55, edge);

	return mesh.build();
};

/** Builds the static grid lines on the campaign's buildable terraces. */
export const createBuildGridMesh = (
	cells: Iterable<readonly [number, number]>
): GeometryDescriptor => {
	const mesh = new BattlefieldGeometry();
	for (const [column, row] of cells) {
		mesh.rectangle(
			column * BUILD_CELL_SIZE,
			-row * BUILD_CELL_SIZE,
			BUILD_CELL_SIZE,
			0.32,
			DEFENSE_HEIGHT + 0.05,
			[0.43, 0.55, 0.48]
		);
	}

	return mesh.build();
};

/** Builds a single cell outline that the renderer tints according to occupancy. */
export const createBuildCursorMesh = (): GeometryDescriptor => {
	const mesh = new BattlefieldGeometry();
	const half = BUILD_CELL_SIZE / 2 - 0.45;
	mesh.rectangle(-half, half, 2 * half, 0.56, 0, [1, 1, 1]);

	return mesh.build();
};

/** A camera-facing quad whose depth and size are shared by both backends. */
export const createBillboard = (size: number, rgb: Vector): GeometryDescriptor => {
	const mesh = new BattlefieldGeometry();
	const half = size / 2;
	mesh.quad([-half, -half, 0], [half, -half, 0], [half, half, 0], [-half, half, 0], rgb);
	return mesh.build();
};
