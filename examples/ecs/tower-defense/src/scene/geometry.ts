import { geometry, material, mesh, unlit, type GeometryDescriptor, type MeshDescriptor } from '@dark-star/graphics';

import {
	BATTLEFIELD_DEPTH,
	BATTLEFIELD_WIDTH,
	ROAD_HALF_WIDTH,
	STRESS_ROADS,
	STRONGHOLD,
	type PathWaypoint
} from '../enemy-ai/path-data';
import { BUILD_CELL_SIZE } from '../terrain/build-cells';
import { CAMPAIGN_AREA, TILE_SIZE } from '../terrain/campaign-terrain';
import {
	BANK_OUTSET,
	COURTYARD_HEIGHT,
	DEFENSE_HEIGHT,
	MEADOW_HEIGHT,
	MOAT_HALF_WIDTH,
	TERRACE_INSET,
	TERRACE_OUTSET,
	roadEdge,
	roadGate
} from '../terrain/defense-terrain';

import { toLinear } from './color';

type Vector = readonly [number, number, number];
const WATER_HEIGHT = DEFENSE_HEIGHT - 10;
const BOX_SHADE = { x: 0.47, z: 0.72 };

class BattlefieldGeometry {
	readonly #positions: number[] = [];
	readonly #colors: number[] = [];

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
		const shadeX: Vector = [red * BOX_SHADE.x, green * BOX_SHADE.x, blue * BOX_SHADE.x];
		const shadeZ: Vector = [red * BOX_SHADE.z, green * BOX_SHADE.z, blue * BOX_SHADE.z];
		this.quad(a, e, h, d, shadeX);
		this.quad(b, c, g, f, shadeX);
		this.quad(a, b, f, e, shadeZ);
		this.quad(d, h, g, c, shadeZ);
		this.quad(e, f, g, h, color);
	}

	public roadStrip(
		left: readonly PathWaypoint[],
		right: readonly PathWaypoint[],
		color: Vector
	): void {
		for (let index = 1; index < left.length; index++) {
			const a = left[index - 1];
			const b = left[index];
			const c = right[index];
			const d = right[index - 1];
			this.quad(
				[a.x, a.y, a.z],
				[b.x, b.y, b.z],
				[c.x, c.y, c.z],
				[d.x, d.y, d.z],
				color
			);
		}

		// Cap the exposed ends where the raised roadway meets the meadow.
		const last = left.length - 1;
		for (const [a, b] of [[left[0], right[0]], [right[last], left[last]]]) {
			this.quad(
				[a.x, a.y, a.z], [b.x, b.y, b.z],
				[b.x, MEADOW_HEIGHT, b.z], [a.x, MEADOW_HEIGHT, a.z], color
			);
		}
	}
}

/** A single walled island sits in the opening left by the surrounding meadow tiles. */
const buildStronghold = (terrain: BattlefieldGeometry): void => {
	const { x, z, halfWidth } = STRONGHOLD;
	const stone: Vector = [0.52, 0.53, 0.58];
	const lawn: Vector = [0.36, 0.54, 0.25];
	const paving: Vector = [0.78, 0.66, 0.46];
	terrain.box(x - halfWidth, z + halfWidth, WATER_HEIGHT - 1, 2 * halfWidth, 2 * halfWidth, COURTYARD_HEIGHT, stone);
	const garden = halfWidth - 12;
	terrain.flatQuad(x - garden, z + garden, 2 * garden, 2 * garden, COURTYARD_HEIGHT + 0.1, lawn);

	// Connect all eight gates to the square around the keep.
	const lane = halfWidth / 2;
	const path = 24;
	for (const side of [-1, 1]) {
		terrain.flatQuad(x + side * lane - path, z + garden, path * 2, garden * 2, COURTYARD_HEIGHT + 0.2, paving);
		terrain.flatQuad(x - garden, z + side * lane + path, garden * 2, path * 2, COURTYARD_HEIGHT + 0.3, paving);
	}
	terrain.flatQuad(x - lane, z + lane, 2 * lane, 2 * lane, COURTYARD_HEIGHT + 0.4, paving);
};

/** Raised stone parapets run outside the gun platforms on the eight causeways. */
const buildCauseway = (terrain: BattlefieldGeometry, road: readonly PathWaypoint[]): void => {
	const last = road.length - 1;
	const gate = roadGate(road[last], road[last - 1]);
	const length = MOAT_HALF_WIDTH - STRONGHOLD.halfWidth;
	const stone: Vector = [0.45, 0.46, 0.5];
	const caps: Vector = [0.64, 0.65, 0.7];

	// All final approaches meet a cardinal wall at right angles.
	const block = (across: number, along: number, width: number, depth: number, top: number, color: Vector) => {
		const a = gate.at(across - width / 2, -along);
		const b = gate.at(across + width / 2, -along - depth);
		terrain.box(
			Math.min(a.x, b.x), Math.max(a.z, b.z), WATER_HEIGHT - 1,
			Math.abs(a.x - b.x), Math.abs(a.z - b.z), top, color
		);
	};

	block(0, 0, BANK_OUTSET * 2, length, MEADOW_HEIGHT, stone);
	for (const side of [-1, 1]) {
		const rail = side * (BANK_OUTSET - 3);
		block(rail, 0, 10, length, DEFENSE_HEIGHT + 3, stone);
		for (let along = 12; along < length; along += 24) {
			block(rail, along, 14, 11, DEFENSE_HEIGHT + 7, caps);
		}
	}
};

/**
 * The 36 lanes on a stress road are wider than a campaign tile. Join their
 * mitered edges directly, with sloped shoulders up to the level cannon pads
 * and grassy banks descending to the meadow tiles between sectors.
 */
export const createStressTerrainMesh = (): MeshDescriptor => {
	const terrain = new BattlefieldGeometry();
	buildStronghold(terrain);
	const track: Vector = [0.76, 0.545, 0.317];
	const verge: Vector = [0.663, 0.436, 0.23];
	const shoulder: Vector = [0.55, 0.39, 0.25];
	const grass: Vector = [0.34, 0.515, 0.24];
	const bank: Vector = [0.31, 0.45, 0.21];

	for (const { waypoints: road } of STRESS_ROADS) {
		const edge = ROAD_HALF_WIDTH - 2;
		const right = roadEdge(road, -edge);
		const left = roadEdge(road, edge);
		terrain.roadStrip(right, left, track);

		buildCauseway(terrain, road);

		for (const side of [-1, 1]) {
			const lane = side < 0 ? right : left;
			const curb = roadEdge(road, side * ROAD_HALF_WIDTH);
			const inner = roadEdge(road, side * TERRACE_INSET, DEFENSE_HEIGHT);
			const outer = roadEdge(road, side * TERRACE_OUTSET, DEFENSE_HEIGHT);
			const foot = roadEdge(road, side * BANK_OUTSET, MEADOW_HEIGHT);
			// Wind both sides toward the sun so the renderer generates upward normals.
			const strip = (a: PathWaypoint[], b: PathWaypoint[], color: Vector) => {
				terrain.roadStrip(side < 0 ? b : a, side < 0 ? a : b, color);
			};
			strip(lane, curb, verge);
			strip(curb, inner, shoulder);
			strip(inner, outer, grass);
			strip(outer, foot, bank);
		}
	}

	const water = createWater();
	const span = MOAT_HALF_WIDTH * 2;
	for (let index = 0; index < 680; index++) {
		const x = STRONGHOLD.x - MOAT_HALF_WIDTH + (index * 71 % span);
		const z = STRONGHOLD.z - MOAT_HALF_WIDTH + (index * 193 + index * index * 7) % span;
		if (Math.max(Math.abs(x - STRONGHOLD.x), Math.abs(z - STRONGHOLD.z)) > STRONGHOLD.halfWidth) {
			water.flatQuad(x, z, 5 + index % 16, 1.35, WATER_HEIGHT + 0.2, [0.47, 0.8, 0.83]);
		}
	}
	return mesh()
		.add(terrain.build(), material())
		.add(water.build(), unlit())
		.build();
};

/** Extend the water past the map so a low orbit can see beyond the banks. */
const createWater = () => {
	const terrain = new BattlefieldGeometry();
	terrain.flatQuad(-BATTLEFIELD_WIDTH, BATTLEFIELD_DEPTH, BATTLEFIELD_WIDTH * 3, BATTLEFIELD_DEPTH * 3,
		WATER_HEIGHT, [0.19, 0.64, 0.74]);

	return terrain;
};

/** Short glints break up the river surface between the two tiled banks. */
export const createCampaignTerrainMesh = (): MeshDescriptor => {
	const terrain = createWater();
	const shore = (CAMPAIGN_AREA.column + CAMPAIGN_AREA.columns) * BUILD_CELL_SIZE;
	for (let index = 0; index < 640; index++) {
		const x = shore + (index * 71 % (TILE_SIZE * 3));
		const z = -(index * 193 % BATTLEFIELD_DEPTH);
		terrain.flatQuad(x, z, 2 + index % 12, 0.8, WATER_HEIGHT + 0.1, [0.47, 0.8, 0.83]);
	}

	return mesh().add(terrain.build(), unlit({ doubleSided: true })).build();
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
