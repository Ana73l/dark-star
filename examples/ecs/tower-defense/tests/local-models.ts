import { readFile } from 'node:fs/promises';
import { beforeEach, vi } from 'vitest';

/** Node fetch cannot open file URLs. Feed the renderer the same GLB bytes as Vite. */
beforeEach(() => {
	const directory = new URL('../assets/enemies/', import.meta.url);
	vi.stubGlobal('fetch', async (url: URL) => {
		if (!url.href.startsWith(directory.href)) {
			return new Response(null, { status: 404 });
		}

		return new Response(await readFile(url));
	});

	return () => vi.unstubAllGlobals();
});
