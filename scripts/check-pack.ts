/**
 * Fail when a packed tarball lacks a file its own package.json points at:
 * every `exports` target (each condition) and every `bin`, or when it ships
 * a `.map` file. Run after `bun pm pack`:
 *
 *   bun scripts/check-pack.ts pack/mbalawi-dun-0.1.0.tgz
 *
 * Why: a build step that ran only `scripts/build.ts` once packed a tarball
 * without `dist/reference.json`, which `exports` promises.
 */

import { basename, dirname, resolve } from "node:path";

interface Manifest {
	bin?: string | Record<string, string>;
	exports?: unknown;
}

/** Every file a manifest's `exports` and `bin` name, relative to the package root, without `./`. */
export function packTargets(manifest: Manifest): string[] {
	const found = new Set<string>();
	const add = (path: string): void => {
		found.add(path.replace(/^\.\//, ""));
	};
	const walk = (value: unknown): void => {
		if (typeof value === "string") {
			add(value);
		} else if (typeof value === "object" && value !== null) {
			for (const inner of Object.values(value)) {
				walk(inner);
			}
		}
	};
	walk(manifest.exports);
	if (typeof manifest.bin === "string") {
		add(manifest.bin);
	} else if (manifest.bin !== undefined) {
		for (const path of Object.values(manifest.bin)) {
			add(path);
		}
	}
	return [
		...found,
	].sort();
}

/** What is wrong with a tarball, given its manifest and its entry list (`package/...` paths). */
export function packProblems(manifest: Manifest, entries: readonly string[]): string[] {
	const files = new Set(entries.map((entry) => entry.replace(/^package\//, "")));
	return [
		...packTargets(manifest)
			.filter((target) => !files.has(target))
			.map((target) => `missing ${target} (named by package.json exports or bin)`),
		...[
			...files,
		]
			.filter((file) => file.endsWith(".map"))
			.map((file) => `ships the source map ${file}`),
	];
}

/** Run tar next to the tarball (GNU tar reads a drive letter as a remote host): `tar <flags> <file> ...members`. */
async function tar(tarball: string, flags: string, members: readonly string[] = []): Promise<string> {
	const proc = Bun.spawn(
		[
			"tar",
			flags,
			basename(tarball),
			...members,
		],
		{
			cwd: dirname(tarball),
			stdout: "pipe",
			stderr: "inherit",
		},
	);
	const [out, code] = await Promise.all([
		new Response(proc.stdout).text(),
		proc.exited,
	]);
	if (code !== 0) {
		throw new Error(`tar ${flags} ${tarball} exited with code ${code}`);
	}
	return out;
}

if (import.meta.main) {
	const arg = process.argv[2];
	if (arg === undefined) {
		process.stderr.write("usage: bun scripts/check-pack.ts <package.tgz>\n");
		process.exit(2);
	}
	const tarball = resolve(arg);
	const entries = (await tar(tarball, "-tzf"))
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line !== "");
	const manifest = JSON.parse(
		await tar(tarball, "-xzOf", [
			"package/package.json",
		]),
	) as Manifest;
	const problems = packProblems(manifest, entries);
	for (const problem of problems) {
		process.stderr.write(
			`${process.env.GITHUB_ACTIONS === "true" ? "::error::" : ""}${basename(tarball)}: ${problem}\n`,
		);
	}
	if (problems.length > 0) {
		process.exit(1);
	}
	console.log(`${basename(tarball)}: ${packTargets(manifest).length} exports and bin targets present, no source maps`);
}
