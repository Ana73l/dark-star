import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, cp, readFile, rm, writeFile } from 'node:fs/promises';

import { demos } from './demos.mjs';

const workspace = new URL('../../', import.meta.url);
const output = new URL('./public/demos/', import.meta.url);
const dev = process.argv.includes('--dev');

const slugs = new Set();
for (const { slug } of demos) {
	assert.match(slug, /^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Expected a lowercase example folder name');
	assert(!slugs.has(slug), `Duplicate example slug: ${slug}`);
	slugs.add(slug);
	await access(new URL(`./public/examples/${slug}.jpg`, import.meta.url));
}

if (!dev && demos.length) {
	// Let pnpm build shared workspace dependencies once, in dependency order.
	const filters = demos.flatMap(({ slug }) => ['--filter', `{./examples/ecs/${slug}}...`]);
	execFileSync(process.execPath, [process.env.npm_execpath, ...filters, 'run', 'build'], {
		cwd: workspace,
		stdio: 'inherit',
	});
}

// Astro serves public/ in development and copies it into the Pages artifact on build.
await rm(output, { recursive: true, force: true });
await cp(new URL('./demo-support/', import.meta.url), output, { recursive: true });

for (const { slug } of demos) {
	const source = new URL(`examples/ecs/${slug}/dist/`, workspace);
	const target = new URL(`${slug}/`, output);
	const html = await readFile(new URL('index.html', source), 'utf8').catch(error => {
		if (!dev || error.code !== 'ENOENT') {
			throw error;
		}
		console.warn(`Build ${slug} with pnpm docs:build to play it locally.`);
	});
	if (html === undefined) {
		continue;
	}

	// Gate the entry module in the published copy only. Its relative imports and
	// worker bootstrap URL must keep resolving inside the original Vite bundle.
	const entry = /<script type="module"[^>]* src="(\.\/[^"]+)"><\/script>/g;
	assert.equal(html.match(entry)?.length, 1, `Expected one relative Vite entry in ${slug}`);
	const page = html.replace(entry, '<script type="module" src="../launch.js" data-entry="$1"></script>');
	await cp(source, target, { recursive: true });
	await writeFile(new URL('index.html', target), page);
}
