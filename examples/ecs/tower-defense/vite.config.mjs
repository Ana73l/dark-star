import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import solid from 'vite-plugin-solid';

const server = {
	host: '127.0.0.1',
	port: Number(process.env.ECS_SHOWCASE_PORT ?? 4174),
	strictPort: true,
	headers: {
		'Cross-Origin-Opener-Policy': 'same-origin',
		'Cross-Origin-Embedder-Policy': 'require-corp',
		'Cross-Origin-Resource-Policy': 'same-origin'
	}
};

export default defineConfig({
	plugins: [solid()],
	base: './',
	// Keep the shared font license in the shipped HUD stylesheet.
	esbuild: { legalComments: 'inline' },
	build: {
		target: 'es2022',
		// Preserve file extensions for the asset manager, even for small props.
		assetsInlineLimit: file => file.endsWith('.glb') ? false : undefined,
		rollupOptions: {
			input: {
				app: fileURLToPath(new URL('./index.html', import.meta.url)),
				bootstrap: fileURLToPath(new URL('./src/bootstrap.ts', import.meta.url))
			},
			// The module at the bootstrap's import.meta.url must export the builder.
			preserveEntrySignatures: 'allow-extension'
		}
	},
	server,
	preview: server
});
