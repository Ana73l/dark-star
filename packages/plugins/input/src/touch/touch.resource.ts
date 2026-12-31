import {
	assert, bool, createMutableSchemaViewClassAoS, createReadonlySchemaViewClassAoS,
	f64, i32, resource, sizeOf, type DataFromSchema, type EventStreamWriter,
	type ResourceChanges, type ResourceLifecycle
} from '@dark-star/ecs';

import { allocateInputBuffer } from '../input-buffer';
import { InputEventSequence } from '../input-event-sequence.resource';
import { readModifiers } from '../input-modifier';

import { TouchEventKind, TouchInputEvent } from './touch-input.event';

type TouchInputRow = DataFromSchema<{
	-readonly [Field in keyof typeof TouchInputEvent.schema]: typeof TouchInputEvent.schema[Field];
}>;

/**
 * Read-only view of one active finger in the current touch snapshot.
 *
 * @remarks
 * Views refer to reusable slots. Keep the ID and call `touch.get(id)` on the
 * next tick to track a contact as other fingers arrive or lift. A browser
 * can reuse an ID once the previous contact ends.
 */
export interface TouchContact {
	/** Browser pointer ID for the lifetime of this contact. */
	readonly id: number;

	/** True on the first tick in which this contact is active. */
	readonly pressed: boolean;

	/** Latest horizontal position in viewport CSS pixels. */
	readonly x: number;

	/** Latest vertical position in viewport CSS pixels. */
	readonly y: number;

	/** Horizontal position of the initial press in viewport CSS pixels. */
	readonly startX: number;

	/** Vertical position of the initial press in viewport CSS pixels. */
	readonly startY: number;

	/** Horizontal displacement in CSS pixels since the previous publication or initial press. */
	readonly deltaX: number;

	/** Vertical displacement in CSS pixels since the previous publication or initial press. */
	readonly deltaY: number;

	/** Browser timestamp of the initial press, in milliseconds. */
	readonly startTime: number;
}

const contactSchema = {
	id: i32,
	pressed: bool,
	x: f64,
	y: f64,
	startX: f64,
	startY: f64,
	deltaX: f64,
	deltaY: f64,
	startTime: f64
};

const ContactReader = createReadonlySchemaViewClassAoS(contactSchema);
const ContactWriter = createMutableSchemaViewClassAoS(contactSchema);
const contactBytes = sizeOf(contactSchema);
/** Reserve an aligned header for the active count before the contact records. */
const headerBytes = Float64Array.BYTES_PER_ELEMENT;
/** Most surfaces fit in the initial allocation. Larger surfaces grow on demand. */
const initialCapacity = 10;

/**
 * Tracks active contacts on the main thread and publishes a dense array of
 * read-only contact views for the main world and its workers.
 */
class TouchState implements ResourceLifecycle, ResourceChanges<ArrayBufferLike> {
	readonly #nextSequence: () => number;
	/** Reusable payloads indexed in capture order. */
	readonly #pendingEvents: TouchInputRow[] = [];
	#pendingEventCount = 0;

	/** Active contacts occupy the front of the pool. Released slots are reused. */
	readonly #pending: DataFromSchema<typeof contactSchema>[] = [];
	#pendingCount = 0;
	#needsPublish = false;
	#detachListeners?: () => void;

	/** Published count and contact slots share a buffer with the main world's writer. */
	#count!: Uint32Array;
	#contacts!: TouchContact[];
	#writer!: InstanceType<typeof ContactWriter>;
	/** Only initialization and capacity changes require sending a buffer to workers. */
	#bufferChange?: ArrayBufferLike;

	constructor(nextSequence: () => number) {
		this.#nextSequence = nextSequence;
	}

	/** Number of fingers still touching the surface when input was published. */
	public get count(): number {
		return this.#count[0];
	}

	/**
	 * Reads an active contact by its position in this tick's snapshot.
	 *
	 * @param index - Integer from zero through `count - 1`.
	 * @returns A reusable view valid for this tick.
	 * @throws If the index is outside the active range.
	 */
	public at(index: number): TouchContact {
		assert(Number.isInteger(index) && index >= 0 && index < this.count, 'Touch index out of range');
		return this.#contacts[index];
	}

	/**
	 * Finds a finger by the ID reported in a touch event or earlier snapshot.
	 *
	 * @param id - Browser pointer ID to look up.
	 * @returns The active contact, or undefined after release or cancellation.
	 */
	public get(id: number): TouchContact | undefined {
		const count = this.count;
		for (let index = 0; index < count; index++) {
			const contact = this.#contacts[index];
			if (contact.id === id) {
				return contact;
			}
		}

		return undefined;
	}

	/**
	 * @internal
	 *
	 * Reserves the initial snapshot before any browser listeners are attached.
	 */
	public init(): void {
		this.#allocate(initialCapacity);
	}

	/**
	 * @internal
	 *
	 * Tracks touches that begin on the target. Each captured finger can leave
	 * the surface independently. An interruption cancels only the affected
	 * contact, while window blur cancels every remaining contact.
	 *
	 * @param element - Optional input surface. Defaults to the browser window.
	 */
	public attach(element?: HTMLElement): void {
		if (typeof window === 'undefined') {
			return;
		}

		this.#detachListeners?.();
		const view = window;
		const target: GlobalEventHandlers = element ?? view;

		const onPointerDown = (event: PointerEvent): void => {
			if (event.pointerType !== 'touch' || this.#find(event.pointerId) !== -1) {
				return;
			}

			if (element && event.isTrusted) {
				element.setPointerCapture(event.pointerId);
			}

			const index = this.#pendingCount++;
			const contact = this.#pending[index] ??= {
				id: 0, pressed: false, x: 0, y: 0, startX: 0, startY: 0, deltaX: 0, deltaY: 0, startTime: 0
			};

			contact.id = event.pointerId;
			contact.pressed = true;
			contact.x = contact.startX = event.clientX;
			contact.y = contact.startY = event.clientY;
			contact.deltaX = contact.deltaY = 0;
			contact.startTime = event.timeStamp;
			this.#queueEvent(TouchEventKind.Pressed, contact, event.timeStamp, readModifiers(event));
		};

		const onPointerMove = (event: PointerEvent): void => {
			if (event.pointerType !== 'touch') {
				return;
			}

			const index = this.#find(event.pointerId);
			if (index !== -1) {
				const contact = this.#pending[index];
				contact.deltaX += event.clientX - contact.x;
				contact.deltaY += event.clientY - contact.y;
				contact.x = event.clientX;
				contact.y = event.clientY;
				this.#queueEvent(TouchEventKind.Moved, contact, event.timeStamp, readModifiers(event));
			}
		};

		const onPointerUp = (event: PointerEvent): void => {
			if (event.pointerType !== 'touch') {
				return;
			}

			const index = this.#find(event.pointerId);
			if (index !== -1) {
				const contact = this.#remove(index);
				contact.x = event.clientX;
				contact.y = event.clientY;
				this.#queueEvent(TouchEventKind.Released, contact, event.timeStamp, readModifiers(event));
			}
		};

		const cancelContact = (event: PointerEvent): void => {
			if (event.pointerType !== 'touch') {
				return;
			}

			const index = this.#find(event.pointerId);
			if (index !== -1) {
				this.#queueEvent(TouchEventKind.Canceled, this.#remove(index), event.timeStamp, 0);
			}
		};

		const releaseContacts = (event?: Event): void => {
			while (this.#pendingCount > 0) {
				const contact = this.#pending[--this.#pendingCount];
				if (event) {
					this.#queueEvent(TouchEventKind.Canceled, contact, event.timeStamp, 0);
				}
				if (element?.hasPointerCapture?.(contact.id)) {
					element.releasePointerCapture(contact.id);
				}
			}
		};

		this.#detachListeners = () => {
			target.removeEventListener('pointerdown', onPointerDown);
			target.removeEventListener('pointermove', onPointerMove);
			target.removeEventListener('pointerup', onPointerUp);
			target.removeEventListener('pointercancel', cancelContact);
			element?.removeEventListener('lostpointercapture', cancelContact);
			view.removeEventListener('blur', releaseContacts);
			releaseContacts();
		};

		target.addEventListener('pointerdown', onPointerDown);
		target.addEventListener('pointermove', onPointerMove);
		target.addEventListener('pointerup', onPointerUp);
		target.addEventListener('pointercancel', cancelContact);
		element?.addEventListener('lostpointercapture', cancelContact);
		view.addEventListener('blur', releaseContacts);
	}

	/**
	 * @internal
	 *
	 * Transfers the latest buffer reference once per allocation. Subsequent
	 * publications update that shared snapshot in place.
	 */
	public drainChanges(): ArrayBufferLike | undefined {
		const buffer = this.#bufferChange;
		this.#bufferChange = undefined;
		return buffer;
	}

	/**
	 * @internal
	 *
	 * Binds the active count and one reusable view per snapshot slot.
	 *
	 * @param buffer - The main world's published contact buffer.
	 */
	public applyChanges(buffer: ArrayBufferLike): void {
		const view = new DataView(buffer);
		const capacity = (buffer.byteLength - headerBytes) / contactBytes;
		this.#count = new Uint32Array(buffer, 0, 1);
		this.#contacts = Array.from({ length: capacity }, (_, index) =>
			new ContactReader(view, headerBytes + index * contactBytes)
		);
	}

	/**
	 * @internal
	 *
	 * Releases pending captures and listener references without generating
	 * additional input during world disposal.
	 */
	public dispose(): void {
		this.#detachListeners?.();
		this.#detachListeners = undefined;
		this.#pending.length = 0;
		this.#pendingEvents.length = 0;
		this.#pendingEventCount = 0;
	}

	/**
	 * @internal
	 *
	 * Copies active fingers into the shared snapshot. A press or movement
	 * schedules another publication to clear those values on an idle tick.
	 * Growing only at publication keeps the current snapshot stable while
	 * browser events arrive between systems.
	 */
	public publish(): void {
		if (!this.#needsPublish) {
			return;
		}

		const count = this.#pendingCount;
		const capacity = this.#contacts.length;
		if (count > capacity) {
			this.#allocate(Math.max(count, capacity * 2));
		}

		this.#needsPublish = false;
		const writer = this.#writer;
		for (let index = 0; index < count; index++) {
			const contact = this.#pending[index];
			writer.__offset = headerBytes + index * contactBytes;
			writer.id = contact.id;
			writer.pressed = contact.pressed;
			writer.x = contact.x;
			writer.y = contact.y;
			writer.startX = contact.startX;
			writer.startY = contact.startY;
			writer.startTime = contact.startTime;
			writer.deltaX = contact.deltaX;
			writer.deltaY = contact.deltaY;

			if (contact.pressed || contact.deltaX !== 0 || contact.deltaY !== 0) {
				contact.pressed = false;
				contact.deltaX = contact.deltaY = 0;
				this.#needsPublish = true;
			}
		}

		this.#count[0] = count;
	}

	/**
	 * @internal
	 *
	 * Replaces the previous tick's records with all captured transitions,
	 * including those whose contact has already ended.
	 */
	public publishEvents(events: EventStreamWriter<typeof TouchInputEvent.schema>): void {
		events.clear();
		const pending = this.#pendingEvents;
		const count = this.#pendingEventCount;
		for (let index = 0; index < count; index++) {
			events.emit(pending[index]);
		}
		this.#pendingEventCount = 0;
	}

	/**
	 * @private
	 *
	 * Allocates the snapshot and retains a single writer in the main world.
	 */
	#allocate(capacity: number): void {
		const buffer = allocateInputBuffer(headerBytes + capacity * contactBytes);
		this.applyChanges(buffer);
		this.#writer = new ContactWriter(new DataView(buffer));
		this.#bufferChange = buffer;
	}

	/**
	 * @private
	 *
	 * Scans the small active set without allocating a pointer ID map.
	 */
	#find(id: number): number {
		const count = this.#pendingCount;
		for (let index = 0; index < count; index++) {
			if (this.#pending[index].id === id) {
				return index;
			}
		}

		return -1;
	}

	/**
	 * @private
	 *
	 * Fills a vacated slot with the last active contact and recycles the old record.
	 */
	#remove(index: number): DataFromSchema<typeof contactSchema> {
		const last = --this.#pendingCount;
		const contact = this.#pending[index];
		this.#pending[index] = this.#pending[last];
		this.#pending[last] = contact;
		return contact;
	}

	/**
	 * @private
	 *
	 * Copies the sample into a reusable row before the next browser event
	 * can change its coordinates or reuse the same contact slot.
	 */
	#queueEvent(kind: TouchEventKind, contact: TouchContact, timestamp: number, modifiers: number): void {
		const index = this.#pendingEventCount++;
		const row = this.#pendingEvents[index] ??= {
			kind: 0, id: 0, x: 0, y: 0, modifiers: 0, timestamp: 0, sequence: 0
		};

		row.kind = kind;
		row.id = contact.id;
		row.x = contact.x;
		row.y = contact.y;
		row.modifiers = modifiers;
		row.timestamp = timestamp;
		row.sequence = this.#nextSequence();
		this.#needsPublish = true;
	}
}

/**
 * Active fingers on the input surface at the start of this tick.
 *
 * @remarks
 * Install `BrowserTouch()` or `BrowserInput()` and declare `read(Touch)` on
 * main-thread or worker systems. Use {@link TouchInputEvent} for the full
 * sequence of transitions, including contacts that ended before publication.
 *
 * @inlineType TouchState
 */
export const Touch = resource(
	[InputEventSequence],
	(nextSequence) => new TouchState(nextSequence),
	{ mainThreadOnly: false }
);
