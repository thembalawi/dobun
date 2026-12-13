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
	nested: process.env.DOBUN_NESTED,
	mode: process.env.DOBUN_MODE,
};

afterEach(() => {
	for (const [key, value] of [
		[
			"DOBUN_NESTED",
			saved.nested,
		],
		[
			"DOBUN_MODE",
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
		delete process.env.DOBUN_NESTED;
		process.env.DOBUN_MODE = "prod";
		expect(resolveMode(project, undefined)).toBe("dev");
	});

	it("a nested run inherits the parent's mode", () => {
		process.env.DOBUN_NESTED = "1";
		process.env.DOBUN_MODE = "prod";
		expect(resolveMode(project, undefined)).toBe("prod");
	});

	it("an explicit --mode wins over the inherited one", () => {
		process.env.DOBUN_NESTED = "1";
		process.env.DOBUN_MODE = "prod";
		expect(resolveMode(project, "dev")).toBe("dev");
	});

	it("an inherited mode this project does not declare falls back to the first", () => {
		process.env.DOBUN_NESTED = "1";
		process.env.DOBUN_MODE = "staging";
		expect(resolveMode(project, undefined)).toBe("dev");
	});
});
