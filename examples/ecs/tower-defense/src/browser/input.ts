import { read, resource, system, write, type World } from '@dark-star/ecs';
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

type MouseColumns = Record<keyof typeof MouseInputEvent.schema, ArrayLike<number>>;

class BrowserControlState {
    readonly session = new AbortController();
    resize?: ResizeObserver;
    canvas?: HTMLCanvasElement;
    readonly cameraActions: { action: number; x: number; y: number; sequence: number }[] = [];
    shadows?: boolean;
    readonly gesture = new TouchGesture();
    touchRow?: ReturnType<typeof TouchInputEvent.createReadonlyInstance>;
    heldButtons = 0;
    dragging = false;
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
    input.canvas = undefined;
});

/** Preserve the order of map commands relative to mouse and touch input captured in the same frame. */
export const queueCameraAction = (world: World, action: CameraAction, x = 0, y = 0): void => {
    const nextSequence = world.resources.get(InputEventSequence);
    const { cameraActions } = world.resources.get(BrowserControls);
    cameraActions.push({ action, x, y, sequence: nextSequence() });
};

const edgeStrength = (position: number, size: number): number =>
    Math.max(0, 1 - (size - position) / EDGE_SCROLL_MARGIN) -
    Math.max(0, 1 - position / EDGE_SCROLL_MARGIN);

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
        let hudAction = 0;
        let edgeChanged = false;
        let hover: number | undefined;
        let hoverX = 0;
        let hoverY = 0;
        const layout = battlefield.camera;
        const gesture = input.gesture;
        const touchCount = touches.count;
        let touchIndex = 0;
        if (touchCount > 0) {
            if (input.touchRow) {
                touches.getInto(0, input.touchRow);
            } else {
                input.touchRow = touches.get(0);
            }
        }

        // Mouse movement can be frequent. Keep its batch loop and advance a
        // single reusable touch view only when the next finger event is due.
        const flushBefore = (sequence: number): void => {
            const touch = input.touchRow;
            while (touch && touchIndex < touchCount && touch.sequence < sequence) {
                while (hudAction < actions.length && actions[hudAction].sequence < touch.sequence) {
                    gesture.flush(view, rect);
                    view.emit(actions[hudAction++]);
                }
                hover = undefined;
                if (input.edgeX || input.edgeY) {
                    input.edgeX = input.edgeY = 0;
                    edgeChanged = true;
                }
                gesture.handle(view, rect, layout.orbit, touch.kind, touch.id, touch.x, touch.y);
                if (++touchIndex < touchCount) {
                    touches.getInto(touchIndex, touch);
                }
            }
            if (touchCount) {
                gesture.flush(view, rect);
            }
            while (hudAction < actions.length && actions[hudAction].sequence < sequence) {
                view.emit(actions[hudAction++]);
            }
        };

        for (const [count, columns] of mouse) {
            // The mouse event schema uses only numeric columns.
            const { kind, button, x, y, deltaX, deltaY, modifiers, sequence } =
                columns as MouseColumns;
            for (let row = 0; row < count; row++) {
                if (touchIndex < touchCount || hudAction < actions.length) {
                    flushBefore(sequence[row]);
                }
                switch (kind[row]) {
                    case MouseEventKind.Pressed:
                        if (input.heldButtons === 0) {
                            input.dragging = false;
                            input.downX = x[row];
                            input.downY = y[row];
                        }
                        input.heldButtons |= 1 << button[row];
                        break;
                    case MouseEventKind.Released: {
                        const wasHeld = input.heldButtons !== 0;
                        input.heldButtons &= ~(1 << button[row]);
                        if (
                            wasHeld &&
                            !input.dragging &&
                            input.heldButtons === 0 &&
                            Math.hypot(x[row] - input.downX, y[row] - input.downY) <= CLICK_RADIUS
                        ) {
                            hover = undefined;
                            emitPointer(view, rect, CameraAction.Click, x[row], y[row]);
                        }
                        break;
                    }
                    case MouseEventKind.Moved: {
                        const localX = x[row] - rect.left;
                        const localY = y[row] - rect.top;
                        const inside =
                            layout.edgeScroll &&
                            !input.heldButtons &&
                            localX >= 0 &&
                            localX <= rect.width &&
                            localY >= 0 &&
                            localY <= rect.height;
                        const edgeX = inside ? edgeStrength(localX, rect.width) : 0;
                        const edgeY = inside ? edgeStrength(localY, rect.height) : 0;
                        if (edgeX !== input.edgeX || edgeY !== input.edgeY) {
                            input.edgeX = edgeX;
                            input.edgeY = edgeY;
                            edgeChanged = true;
                        }
                        if (input.heldButtons !== 0) {
                            hover = undefined;
                            const dx = input.dragging ? deltaX[row] : x[row] - input.downX;
                            const dy = input.dragging ? deltaY[row] : y[row] - input.downY;
                            if (!input.dragging && Math.hypot(dx, dy) <= CLICK_RADIUS) {
                                break;
                            }
                            input.dragging = true;
                            if (layout.orbit && !hasModifier(modifiers[row], InputModifier.Shift)) {
                                view.emit({ action: CameraAction.Orbit, x: dx, y: dy });
                            } else {
                                emitPan(view, rect, x[row], y[row], dx, dy);
                            }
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
                        view.emit({
                            action: CameraAction.Zoom,
                            x: deltaY[row],
                            aspect: rect.width / rect.height
                        });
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

        flushBefore(Infinity);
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
