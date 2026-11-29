import { NIL_ID, query, read, resource, write } from '@dark-star/ecs';
import type { DataFromSchema, World } from '@dark-star/ecs';

import { CellStatus } from '../building/build-grid';
import { BuildPreview } from '../building/build-preview.component';
import { BuildResult } from '../building/build-result.component';
import { SelectedTower } from '../building/selected-tower.component';
import { MatchPhase, MatchState } from '../core/match-state.component';
import { cellCenter } from '../terrain/campaign-terrain';
import { DEFENSE_HEIGHT } from '../terrain/defense-terrain';
import { Position } from '../transforms/position.component';
import { Rotation } from '../transforms/rotation.component';

import { INSTANCE_FIELDS } from './backend';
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
const poses = query().with(Position, Mesh, Material).without(Rotation)
	.select(read(Position), read(Mesh), read(Material));
const oriented = query().with(Position, Mesh, Material, Rotation)
	.select(read(Position), read(Mesh), read(Material), read(Rotation));

type Column = { readonly [row: number]: number };
type MeshRows = Iterable<readonly [
	number,
	{ x: Column; y: Column; z: Column },
	{ asset: Column },
	{ red: Column; green: Column; blue: Column },
	{ radians: Column; pitch: Column }?
]>;

const createBatch = (vertices: Float32Array, billboard = false, capacity = 256): DrawBatch =>
	({ vertices, billboard, instances: new Float32Array(INSTANCE_FIELDS * capacity), count: 0 });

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
		batches[MeshAsset.BuildGrid].instances.fill(1, 5, 8);
		batches[MeshAsset.BuildCursor] = createBatch(createBuildCursorMesh(), false, 1);
	}

	/** Extracts the committed ECS view and submits matching instance batches. */
	public draw(
		orbit: OrbitState, fov: number, solids: MeshRows, rotated: MeshRows,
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
		this.enemyCount = 0;
		this.visibleEnemies = 0;
		for (const batch of this.#batches) {
			batch.count = 0;
		}
		this.#collect(solids);
		this.#collect(rotated);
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
		cursor.instances[5] = red;
		cursor.instances[6] = green;
		cursor.instances[7] = blue;
		cursor.count = 1;
	}

	#collect(rows: MeshRows): void {
		const { bounds, distance } = this.#camera;
		for (const [count, position, mesh, material, rotation] of rows) {
			for (let row = 0; row < count; row++) {
				let asset = mesh.asset[row];
				const x = position.x[row];
				const y = position.y[row];
				const enemy = asset === MeshAsset.Enemy;
				if (enemy) {
					this.enemyCount++;
				}
				if (asset !== MeshAsset.Terrain && (x < bounds.minX || x > bounds.maxX || y < bounds.minY || y > bounds.maxY)) {
					continue;
				}
				if (enemy) {
					this.visibleEnemies++;
					if (distance > 285) {
						asset = MeshAsset.EnemyDistant;
					}
				}
				const batch = this.#batches[asset];
				const offset = batch.count++ * INSTANCE_FIELDS;
				if (offset >= batch.instances.length) {
					const grown = new Float32Array(batch.instances.length * 2);
					grown.set(batch.instances);
					batch.instances = grown;
				}
				const data = batch.instances;
				data[offset] = x;
				data[offset + 1] = y;
				data[offset + 2] = position.z[row];
				data[offset + 3] = rotation?.radians[row] ?? 0;
				data[offset + 4] = rotation?.pitch[row] ?? 0;
				data[offset + 5] = material.red[row];
				data[offset + 6] = material.green[row];
				data[offset + 7] = material.blue[row];
			}
		}
	}
}

export const RenderSurface = resource(() => new Presentation(), { mainThreadOnly: true });

/** Runs the ECS presentation callback after the latest simulation tick. */
export const present = (world: World): Promise<void> =>
	world.execute(
		[write(RenderSurface), cameraQuery, poses, oriented, read(MatchState), read(BuildResult), read(BuildPreview), read(SelectedTower)],
		(renderer, cameras, solids, rotated, match, build, preview, selected) => {
			const campaignActive = match.phase === MatchPhase.Preparation || match.phase === MatchPhase.Assault;
			const showBuildGrid = !!build.mode && !match.paused && campaignActive;
			cameras.each((orbit, perspective) => {
				renderer.draw(orbit, perspective.fov, solids, rotated, showBuildGrid, preview, campaignActive ? selected : undefined);
			});
		}
	);
