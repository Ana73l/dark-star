import { readFile } from 'node:fs/promises';
import { beforeEach, expect, vi } from 'vitest';

const PNG_SIGNATURE = 0x89504e47;
const PNG_WIDTH_OFFSET = 16;
const PNG_HEIGHT_OFFSET = 20;

/** Serve the same local GLB and PNG assets as Vite in Node's headless world. */
beforeEach(() => {
	const directory = new URL('../assets/', import.meta.url);

	// No GPU is present in these tests. Check the PNG header and expose its actual dimensions.
	vi.stubGlobal('createImageBitmap', async (blob: Blob) => {
		const header = new DataView(await blob.arrayBuffer());
		expect(header.getUint32(0)).toBe(PNG_SIGNATURE);

		return {
			width: header.getUint32(PNG_WIDTH_OFFSET),
			height: header.getUint32(PNG_HEIGHT_OFFSET),
			close() {}
		};
	});

	vi.stubGlobal('fetch', async (url: URL) => {
		if (!url.href.startsWith(directory.href)) {
			return new Response(null, { status: 404 });
		}

		return new Response(await readFile(url));
	});

	return () => vi.unstubAllGlobals();
});
