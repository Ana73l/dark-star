import { runBenchmarks } from './run.mjs';

await runBenchmarks(
	JSON.parse(Deno.args[0]),
	{
		runtime: 'deno',
		version: Deno.version.deno,
		engine: Deno.version.v8,
		logicalCores: navigator.hardwareConcurrency
	},
	(record) => console.log(JSON.stringify(record))
);
