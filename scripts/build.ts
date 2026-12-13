/**
 * Build for publishing: bundle the CLI and every package entry for Bun with
 * code-split lazy chunks, then emit type declarations for them. The entries
 * come from package.json (`bin` and `exports`), so a new subpath export needs
 * no change here: `"./x": { "types": ..., "default": "./dist/x.js" }` builds `src/x.ts`.
 * Entries that are plain strings (`./reference.json`, `./package.json`) are not
 * code: `scripts/reference.ts` writes the first after this build.
 *
 * Not minified and no sourcemaps: the tarball holds readable code and nothing
 * the installed package does not run.
 */

import { rmSync } from "node:fs";
import { $ } from "bun";

interface PackageJson {
	bin: Record<string, string>;
	exports: Record<
		string,
		| string
		| {
				types: string;
				default: string;
		  }
	>;
}

/** `./dist/x.js` → `src/x.ts`. */
function sourceOf(output: string): string {
	const match = /^\.\/dist\/(.+)\.js$/.exec(output);
	if (match === null) {
		throw new Error(`package.json: ${output} is not a ./dist/<name>.js output`);
	}
	return `src/${match[1]}.ts`;
}

const pkg = (await Bun.file("package.json").json()) as PackageJson;
const bins = Object.values(pkg.bin).map((path) => sourceOf(`./${path}`));
/** The exports that are code: an object with a `types` and a `default` file. */
const codeExports = Object.values(pkg.exports).filter((entry) => typeof entry !== "string");
const entries = codeExports.map((entry) => sourceOf(entry.default));

rmSync("dist", {
	recursive: true,
	force: true,
});

const result = await Bun.build({
	entrypoints: [
		...new Set([
			...bins,
			...entries,
		]),
	],
	outdir: "dist",
	target: "bun",
	splitting: true,
	minify: false,
	sourcemap: "none",
});
if (!result.success) {
	for (const log of result.logs) {
		console.error(log);
	}
	process.exit(1);
}

// The bin entry must carry the bun shebang (bun install writes shims from it).
for (const path of Object.values(pkg.bin)) {
	const cli = await Bun.file(path).text();
	if (!cli.startsWith("#!")) {
		await Bun.write(path, `#!/usr/bin/env bun\n${cli}`);
	}
}

// Declarations for exactly the exported entries (and what they import):
// tsconfig.build.json's options, with this run's entry list. The temporary
// config sits in dist/ and is removed again; its paths are relative to it.
const tsconfig = "dist/tsconfig.entries.json";
await Bun.write(
	tsconfig,
	JSON.stringify({
		extends: "../tsconfig.build.json",
		include: entries.map((entry) => `../${entry}`),
	}),
);
try {
	await $`bunx --bun tsc -p ${tsconfig}`;
} finally {
	rmSync(tsconfig, {
		force: true,
	});
}

for (const entry of codeExports) {
	for (const file of [
		entry.default,
		entry.types,
	]) {
		if (!(await Bun.file(file).exists())) {
			console.error(`build: ${file} (package.json exports) was not produced`);
			process.exit(1);
		}
	}
}

console.log("built dist/");
