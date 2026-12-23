import { alignUp, assert } from '@dark-star/misc';
import { ComponentStorageType, isDataComponent, isPairComponent } from '@dark-star/entities';
import type { Component, ComponentWriteData } from '@dark-star/entities';
import { alignmentOf, createMutableSchemaViewClassAoS, createReadonlySchemaViewClassAoS, sizeOf } from '@dark-star/schema';
import type { MutableSchemaViewAoS, ReadonlySchemaViewAoS, Schema, SchemaViewConstructorAoS } from '@dark-star/schema';

import { MAX_COMMAND_BYTES } from './command-types';

/**
 * @internal
 *
 * Default shared payload page size in bytes. Oversized values can use a dedicated page.
 */
const PAGE_BYTES = 16 * 1024;
/**
 * @internal
 *
 * Sentinel address for a command with no component write payload.
 */
export const NO_PAYLOAD = -1;

/**
 * @internal
 *
 * Pairs payload storage with a DataView used by the packet codec.
 *
 * @typeParam T - Backing buffer type used for the storage.
 */
export class PayloadBuffer<T extends ArrayBufferLike> {
	/**
	 * Backing memory for the data being read or written.
	 */
	readonly buffer: T;
	/**
	 * Byte-addressable view used to read and write the backing buffer.
	 */
	readonly view: DataView;
	/**
	 * The byte count or view of the backing data.
	 */
	readonly bytes: Uint8Array;

	/**
	 * Creates a payload view over the supplied backing buffer.
	 *
	 * @param buffer - Backing buffer to read or write.
	 */
	constructor(buffer: T) {
		this.buffer = buffer;
		this.view = new DataView(buffer);
		this.bytes = new Uint8Array(buffer);
	}
}

/**
 * @internal
 *
 * Mutable AoS view reused to encode component field values.
 */
export type PayloadView = MutableSchemaViewAoS<Schema>;

/**
 * @internal
 *
 * Cached field order, presence mask size, and read/write views for an encoded component
 * payload.
 */
type Layout = {
	/**
	 * Component field names in the order used by the payload presence mask.
	 */
	readonly fields: readonly string[];
	/**
	 * Size of the active storage or range.
	 */
	readonly size: number;
	/**
	 * Bytes reserved for the presence mask before the encoded field data.
	 */
	readonly maskBytes: number;
	/**
	 * Byte alignment required by the component's encoded view.
	 */
	readonly alignment: number;
	/**
	 * Schema view constructor used to create the reader and writer for this layout.
	 */
	readonly View: SchemaViewConstructorAoS<Schema, false>;
	/**
	 * Reusable mutable view used to write partial component data.
	 */
	readonly writer: PayloadView;
	/**
	 * Reusable read-only view used to decode partial component data.
	 */
	readonly reader: ReadonlySchemaViewAoS<Schema>;
};

/**
 * @internal
 *
 * Shared payload pages indexed after the packet header.
 */
type PageList = PayloadBuffer<SharedArrayBuffer>[];

/**
 * @internal
 *
 * Encodes optional component values into the shared payload pages of one command packet.
 */
export class CommandPayloadWriter {
	/**
	 * @private
	 *
	 * Page storage or the subset selected by this operation.
	 */
	readonly #pages: PageList;
	/**
	 * @private
	 *
	 * Empty DataView used before binding the writer to a payload page.
	 */
	readonly #emptyView: DataView;
	/**
	 * @private
	 *
	 * Number of currently active shared payload pages in this packet.
	 */
	#pageCount = 0;
	/**
	 * @private
	 *
	 * Starting position within the backing data.
	 */
	#offset = PAGE_BYTES;

	/**
	 * Starts a packet writer with reusable or new pages and an empty schema view.
	 *
	 * @param pages - Storage for encoded fields.
	 * @param emptyView - Fallback view used when an empty payload is needed.
	 */
	constructor(pages: PageList, emptyView: DataView) {
		this.#pages = pages;
		this.#emptyView = emptyView;
	}

	/**
	 * Encodes the provided fields using the component layout and stores their presence mask.
	 *
	 * @param layout - Encoded schema layout for this component.
	 * @param data - Partial fields supplied by the command.
	 * @returns Packed address of the payload in the packet pages.
	 */
	public write(layout: Layout, data: ComponentWriteData<any>): number {
		const size = layout.size + layout.maskBytes;
		let offset = alignUp(this.#offset, layout.alignment);
		let page = this.#pages[this.#pageCount - 1];
		if (!page || offset + size > PAGE_BYTES) {
			offset = 0;
			page = this.#pages[this.#pageCount];
			if (!page || page.buffer.byteLength < size) {
				page = new PayloadBuffer(new SharedArrayBuffer(Math.max(PAGE_BYTES, size)));
				this.#pages[this.#pageCount] = page;
			}
			this.#pageCount++;
		}

		const address = (this.#pageCount - 1) * PAGE_BYTES + offset;
		assert(address <= MAX_COMMAND_BYTES, 'Worker command payload exceeds the supported address range');

		const mask = offset + layout.size;
		const { writer, fields } = layout;
		page.bytes.fill(0, mask, mask + layout.maskBytes);
		writer.__view = page.view;
		writer.__offset = offset;
		try {
			for (let i = 0; i < fields.length; i++) {
				const key = fields[i];
				const value = (data as Record<string, unknown>)[key];
				if (value !== undefined) {
					writer[key] = value;
					page.bytes[mask + (i >>> 3)] |= 1 << (i & 7);
				}
			}
		} finally {
			writer.__view = this.#emptyView;
		}

		this.#offset = offset + size;

		return address;
	}

	/**
	 * Appends the active encoded payload pages to the packet header.
	 *
	 * @param packet - Packet array to append buffers to.
	 */
	public appendBuffers(packet: SharedArrayBuffer[]): void {
		for (let i = 0; i < this.#pageCount; i++) {
			packet.push(this.#pages[i].buffer);
		}
	}
}

/**
 * @internal
 *
 * Caches component payload layouts and manages encoding and decoding of sparse field writes.
 */
export class CommandPayloadCodec {
	/**
	 * Zero-length DataView used to unbind cached payload views.
	 */
	public readonly emptyView = new DataView(new ArrayBuffer(0));
	/**
	 * @private
	 *
	 * Weak cache of component encoding layouts. Null records a descriptor with no encodable data.
	 */
	#layouts = new WeakMap<Component, Layout | null>();
	/**
	 * @private
	 *
	 * Page storage or the subset selected by this operation.
	 */
	readonly #pages: PageList = [];

	/**
	 * Creates a writer backed by fresh or reusable payload pages.
	 *
	 * @param reusePages - Whether pages from the preceding use are safe to reuse.
	 * @returns A writer for the current packet.
	 */
	public createWriter(reusePages: boolean): CommandPayloadWriter {
		return new CommandPayloadWriter(reusePages ? this.#pages : [], this.emptyView);
	}

	/**
	 * Gets the wire layout for a data-bearing component.
	 *
	 * @param component - Component descriptor or the registered ID where supported.
	 * @returns The cached encoding layout, or null for a component without data.
	 */
	public layout(component: Component): Layout | null {
		const descriptor = isPairComponent(component) ? component.dataComponent ?? component : component;
		const cached = this.#layouts.get(descriptor);
		if (cached !== undefined) {
			return cached;
		}

		let layout: Layout | null = null;
		if (isDataComponent(component) && component.storage !== ComponentStorageType.Entity) {
			const schema: Schema = component.schema;
			const fields: string[] = [];
			for (const key in schema) {
				fields.push(key);
			}

			if (fields.length > 0) {
				const View = createMutableSchemaViewClassAoS(schema);
				const Reader = createReadonlySchemaViewClassAoS(schema);
				layout = {
					fields,
					size: sizeOf(schema),
					maskBytes: Math.ceil(fields.length / 8),
					alignment: alignmentOf(schema),
					View,
					writer: new View(this.emptyView),
					reader: new Reader(this.emptyView)
				};
			}
		}

		this.#layouts.set(descriptor, layout);

		return layout;
	}

	/**
	 * Reads partial fields from a packet location using the cached schema layout.
	 *
	 * @param layout - Wire layout of the component.
	 * @param pages - Views over the received payload buffers.
	 * @param address - Packed page and byte offset of the encoded values.
	 * @returns Decoded fields supplied by the original command.
	 */
	public read(layout: Layout, pages: readonly (DataView | undefined)[], address: number): ComponentWriteData<any> {
		assert(address >= 0, 'Invalid worker command payload address');

		// Index zero is the packet header. Oversized payloads occupy a page at offset zero.
		const page = Math.floor(address / PAGE_BYTES) + 1;
		const offset = address % PAGE_BYTES;
		const view = pages[page];
		const mask = offset + layout.size;
		assert(view && mask + layout.maskBytes <= view.byteLength, 'Worker command payload is truncated');

		const data: Record<string, unknown> = Object.create(null);
		const { reader, fields } = layout;
		reader.__view = view;
		reader.__offset = offset;
		try {
			for (let i = 0; i < fields.length; i++) {
				if (view.getUint8(mask + (i >>> 3)) & (1 << (i & 7))) {
					const key = fields[i];
					data[key] = reader[key];
				}
			}
		} finally {
			reader.__view = this.emptyView;
		}

		return data as ComponentWriteData<any>;
	}

	/**
	 * Drops cached layouts and reusable payload storage.
	 */
	public dispose(): void {
		this.#pages.length = 0;
		this.#layouts = new WeakMap();
	}
}
