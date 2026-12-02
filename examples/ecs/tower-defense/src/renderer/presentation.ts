import { NIL_ID, query, read, resource, write } from '@dark-star/ecs';
import type { DataFromSchema, World } from '@dark-star/ecs';
import { Position3, Rotation3 } from '@dark-star/transforms3';

import { CellStatus } from '../building/build-grid';
import { BuildPreview } from '../building/build-preview.component';
import { BuildResult } from '../building/build-result.component';
import { SelectedTower } from '../building/selected-tower.component';
import { Enemy } from '../combat/enemy.tag';
import { MatchPhase, MatchState } from '../core/match-state.component';
import { cellCenter } from '../terrain/campaign-terrain';
import { DEFENSE_HEIGHT } from '../terrain/defense-terrain';

import { INSTANCE_FIELDS, INSTANCE_ROTATION_OFFSET, INSTANCE_TINT_OFFSET } from './backend';
import type { DrawBatch, GraphicsBackend } from './backend';
import { Camera, INITIAL_ORBIT, isOverview } from './camera';
import type { OrbitState } from './camera';
import { ActiveCamera } from './active-camera.tag';
import { Material } from './material.component';
import { Mesh, MeshAsset } from './mesh.component';
import { OrbitCamera } from './orbit-camera.component';
import { PerspectiveCamera } from './perspective-camera.component';
import {
	createBillboard, createBuildCursorMesh, createBuildGridMesh, createCampaignTerrainMesh, createDistantEnemyMesh,
	createEnemyMesh, createPadMesh, createStressTerrainMesh, createTowerBaseMesh, createTurretMesh
} from './geometry';

const cameraQuery = query().with(ActiveCamera, OrbitCamera, PerspectiveCamera)
	.select(read(OrbitCamera), read(PerspectiveCamera));
const poses = query().with(Position3, Mesh, Material).without(Enemy, Rotation3)
	.select(read(Position3), read(Mesh), read(Material));
const oriented = query().with(Position3, Mesh, Material, Rotation3).without(Enemy)
	.select(read(Position3), read(Mesh), read(Material), read(Rotation3));
// Both enemy spawn paths assign the same mesh, so the camera selects its detail level.
const enemies = query().with(Enemy, Position3, Mesh, Material, Rotation3)
	.select(read(Position3), read(Material), read(Rotation3));

type Column = { readonly [row: number]: number };
type PositionColumns = { x: Column; y: Column; z: Column };
type RotationColumns = { x: Column; y: Column; z: Column; w: Column };
type TintColumns = { red: Column; green: Column; blue: Column };
type MeshRows = Iterable<readonly [
	number,
	PositionColumns,
	{ asset: Column },
	TintColumns,
	RotationColumns?
]>;
type EnemyRows = Iterable<readonly [number, PositionColumns, TintColumns, RotationColumns]>;

const createBatch = (vertices: Float32Array, billboard = false, capacity = 256): DrawBatch =>
	({ vertices, billboard, instances: new Float32Array(INSTANCE_FIELDS * capacity), count: 0 });

const growInstances = (instances: Float32Array): Float32Array => {
	const grown = new Float32Array(instances.length * 2);
	grown.set(instances);
	return grown;
};

/** Owns reusable render staging data for one main world. */
class Presentation {
	public enemyCount = 0;
	public visibleEnemies = 0;
	public drawMilliseconds = 0;
	public get gpuMilliseconds(): number | undefined {
		return this.#backend?.gpuMilliseconds;
	}

	#backend?: GraphicsBackend;
	#batches: DrawBatch[] = [];
	readonly #camera = new Camera({ ...INITIAL_ORBIT });
	readonly #view = new Float32Array(20);
	#canvas?: HTMLCanvasElement;

	/** Attaches the graphics device for this world. */
	public connect(
		canvas: HTMLCanvasElement, backend: GraphicsBackend, stress: boolean, cells: Iterable<readonly [number, number]>
	): void {
		this.#canvas = canvas;
		this.#backend = backend;
		const batches = this.#batches;
		batches[MeshAsset.Terrain] = createBatch(stress ? createStressTerrainMesh() : createCampaignTerrainMesh(), false, 1);
		batches[MeshAsset.TowerBase] = createBatch(createTowerBaseMesh());
		batches[MeshAsset.Turret] = createBatch(createTurretMesh());
		batches[MeshAsset.Pad] = createBatch(createPadMesh());
		batches[MeshAsset.Enemy] = createBatch(createEnemyMesh(), false, 4096);
		batches[MeshAsset.EnemyDistant] = createBatch(createDistantEnemyMesh(), false, 8192);
		batches[MeshAsset.Projectile] = createBatch(createBillboard(1.1, [1, 0.55, 0.13]), true);
		batches[MeshAsset.Impact] = createBatch(createBillboard(4.4, [1, 0.91, 0.50]), true);
		batches[MeshAsset.BuildGrid] = createBatch(createBuildGridMesh(cells), false, 1);
		batches[MeshAsset.BuildGrid].instances.fill(1, INSTANCE_ROTATION_OFFSET + 3, INSTANCE_FIELDS);
		batches[MeshAsset.BuildCursor] = createBatch(createBuildCursorMesh(), false, 1);
		batches[MeshAsset.BuildCursor].instances[INSTANCE_ROTATION_OFFSET + 3] = 1;
	}

	/** Extracts the committed ECS view and submits matching instance batches. */
	public draw(
		orbit: OrbitState, fov: number, solids: MeshRows, rotated: MeshRows, enemyRows: EnemyRows,
		showBuildGrid = false, preview?: DataFromSchema<typeof BuildPreview.schema>,
		selected?: DataFromSchema<typeof SelectedTower.schema>
	): void {
		const backend = this.#backend;
		const canvas = this.#canvas;
		if (!backend || !canvas) {
			return;
		}
		const start = performance.now();
		const camera = this.#camera;
		camera.state = orbit;
		camera.perspective = 1 / Math.tan(fov / 2);
		const aspect = canvas.width / canvas.height;
		camera.update(aspect);
		const view = this.#view;
		view.set(camera.eye, 0);
		view.set(camera.right, 4);
		view.set(camera.up, 8);
		view.set(camera.forward, 12);
		const far = 16_000;
		const near = Math.max(0.5, camera.distance * 0.018);
		view[16] = camera.perspective / aspect;
		view[17] = camera.perspective;
		view[18] = far / (far - near);
		view[19] = (far * near) / (far - near);
		for (const batch of this.#batches) {
			batch.count = 0;
		}
		this.#collect(solids);
		this.#collect(rotated);
		this.#collectEnemies(enemyRows);
		if (showBuildGrid && !isOverview(camera.distance, false)) {
			this.#batches[MeshAsset.BuildGrid].count = 1;
			if (preview && (preview.cell === CellStatus.Open || preview.cell === CellStatus.Occupied)) {
				const occupied = preview.cell === CellStatus.Occupied;
				this.#drawCursor(preview.column, preview.row, occupied ? 1 : 0.22, occupied ? 0.23 : 1, occupied ? 0.19 : 0.46);
			}
		} else if (selected && selected.id !== NIL_ID) {
			this.#drawCursor(selected.column, selected.row, 1, 0.78, 0.34);
		}
		backend.draw(view, this.#batches);
		this.drawMilliseconds = performance.now() - start;
	}

	public dispose(): void {
		this.#backend?.dispose();
	}

	#drawCursor(column: number, row: number, red: number, green: number, blue: number): void {
		const cursor = this.#batches[MeshAsset.BuildCursor];
		cursor.instances[0] = cellCenter(column);
		cursor.instances[1] = cellCenter(row);
		cursor.instances[2] = DEFENSE_HEIGHT + 0.13;
		cursor.instances[INSTANCE_TINT_OFFSET] = red;
		cursor.instances[INSTANCE_TINT_OFFSET + 1] = green;
		cursor.instances[INSTANCE_TINT_OFFSET + 2] = blue;
		cursor.count = 1;
	}

	#collect(rows: MeshRows): void {
		const { minX, maxX, minY, maxY } = this.#camera.bounds;
		for (const [count, position, mesh, material, rotation] of rows) {
			for (let row = 0; row < count; row++) {
				const asset = mesh.asset[row];
				const x = position.x[row];
				const y = position.y[row];
				if (asset !== MeshAsset.Terrain && (x < minX || x > maxX || y < minY || y > maxY)) {
					continue;
				}
				const batch = this.#batches[asset];
				const offset = batch.count++ * INSTANCE_FIELDS;
				if (offset >= batch.instances.length) {
					batch.instances = growInstances(batch.instances);
				}
				const data = batch.instances;
				data[offset] = x;
				data[offset + 1] = y;
				data[offset + 2] = position.z[row];
				const orientation = offset + INSTANCE_ROTATION_OFFSET;
				if (rotation) {
					data[orientation] = rotation.x[row];
					data[orientation + 1] = rotation.y[row];
					data[orientation + 2] = rotation.z[row];
					data[orientation + 3] = rotation.w[row];
				} else {
					data[orientation] = 0;
					data[orientation + 1] = 0;
					data[orientation + 2] = 0;
					data[orientation + 3] = 1;
				}
				const tint = offset + INSTANCE_TINT_OFFSET;
				data[tint] = material.red[row];
				data[tint + 1] = material.green[row];
				data[tint + 2] = material.blue[row];
			}
		}
	}

	#collectEnemies(rows: EnemyRows): void {
		const camera = this.#camera;
		const { minX, maxX, minY, maxY } = camera.bounds;
		const batch = this.#batches[camera.distance > 285 ? MeshAsset.EnemyDistant : MeshAsset.Enemy];
		let data = batch.instances;
		let offset = 0;
		let enemyCount = 0;
		for (const [count, { x, y, z }, { red, green, blue }, rotation] of rows) {
			const { x: rx, y: ry, z: rz, w: rw } = rotation;
			enemyCount += count;
			for (let row = 0; row < count; row++) {
				const px = x[row];
				const py = y[row];
				if (px < minX || px > maxX || py < minY || py > maxY) {
					continue;
				}
				if (offset >= data.length) {
					data = growInstances(data);
				}
				data[offset] = px;
				data[offset + 1] = py;
				data[offset + 2] = z[row];
				const orientation = offset + INSTANCE_ROTATION_OFFSET;
				data[orientation] = rx[row];
				data[orientation + 1] = ry[row];
				data[orientation + 2] = rz[row];
				data[orientation + 3] = rw[row];
				const tint = offset + INSTANCE_TINT_OFFSET;
				data[tint] = red[row];
				data[tint + 1] = green[row];
				data[tint + 2] = blue[row];
				offset += INSTANCE_FIELDS;
			}
		}
		batch.instances = data;
		batch.count = offset / INSTANCE_FIELDS;
		this.enemyCount = enemyCount;
		this.visibleEnemies = batch.count;
	}
}

export const RenderSurface = resource(() => new Presentation(), { mainThreadOnly: true });

/** Runs the ECS presentation callback after the latest simulation tick. */
export const present = (world: World): Promise<void> =>
	world.execute(
		[
			write(RenderSurface), cameraQuery, poses, oriented, enemies,
			read(MatchState), read(BuildResult), read(BuildPreview), read(SelectedTower)
		],
		(renderer, cameras, solids, rotated, enemyRows, match, build, preview, selected) => {
			const campaignActive = match.phase === MatchPhase.Preparation || match.phase === MatchPhase.Assault;
			const showBuildGrid = !!build.mode && !match.paused && campaignActive;
			cameras.each((orbit, perspective) => {
				renderer.draw(
					orbit, perspective.fov, solids, rotated, enemyRows,
					showBuildGrid, preview, campaignActive ? selected : undefined
				);
			});
		}
	);
