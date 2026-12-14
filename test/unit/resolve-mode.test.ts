import { afterEach, describe, expect, it } from "bun:test";
import { resolveMode } from "~/cli/plan";
import type { Project } from "~/core/model";

const project = {
	modes: [
		"dev",
		"prod",
	],
} as unknown as Project;
const saved = {
	nested: process.env.DUN_NESTED,
	mode: process.env.DUN_MODE,
};

afterEach(() => {
	for (const [key, value] of [
		[
			"DUN_NESTED",
			saved.nested,
		],
		[
			"DUN_MODE",
			saved.mode,
		],
	] as const) {
		if (value === undefined) {
			delete process.env[key];
		} else {
			process.env[key] = value;
		}
	}
});

describe("resolveMode", () => {
	it("defaults to the first declared mode", () => {
		delete process.env.DUN_NESTED;
		process.env.DUN_MODE = "prod";
		expect(resolveMode(project, undefined)).toBe("dev");
	});

	it("a nested run inherits the parent's mode", () => {
		process.env.DUN_NESTED = "1";
		process.env.DUN_MODE = "prod";
		expect(resolveMode(project, undefined)).toBe("prod");
	});

	it("an explicit --mode wins over the inherited one", () => {
		process.env.DUN_NESTED = "1";
		process.env.DUN_MODE = "prod";
		expect(resolveMode(project, "dev")).toBe("dev");
	});

	it("an inherited mode this project does not declare falls back to the first", () => {
		process.env.DUN_NESTED = "1";
		process.env.DUN_MODE = "staging";
		expect(resolveMode(project, undefined)).toBe("dev");
	});
});
