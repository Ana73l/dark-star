import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { availableParallelism, cpus, platform, arch } from 'node:os';
import { fileURLToPath } from 'node:url';

import { parseOptions } from './matrix.mjs';

const workspace = new URL('../', import.meta.url);
const packages = new Set(['ecs', 'entities', 'misc', 'schema', 'threads', 'web-worker']);
const origin = 'http://localhost:17841';
const host = { platform: platform(), arch: arch(), cpu: cpus()[0]?.model };

const help = `Build the workspace first with pnpm run build.

Usage
  pnpm run benchmark --preset=quick
  pnpm run benchmark --runtime=all --counts=10000,100000 --json

Options
  --preset=standard|quick
  --runtime=node|deno|chromium|all
  --counts=10000,100000,1000000
  --archetypes=1,32
  --components=2,8
  --layouts=uniform,mixed
  --workers=2,4
  --churn=1,10
  --scenarios=scan,pipeline,independent,frame,components,entities,lookup,graph-pages,graph-roots,arena,octree-ecs,octree-pack,grid-pairs
  --spatial=stable,moving,combat,density,sleep,sleep-density,wake
  --awake=1,10
  --modes=direct,single,pooled,parallel,commands,synced,partitioned (partitioned is for grid-pairs)
  --loops=raw,each
  --warmup=8
  --samples=25
  --json
`;

const tableColumns = [
	['#', 4, true],
	['Scenario', 11],
	['Operation', 13],
	['Entities', 10, true],
	['Arch.', 5, true],
	['Comps.', 6, true],
	['Layout', 7],
	['Loop', 4],
	['Mode', 8],
	['Payload', 13],
	['Awake %', 7, true],
	['Workers', 7, true],
	['Churn %', 8, true],
	['p50 ms', 10, true],
	['p95 ms', 10, true],
	['p99 ms', 10, true],
	['Entities/s', 14, true],
	['Buffer MiB', 10, true],
	['Speedup', 8, true]
];

const printRow = (cells) => {
	const columns = tableColumns.map(([, width, numeric], index) => {
		const value = String(cells[index] ?? '-');
		return numeric ? value.padStart(width) : value.padEnd(width);
	});
	console.log(columns.join(' | '));
};

const format = (options, record) => {
	if (options.json) {
		console.log(JSON.stringify({ ...record, host }));
		return;
	}
	const name = `${record.environment.runtime} ${record.environment.version}`;
	if (record.kind === 'configuration') {
		console.log(
			`\n${name} | ${record.cases} cases | ${options.warmup} warmups, ${options.samples} samples | ${host.cpu}`
		);
		printRow(tableColumns.map(([title]) => title));
		console.log(tableColumns.map(([, width]) => '-'.repeat(width)).join('-+-'));
		return;
	}
	printRow([
		record.caseIndex,
		record.scenario,
		record.operation,
		record.entityCount.toLocaleString('en-US'),
		record.archetypeCount,
		record.componentCount,
		record.layout,
		record.loop,
		record.mode,
		record.payload,
		record.awakePercent,
		record.workers,
		record.churnPercent === null ? null : Number(record.churnPercent.toPrecision(3)),
		record.p50Ms.toFixed(3),
		record.p95Ms.toFixed(3),
		record.p99Ms.toFixed(3),
		record.unitsPerSecond === null ? null : Math.round(record.unitsPerSecond).toLocaleString('en-US'),
		(record.storage.tableBufferBytes / 2 ** 20).toFixed(1),
		record.speedup === null ? null : `${record.speedup.toFixed(2)}x`
	]);
};

const runNode = async (options, report) => {
	const { runBenchmarks } = await import('./run.mjs');
	await runBenchmarks(
		options,
		{
			runtime: 'node',
			version: process.version,
			engine: process.versions.v8,
			logicalCores: availableParallelism()
		},
		report
	);
};

const runDeno = async (options, report) => {
	const args = [
		'run',
		'--cached-only',
		'--node-modules-dir=manual',
		`--allow-read=${fileURLToPath(workspace)}`,
		fileURLToPath(new URL('./deno.mjs', import.meta.url)),
		JSON.stringify(options)
	];
	const deno = process.env.ECS_DENO_BIN ?? 'deno';
	const child = spawn(deno, args, {
		stdio: ['ignore', 'pipe', 'inherit'],
		env: { ...process.env, DENO_NO_UPDATE_CHECK: '1' }
	});
	const completion = once(child, 'close').catch((cause) => {
		throw new Error('Deno could not start. Install it or set ECS_DENO_BIN.', { cause });
	});
	const readResults = async () => {
		for await (const line of createInterface({ input: child.stdout })) {
			report(JSON.parse(line));
		}
	};
	const [[status]] = await Promise.all([completion, readResults()]);
	if (status !== 0) {
		throw new Error(`Deno benchmark exited with status ${status}`);
	}
};

const resolveBrowserModule = (pathname) => {
	if (/^\/benchmarks\/(run|matrix|workloads|arena|arena-frame|arena-renderer|spatial|spatial-index|spatial-contact|spatial-grid|spatial-pairs|spatial-sleep|spatial-jobs)\.mjs$/.test(pathname)) {
		return new URL(pathname.slice(1), workspace);
	}
	const match = /^\/packages\/([\w-]+)\/dist\/esm\/(?:[\w-]+\/)*[\w-]+\.m?js$/.exec(pathname);
	if (match && packages.has(match[1])) {
		return new URL(pathname.slice(1), workspace);
	}
};

const runChromium = async (options, report) => {
	const { chromium } = await import('playwright');
	const browser = await chromium.launch({ executablePath: process.env.ECS_CHROMIUM_BIN, headless: true });
	try {
		const context = await browser.newContext();
		await context.route(`${origin}/**`, async (route) => {
			const { pathname } = new URL(route.request().url());
			const headers = {
				'Cross-Origin-Opener-Policy': 'same-origin',
				'Cross-Origin-Embedder-Policy': 'require-corp'
			};
			if (pathname === '/') {
				await route.fulfill({
					contentType: 'text/html',
					headers,
					body: '<!doctype html><title>ECS benchmark</title>'
				});
				return;
			}
			const source = resolveBrowserModule(pathname);
			if (!source) {
				await route.fulfill({ status: 404, headers });
				return;
			}
			let js;
			try {
				js = await readFile(source, 'utf8');
			} catch {
				await route.fulfill({ status: 404, headers });
				return;
			}
			// Dedicated module workers resolve these specifiers without the window's import map.
			const body = js.replace(/(['"])@dark-star\/([\w-]+)(\/internal)?\1/g, (original, quote, name, internal) => {
				if (name === 'entities' && internal) {
					return `${quote}/packages/entities/dist/esm/storage/registry.js${quote}`;
				}

				return packages.has(name) && !internal ? `${quote}/packages/${name}/dist/esm/index.js${quote}` : original;
			});
			await route.fulfill({ contentType: 'text/javascript', headers, body });
		});
		const page = await context.newPage();
		await page.exposeFunction('reportBenchmark', report);
		await page.goto(origin);
		await page.evaluate(
			async ({ options, version }) => {
				const { runBenchmarks } = await import('/benchmarks/run.mjs');
				await runBenchmarks(
					options,
					{
						runtime: 'chromium',
						version,
						logicalCores: navigator.hardwareConcurrency,
						crossOriginIsolated
					},
					globalThis.reportBenchmark
				);
			},
			{ options, version: browser.version() }
		);
	} finally {
		await browser.close();
	}
};

const main = async (args) => {
	if (args.includes('--help')) {
		console.log(help);
		return;
	}
	const options = parseOptions(args);
	try {
		await Promise.all(
			[...packages].map((name) => access(new URL(`packages/${name}/dist/esm/index.js`, workspace)))
		);
	} catch (cause) {
		throw new Error('Built ECS package missing. Run pnpm run build before benchmarking.', { cause });
	}
	const adapters = { node: runNode, deno: runDeno, chromium: runChromium };
	const runtimes = options.runtime === 'all' ? Object.keys(adapters) : [options.runtime];
	for (const runtime of runtimes) {
		await adapters[runtime](options, (record) => format(options, record));
	}
};

try {
	await main(process.argv.slice(2));
} catch (error) {
	console.error(error);
	process.exitCode = 1;
}
