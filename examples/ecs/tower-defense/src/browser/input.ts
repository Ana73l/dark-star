import { NIL_ID, write } from '@dark-star/ecs';
import type { DataFromSchema, EntityId, World } from '@dark-star/ecs';

import { BuildModeRequested } from '../building/build-mode-requested.event';
import { UpgradeRequested } from '../building/upgrade-requested.event';
import { PauseRequested } from '../core/pause-requested.event';
import { CameraAction, CameraInput } from '../renderer/camera-input.event';

type ViewInput = Partial<DataFromSchema<typeof CameraInput.schema>>;
const EDGE_SCROLL_MARGIN = 26;

const edgeStrength = (position: number, size: number): number => {
	if (position < 0 || position > size) {
		return 0;
	}

	return Math.max(0, 1 - (size - position) / EDGE_SCROLL_MARGIN) - Math.max(0, 1 - position / EDGE_SCROLL_MARGIN);
};

type InputControls = {
	canvas: HTMLCanvasElement;
	pause: HTMLButtonElement;
	build: HTMLButtonElement;
	upgrade: HTMLButtonElement;
	overview: HTMLButtonElement;
	sector: HTMLSelectElement;
};

/** Translates DOM input into ECS events, coalescing hover samples to one per frame. */
export const connectInput = (
	{ canvas, pause, build, upgrade, overview, sector }: InputControls,
	selectedTower: () => EntityId
) => {
	const actions: ViewInput[] = [];
	let hover: ViewInput | undefined;
	let edgeUpdate: ViewInput | undefined;
	let edgeX = 0;
	let edgeY = 0;
	let pauseRequests = 0;
	let buildRequests = 0;
	let upgradeTarget: EntityId = NIL_ID;
	let pointerX = 0;
	let pointerY = 0;

	const samplePointer = (event: PointerEvent, action: number): ViewInput => {
		const rect = canvas.getBoundingClientRect();

		return {
			action,
			x: (event.clientX - rect.left) / rect.width * 2 - 1,
			y: 1 - (event.clientY - rect.top) / rect.height * 2,
			aspect: rect.width / rect.height,
			height: rect.height
		};
	};

	const setEdge = (x: number, y: number): void => {
		if (x !== edgeX || y !== edgeY) {
			edgeX = x;
			edgeY = y;
			edgeUpdate = { action: CameraAction.EdgeScroll, x, y };
		}
	};
	const stopPointer = (): void => {
		setEdge(0, 0);
		if (canvas.classList.contains('placing')) {
			hover = { action: CameraAction.Leave };
		}
	};

	pause.addEventListener('click', () => { pauseRequests++; });
	build.addEventListener('click', () => { buildRequests++; });
	upgrade.addEventListener('click', () => { upgradeTarget = selectedTower(); });
	overview.addEventListener('click', () => { actions.push({ action: CameraAction.Overview }); });
	sector.addEventListener('change', () => { actions.push({ action: CameraAction.Sector, x: Number(sector.value) }); });
	canvas.addEventListener('pointerdown', (event) => {
		pointerX = event.clientX;
		pointerY = event.clientY;
		canvas.setPointerCapture(event.pointerId);
	});
	canvas.addEventListener('pointermove', (event) => {
		if (event.pointerType === 'mouse') {
			const rect = canvas.getBoundingClientRect();
			const x = event.clientX - rect.left;
			const y = event.clientY - rect.top;
			if (x >= 0 && x <= rect.width && y >= 0 && y <= rect.height) {
				setEdge(edgeStrength(x, rect.width), edgeStrength(y, rect.height));
			} else {
				setEdge(0, 0);
			}
		}
		if (canvas.hasPointerCapture(event.pointerId)) {
			hover = undefined;
			actions.push({ action: event.shiftKey ? CameraAction.Pan : CameraAction.Orbit, x: event.movementX, y: event.movementY });
		} else if (edgeX !== 0 || edgeY !== 0) {
			hover = undefined;
		} else if (canvas.classList.contains('placing')) {
			hover = samplePointer(event, CameraAction.Hover);
		}
	});
	canvas.addEventListener('pointerleave', stopPointer);
	canvas.addEventListener('pointercancel', stopPointer);
	window.addEventListener('blur', stopPointer);
	canvas.addEventListener('pointerup', (event) => {
		if (Math.hypot(event.clientX - pointerX, event.clientY - pointerY) <= 5) {
			hover = undefined;
			actions.push(samplePointer(event, CameraAction.Click));
		}
	});
	canvas.addEventListener('wheel', (event) => {
		event.preventDefault();
		hover = undefined;
		actions.push({ action: CameraAction.Zoom, x: event.deltaY });
	}, { passive: false });

	return {
		get pending(): boolean {
			return actions.length > 0 || hover !== undefined || edgeUpdate !== undefined
				|| pauseRequests > 0 || buildRequests > 0 || upgradeTarget !== NIL_ID;
		},

		flush(world: World): Promise<void> {
			return world.execute(
				[write(CameraInput), write(PauseRequested), write(BuildModeRequested), write(UpgradeRequested)],
				(view, pauses, builds, upgrades) => {
					for (const action of actions) {
						view.emit(action);
					}
					if (edgeUpdate) {
						view.emit(edgeUpdate);
					}
					if (hover) {
						view.emit(hover);
					}
					if (pauseRequests % 2) {
						pauses.emit({ toggle: 1 });
					}
					if (buildRequests % 2) {
						builds.emit({ toggle: 1 });
					}
					if (upgradeTarget !== NIL_ID) {
						upgrades.emit({ tower: upgradeTarget });
						upgradeTarget = NIL_ID;
					}
					actions.length = pauseRequests = buildRequests = 0;
					hover = undefined;
					edgeUpdate = undefined;
				}
			);
		}
	};
};
