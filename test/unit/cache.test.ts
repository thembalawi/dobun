import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FingerprintInputs } from "~/core/cache";
import { cacheable, checkCache, diagnoseCache, writeCache } from "~/core/cache";
import type { Task } from "~/core/model";
import { initGit } from "../integration/helpers";
import { TASK_EXTRAS } from "./task-extras";

let dir: string;

/** Remove the stored-outputs copies (keep the manifests). */
function dropStore(root: string): void {
	const cache = join(root, ".dobun", "cache");
	for (const entry of readdirSync(cache)) {
		if (!entry.endsWith(".json")) {
			rmSync(join(cache, entry), {
				recursive: true,
				force: true,
			});
		}
	}
}

function makeTask(overrides: Partial<Task> = {}): Task {
	return {
		name: "build",
		desc: undefined,
		group: undefined,
		...TASK_EXTRAS,
		deps: [],
		depEdges: [],
		env: undefined,
		args: {},
		inputs: [
			"src/**/*.txt",
		],
		outputs: [],
		watch: [],
		persistent: false,
		ready: undefined,
		retry: undefined,
		timeoutMs: undefined,
		cwd: dir,
		run: () => {},
		sourceConfig: join(dir, "do.ts"),
		localName: "build",
		...overrides,
	};
}

const baseInputs = (): FingerprintInputs => ({
	envOutput: null,
	mode: "",
	args: {},
	rest: [],
	depFingerprints: [],
	depOutputs: [],
});

/** Stands in for a Standard Schema: the cache only asks whether `env` is one. */
const SCHEMA = {
	"~standard": {
		version: 1,
		vendor: "test",
		validate: (value: unknown) => ({
			value,
		}),
	},
} as unknown as Task["env"];

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "dobun-cache-unit-"));
	mkdirSync(join(dir, "src"), {
		recursive: true,
	});
	writeFileSync(join(dir, "src", "a.txt"), "alpha");
});

afterEach(() => {
	rmSync(dir, {
		recursive: true,
		force: true,
	});
});

/** Run `body` with process env keys set (undefined deletes), restoring them afterwards. */
async function withEnv(values: Record<string, string | undefined>, body: () => Promise<void>): Promise<void> {
	const saved = Object.fromEntries(
		Object.keys(values).map((key) => [
			key,
			process.env[key],
		]),
	);
	const apply = (next: Record<string, string | undefined>): void => {
		for (const [key, value] of Object.entries(next)) {
			if (value === undefined) {
				delete process.env[key];
			} else {
				process.env[key] = value;
			}
		}
	};
	apply(values);
	try {
		await body();
	} finally {
		apply(saved);
	}
}

/** Write the manifest for the current state, then report whether the next check hits. */
async function primed(task: Task, inputs: FingerprintInputs = baseInputs()): Promise<void> {
	await writeCache(dir, task, await checkCache(dir, task, inputs, false));
	expect((await checkCache(dir, task, inputs, false)).hit).toBe(true);
}

describe("cacheable", () => {
	test("requires inputs, a run body, and non-persistence", () => {
		expect(cacheable(makeTask())).toBe(true);
		expect(
			cacheable(
				makeTask({
					inputs: [],
				}),
			),
		).toBe(false);
		expect(
			cacheable(
				makeTask({
					run: undefined,
				}),
			),
		).toBe(false);
		expect(
			cacheable(
				makeTask({
					persistent: true,
				}),
			),
		).toBe(false);
	});
});

describe("checkCache", () => {
	test("miss -> write -> hit -> invalidate on edit", async () => {
		const task = makeTask();
		const cold = await checkCache(dir, task, baseInputs(), false);
		expect(cold.hit).toBe(false);

		await writeCache(dir, task, cold, {
			answer: 42,
		});
		const warm = await checkCache(dir, task, baseInputs(), false);
		expect(warm.hit).toBe(true);
		expect(warm.previousOutput).toEqual({
			answer: 42,
		});

		writeFileSync(join(dir, "src", "a.txt"), "alpha-changed");
		const stale = await checkCache(dir, task, baseInputs(), false);
		expect(stale.hit).toBe(false);
		expect(stale.fingerprint).not.toBe(warm.fingerprint);
	});

	test("--force is always a miss but still computes a fresh fingerprint", async () => {
		const task = makeTask();
		const cold = await checkCache(dir, task, baseInputs(), false);
		await writeCache(dir, task, cold);
		const forced = await checkCache(dir, task, baseInputs(), true);
		expect(forced.hit).toBe(false);
		expect(forced.fingerprint).toBe(cold.fingerprint);
	});

	test("missing declared outputs are restored from the store on a fingerprint match", async () => {
		const task = makeTask({
			outputs: [
				"out/**",
			],
		});
		mkdirSync(join(dir, "out"));
		writeFileSync(join(dir, "out", "bundle.js"), "bundled");
		const cold = await checkCache(dir, task, baseInputs(), false);
		await writeCache(dir, task, cold);
		expect((await checkCache(dir, task, baseInputs(), false)).hit).toBe(true);

		rmSync(join(dir, "out"), {
			recursive: true,
		});
		const preview = await checkCache(dir, task, baseInputs(), false, false);
		expect(preview.hit).toBe(true);
		expect(existsSync(join(dir, "out", "bundle.js"))).toBe(false); // previews never write

		const restored = await checkCache(dir, task, baseInputs(), false);
		expect(restored.hit).toBe(true);
		expect(restored.restored).toBe(true);
		expect(readFileSync(join(dir, "out", "bundle.js"), "utf8")).toBe("bundled");
	});

	test("missing outputs with no stored copy turn a fingerprint match into a miss", async () => {
		const task = makeTask({
			outputs: [
				"out/**",
			],
		});
		mkdirSync(join(dir, "out"));
		writeFileSync(join(dir, "out", "bundle.js"), "x");
		const cold = await checkCache(dir, task, baseInputs(), false);
		await writeCache(dir, task, cold);
		dropStore(dir);
		rmSync(join(dir, "out"), {
			recursive: true,
		});
		expect((await checkCache(dir, task, baseInputs(), false)).hit).toBe(false);
	});

	test("every fingerprint input component invalidates independently", async () => {
		const task = makeTask({
			env: SCHEMA,
		});
		const base = await checkCache(dir, task, baseInputs(), false);
		const variants: FingerprintInputs[] = [
			{
				...baseInputs(),
				envOutput: {
					KEY: "v",
				},
			},
			{
				...baseInputs(),
				mode: "prod",
			},
			{
				...baseInputs(),
				args: {
					mode: "prod",
				},
			},
			{
				...baseInputs(),
				rest: [
					"--bail",
				],
			},
			{
				...baseInputs(),
				depFingerprints: [
					"abc",
				],
			},
			{
				...baseInputs(),
				depOutputs: [
					'{"v":1}',
				],
			},
		];
		for (const inputs of variants) {
			expect((await checkCache(dir, task, inputs, false)).fingerprint).not.toBe(base.fingerprint);
		}
	});

	test("writeCache never throws, even with an unwritable cache dir", async () => {
		const task = makeTask();
		const decision = await checkCache(dir, task, baseInputs(), false);
		// rootDir points at a FILE — .dobun/cache creation must fail internally.
		const bogusRoot = join(dir, "src", "a.txt");
		await expect(writeCache(bogusRoot, task, decision)).resolves.toBeUndefined();
	});
});

describe("diagnoseCache", () => {
	test("cold cache reports no-manifest", async () => {
		const diagnosis = await diagnoseCache(dir, makeTask(), baseInputs(), false);
		expect(diagnosis.hit).toBe(false);
		expect(diagnosis.reasons.map((r) => r.kind)).toContain("no-manifest");
	});

	test("names the changed component and the exact files", async () => {
		const task = makeTask();
		const cold = await checkCache(dir, task, baseInputs(), false);
		await writeCache(dir, task, cold);

		writeFileSync(join(dir, "src", "a.txt"), "modified");
		writeFileSync(join(dir, "src", "b.txt"), "added");
		const diagnosis = await diagnoseCache(dir, task, baseInputs(), false);
		const inputsChanged = diagnosis.reasons.find((r) => r.kind === "inputs-changed");
		expect(inputsChanged).toEqual({
			kind: "inputs-changed",
			added: [
				"src/b.txt",
			],
			removed: [],
			modified: [
				"src/a.txt",
			],
		});
	});

	test("env / deps / dep-outputs changes are attributed to their component", async () => {
		const task = makeTask({
			env: SCHEMA,
		});
		const cold = await checkCache(
			dir,
			task,
			{
				...baseInputs(),
				envOutput: {
					X: 1,
					Y: "same",
				},
			},
			false,
		);
		await writeCache(dir, task, cold);

		const env = await diagnoseCache(
			dir,
			task,
			{
				...baseInputs(),
				envOutput: {
					X: 2,
					Y: "same",
					Z: true,
				},
			},
			false,
		);
		expect(env.reasons).toEqual([
			{
				kind: "env-changed",
				keys: [
					"X",
					"Z",
				],
			},
		]);

		const deps = await diagnoseCache(
			dir,
			task,
			{
				...baseInputs(),
				envOutput: {
					X: 1,
					Y: "same",
				},
				depFingerprints: [
					"f1",
				],
			},
			false,
		);
		expect(deps.reasons.map((r) => r.kind)).toEqual([
			"deps-changed",
		]);

		const depOutputs = await diagnoseCache(
			dir,
			task,
			{
				...baseInputs(),
				envOutput: {
					X: 1,
					Y: "same",
				},
				depOutputs: [
					'"new"',
				],
			},
			false,
		);
		expect(depOutputs.reasons.map((r) => r.kind)).toEqual([
			"dep-outputs-changed",
		]);
	});

	test("force is reported alongside the real state", async () => {
		const task = makeTask();
		const cold = await checkCache(dir, task, baseInputs(), false);
		await writeCache(dir, task, cold);
		const diagnosis = await diagnoseCache(dir, task, baseInputs(), true);
		expect(diagnosis.hit).toBe(false);
		expect(diagnosis.reasons).toEqual([
			{
				kind: "forced",
			},
		]);
	});

	test("outputs-missing is diagnosed on a fingerprint match", async () => {
		const task = makeTask({
			outputs: [
				"out/**",
			],
		});
		mkdirSync(join(dir, "out"));
		writeFileSync(join(dir, "out", "x"), "x");
		const cold = await checkCache(dir, task, baseInputs(), false);
		await writeCache(dir, task, cold);
		dropStore(dir);
		rmSync(join(dir, "out"), {
			recursive: true,
		});
		const diagnosis = await diagnoseCache(dir, task, baseInputs(), false);
		expect(diagnosis.reasons.map((r) => r.kind)).toEqual([
			"outputs-missing",
		]);
	});
});

describe("the mode is in the key", () => {
	test("a mode change misses and is named with both modes", async () => {
		const task = makeTask();
		await primed(task, {
			...baseInputs(),
			mode: "dev",
		});
		const prod = {
			...baseInputs(),
			mode: "prod",
		};
		expect((await checkCache(dir, task, prod, false)).hit).toBe(false);
		const diagnosis = await diagnoseCache(dir, task, prod, false);
		expect(diagnosis.reasons).toEqual([
			{
				kind: "mode-changed",
				previous: "dev",
				current: "prod",
			},
		]);
	});

	test("without an explicit mode, the run's DOBUN_MODE is used", async () => {
		const task = makeTask();
		const inputs = {
			...baseInputs(),
			mode: undefined,
		};
		await withEnv(
			{
				DOBUN_MODE: "dev",
			},
			async () => {
				await primed(task, inputs);
			},
		);
		await withEnv(
			{
				DOBUN_MODE: "prod",
			},
			async () => {
				const diagnosis = await diagnoseCache(dir, task, inputs, false);
				expect(diagnosis.hit).toBe(false);
				expect(diagnosis.reasons.map((r) => r.kind)).toEqual([
					"mode-changed",
				]);
			},
		);
	});
});

describe("the env in the key", () => {
	const A = "DOBUN_CACHE_UNIT_A";
	const B = "DOBUN_CACHE_UNIT_B";
	const OTHER = "DOBUN_CACHE_UNIT_OTHER";
	const clean = {
		[A]: undefined,
		[B]: undefined,
		[OTHER]: undefined,
	};

	test("a task without env: an .env change misses and names the key, never the value", async () => {
		await withEnv(clean, async () => {
			const task = makeTask();
			writeFileSync(join(dir, ".env"), `${A}=one\n${B}=same\n`);
			await primed(task);
			writeFileSync(join(dir, ".env"), `${A}=two\n${B}=same\n`);
			const diagnosis = await diagnoseCache(dir, task, baseInputs(), false);
			expect(diagnosis.hit).toBe(false);
			expect(diagnosis.reasons).toEqual([
				{
					kind: "env-changed",
					keys: [
						A,
					],
				},
			]);
			expect(JSON.stringify(diagnosis)).not.toContain("two");
		});
	});

	test("a task without env: the rest of the process env is not in the key, a shell override of a file key is", async () => {
		await withEnv(clean, async () => {
			const task = makeTask();
			writeFileSync(join(dir, ".env"), `${A}=one\n`);
			await withEnv(
				{
					[OTHER]: "1",
				},
				() => primed(task),
			);
			await withEnv(
				{
					[OTHER]: "2",
				},
				async () => {
					expect((await checkCache(dir, task, baseInputs(), false)).hit).toBe(true);
				},
			);
			await withEnv(
				{
					[A]: "from-shell",
				},
				async () => {
					expect((await checkCache(dir, task, baseInputs(), false)).hit).toBe(false);
				},
			);
		});
	});

	test("a task's own env files count", async () => {
		await withEnv(clean, async () => {
			const task = makeTask({
				envFiles: [
					join(dir, ".env.platform"),
				],
			});
			writeFileSync(join(dir, ".env.platform"), `${A}=one\n`);
			await primed(task);
			writeFileSync(join(dir, ".env.platform"), `${A}=two\n`);
			expect((await checkCache(dir, task, baseInputs(), false)).hit).toBe(false);
		});
	});

	test("an env key list: only the listed keys count, and env: [] means none", async () => {
		await withEnv(clean, async () => {
			const listed = makeTask({
				envKeys: [
					A,
				],
			});
			const none = makeTask({
				name: "none",
				envKeys: [],
			});
			writeFileSync(join(dir, ".env"), `${A}=one\n${B}=one\n`);
			await primed(listed);
			await primed(none);

			writeFileSync(join(dir, ".env"), `${A}=one\n${B}=two\n`);
			expect((await checkCache(dir, listed, baseInputs(), false)).hit).toBe(true);
			expect((await checkCache(dir, none, baseInputs(), false)).hit).toBe(true);

			writeFileSync(join(dir, ".env"), `${A}=two\n${B}=two\n`);
			const diagnosis = await diagnoseCache(dir, listed, baseInputs(), false);
			expect(diagnosis.reasons).toEqual([
				{
					kind: "env-changed",
					keys: [
						A,
					],
				},
			]);
			expect((await checkCache(dir, none, baseInputs(), false)).hit).toBe(true);
		});
	});

	test("an explicit resolved env replaces the derived one", async () => {
		const task = makeTask({
			envKeys: [
				A,
			],
		});
		const resolved = (value: string): FingerprintInputs => ({
			...baseInputs(),
			resolvedEnv: {
				env: {
					[A]: value,
				},
				keys: new Map(),
				loadedFiles: [],
				filePaths: [],
				fileValues: {},
				processEnv: {},
				preloaded: [],
			},
		});
		await primed(task, resolved("x"));
		expect((await checkCache(dir, task, resolved("y"), false)).hit).toBe(false);
	});
});

describe("script tasks", () => {
	test("the command text (and its pre/post scripts) is in the key", async () => {
		const scripts = (build: string, prebuild?: string): void => {
			writeFileSync(
				join(dir, "package.json"),
				JSON.stringify({
					scripts: {
						build,
						...(prebuild === undefined
							? {}
							: {
									prebuild,
								}),
					},
				}),
			);
		};
		scripts("tsc -p .");
		const task = makeTask({
			kind: "script",
			run: undefined,
			script: "build",
			sourceConfig: join(dir, "package.json"),
		});
		await primed(task);
		scripts("tsc -p tsconfig.build.json");
		const diagnosis = await diagnoseCache(dir, task, baseInputs(), false);
		expect(diagnosis.reasons.map((r) => r.kind)).toEqual([
			"def-changed",
		]);
		await primed(task);
		scripts("tsc -p tsconfig.build.json", "rm -rf dist");
		expect((await checkCache(dir, task, baseInputs(), false)).hit).toBe(false);
	});
});

describe("the input file set", () => {
	const broad = () =>
		makeTask({
			inputs: [
				"**/*.txt",
			],
		});

	test("outside git: node_modules and the state dir are never hashed unless named", async () => {
		mkdirSync(join(dir, "node_modules", "pkg"), {
			recursive: true,
		});
		writeFileSync(join(dir, "node_modules", "pkg", "x.txt"), "dep");
		mkdirSync(join(dir, ".dobun"), {
			recursive: true,
		});
		writeFileSync(join(dir, ".dobun", "state.txt"), "state");
		const decision = await checkCache(dir, broad(), baseInputs(), false);
		expect(Object.keys(decision.files)).toEqual([
			"src/a.txt",
		]);

		const named = makeTask({
			inputs: [
				"node_modules/pkg/**",
			],
		});
		expect(Object.keys((await checkCache(dir, named, baseInputs(), false)).files)).toEqual([
			"node_modules/pkg/x.txt",
		]);
	});

	test("inside git: node_modules is never hashed, even committed and not ignored", async () => {
		mkdirSync(join(dir, "node_modules", "pkg"), {
			recursive: true,
		});
		writeFileSync(join(dir, "node_modules", "pkg", "x.txt"), "dep");
		expect(await initGit(dir)).toBe(true);
		const decision = await checkCache(dir, broad(), baseInputs(), false);
		expect(Object.keys(decision.files)).toEqual([
			"src/a.txt",
		]);
	});

	test("inside git: a new untracked input file is seen and misses; an ignored one is not", async () => {
		expect(await initGit(dir)).toBe(true);
		writeFileSync(join(dir, ".gitignore"), ".dobun/\nout/\n*.log.txt\n");
		const task = broad();
		await primed(task);

		writeFileSync(join(dir, "src", "debug.log.txt"), "ignored");
		// A task with no predecessors reuses the run's file list; a new run (or watch) reads it again.
		const { invalidateFileLists } = await import("~/core/globs");
		invalidateFileLists();
		expect((await checkCache(dir, task, baseInputs(), false)).hit).toBe(true);

		writeFileSync(join(dir, "src", "new.txt"), "untracked");
		invalidateFileLists();
		const diagnosis = await diagnoseCache(dir, task, baseInputs(), false);
		expect(diagnosis.hit).toBe(false);
		expect(diagnosis.reasons).toEqual([
			{
				kind: "inputs-changed",
				added: [
					"src/new.txt",
				],
				removed: [],
				modified: [],
			},
		]);
	});

	test("inside git: a pattern into an ignored directory is read from disk", async () => {
		expect(await initGit(dir)).toBe(true);
		mkdirSync(join(dir, "out"), {
			recursive: true,
		});
		writeFileSync(join(dir, "out", "bundle.txt"), "built");
		const task = makeTask({
			inputs: [
				"out/**",
			],
		});
		expect(Object.keys((await checkCache(dir, task, baseInputs(), false)).files)).toEqual([
			"out/bundle.txt",
		]);
		// The broad pattern does not reach into the ignored directory.
		expect(Object.keys((await checkCache(dir, broad(), baseInputs(), false)).files)).toEqual([
			"src/a.txt",
		]);
	});
});

describe("the state directory", () => {
	test("writing the cache creates it with a .gitignore of *", async () => {
		const task = makeTask();
		await writeCache(dir, task, await checkCache(dir, task, baseInputs(), false));
		expect(readFileSync(join(dir, ".dobun", ".gitignore"), "utf8")).toBe("*\n");
	});

	test("an existing .gitignore is kept", async () => {
		const { ensureStateDir } = await import("~/core/cache");
		mkdirSync(join(dir, ".dobun"));
		writeFileSync(join(dir, ".dobun", ".gitignore"), "custom\n");
		expect(ensureStateDir(dir, "cache")).toBe(join(dir, ".dobun", "cache"));
		expect(readFileSync(join(dir, ".dobun", ".gitignore"), "utf8")).toBe("custom\n");
	});
});
