import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vite';

const resolvePath = (relativePath: string): string =>
	fileURLToPath(new URL(relativePath, import.meta.url));

export default defineConfig({
	resolve: {
		alias: {
			'@dark-star/schema': resolvePath('../../../packages/schema/src/index.ts'),
			'@dark-star/entities': resolvePath('../../../packages/entities/src/index.ts'),
			'@dark-star/threads': resolvePath('../../../packages/threads/src/index.ts'),
			'@dark-star/misc': resolvePath('../../../packages/misc/src/index.ts'),
			'@dark-star/web-worker': resolvePath('../../../packages/web-worker/src/index.ts')
		}
	},
	server: {
		headers: {
			'Cross-Origin-Opener-Policy': 'same-origin',
			'Cross-Origin-Embedder-Policy': 'require-corp'
		}
	}
});
