import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	COLOURS,
	captureScenes,
	inPlanOrder,
	MEDIA,
	normalise,
	PROJECT,
	parseAnsi,
	plainOf,
	type Scene,
	wrapLines,
} from "../../scripts/scenes";

const ESC = String.fromCharCode(27);

describe("parseAnsi", () => {
	test("splits styled runs and merges runs with the same style", () => {
		const lines = parseAnsi(`${ESC}[1mbold${ESC}[22m plain ${ESC}[31mred${ESC}[39m${ESC}[31m too${ESC}[0m`);

		expect(lines).toEqual([
			[
				{
					text: "bold",
					fg: null,
					bold: true,
					dim: false,
				},
				{
					text: " plain ",
					fg: null,
					bold: false,
					dim: false,
				},
				{
					text: "red too",
					fg: "red",
					bold: false,
					dim: false,
				},
			],
		]);
	});

	test("reads dim, reset and the bright colours", () => {
		const lines = parseAnsi(`${ESC}[2mdim${ESC}[0m|${ESC}[92mgo${ESC}[m`);

		expect(lines[0]).toEqual([
			{
				text: "dim",
				fg: null,
				bold: false,
				dim: true,
			},
			{
				text: "|",
				fg: null,
				bold: false,
				dim: false,
			},
			{
				text: "go",
				fg: "bright-green",
				bold: false,
				dim: false,
			},
		]);
	});

	test("drops other escape sequences, carriage returns, trailing blanks and a trailing empty line", () => {
		const lines = parseAnsi(`${ESC}[2Kone  \r\n\ntwo${ESC}[0m   \n`);

		expect(lines.map(plainOf)).toEqual([
			"one",
			"",
			"two",
		]);
	});

	test("knows all sixteen colour names in order", () => {
		expect(COLOURS).toHaveLength(16);
		expect(parseAnsi(`${ESC}[37mx`)[0]?.[0]?.fg).toBe("white");
	});
});

describe("normalise and inPlanOrder", () => {
	test("replaces durations, totals and fingerprints", () => {
		const raw = [
			`${ESC}[32m✓${ESC}[39m lint ${ESC}[2m(412ms)${ESC}[22m`,
			`${ESC}[2m— 4 ok · 1.2s total · critical path 1.1s (test → build)${ESC}[22m`,
			"fingerprint 4e661a7b14407627",
		].join("\n");

		expect(normalise(raw).split("\n")).toEqual([
			`${ESC}[32m✓${ESC}[39m lint ${ESC}[2m(430ms)${ESC}[22m`,
			`${ESC}[2m— 4 ok · 880ms total · critical path 850ms (test → build)${ESC}[22m`,
			"fingerprint 0123456789abcdef",
		]);
	});

	test("refuses a duration it cannot normalise", () => {
		expect(() => normalise(`${ESC}[32m✓${ESC}[39m other ${ESC}[2m(412ms)${ESC}[22m`)).toThrow("unnormalised duration");
	});

	test("puts finished tasks in plan order and keeps the summary last", () => {
		const lines = parseAnsi(
			[
				"test | a",
				"✓ test (cached)",
				"lint | b",
				"✓ lint (cached)",
				"— 2 ok",
			].join("\n"),
		);

		expect(inPlanOrder(lines).map(plainOf)).toEqual([
			"lint | b",
			"✓ lint (cached)",
			"test | a",
			"✓ test (cached)",
			"— 2 ok",
		]);
	});
});

describe("wrapLines", () => {
	test("breaks at the column and keeps each piece's style", () => {
		const wrapped = wrapLines(parseAnsi(`${ESC}[1mabcdef${ESC}[22mgh`), 4);

		expect(wrapped.map(plainOf)).toEqual([
			"abcd",
			"efgh",
		]);
		expect(wrapped[1]?.map((span) => span.bold)).toEqual([
			true,
			false,
		]);
	});
});

describe("the four scenes", () => {
	test("run the real CLI with the declared exit codes, deterministically, and leave the project clean", async () => {
		const tsconfig = readFileSync(join(PROJECT, "tsconfig.json"), "utf8");
		const first = await captureScenes();
		const second = await captureScenes();

		expect(second).toEqual(first);
		expect(first.map((scene) => scene.headline)).toEqual([
			"Every task in one typed file",
			"Runs in parallel, skips what did not change",
			"Flags checked before anything runs",
			"Says why it ran again",
		]);

		const exits = first.map((scene) => scene.commands.map((command) => command.exit));

		expect(exits).toEqual([
			[
				0,
			],
			[
				0,
				0,
			],
			[
				2,
				2,
			],
			[
				0,
				0,
			],
		]);

		const text = first.map((scene) => scene.lines.map(plainOf).join("\n"));

		expect(text[0]).toContain("lint");
		expect(text[0]).toContain("deploy");
		expect(text[1]).toContain("✓ build (20ms)");
		expect(text[1]).toContain("— 4 ok (4 cached) · 8ms total");
		expect(text[2]).toContain('invalid value "prod" for --env');
		expect(text[2]).toContain("<=8");
		expect(text[2]).not.toContain("wrote dist");
		expect(text[3]).toContain("inputs changed (modified: tsconfig.json)");
		expect(text[3]).toContain("lint       would skip (cached)");

		for (const scene of first) {
			expect(scene.columns).toBe(80);
			expect(scene.lines[0]).toEqual([
				{
					text: "$ ",
					fg: null,
					bold: false,
					dim: true,
				},
				{
					text: scene.commands[0]?.shown ?? "",
					fg: null,
					bold: true,
					dim: false,
				},
			]);
			for (const line of scene.lines) {
				expect(
					[
						...plainOf(line),
					].length,
				).toBeLessThanOrEqual(80);
			}
		}

		const everything = JSON.stringify(first);

		expect(everything).not.toContain(PROJECT);
		expect(everything).not.toContain(process.env.HOME ?? "\u0000");
		expect(everything).not.toContain("/home/");
		expect(existsSync(join(PROJECT, ".dobun"))).toBe(false);
		expect(existsSync(join(PROJECT, "dist"))).toBe(false);
		expect(readFileSync(join(PROJECT, "tsconfig.json"), "utf8")).toBe(tsconfig);
	}, 60_000);

	test("the committed files have the scene shape and the demo draws scene 2", () => {
		for (const index of [
			1,
			2,
			3,
			4,
		]) {
			const scene = JSON.parse(readFileSync(join(MEDIA, "scenes", `${index}.json`), "utf8")) as Scene;

			expect(scene.columns).toBe(80);
			expect(scene.lines.length).toBeGreaterThan(2);
			for (const span of scene.lines.flat()) {
				expect(Object.keys(span)).toEqual([
					"text",
					"fg",
					"bold",
					"dim",
				]);
				expect(span.fg === null || COLOURS.includes(span.fg)).toBe(true);
			}
		}

		const demo = readFileSync(join(MEDIA, "demo.svg"), "utf8");

		expect(demo).toContain("<svg");
		expect(demo).toContain("monospace");
		expect(demo).not.toContain("@font-face");
		expect(demo).not.toContain("href");
		expect(demo).toContain("(cached)");
	});
});
