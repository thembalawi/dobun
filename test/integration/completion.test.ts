/** Shell completion, end to end. */

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CLI, cliEnv, copyFixture } from "./helpers";

describe("completion", () => {
	const complete = async (cwd: string, words: string[]): Promise<string[]> => {
		const proc = Bun.spawn(
			[
				process.execPath,
				CLI,
				"__complete",
				"--",
				...words,
			],
			{
				cwd,
				stdout: "pipe",
				stderr: "pipe",
				env: cliEnv(),
			},
		);
		const out = await new Response(proc.stdout).text();
		await proc.exited;
		return out
			.split("\n")
			.filter((l) => l !== "")
			.map((l) => l.split("\t")[0] as string);
	};

	test("flag values, positional values, namespaces, steps and modes", async () => {
		const dir = copyFixture("release");
		expect(
			await complete(dir, [
				"logs",
				"",
			]),
		).toEqual([
			"api",
			"web",
		]);
		expect(
			await complete(dir, [
				"feed",
				"--source",
				"",
			]),
		).toEqual([
			"eco",
			"metal",
			"all",
		]);
		expect(
			await complete(dir, [
				"db",
				"",
			]),
		).toEqual([
			"backup",
			"reset",
		]);
		expect(
			await complete(dir, [
				"gate",
				"--from",
				"",
			]),
		).toEqual([
			"fix",
			"tsc",
			"test",
		]);
		expect(
			await complete(dir, [
				"--mode",
				"",
			]),
		).toEqual([
			"dev",
			"prod",
		]);
	});

	test("the task list is cached and refreshed when do.ts changes", async () => {
		const dir = copyFixture("release");
		expect(
			await complete(dir, [
				"hel",
			]),
		).toEqual([
			"hello",
		]);
		expect(existsSync(join(dir, ".dun", "complete.json"))).toBe(true);
		const doTs = join(dir, "do.ts");
		writeFileSync(
			doTs,
			readFileSync(doTs, "utf8").replace('hello: "echo hello-from-command"', 'helloworld: "echo hi"'),
		);
		expect(
			await complete(dir, [
				"hel",
			]),
		).toEqual([
			"helloworld",
		]);
	});
});
