import { glob, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { visit } from 'unist-util-visit';

const repository = 'https://github.com/Ana73l/dark-star';
const blobRoot = `${repository}/blob/master/`;
const workspace = new URL('../../', import.meta.url);
const docs = new URL('./src/content/docs/', import.meta.url);
const generatedGuides = new URL('guides/', docs);
const languageTabs = /^<!-- language-tabs -->\r?\n\r?\n#### JavaScript\r?\n([\s\S]*?)^#### TypeScript\r?\n([\s\S]*?)^<!-- \/language-tabs -->\r?$/gm;
const installCommands = /^```sh\r?\nnpm install (.+)\r?\n```\r?\n\r?\n```sh\r?\npnpm add \1\r?\n```\r?$/gm;

export const systemParameterPages = [
	'query-selectors',
	'entity-lookup',
	'singletons',
	'system-state',
	'system-local',
	'resources',
	'resource-partitions',
	'event-streams',
	'entity-commands',
	'world',
	'dedicated-threads',
	'custom-parameters',
];

export const packageDocs = [
	{
		name: 'ecs',
		entry: 'getting-started',
		pages: [
			'entities', 'components', 'systems', 'queries', 'world', 'archetypes', 'resources', 'threading', 'relationships', 'commands', 'events', 'plugins',
			'systems/phases', 'systems/reactive', 'systems/parameters',
			...systemParameterPages.map((page) => `systems/parameters/${page}`),
		],
	},
	{ name: 'assets', pages: ['renderers'] },
	{ name: 'entities', pages: ['components', 'archetypes', 'registry', 'relationships', 'queries', 'entity-ids'] },
	{ name: 'schema', pages: ['Fields', 'AoS', 'SoA', 'AlignmentAndSize'] },
	{ name: 'threads', pages: ['ThreadHandle', 'ThreadPool', 'Transfers', 'Errors', 'Runtime'] },
	{ name: 'web-worker', pages: ['messaging', 'runtime'] },
];

const sources = new Map();

for (const { name, entry = 'Docs', pages } of packageDocs) {
	sources.set(`packages/${name}/docs/${entry}.md`, `guides/${name}`);
	for (const page of pages) {
		sources.set(`packages/${name}/docs/${page}.md`, `guides/${name}/${page.toLowerCase()}`);
	}
}

const guideSources = new Map(Array.from(sources, ([source, route]) => [route, source]));

async function writeGuide(source, route) {
	const markdown = await readFile(new URL(source, workspace), 'utf8');
	const heading = /^# (.+)\r?\n/.exec(markdown);
	if (!heading) {
		throw new Error(`Expected a top-level heading in ${source}`);
	}

	const title = JSON.stringify(heading[1].trim());
	const editUrl = JSON.stringify(`${repository}/edit/master/${source}`);
	// The homepage reads the movement marker from the source Markdown.
	const body = markdown.slice(heading[0].length).replace(/^<!-- movement-example -->\r?\n/m, '');
	const tabbedBody = body.replace(languageTabs, (_, javascript, typescript) => {
		const panels = [
			`<TabItem label="JavaScript">\n\n${javascript.trim()}\n\n</TabItem>`,
			`<TabItem label="TypeScript">\n\n${typescript.trim()}\n\n</TabItem>`,
		];
		return `<Tabs syncKey="example-language">\n${panels.join('\n')}\n</Tabs>`;
	});
	const imports = [];
	if (tabbedBody !== body) {
		imports.push("import { Tabs, TabItem } from '@astrojs/starlight/components';");
	}

	// Keep the generated path stable when an edit adds or removes language tabs.
	const output = new URL(`${route}.mdx`, docs);
	const installTabbedBody = tabbedBody.replace(installCommands, (_, packages) =>
		`<InstallTabs packages={${JSON.stringify(packages)}} />`
	);
	if (installTabbedBody !== tabbedBody) {
		const component = new URL('./src/components/InstallTabs.astro', import.meta.url);
		const path = relative(dirname(fileURLToPath(output)), fileURLToPath(component)).split(sep).join('/');
		imports.push(`import InstallTabs from ${JSON.stringify(path)};`);
	}

	await mkdir(dirname(fileURLToPath(output)), { recursive: true });
	await writeFile(output, `---\ntitle: ${title}\neditUrl: ${editUrl}\n---\n\n${imports.join('\n')}\n${installTabbedBody}`);
}

export function prepareGuides() {
	return {
		name: 'package-guides',
		hooks: {
			async 'astro:config:setup'({ command, logger, updateConfig }) {
				if (command === 'preview') {
					return;
				}

				if (command === 'dev') {
					const inputs = new Map(Array.from(sources, ([source, route]) => [
						fileURLToPath(new URL(source, workspace)),
						[source, route],
					]));

					updateConfig({
						vite: {
							plugins: [
								{
									name: 'watch-package-guides',
									configureServer(server) {
										let pending = Promise.resolve();
										server.watcher.add([...inputs.keys()]);
										server.watcher.on('change', (file) => {
											const entry = inputs.get(resolve(file));
											if (entry) {
												pending = pending.then(() => writeGuide(...entry)).catch((error) => {
													logger.error(String(error));
												});
											}
										});
									},
								},
							],
						},
					});
				}

				// Remove obsolete guides without unlinking active entries in a running dev server.
				const directory = fileURLToPath(generatedGuides);
				for await (const file of glob('**/*.{md,mdx}', { cwd: directory })) {
					const route = `guides/${file.split(sep).join('/')}`.replace(/\.mdx$/, '');
					if (!guideSources.has(route)) {
						await rm(resolve(directory, file), { force: true });
					}
				}
				await Promise.all(Array.from(sources, ([source, route]) => writeGuide(source, route)));
			},
		},
	};
}

export function linkPackageDocs({ site, base }) {
	const published = `${site}${base}/`;

	return (tree, file) => {
		const route = relative(fileURLToPath(docs), file.path).split(sep).join('/').replace(/\.mdx?$/, '');
		const source = guideSources.get(route);

		visit(tree, ['link', 'definition'], (node) => {
			let url = node.url;
			if (url.startsWith(published)) {
				node.url = url.slice(site.length);
				return;
			}

			if (url.startsWith(blobRoot)) {
				url = url.slice(blobRoot.length);
			} else if (source && /^(?:\.\.?\/)?[^:/?#]+(?:\/[^:/?#]+)*\.md(?:#.*)?$/i.test(url)) {
				url = posix.join(posix.dirname(source), url);
			} else {
				return;
			}

			const [path, fragment] = url.split('#');
			const target = sources.get(path);
			const suffix = fragment ? `#${fragment}` : '';

			node.url = target ? `${base}/${target}/${suffix}` : `${blobRoot}${url}`;
		});
	};
}

export function wrapDocTables() {
	return (tree) => {
		visit(tree, { type: 'element', tagName: 'table' }, (table, index, parent) => {
			parent.children[index] = {
				type: 'element',
				tagName: 'div',
				properties: { className: ['docs-table'] },
				children: [table],
			};
			return index + 1;
		});
	};
}
