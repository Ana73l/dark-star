const path = require('node:path');
const fs = require('node:fs');
const ts = require('typescript');

const format = process.argv[2];
if (format !== 'esm' && format !== 'cjs') {
	throw new Error('Expected a package build format of esm or cjs');
}

const configPath = path.resolve(`tsconfig.build.${format}.json`);
const diagnosticHost = {
	getCanonicalFileName: (fileName) => fileName,
	getCurrentDirectory: ts.sys.getCurrentDirectory,
	getNewLine: () => ts.sys.newLine
};
const report = (diagnostics) => console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, diagnosticHost));
const config = ts.getParsedCommandLineOfConfigFile(
	configPath,
	{},
	{
		...ts.sys,
		onUnRecoverableConfigFileDiagnostic: (diagnostic) => report([diagnostic])
	}
);

if (!config) {
	process.exit(1);
}

const host = ts.createCompilerHost(config.options);
const program = ts.createProgram(config.fileNames, config.options, host);
const diagnostics = [...config.errors, ...ts.getPreEmitDiagnostics(program)];

if (diagnostics.length > 0) {
	report(diagnostics);
	process.exit(1);
}

const resolutionCache = ts.createModuleResolutionCache(
	ts.sys.getCurrentDirectory(),
	host.getCanonicalFileName,
	config.options
);

const manifest = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const embedsMisc = Boolean(manifest.devDependencies?.['@dark-star/misc']);
const declarationImports = manifest.declarationImports ?? {};

const qualifyImports = ({ embed, esm, declarations }) => (context) => (sourceFile) => {
	const directory = path.dirname(sourceFile.fileName);

	const qualify = (specifier) => {
		if (!ts.isStringLiteral(specifier)) {
			return specifier;
		}

		if (declarations && Object.hasOwn(declarationImports, specifier.text)) {
			return ts.setTextRange(context.factory.createStringLiteral(declarationImports[specifier.text], true), specifier);
		}

		let destination;
		if (embed && embedsMisc && specifier.text === '@dark-star/misc') {
			destination = path.join(config.options.rootDir, 'internal-misc/index.js');
		} else if (esm && /^(\.{1,2}\/|#)/.test(specifier.text)) {
			// Native ESM needs explicit file names in JavaScript and declarations.
			const { resolvedModule } = ts.resolveModuleName(
				specifier.text,
				sourceFile.fileName,
				config.options,
				host,
				resolutionCache
			);
			if (resolvedModule && [ts.Extension.Ts, ts.Extension.Mts].includes(resolvedModule.extension)) {
				destination = resolvedModule.resolvedFileName.replace(/\.(m?)ts$/, '.$1js');
			}
		}

		if (!destination) {
			return specifier;
		}

		const fileName = path.relative(directory, destination).split(path.sep).join('/');
		const qualified = fileName.startsWith('../') ? fileName : './' + fileName;
		return ts.setTextRange(context.factory.createStringLiteral(qualified, true), specifier);
	};

	const visit = (node) => {
		const factory = context.factory;
		if (ts.isImportDeclaration(node)) {
			return factory.updateImportDeclaration(
				node,
				node.modifiers,
				node.importClause,
				qualify(node.moduleSpecifier),
				node.attributes
			);
		}
		if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
			return factory.updateExportDeclaration(
				node,
				node.modifiers,
				node.isTypeOnly,
				node.exportClause,
				qualify(node.moduleSpecifier),
				node.attributes
			);
		}
		if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
			const argument = factory.updateLiteralTypeNode(node.argument, qualify(node.argument.literal));
			node = factory.updateImportTypeNode(
				node,
				argument,
				node.attributes,
				node.qualifier,
				node.typeArguments,
				node.isTypeOf
			);
		}
		if (
			ts.isCallExpression(node) &&
			node.expression.kind === ts.SyntaxKind.ImportKeyword &&
			node.arguments.length > 0
		) {
			const [specifier, ...options] = node.arguments;
			node = factory.updateCallExpression(node, node.expression, node.typeArguments, [
				qualify(specifier),
				...options
			]);
		}
		return ts.visitEachChild(node, visit, context);
	};

	return ts.visitNode(sourceFile, visit);
};

const result = program.emit(undefined, undefined, undefined, undefined, {
	before: [qualifyImports({ embed: true })],
	after: format === 'esm' ? [qualifyImports({ esm: true })] : [],
	afterDeclarations: [qualifyImports({ embed: true, esm: format === 'esm', declarations: true })]
});
if (result.emitSkipped || result.diagnostics.length > 0) {
	report(result.diagnostics);
	process.exit(1);
}

if (embedsMisc) {
	fs.cpSync(path.resolve('../misc/dist', format), path.join(config.options.outDir, 'internal-misc'), { recursive: true });
}

if (format === 'esm') {
	ts.sys.writeFile(path.join(config.options.outDir, 'package.json'), '{"type":"module"}\n');
}
