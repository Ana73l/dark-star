import { read, resource, system, write, type EventStreamReader, type EventStreamWriter, type World } from '@dark-star/ecs';
import {
	hasModifier,
	InputEventSequence,
	InputModifier,
	MouseEventKind,
	MouseInputEvent,
	TouchInputEvent
} from '@dark-star/input';
import { ShadowSettings3 } from '@dark-star/render';

import { BuildResult } from '../building/build-result.component';
import { Battlefield } from '../config/battlefield.resource';
import { updatePause } from '../core/update-pause.system';
import { CameraAction, CameraInput } from '../scene/camera-input.event';

import { emitPan, emitPointer, TouchGesture } from './touch';

const EDGE_SCROLL_MARGIN = 26;
const CLICK_RADIUS = 5;

const edgeStrength = (position: number, size: number): number =>
	Math.max(0, 1 - (size - position) / EDGE_SCROLL_MARGIN) -
	Math.max(0, 1 - position / EDGE_SCROLL_MARGIN);

type TouchEvents = EventStreamReader<typeof TouchInputEvent.schema>;
type CameraCommands = EventStreamWriter<typeof CameraInput.schema>;
type MouseColumns = Record<keyof typeof MouseInputEvent.schema, ArrayLike<number>>;

class BrowserControlState {
	readonly session = new AbortController();
	resize?: ResizeObserver;
	canvas?: HTMLCanvasElement;
	readonly cameraActions: { action: number; x: number; y: number; sequence: number }[] = [];
	shadows?: boolean;
	readonly gesture = new TouchGesture();
	heldButtons = 0;
	dragging = false;
	downX = 0;
	downY = 0;
	hover?: CameraAction;

	#edgeX = 0;
	#edgeY = 0;
	#edgeChanged = false;
	#touchRow?: ReturnType<typeof TouchInputEvent.createReadonlyInstance>;
	#touchIndex = 0;
	#touchCount = 0;
	#hudIndex = 0;

	public get hasPendingActions(): boolean {
		return this.#touchIndex < this.#touchCount || this.#hudIndex < this.cameraActions.length;
	}

	public get scrolling(): boolean {
		return this.#edgeX !== 0 || this.#edgeY !== 0;
	}

	/**
	 * Track the outer edges of the game window across the battlefield and both HUD bars.
	 * The input plugin still owns canvas gestures, so HUD clicks never reach placement.
	 */
	public attach(canvas: HTMLCanvasElement, edgeScroll: boolean): void {
		this.canvas = canvas;
		if (!edgeScroll) {
			return;
		}

		const { signal } = this.session;
		const stop = () => this.#setEdge(0, 0);
		const move = (event: PointerEvent) => {
			if (event.pointerType !== 'mouse' || event.buttons !== 0) {
				stop();
				return;
			}
			const x = edgeStrength(event.clientX, window.innerWidth);
			const y = edgeStrength(event.clientY, window.innerHeight);
			if ((x || y) && event.target !== canvas && document.querySelector('dialog[open]')) {
				stop();
				return;
			}
			this.#setEdge(x, y);
		};

		window.addEventListener('pointermove', move, { signal });
		window.addEventListener('pointerdown', stop, { signal });
		window.addEventListener('pointercancel', stop, { signal });
		document.documentElement.addEventListener('pointerleave', stop, { signal });
		window.addEventListener('blur', stop, { signal });
		window.addEventListener('resize', stop, { signal });
	}

	/** The camera continues to pan between events, so publish only changes in direction or speed. */
	public publishEdge(view: CameraCommands): void {
		if (this.#edgeChanged) {
			view.emit({ action: CameraAction.EdgeScroll, x: this.#edgeX, y: this.#edgeY });
			this.#edgeChanged = false;
		}
	}

	/** Reset the merge cursors and reuse a single touch view across input frames. */
	public beginFrame(touches: TouchEvents): void {
		this.hover = undefined;
		this.#hudIndex = 0;
		this.#touchIndex = 0;
		this.#touchCount = touches.count;
		if (this.#touchCount > 0) {
			if (this.#touchRow) {
				touches.getInto(0, this.#touchRow);
			} else {
				this.#touchRow = touches.get(0);
			}
		}
	}

	/** Apply touch and HUD commands captured before the next mouse event. */
	public flushBefore(
		sequence: number,
		touches: TouchEvents,
		view: CameraCommands,
		rect: DOMRect,
		orbit: boolean
	): void {
		const touch = this.#touchRow;
		const actions = this.cameraActions;
		while (touch && this.#touchIndex < this.#touchCount && touch.sequence < sequence) {
			while (this.#hudIndex < actions.length && actions[this.#hudIndex].sequence < touch.sequence) {
				this.gesture.flush(view, rect);
				view.emit(actions[this.#hudIndex++]);
			}
			this.hover = undefined;
			this.gesture.handle(view, rect, orbit, touch.kind, touch.id, touch.x, touch.y);
			if (++this.#touchIndex < this.#touchCount) {
				touches.getInto(this.#touchIndex, touch);
			}
		}
		if (this.#touchCount) {
			this.gesture.flush(view, rect);
		}
		while (this.#hudIndex < actions.length && actions[this.#hudIndex].sequence < sequence) {
			view.emit(actions[this.#hudIndex++]);
		}
	}

	#setEdge(x: number, y: number): void {
		if (x !== this.#edgeX || y !== this.#edgeY) {
			this.#edgeX = x;
			this.#edgeY = y;
			this.#edgeChanged = true;
		}
	}
}

export const BrowserControls = resource(() => new BrowserControlState(), { mainThreadOnly: true });

/** Release the frame loop and all DOM bindings, including partially initialized sessions. */
export const disposeBrowserControls = system([write(BrowserControls)], (input) => {
	input.session.abort();
	input.resize?.disconnect();
	input.resize = undefined;
	input.canvas = undefined;
});

/** Preserve the order of map commands relative to mouse and touch input captured in the same frame. */
export const queueCameraAction = (world: World, action: CameraAction, x = 0, y = 0): void => {
	const nextSequence = world.resources.get(InputEventSequence);
	const { cameraActions } = world.resources.get(BrowserControls);
	cameraActions.push({ action, x, y, sequence: nextSequence() });
};

/** Merge mouse, touch and HUD camera actions using the world's capture sequence. */
export const applyBrowserInput = system(
	[
		read(MouseInputEvent),
		read(TouchInputEvent),
		read(Battlefield),
		read(BuildResult),
		write(BrowserControls),
		write(CameraInput),
		write(ShadowSettings3)
	],
	(mouse, touches, battlefield, placement, input, view, shadows) => {
		const canvas = input.canvas;
		if (canvas === undefined) {
			return;
		}
		if (input.shadows !== undefined) {
			shadows.enabled = input.shadows;
			input.shadows = undefined;
		}

		input.publishEdge(view);
		const actions = input.cameraActions;
		if (mouse.count === 0 && touches.count === 0) {
			for (const action of actions) {
				view.emit(action);
			}
			actions.length = 0;
			return;
		}

		const rect = canvas.getBoundingClientRect();
		const placing = placement.mode !== 0;
		const layout = battlefield.camera;
		let hoverX = 0;
		let hoverY = 0;
		input.beginFrame(touches);

		for (const [count, columns] of mouse) {
			// The mouse event schema uses only numeric columns.
			const events = columns as MouseColumns;
			for (let row = 0; row < count; row++) {
				if (input.hasPendingActions) {
					input.flushBefore(events.sequence[row], touches, view, rect, layout.orbit);
				}
				switch (events.kind[row]) {
					case MouseEventKind.Pressed:
						if (input.heldButtons === 0) {
							input.dragging = false;
							input.downX = events.x[row];
							input.downY = events.y[row];
						}
						input.heldButtons |= 1 << events.button[row];
						break;
					case MouseEventKind.Released: {
						const wasHeld = input.heldButtons !== 0;
						input.heldButtons &= ~(1 << events.button[row]);
						if (
							wasHeld &&
							!input.dragging &&
							input.heldButtons === 0 &&
							Math.hypot(events.x[row] - input.downX, events.y[row] - input.downY) <= CLICK_RADIUS
						) {
							input.hover = undefined;
							emitPointer(view, rect, CameraAction.Click, events.x[row], events.y[row]);
						}
						break;
					}
					case MouseEventKind.Moved: {
						if (input.heldButtons !== 0) {
							input.hover = undefined;
							const dx = input.dragging ? events.deltaX[row] : events.x[row] - input.downX;
							const dy = input.dragging ? events.deltaY[row] : events.y[row] - input.downY;
							if (!input.dragging && Math.hypot(dx, dy) <= CLICK_RADIUS) {
								break;
							}
							input.dragging = true;
							if (layout.orbit && !hasModifier(events.modifiers[row], InputModifier.Shift)) {
								view.emit({ action: CameraAction.Orbit, x: dx, y: dy });
							} else {
								emitPan(view, rect, events.x[row], events.y[row], dx, dy);
							}
						} else if (input.scrolling) {
							input.hover = undefined;
						} else if (placing) {
							input.hover = CameraAction.Hover;
							hoverX = events.x[row];
							hoverY = events.y[row];
						}
						break;
					}
					case MouseEventKind.Scrolled:
						input.hover = undefined;
						view.emit({
							action: CameraAction.Zoom,
							x: events.deltaY[row],
							aspect: rect.width / rect.height
						});
						break;
					case MouseEventKind.LeftTarget:
					case MouseEventKind.Canceled:
						if (events.kind[row] === MouseEventKind.Canceled) {
							input.heldButtons = 0;
						}
						if (placing) {
							input.hover = CameraAction.Leave;
						}
						break;
				}
			}
		}

		input.flushBefore(Infinity, touches, view, rect, layout.orbit);
		actions.length = 0;
		if (input.hover === CameraAction.Hover) {
			emitPointer(view, rect, input.hover, hoverX, hoverY);
		} else if (input.hover === CameraAction.Leave) {
			view.emit({ action: input.hover });
		}
	}
)
	.forceOnMainThread()
	.before(updatePause);
