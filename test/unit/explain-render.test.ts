import { describe, expect, test } from "bun:test";
import { profileText, reasonText } from "~/cli/explain-render";

describe("explain wording", () => {
	test("miss reasons in words: mode and env changes name keys, never values", () => {
		expect(
			reasonText({
				kind: "mode-changed",
				previous: "dev",
				current: "prod",
			}),
		).toBe("mode changed (dev -> prod)");
		expect(
			reasonText({
				kind: "mode-changed",
				previous: "",
				current: "prod",
			}),
		).toBe("mode changed (none -> prod)");
		expect(
			reasonText({
				kind: "mode-changed",
				previous: "dev",
				current: "",
			}),
		).toBe("mode changed (dev -> none)");
		expect(
			reasonText({
				kind: "env-changed",
				keys: [
					"API_URL",
					"DATABASE_URL",
				],
			}),
		).toBe("env changed (API_URL, DATABASE_URL)");
		expect(
			reasonText({
				kind: "env-changed",
				keys: [
					"A",
					"B",
					"C",
					"D",
					"E",
				],
			}),
		).toBe("env changed (A, B, C, +2 more)");
		expect(
			reasonText({
				kind: "env-changed",
			}),
		).toBe("env changed");
		expect(
			reasonText({
				kind: "env-changed",
				keys: [],
			}),
		).toBe("env changed");
	});

	test("every other miss reason has its words", () => {
		expect(
			reasonText({
				kind: "no-manifest",
			}),
		).toBe("no previous run");
		expect(
			reasonText({
				kind: "forced",
			}),
		).toBe("--force");
		expect(
			reasonText({
				kind: "def-changed",
			}),
		).toBe("task definition changed");
		expect(
			reasonText({
				kind: "args-changed",
			}),
		).toBe("args changed");
		expect(
			reasonText({
				kind: "rest-changed",
			}),
		).toBe("passthrough args changed");
		expect(
			reasonText({
				kind: "deps-changed",
			}),
		).toBe("dependency fingerprints changed");
		expect(
			reasonText({
				kind: "dep-outputs-changed",
			}),
		).toBe("dependency outputs changed");
		expect(
			reasonText({
				kind: "outputs-missing",
			}),
		).toBe("declared outputs missing");
	});

	test("input changes list modified, added and removed files, three at most each", () => {
		expect(
			reasonText({
				kind: "inputs-changed",
				modified: [
					"a.ts",
				],
				added: [
					"b.ts",
					"c.ts",
					"d.ts",
					"e.ts",
				],
				removed: [
					"f.ts",
				],
			}),
		).toBe("inputs changed (modified: a.ts; added: b.ts, c.ts, d.ts, +1 more; removed: f.ts)");
		expect(
			reasonText({
				kind: "inputs-changed",
				modified: [],
				added: [],
				removed: [
					"gone.ts",
				],
			}),
		).toBe("inputs changed (removed: gone.ts)");
	});

	test("profile lines", () => {
		expect(profileText("foreground", 1)).toBe("foreground (one task at a time, attached to this terminal)");
		expect(profileText("piped", 8)).toBe("piped (output captured by dobun) · concurrency 8");
	});
});
