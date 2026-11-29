import { MUZZLE_LENGTH, TURRET_HEIGHT } from '../building/tower';
import { BATTLEFIELD_HEIGHT, BATTLEFIELD_WIDTH, getRoad, offsetRoad, ROAD_HALF_WIDTH, SECTOR_NAMES } from '../enemy-ai/path-data';
import type { PathWaypoint } from '../enemy-ai/path-data';
import {
	BUILD_CELL_SIZE, CAMPAIGN_AREA, CAMPAIGN_ROAD_ELEVATION, CAMPAIGN_ROAD_HALF_CELLS, getCampaignRoad, isCampaignRoadCell
} from '../terrain/campaign-terrain';
import { defenseTerraces, DEFENSE_HEIGHT, TERRACE_OUTSET } from '../terrain/defense-terrain';

type Vector = readonly [number, number, number];
const ROAD_SURFACE_OFFSET = -0.95;

class Mesh {
	public readonly vertices: number[] = [];

	public quad(a: Vector, b: Vector, c: Vector, d: Vector, color: Vector): void {
		this.vertices.push(...a, ...color, ...b, ...color, ...c, ...color, ...a, ...color, ...c, ...color, ...d, ...color);
	}

	public flatQuad(x: number, y: number, width: number, height: number, z: number, color: Vector): void {
		this.quad([x, y, z], [x + width, y, z], [x + width, y + height, z], [x, y + height, z], color);
	}

	public wall(x1: number, y1: number, x2: number, y2: number, bottom: number, top: number, color: Vector): void {
		this.quad([x1, y1, bottom], [x2, y2, bottom], [x2, y2, top], [x1, y1, top], color);
	}

	public rectangle(x: number, y: number, size: number, border: number, z: number, color: Vector): void {
		this.flatQuad(x, y, size, border, z, color);
		this.flatQuad(x, y + size - border, size, border, z, color);
		this.flatQuad(x, y + border, border, size - 2 * border, z, color);
		this.flatQuad(x + size - border, y + border, border, size - 2 * border, z, color);
	}

	public box(x: number, y: number, bottom: number, width: number, length: number, top: number, color: Vector): void {
		const [red, green, blue] = color;
		const a: Vector = [x, y, bottom];
		const b: Vector = [x + width, y, bottom];
		const c: Vector = [x + width, y + length, bottom];
		const d: Vector = [x, y + length, bottom];
		const e: Vector = [x, y, top];
		const f: Vector = [x + width, y, top];
		const g: Vector = [x + width, y + length, top];
		const h: Vector = [x, y + length, top];
		const shadeX: Vector = [red * 0.47, green * 0.47, blue * 0.47];
		const shadeY: Vector = [red * 0.72, green * 0.72, blue * 0.72];
		this.quad(a, e, h, d, shadeX);
		this.quad(b, c, g, f, shadeX);
		this.quad(a, b, f, e, shadeY);
		this.quad(d, h, g, c, shadeY);
		this.quad(e, f, g, h, color);
	}

	public roadStrip(left: readonly PathWaypoint[], right: readonly PathWaypoint[], lift: number, color: Vector): void {
		for (let index = 1; index < left.length; index++) {
			const a = left[index - 1];
			const b = left[index];
			const c = right[index];
			const d = right[index - 1];
			this.quad([a.x, a.y, a.z + lift], [b.x, b.y, b.z + lift],
				[c.x, c.y, c.z + lift], [d.x, d.y, d.z + lift], color);
		}
	}
}

/**
 * Builds the stress battlefield terrain, ramps, and strongholds as one static mesh.
 *
 * @returns Interleaved world positions and RGB vertex colors.
 */
export const createStressTerrainMesh = (): Float32Array => {
	const mesh = new Mesh();
	mesh.box(0, 0, -24, BATTLEFIELD_WIDTH, BATTLEFIELD_HEIGHT, -0.35, [0.086, 0.139, 0.172]);
	for (let y = 0; y < BATTLEFIELD_HEIGHT; y += 32) {
		for (let x = 0; x < BATTLEFIELD_WIDTH; x += 32) {
			const tone = 1 + 0.11 * Math.sin(x * 0.029 + y * 0.051) + (x + y) % 64 * 0.0015;
			const color: Vector = [0.114 * tone, 0.166 * tone, 0.183 * tone];
			mesh.quad([x, y, 0], [x + 32, y, 0], [x + 32, y + 32, 0], [x, y + 32, 0], color);
		}
	}

	const edge: Vector = [0.35, 0.45, 0.50];
	const support: Vector = [0.105, 0.16, 0.19];
	for (let sector = 0; sector < SECTOR_NAMES.length; sector++) {
		const road = getRoad(sector);
		const left = offsetRoad(road, -ROAD_HALF_WIDTH);
		const right = offsetRoad(road, ROAD_HALF_WIDTH);
		mesh.roadStrip(left, right, ROAD_SURFACE_OFFSET, [0.20, 0.242, 0.262]);
		mesh.roadStrip(left, offsetRoad(road, -ROAD_HALF_WIDTH + 2.0), -0.81, edge);
		mesh.roadStrip(offsetRoad(road, ROAD_HALF_WIDTH - 2.0), right, -0.81, edge);
		for (const index of [0, road.length - 1]) {
			const a = left[index];
			const b = right[index];
			mesh.quad([a.x, a.y, 0], [b.x, b.y, 0],
				[b.x, b.y, b.z + ROAD_SURFACE_OFFSET], [a.x, a.y, a.z + ROAD_SURFACE_OFFSET], support);
		}
		const entry = road[0];
		const exit = road[road.length - 1];
		for (const side of [-1, 1] as const) {
			const terraces = defenseTerraces(sector, side);
			const shoulder = side === -1 ? left : right;
			for (let index = 0; index < terraces.length; index++) {
				const corners = terraces[index];
				const top = corners.map(({ x, y }): Vector => [x, y, DEFENSE_HEIGHT]);
				const tone = 1 + (index % 3) * 0.035;
				mesh.quad(top[0], top[1], top[2], top[3], [0.23 * tone, 0.34 * tone, 0.27 * tone]);
				const start = shoulder[index];
				const end = shoulder[index + 1];
				const roadStart: Vector = [start.x, start.y, start.z + ROAD_SURFACE_OFFSET];
				const roadEnd: Vector = [end.x, end.y, end.z + ROAD_SURFACE_OFFSET];
				mesh.quad(roadStart, roadEnd, top[1], top[0], [0.29, 0.317, 0.271]);
				if (index === 0) {
					mesh.quad([start.x, start.y, 0], [top[0][0], top[0][1], 0], top[0], roadStart, support);
				}
				if (index === terraces.length - 1) {
					mesh.quad([end.x, end.y, 0], [top[1][0], top[1][1], 0], top[1], roadEnd, support);
				}
				for (let edge = 1; edge < corners.length; edge++) {
					if ((edge === 1 && index < terraces.length - 1) || (edge === 3 && index > 0)) {
						continue;
					}
					const next = (edge + 1) % corners.length;
					const a = corners[edge];
					const b = corners[next];
					mesh.quad([a.x, a.y, 0], [b.x, b.y, 0], [b.x, b.y, 17], [a.x, a.y, 17], [0.20, 0.225, 0.21]);
					mesh.quad([a.x, a.y, 17], [b.x, b.y, 17], top[next], top[edge], [0.29, 0.317, 0.271]);
				}
			}

			const flank = offsetRoad(road, side * (TERRACE_OUTSET + 15));
			for (let index = 1; index < flank.length; index++) {
				const from = flank[index - 1];
				const to = flank[index];
				for (let rock = 0; rock < 4; rock++) {
					const fraction = (rock + 0.5) / 4;
					const x = from.x + (to.x - from.x) * fraction;
					const y = from.y + (to.y - from.y) * fraction + side * ((index * 11 + rock * 17) % 21);
					if (y > 9 && y < BATTLEFIELD_HEIGHT - 15) {
						const height = 4 + (index * 5 + sector * 3 + rock * 11) % 13;
						mesh.box(x - 7, y - 5, 0, 16, 13, height * 0.63, [0.18, 0.25, 0.25]);
						mesh.box(x - 4, y - 3, height * 0.63, 9, 7, height, [0.23, 0.30, 0.29]);
					}
				}
			}
		}
		mesh.box(22, entry.y - ROAD_HALF_WIDTH - 6, 0, 30, 2 * ROAD_HALF_WIDTH + 12, entry.z + 5, [0.24, 0.38, 0.46]);
		const strongholdHeight = exit.z + 11;
		mesh.box(exit.x + 12, exit.y - ROAD_HALF_WIDTH - 9, 0, 38, 2 * ROAD_HALF_WIDTH + 18, strongholdHeight, [0.36, 0.48, 0.54]);
		mesh.box(exit.x + 22, exit.y - 30, strongholdHeight, 21, 60, strongholdHeight + 13, [0.56, 0.76, 0.78]);
	}

	return new Float32Array(mesh.vertices);
};

/** Builds Ironwood from the same grass and road cells used by the building system. */
export const createCampaignTerrainMesh = (): Float32Array => {
	const mesh = new Mesh();
	const { column, row, columns, rows } = CAMPAIGN_AREA;
	const maxColumn = column + columns;
	const maxRow = row + rows;
	const cell = BUILD_CELL_SIZE;
	const roadHeight = CAMPAIGN_ROAD_ELEVATION + ROAD_SURFACE_OFFSET;
	const cliff: Vector = [0.26, 0.31, 0.22];
	const foundationHeight = roadHeight - 0.3;
	mesh.flatQuad(0, 0, BATTLEFIELD_WIDTH, BATTLEFIELD_HEIGHT, -0.1, [0.116, 0.15, 0.163]);
	mesh.box(column * cell, row * cell, 0, columns * cell, rows * cell, foundationHeight, [0.20, 0.22, 0.20]);
	for (let y = row; y < maxRow; y++) {
		for (let x = column; x < maxColumn; x++) {
			const left = x * cell;
			const top = y * cell;
			const tone = 1 + 0.07 * Math.sin(x * 0.72 + y * 0.46) + 0.04 * Math.cos(y * 1.13 - x * 0.28);
			if (isCampaignRoadCell(x, y)) {
				mesh.flatQuad(left, top, cell, cell, roadHeight, [0.41 * tone, 0.36 * tone, 0.28 * tone]);
				continue;
			}

			mesh.flatQuad(left, top, cell, cell, DEFENSE_HEIGHT, [0.23 * tone, 0.37 * tone, 0.24 * tone]);
			if (x === column || isCampaignRoadCell(x - 1, y)) {
				mesh.wall(left, top + cell, left, top, foundationHeight, DEFENSE_HEIGHT, cliff);
			}
			if (x === maxColumn - 1 || isCampaignRoadCell(x + 1, y)) {
				mesh.wall(left + cell, top, left + cell, top + cell, foundationHeight, DEFENSE_HEIGHT, cliff);
			}
			if (y === row || isCampaignRoadCell(x, y - 1)) {
				mesh.wall(left, top, left + cell, top, foundationHeight, DEFENSE_HEIGHT, cliff);
			}
			if (y === maxRow - 1 || isCampaignRoadCell(x, y + 1)) {
				mesh.wall(left + cell, top + cell, left, top + cell, foundationHeight, DEFENSE_HEIGHT, cliff);
			}
		}
	}

	const road = getCampaignRoad();
	const entry = road[0];
	const exit = road[road.length - 1];
	const halfWidth = (CAMPAIGN_ROAD_HALF_CELLS + 0.5) * cell;
	for (const [x, y, height] of [[entry.x - 18, entry.y, 36], [exit.x, exit.y, 43]]) {
		mesh.box(x, y - halfWidth - 10, 0, 18, 10, height, [0.41, 0.475, 0.497]);
		mesh.box(x, y + halfWidth, 0, 18, 10, height, [0.41, 0.475, 0.497]);
		mesh.box(x, y - halfWidth, height - 9, 18, halfWidth * 2, height - 3, [0.38, 0.43, 0.45]);
	}

	return new Float32Array(mesh.vertices);
};

/**
 * Builds the stationary tower foundation and bearing.
 *
 * @returns Interleaved mesh positions and RGB vertex colors.
 */
export const createTowerBaseMesh = (): Float32Array => {
	const mesh = new Mesh();
	mesh.box(-4.4, -4.4, 0.02, 8.8, 8.8, 0.75, [0.26, 0.45, 0.54]);
	mesh.box(-2.5, -2.5, 0.75, 5, 5, TURRET_HEIGHT - 0.9, [0.52, 0.68, 0.72]);
	mesh.box(-3.2, -3.2, TURRET_HEIGHT - 0.9, 6.4, 6.4, TURRET_HEIGHT - 0.35, [0.34, 0.48, 0.52]);

	return new Float32Array(mesh.vertices);
};

/**
 * Builds the rotating head with its barrel along local positive X.
 *
 * @returns Interleaved mesh positions and RGB vertex colors.
 */
export const createTurretMesh = (): Float32Array => {
	const mesh = new Mesh();
	mesh.box(-2.3, -2, -0.35, 4.6, 4, 1.65, [0.78, 0.83, 0.83]);
	mesh.box(1.2, -0.55, -0.45, MUZZLE_LENGTH - 1.2, 1.1, 0.45, [0.99, 0.67, 0.26]);
	mesh.box(MUZZLE_LENGTH - 1.1, -0.75, -0.55, 1.1, 1.5, 0.55, [0.88, 0.44, 0.17]);

	return new Float32Array(mesh.vertices);
};

/**
 * Builds a low-poly enemy for the close camera.
 *
 * @returns Interleaved mesh positions and RGB vertex colors.
 */
export const createEnemyMesh = (): Float32Array => {
	const mesh = new Mesh();
	mesh.box(-1.25, -0.73, -0.89, 2.50, 1.46, -0.04, [0.26, 0.68, 0.37]);
	mesh.box(-0.79, -0.51, -0.04, 1.34, 1.02, 0.6, [0.56, 0.91, 0.38]);
	mesh.box(0.43, -0.25, 0.03, 0.76, 0.5, 0.28, [0.86, 0.98, 0.56]);

	return new Float32Array(mesh.vertices);
};

/** Builds a two-triangle enemy silhouette with its nose along local positive X. */
export const createDistantEnemyMesh = (): Float32Array => {
	const mesh = new Mesh();
	mesh.quad([1.25, -0.33, 0], [1.25, 0.33, 0], [-1.2, 0.86, 0], [-1.2, -0.86, 0], [0.44, 0.9, 0.37]);

	return new Float32Array(mesh.vertices);
};

/**
 * Builds the marker for an empty tower pad.
 *
 * @returns Interleaved mesh positions and RGB vertex colors.
 */
export const createPadMesh = (): Float32Array => {
	const mesh = new Mesh();
	const edge: Vector = [0.43, 0.78, 0.90];
	mesh.box(-4.2, -4.2, 0.03, 8.4, 8.4, 0.38, [0.18, 0.34, 0.42]);
	mesh.box(-4.2, -4.2, 0.38, 8.4, 0.5, 0.55, edge);
	mesh.box(-4.2, 3.7, 0.38, 8.4, 0.5, 0.55, edge);
	mesh.box(-4.2, -3.7, 0.38, 0.5, 7.4, 0.55, edge);
	mesh.box(3.7, -3.7, 0.38, 0.5, 7.4, 0.55, edge);

	return new Float32Array(mesh.vertices);
};

/** Builds the static grid lines on the campaign's buildable terraces. */
export const createBuildGridMesh = (cells: Iterable<readonly [number, number]>): Float32Array => {
	const mesh = new Mesh();
	for (const [column, row] of cells) {
		mesh.rectangle(column * BUILD_CELL_SIZE, row * BUILD_CELL_SIZE, BUILD_CELL_SIZE, 0.32,
			DEFENSE_HEIGHT + 0.05, [0.43, 0.55, 0.48]);
	}

	return new Float32Array(mesh.vertices);
};

/** Builds a single cell outline that the renderer tints according to occupancy. */
export const createBuildCursorMesh = (): Float32Array => {
	const mesh = new Mesh();
	const half = BUILD_CELL_SIZE / 2 - 0.45;
	mesh.rectangle(-half, -half, 2 * half, 0.56, 0, [1, 1, 1]);

	return new Float32Array(mesh.vertices);
};

/** A camera-facing quad whose depth and size are shared by both backends. */
export const createBillboard = (size: number, rgb: Vector): Float32Array => {
	const mesh = new Mesh();
	const half = size / 2;
	mesh.quad([-half, -half, 0], [half, -half, 0], [half, half, 0], [-half, half, 0], rgb);
	return new Float32Array(mesh.vertices);
};
