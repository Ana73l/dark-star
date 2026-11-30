import { glob, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const workspace = fileURLToPath(new URL('../../', import.meta.url));
const languages = new Set(['js', 'javascript', 'ts', 'typescript', 'mjs', 'mts', 'jsx', 'tsx']);
const systemOptions = new Set(['after', 'before', 'forceOnMainThread', 'interval', 'parallel', 'rate']);
const chainSteps = new Set(['each', 'iterate', 'select', 'system', 'with', 'withAny', 'withChanged', 'withAnyChanged', 'without', 'withoutChanged']);
const fences = /^([ \t]*)(`{3,}|~{3,})([^\s]*)[^\r\n]*\r?\n([\s\S]*?)^\1\2[ \t]*\r?$/gm;
const errors = [];
let count = 0;

function checkExample(code, language, file, startLine) {
	const source = ts.createSourceFile(`example.${language}`, code, ts.ScriptTarget.Latest, true);
	const line = (position) => source.getLineAndCharacterOfPosition(position).line;
	const report = (position, message) => errors.push(`${file}:${startLine + line(position)} ${message}`);

	for (const indent of code.matchAll(/^\t* +(?=\S)/gm)) {
		report(indent.index, 'Use tabs for indentation.');
	}

	function visit(node) {
		if (!ts.isCallExpression(node)) {
			ts.forEachChild(node, visit);
			return;
		}

		const { expression: callee, parent } = node;
		const continues = ts.isPropertyAccessExpression(parent) && parent.expression === node &&
			ts.isCallExpression(parent.parent) && parent.parent.expression === parent;

		if (ts.isPropertyAccessExpression(callee)) {
			const { expression: receiver, name } = callee;
			const followsCall = ts.isCallExpression(receiver);
			if (systemOptions.has(name.text) && !followsCall) {
				report(name.getStart(source), `Chain .${name.text}() on the system declaration.`);
			} else if (followsCall || (continues && chainSteps.has(name.text))) {
				const spacing = code.slice(receiver.end, name.getStart(source));
				if (!/\n\t+\??\.\s*$/.test(spacing)) {
					report(name.getStart(source), `Put .${name.text}() on its own tab-indented line.`);
				}
			}
		} else if (continues && ts.isIdentifier(callee) && callee.text === 'system') {
			const [parameters, callback] = node.arguments;
			if (callback && (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) && ts.isBlock(callback.body)) {
				if (line(callee.end) === line(parameters.getStart(source)) ||
					line(parameters.end) === line(callback.getStart(source)) || line(callback.end) === line(node.end - 1)) {
					report(callee.getStart(source), 'Put the arguments and closing parenthesis of a chained system() on separate lines.');
				}
			}
		}

		ts.forEachChild(node, visit);
	}

	visit(source);
}

const patterns = ['*.md', 'apps/docs/**/*.{md,mdx}', 'packages/**/*.{md,mdx}', 'examples/**/*.{md,mdx}', 'packages/*/src/**/*.ts'];
const exclude = ['**/node_modules/**', '**/dist/**', '**/AGENTS.md', 'apps/docs/.astro/**', 'apps/docs/src/content/docs/{api,guides}/**'];

for await (const file of glob(patterns, { cwd: workspace, exclude })) {
	const text = await readFile(join(workspace, file), 'utf8');
	const markdown = file.endsWith('.ts') ? text.replace(/^[ \t]*\* ?/gm, '') : text;
	for (const match of markdown.matchAll(fences)) {
		const [, , , language, code] = match;
		if (languages.has(language)) {
			const startLine = markdown.slice(0, match.index).split('\n').length + 1;
			checkExample(code, language, file, startLine);
			count++;
		}
	}
}

if (errors.length > 0) {
	console.error(errors.join('\n'));
	process.exitCode = 1;
} else {
	console.log(`Checked ${count} JavaScript and TypeScript documentation examples.`);
}
