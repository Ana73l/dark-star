import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

/**
 * Bundles once in memory and serves the entry and worker from the same origin.
 *
 * @param {number} port - Local port, or zero to let the OS choose a free one.
 * @returns A server handle and its URL once the listener is ready.
 */
export const serve = async (port = 4174) => {
	const worker = new URL('../../../packages/ecs/dist/esm/worker/ecs-worker-entry.js', import.meta.url);
	const [html, styles, workerSource, bundle] = await Promise.all([
		readFile(new URL('./index.html', import.meta.url)),
		readFile(new URL('./hud.css', import.meta.url)),
		readFile(worker),
		build({
			entryPoints: [fileURLToPath(new URL('./src/browser/main.ts', import.meta.url))],
			bundle: true,
			write: false,
			format: 'esm',
			platform: 'browser',
			target: 'es2022',
			plugins: [{
				name: 'ecs-worker-url',
				setup(builder) {
					builder.onLoad({ filter: /[\\/]ecs-worker-source\.mjs$/ }, () => ({
						contents: 'export const ecsWorkerSource = new URL("/ecs-worker.js", import.meta.url);'
					}));
				}
			}]
		})
	]);
	const javascript = 'text/javascript; charset=utf-8';
	const routes = new Map([
		['/', ['text/html; charset=utf-8', html]],
		['/hud.css', ['text/css; charset=utf-8', styles]],
		['/showcase.js', [javascript, bundle.outputFiles[0].contents]],
		['/ecs-worker.js', [javascript, workerSource]]
	]);
	const server = createServer((request, response) => {
		const path = request.url?.split('?', 1)[0];
		const route = routes.get(path);
		if (!route) {
			response.writeHead(path === '/favicon.ico' ? 204 : 404).end();
			return;
		}

		const [contentType, body] = route;
		response.writeHead(200, {
			'Content-Type': contentType,
			'Cross-Origin-Opener-Policy': 'same-origin',
			'Cross-Origin-Embedder-Policy': 'require-corp',
			'Cross-Origin-Resource-Policy': 'same-origin'
		}).end(body);
	});
	await new Promise((ready, reject) => server.once('error', reject).listen(port, '127.0.0.1', ready));

	return { server, url: `http://127.0.0.1:${server.address().port}` };
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const { url } = await serve(Number(process.env.ECS_SHOWCASE_PORT ?? 4174));
	console.log(`Tower Defense running at ${url}`);
}
