/** Small utilities. */

import { describe, expect, test } from "bun:test";
import { didYouMean, levenshtein } from "~/core/util";

describe("util", () => {
	test("levenshtein and did-you-mean", () => {
		expect(levenshtein("build", "build")).toBe(0);
		expect(levenshtein("", "abc")).toBe(3);
		expect(levenshtein("abc", "")).toBe(3);
		expect(levenshtein("biuld", "build")).toBe(2);
		expect(
			didYouMean("biuld", [
				"build",
				"test",
			]),
		).toBe("build");
		expect(
			didYouMean("zzzzzz", [
				"build",
			]),
		).toBeUndefined();
	});
});
