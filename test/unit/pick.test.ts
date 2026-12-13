/** Picker filtering. */

import { describe, expect, test } from "bun:test";
import { filterItems, scoreItem } from "~/cli/pick";

describe("picker filtering", () => {
	const items = [
		{
			name: "db:reset",
			desc: "Wipe the schema",
		},
		{
			name: "db:restore",
			desc: "Restore from a dump",
		},
		{
			name: "deploy",
			desc: "Ship it",
		},
	];

	test("prefix beats substring beats description beats subsequence", () => {
		expect(scoreItem(items[0] as (typeof items)[number], "db:re")).toBeGreaterThan(
			scoreItem(items[2] as (typeof items)[number], "schema"),
		);
		// Subsequence only: the shorter name ranks first.
		expect(filterItems(items, "rst").map((i) => i.name)).toEqual([
			"db:reset",
			"db:restore",
		]);
		expect(filterItems(items, "ship").map((i) => i.name)).toEqual([
			"deploy",
		]);
		expect(filterItems(items, "zzz")).toEqual([]);
		expect(filterItems(items, "").length).toBe(3);
	});
});
