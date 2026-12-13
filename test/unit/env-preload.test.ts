/** Which keys Bun preloaded into the runner, and how the cascade drops them. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnvFile } from "~/core/envfile";
import { bunEnvFileNames, bunPreloadedKeys, loadLikeBun, resolveEnv, withoutBunPreload } from "~/core/envresolve";

const scratch = mkdtempSync(join(tmpdir(), "dobun-env-preload-"));
afterAll(() => {
	rmSync(scratch, {
		recursive: true,
		force: true,
	});
});

function project(name: string, files: Record<string, string>): string {
	const dir = join(scratch, name);
	mkdirSync(dir, {
		recursive: true,
	});
	for (const [file, text] of Object.entries(files)) {
		writeFileSync(join(dir, file), text);
	}
	return dir;
}

describe("the files Bun loads", () => {
	test("production and test pick their own files; anything else is development", () => {
		expect(bunEnvFileNames(undefined)).toEqual([
			".env",
			".env.development",
			".env.local",
			".env.development.local",
		]);
		expect(bunEnvFileNames("staging")).toEqual(bunEnvFileNames("development"));
		expect(bunEnvFileNames("production")).toEqual([
			".env",
			".env.production",
			".env.local",
			".env.production.local",
		]);
		expect(bunEnvFileNames("test")).toEqual([
			".env",
			".env.test",
			".env.test.local",
		]);
	});
});

describe("preloaded keys", () => {
	const dir = project("keys", {
		".env": "FOO=base\nBASE=one\nDERIVED=$BASE-x\nQUOTED='$BASE-q'\n",
		".env.development": "FOO=dev\n",
		".env.local": "LOCAL=yes\n",
	});

	test("a key counts when its value is what Bun made of the highest file", () => {
		const env = {
			FOO: "dev",
			BASE: "one",
			DERIVED: "one-x",
			QUOTED: "one-q",
			LOCAL: "yes",
			PATH: "/bin",
		};
		expect(bunPreloadedKeys(dir, env).sort()).toEqual([
			"BASE",
			"DERIVED",
			"FOO",
			"LOCAL",
			"QUOTED",
		]);
	});

	test("expansion uses the final values, so an exported variable it refers to counts", () => {
		expect(
			bunPreloadedKeys(dir, {
				BASE: "shell",
				DERIVED: "shell-x",
			}),
		).toEqual([
			"DERIVED",
		]);
	});

	test("a value the shell exported differs from the file and is kept", () => {
		expect(
			bunPreloadedKeys(dir, {
				FOO: "exported",
			}),
		).toEqual([]);
		const { env, preloaded } = withoutBunPreload(
			{
				FOO: "exported",
				BASE: "one",
			},
			dir,
		);
		expect(preloaded).toEqual([
			"BASE",
		]);
		expect(env).toEqual({
			FOO: "exported",
		});
	});

	test("NODE_ENV=test skips .env.local, as Bun does", () => {
		expect(
			bunPreloadedKeys(dir, {
				NODE_ENV: "test",
				LOCAL: "yes",
				FOO: "base",
			}).sort(),
		).toEqual([
			"FOO",
		]);
	});

	test("no env files: nothing is dropped", () => {
		const empty = project("empty", {});
		expect(
			withoutBunPreload(
				{
					FOO: "x",
				},
				empty,
			),
		).toEqual({
			env: {
				FOO: "x",
			},
			preloaded: [],
		});
	});
});

describe("the cascade after the preload is dropped", () => {
	test("a mode file beats a preloaded .env value; an exported value beats both", () => {
		const dir = project("cascade", {
			".env": "FOO=dev\nONLY_BASE=base\n",
			".env.prod": "FOO=prod\n",
		});
		const preloadedEnv = {
			NODE_ENV: "development",
			FOO: "dev",
			ONLY_BASE: "base",
		};
		const prod = resolveEnv(dir, preloadedEnv, "prod", dir);
		expect(prod.env.FOO).toBe("prod");
		expect(prod.keys.get("FOO")?.source).toBe(".env.prod");
		expect(prod.env.ONLY_BASE).toBe("base");
		expect(prod.preloaded.toSorted()).toEqual([
			"FOO",
			"ONLY_BASE",
		]);
		expect(prod.processEnv.FOO).toBeUndefined();

		const exported = resolveEnv(
			dir,
			{
				...preloadedEnv,
				FOO: "shell",
			},
			"prod",
			dir,
		);
		expect(exported.env.FOO).toBe("shell");
		expect(exported.keys.get("FOO")?.source).toBe("process");
	});

	test("files are preloaded from the launch directory, not the do.ts directory", () => {
		const root = project("root", {
			".env": "FOO=dev\n",
			".env.prod": "FOO=prod\n",
		});
		const elsewhere = project("elsewhere", {});
		const resolved = resolveEnv(
			root,
			{
				FOO: "dev",
			},
			"prod",
			elsewhere,
		);
		expect(resolved.preloaded).toEqual([]);
		expect(resolved.env.FOO).toBe("dev");
	});
});

describe("replaying Bun's own loader", () => {
	/**
	 * Files whose values depend on Bun's exact order: forward references in
	 * one file (single level), a higher file that refers to a lower one, a
	 * lower file that refers to a higher one, a cycle and a self reference.
	 */
	const FILES = {
		".env": [
			"FWD=$MID-f",
			"MID=$LEAF-m",
			"LEAF=leaf",
			"URL=http://$HOST/x",
			"HOST=env-host",
			"CYA=$CYB-a",
			"CYB=$CYA-b",
			"SELF=$SELF-s",
			"DOMAIN=example.com",
			"ESC=pre\\$LEAF",
			"",
		].join("\n"),
		".env.development": "ORIGIN=https://$DOMAIN\nLEAF=dev-leaf\n",
		".env.local": "HOST=local-host\n",
	};
	const dir = project("bun-replay", FILES);

	/** What a real `bun` process makes of the files, started with only PATH. */
	async function realBun(extra: Record<string, string> = {}): Promise<Record<string, string>> {
		const proc = Bun.spawn(
			[
				process.execPath,
				"-e",
				"console.log(JSON.stringify(process.env))",
			],
			{
				cwd: dir,
				env: {
					PATH: process.env.PATH ?? "",
					...extra,
				},
				stdout: "pipe",
				stderr: "ignore",
			},
		);
		return JSON.parse(await new Response(proc.stdout).text()) as Record<string, string>;
	}

	const fileKeys = [
		...new Set(
			Object.values(FILES).flatMap((text) => [
				...parseEnvFile(text).keys(),
			]),
		),
	].sort();

	test("loadLikeBun gives every key the value Bun gives it", async () => {
		const real = await realBun();
		const stack = bunEnvFileNames(undefined)
			.filter((name) => name in FILES)
			.map((name) => ({
				entries: parseEnvFile(FILES[name as keyof typeof FILES]),
			}));
		const replay = loadLikeBun(stack, {
			PATH: process.env.PATH ?? "",
		});
		for (const key of fileKeys) {
			expect(`${key}=${replay.get(key)}`).toBe(`${key}=${real[key]}`);
		}
	});

	test("every key a real bun preloaded is recognised, and a shell export is kept", async () => {
		const real = await realBun();
		expect(bunPreloadedKeys(dir, real).sort()).toEqual(fileKeys);

		const exported = await realBun({
			LEAF: "shell-leaf",
		});
		const preloaded = bunPreloadedKeys(dir, exported);
		expect(preloaded).not.toContain("LEAF");
		expect(preloaded.sort()).toEqual(fileKeys.filter((key) => key !== "LEAF"));
	});
});

describe("NODE_ENV set by an env file", () => {
	// Bun chooses its files from the shell's NODE_ENV before it reads them, so
	// a NODE_ENV from .env does not pick .env.production.
	const dir = project("node-env-in-file", {
		".env": "NODE_ENV=production\nA=dotenv\nSHARED=base\n",
		".env.production": "A=prodfile\nB=prodonly\n",
		".env.development": "A=devfile\nC=devonly\n",
	});

	async function realBun(extra: Record<string, string> = {}): Promise<Record<string, string>> {
		const proc = Bun.spawn(
			[
				process.execPath,
				"-e",
				"console.log(JSON.stringify(process.env))",
			],
			{
				cwd: dir,
				env: {
					PATH: process.env.PATH ?? "",
					...extra,
				},
				stdout: "pipe",
				stderr: "ignore",
			},
		);
		return JSON.parse(await new Response(proc.stdout).text()) as Record<string, string>;
	}

	test("with no NODE_ENV in the shell, the development files were preloaded", async () => {
		const real = await realBun();
		expect(real.NODE_ENV).toBe("production");
		expect(real.A).toBe("devfile");
		expect(bunPreloadedKeys(dir, real).sort()).toEqual([
			"A",
			"C",
			"NODE_ENV",
			"SHARED",
		]);
	});

	test("a shell NODE_ENV equal to the file's picks the production files", async () => {
		const real = await realBun({
			NODE_ENV: "production",
		});
		expect(real.A).toBe("prodfile");
		expect(bunPreloadedKeys(dir, real).sort()).toEqual([
			"A",
			"B",
			"NODE_ENV",
			"SHARED",
		]);
	});

	test("a different shell NODE_ENV is kept and picks its own files", async () => {
		const real = await realBun({
			NODE_ENV: "test",
		});
		expect(real.NODE_ENV).toBe("test");
		expect(bunPreloadedKeys(dir, real).sort()).toEqual([
			"A",
			"SHARED",
		]);
	});
});
