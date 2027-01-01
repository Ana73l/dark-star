import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import remarkGfm from 'remark-gfm';
import starlightTypeDoc, { typeDocSidebarGroup } from 'starlight-typedoc';

import { linkPackageDocs, packageDocs, prepareGuides, systemParameterPages, wrapDocTables } from './package-docs.mjs';

const site = 'https://ana73l.github.io';
const base = '/dark-star';
const pluginPackages = [
	'transforms2', 'transforms3',
	'geometry2', 'geometry3',
	'kinematics2', 'kinematics3',
	'graphics', 'input', 'spatial'
];

const guide = [
	{ label: 'Overview', slug: 'guides' },
	{ label: 'Getting started', slug: 'guides/ecs' },
	{
		label: 'Core concepts',
		items: [
			{ slug: 'guides/ecs/entities' },
			{ slug: 'guides/ecs/components' },
			{
				label: 'Systems',
				collapsed: true,
				items: [
					{ label: 'Overview', slug: 'guides/ecs/systems' },
					{ slug: 'guides/ecs/systems/phases' },
					{ slug: 'guides/ecs/systems/reactive' },
					{
						label: 'System parameters',
						collapsed: true,
						items: [
							{ label: 'Overview', slug: 'guides/ecs/systems/parameters' },
							...systemParameterPages.map((page) => ({ slug: `guides/ecs/systems/parameters/${page}` })),
						],
					},
				],
			},
			{ slug: 'guides/ecs/queries' },
			{ slug: 'guides/ecs/world' },
			{ slug: 'guides/ecs/prefabs' },
			{ slug: 'guides/ecs/resources' },
			{ slug: 'guides/ecs/threading' },
			{ slug: 'guides/ecs/relationships' },
			{ label: 'Commands', slug: 'guides/ecs/commands' },
			{ label: 'Events', slug: 'guides/ecs/events' },
			{ slug: 'guides/ecs/plugins' },
		],
	},
];

const libraries = packageDocs.filter(({ name }) => name !== 'ecs').map(({ name, pages }) => {
	const slug = `guides/${name}`;
	return {
		label: `@dark-star/${name}`,
		collapsed: true,
		items: [{ label: 'Overview', slug }, ...pages.map((page) => ({ slug: `${slug}/${page.toLowerCase()}` }))],
	};
});

export default defineConfig({
	site,
	base,
	trailingSlash: 'always',
	redirects: {
		'/guides/ecs/overview/': `${base}/guides/`,
		'/guides/entities/topics/': `${base}/guides/entities/`,
	},
	markdown: {
		remarkPlugins: [remarkGfm, [linkPackageDocs, { site, base }]],
		rehypePlugins: [wrapDocTables],
	},
	integrations: [
		prepareGuides(),
		starlight({
			title: 'dark-star',
			favicon: '/favicon.svg',
			description: 'Documentation for the @dark-star ECS and its TypeScript packages.',
			social: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/Ana73l/dark-star' }],
			customCss: ['./src/styles/theme.css'],
			expressiveCode: { tabWidth: 0 },
			components: {
				Sidebar: './src/components/Sidebar.astro',
				SocialIcons: './src/components/HeaderLinks.astro',
				ThemeSelect: './src/components/ThemeToggle.astro',
			},
			sidebar: [
				{ label: 'Guide', collapsed: true, items: guide },
				{ slug: 'examples' },
				{
					label: 'Plugins',
					collapsed: true,
					items: [
						{ slug: 'plugins/assets' },
						...pluginPackages.map((name) => ({ slug: `plugins/${name}` })),
						{ slug: 'plugins/solid' },
					],
				},
				{ label: 'Supporting libraries', collapsed: true, items: libraries },
				typeDocSidebarGroup,
				{ label: 'Architecture', items: [{ slug: 'architecture', label: 'Runtime overview' }] },
			],
			plugins: [
				starlightTypeDoc({
					entryPoints: [
						...packageDocs.map(({ name }) => `../../packages/${name}`),
						...pluginPackages.map((name) => `../../packages/plugins/${name}`),
						'../../packages/solid',
					],
					tsconfig: '../../tsconfig.json',
					sidebar: { label: 'API Reference', collapsed: true },
					typeDoc: {
						name: '@dark-star API Reference',
						entryPointStrategy: 'packages',
						entryFileName: 'index.md',
						disableSources: true,
						packageOptions: {
							entryPoints: ['src/index.ts'],
							readme: 'none',
							excludeInternal: true,
							exclude: [
								'**/packages/entities/src/storage/entity/**',
								'**/packages/misc/src/{alignment,bloom-filter,hash64,observable,promise,types}.ts',
								'**/packages/misc/src/collections/**',
							],
						},
					},
				}),
			],
		}),
	],
});
