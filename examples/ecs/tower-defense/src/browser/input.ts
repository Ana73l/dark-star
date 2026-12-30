import { NIL_ID, read, resource, system, write, type EntityId, type EventStreamWriter } from '@dark-star/ecs';
import { hasModifier, InputEventSequence, InputModifier, MouseEventKind, MouseInputEvent } from '@dark-star/input';
import { ShadowSettings3 } from '@dark-star/render';

import { BuildModeRequested } from '../building/build-mode-requested.event';
import { SelectedTower } from '../building/selected-tower.component';
import { UpgradeRequested } from '../building/upgrade-requested.event';
import { PauseRequested } from '../core/pause-requested.event';
import { updatePause } from '../core/update-pause.system';
import { CameraAction, CameraInput } from '../scene/camera-input.event';

import type { getHudControls } from './hud';

const EDGE_SCROLL_MARGIN = 26;
const CLICK_RADIUS = 5;
type MouseColumns = Record<keyof typeof MouseInputEvent.schema, ArrayLike<number>>;

class BrowserControlState {
	readonly session = new AbortController();
	resize?: ResizeObserver;
	hud?: ReturnType<typeof getHudControls>;
	canvas?: HTMLCanvasElement;
	readonly cameraActions: { action: number; x: number; sequence: number }[] = [];
	shadows?: boolean;
	pauseRequests = 0;
	buildRequests = 0;
	upgradeTarget: EntityId = NIL_ID;
	heldButtons = 0;
	downX = 0;
	downY = 0;
	edgeX = 0;
	edgeY = 0;
}

export const BrowserControls = resource(() => new BrowserControlState(), { mainThreadOnly: true });

/** Release the frame loop and all DOM bindings, including partially initialized sessions. */
export const disposeBrowserControls = system([write(BrowserControls)], (input) => {
	input.session.abort();
	input.resize?.disconnect();
	input.resize = undefined;
	input.hud = undefined;
	input.canvas = undefined;
});

/** Queue DOM input until the action phase can merge it with mouse events in capture order. */
export const createHudInput = (
	controls: Pick<ReturnType<typeof getHudControls>, 'canvas' | 'pause' | 'build' | 'upgrade' | 'overview' | 'sector'>
) => system(
	[write(BrowserControls), write(InputEventSequence), read(SelectedTower)],
	(input, nextSequence, selected) => {
		const { canvas, pause, build, upgrade, overview, sector } = controls;
		const options = { signal: input.session.signal };
		input.canvas = canvas;

		pause.addEventListener('click', () => {
			input.pauseRequests++;
		}, options);
		build.addEventListener('click', () => {
			input.buildRequests++;
		}, options);
		upgrade.addEventListener('click', () => {
			input.upgradeTarget = selected.id;
		}, options);
		overview.addEventListener('click', () => {
			input.cameraActions.push({ action: CameraAction.Overview, x: 0, sequence: nextSequence() });
		}, options);
		sector.addEventListener('change', () => {
			input.cameraActions.push({ action: CameraAction.Sector, x: Number(sector.value), sequence: nextSequence() });
		}, options);
	}
);

const edgeStrength = (position: number, size: number): number =>
	Math.max(0, 1 - (size - position) / EDGE_SCROLL_MARGIN) - Math.max(0, 1 - position / EDGE_SCROLL_MARGIN);

const emitPointer = (
	events: EventStreamWriter<typeof CameraInput.schema>,
	rect: DOMRect,
	action: number,
	x: number,
	y: number
): void => {
	events.emit({
		action,
		x: (x - rect.left) / rect.width * 2 - 1,
		y: 1 - (y - rect.top) / rect.height * 2,
		aspect: rect.width / rect.height,
		height: rect.height
	});
};

/** Publishes HUD commands and translates the tick's mouse events into battlefield actions. */
export const applyBrowserInput = system(
	[read(MouseInputEvent), write(BrowserControls), write(CameraInput), write(PauseRequested),
		write(BuildModeRequested), write(UpgradeRequested), write(ShadowSettings3)],
	(mouse, input, view, pauses, builds, upgrades, shadows) => {
		const canvas = input.canvas;
		if (canvas === undefined) {
			return;
		}
		if (input.shadows !== undefined) {
			shadows.enabled = input.shadows;
			input.shadows = undefined;
		}
		if (input.pauseRequests > 0) {
			if (input.pauseRequests % 2 !== 0) {
				pauses.emit({ toggle: 1 });
			}
			input.pauseRequests = 0;
		}
		if (input.buildRequests > 0) {
			if (input.buildRequests % 2 !== 0) {
				builds.emit({ toggle: 1 });
			}
			input.buildRequests = 0;
		}
		if (input.upgradeTarget !== NIL_ID) {
			upgrades.emit({ tower: input.upgradeTarget });
			input.upgradeTarget = NIL_ID;
		}

		const actions = input.cameraActions;
		if (mouse.count === 0) {
			for (const action of actions) {
				view.emit(action);
			}
			actions.length = 0;
			return;
		}

		const rect = canvas.getBoundingClientRect();
		const placing = canvas.classList.contains('placing');
		let hudAction = 0;
		let edgeChanged = false;
		let hover: number | undefined;
		let hoverX = 0;
		let hoverY = 0;
		for (const [count, columns] of mouse) {
			// The mouse event schema uses only numeric columns.
			const { kind, button, x, y, deltaX, deltaY, modifiers, sequence } = columns as MouseColumns;
			for (let row = 0; row < count; row++) {
				// HUD camera commands and pointer actions share capture order.
				while (hudAction < actions.length && actions[hudAction].sequence < sequence[row]) {
					view.emit(actions[hudAction++]);
				}
				switch (kind[row]) {
					case MouseEventKind.Pressed:
						if (input.heldButtons === 0) {
							input.downX = x[row];
							input.downY = y[row];
						}
						input.heldButtons |= 1 << button[row];
						break;
					case MouseEventKind.Released: {
						const wasHeld = input.heldButtons !== 0;
						input.heldButtons &= ~(1 << button[row]);
						if (wasHeld && input.heldButtons === 0 && Math.hypot(x[row] - input.downX, y[row] - input.downY) <= CLICK_RADIUS) {
							hover = undefined;
							emitPointer(view, rect, CameraAction.Click, x[row], y[row]);
						}
						break;
					}
					case MouseEventKind.Moved: {
						const localX = x[row] - rect.left;
						const localY = y[row] - rect.top;
						const inside = localX >= 0 && localX <= rect.width && localY >= 0 && localY <= rect.height;
						const edgeX = inside ? edgeStrength(localX, rect.width) : 0;
						const edgeY = inside ? edgeStrength(localY, rect.height) : 0;
						if (edgeX !== input.edgeX || edgeY !== input.edgeY) {
							input.edgeX = edgeX;
							input.edgeY = edgeY;
							edgeChanged = true;
						}
						if (input.heldButtons !== 0) {
							hover = undefined;
							const action = hasModifier(modifiers[row], InputModifier.Shift) ? CameraAction.Pan : CameraAction.Orbit;
							view.emit({ action, x: deltaX[row], y: deltaY[row] });
						} else if (edgeX !== 0 || edgeY !== 0) {
							hover = undefined;
						} else if (placing) {
							hover = CameraAction.Hover;
							hoverX = x[row];
							hoverY = y[row];
						}
						break;
					}
					case MouseEventKind.Scrolled:
						hover = undefined;
						view.emit({ action: CameraAction.Zoom, x: deltaY[row] });
						break;
					case MouseEventKind.LeftTarget:
					case MouseEventKind.Canceled:
						if (kind[row] === MouseEventKind.Canceled) {
							input.heldButtons = 0;
						}
						if (input.edgeX !== 0 || input.edgeY !== 0) {
							input.edgeX = input.edgeY = 0;
							edgeChanged = true;
						}
						if (placing) {
							hover = CameraAction.Leave;
						}
						break;
				}
			}
		}

		for (; hudAction < actions.length; hudAction++) {
			view.emit(actions[hudAction]);
		}
		actions.length = 0;
		if (edgeChanged) {
			view.emit({ action: CameraAction.EdgeScroll, x: input.edgeX, y: input.edgeY });
		}
		if (hover === CameraAction.Hover) {
			emitPointer(view, rect, hover, hoverX, hoverY);
		} else if (hover === CameraAction.Leave) {
			view.emit({ action: hover });
		}
	}
)
	.forceOnMainThread()
	.before(updatePause);
