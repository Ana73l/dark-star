import type { EventStreamWriter } from '@dark-star/ecs';
import { TouchEventKind } from '@dark-star/input';

import { CameraAction, type CameraInput } from '../scene/camera-input.event';

type ViewCommands = EventStreamWriter<typeof CameraInput.schema>;

/** Allow a small amount of finger motion while tapping a grid cell. */
const TAP_RADIUS = 10;
/** Ignore scale changes when the contacts cross or nearly coincide. */
const MIN_PINCH_SPAN = 8;

/** Convert a pointer position from viewport CSS pixels to the canvas's clip coordinates. */
export const emitPointer = (
    events: ViewCommands,
    rect: DOMRect,
    action: number,
    x: number,
    y: number
): void => {
    events.emit({
        action,
        x: ((x - rect.left) / rect.width) * 2 - 1,
        y: 1 - ((y - rect.top) / rect.height) * 2,
        aspect: rect.width / rect.height,
        height: rect.height
    });
};

/** Send a drag and its endpoint together so zoom and translation share one ground anchor. */
export const emitPan = (
    events: ViewCommands,
    rect: DOMRect,
    x: number,
    y: number,
    deltaX: number,
    deltaY: number,
    scale = 1
): void => {
    events.emit({
        action: CameraAction.Pan,
        x: deltaX,
        y: deltaY,
        anchorX: ((x - rect.left) / rect.width) * 2 - 1,
        anchorY: 1 - ((y - rect.top) / rect.height) * 2,
        aspect: rect.width / rect.height,
        height: rect.height,
        scale
    });
};

/**
 * Turns ordered finger transitions into camera commands for one game world.
 *
 * @remarks
 * Only an uninterrupted single contact can select or buy a tower. After a
 * pinch, cancellation or third contact, wait for every finger to lift before
 * accepting a new gesture. This keeps the remaining finger from starting a
 * drag or spending gold when a two-finger gesture ends.
 */
export class TouchGesture {
    #count = 0;
    #firstId = 0;
    #firstX = 0;
    #firstY = 0;
    #secondX = 0;
    #secondY = 0;
    #dragging = false;
    #interrupted = false;

    /** Previous midpoint and separation, measured in viewport CSS pixels. */
    #centerX = 0;
    #centerY = 0;
    #span = 0;

    /** Consume a single record, including taps that start and end between ticks. */
    public handle(
        events: ViewCommands,
        rect: DOMRect,
        orbit: boolean,
        kind: number,
        id: number,
        x: number,
        y: number
    ): void {
        if (kind === TouchEventKind.Pressed) {
            this.#count++;
            if (this.#count === 1) {
                this.#firstId = id;
                this.#firstX = x;
                this.#firstY = y;
                this.#dragging = false;
                this.#interrupted = false;
            } else if (this.#count === 2) {
                this.#secondX = x;
                this.#secondY = y;
                this.#centerX = (this.#firstX + x) / 2;
                this.#centerY = (this.#firstY + y) / 2;
                this.#span = Math.hypot(this.#firstX - x, this.#firstY - y);
            } else {
                this.#interrupted = true;
            }
            return;
        }

        if (kind === TouchEventKind.Released || kind === TouchEventKind.Canceled) {
            if (!this.#interrupted && kind === TouchEventKind.Released) {
                if (this.#count === 2) {
                    this.flush(events, rect);
                } else if (
                    !this.#dragging &&
                    Math.hypot(x - this.#firstX, y - this.#firstY) <= TAP_RADIUS
                ) {
                    emitPointer(events, rect, CameraAction.Click, x, y);
                }
            }
            this.#count--;
            this.#interrupted = true;
            return;
        }

        if (this.#interrupted) {
            return;
        }
        if (this.#count === 1) {
            const dx = x - this.#firstX;
            const dy = y - this.#firstY;
            if (!this.#dragging && Math.hypot(dx, dy) <= TAP_RADIUS) {
                return;
            }

            this.#dragging = true;
            if (orbit) {
                events.emit({ action: CameraAction.Orbit, x: dx, y: dy });
            } else {
                emitPan(events, rect, x, y, dx, dy);
            }
        }

        if (id === this.#firstId) {
            this.#firstX = x;
            this.#firstY = y;
        } else {
            this.#secondX = x;
            this.#secondY = y;
        }
    }

    /**
     * Combine both fingers' latest positions before applying the zoom limit.
     * Moving two fingers together must pan without a temporary zoom between
     * the separate browser events for each finger.
     */
    public flush(events: ViewCommands, rect: DOMRect): void {
        if (this.#count !== 2 || this.#interrupted) {
            return;
        }

        const x = (this.#firstX + this.#secondX) / 2;
        const y = (this.#firstY + this.#secondY) / 2;
        const span = Math.hypot(this.#firstX - this.#secondX, this.#firstY - this.#secondY);
        const scale = Math.min(span, this.#span) >= MIN_PINCH_SPAN ? this.#span / span : 1;
        const dx = x - this.#centerX;
        const dy = y - this.#centerY;
        if (dx || dy || scale !== 1) {
            emitPan(events, rect, x, y, dx, dy, scale);
        }
        this.#centerX = x;
        this.#centerY = y;
        this.#span = span;
    }
}
