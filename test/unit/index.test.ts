/** The library entry. */

import { describe, expect, test } from "bun:test";
import { isNamespace, isTasks, optionsOf } from "~/core/config";
import { defineTasks, from, ns, optional, task } from "~/index";

describe("library entry", () => {
	test("task() brands, optional/from build refs, ns wraps, defineTasks keeps options", () => {
		const built = task({
			run: () => 1,
		});
		expect((built as unknown as Record<string, unknown>)["~built"]).toBe(true);
		expect(Object.keys(built)).toEqual([
			"run",
		]);
		expect(optional("x")).toEqual({
			task: "x",
			optional: true,
		});
		expect(from("built", built)).toEqual({
			task: "built",
		});
		const group = ns({
			a: "echo a",
		});
		expect(isNamespace(group)).toBe(true);
		expect(isNamespace({})).toBe(false);
		const tasks = defineTasks(
			{
				group,
				b: "echo b",
			},
			{
				modes: [
					"dev",
				],
			},
		);
		expect(isTasks(tasks)).toBe(true);
		expect(isTasks({})).toBe(false);
		expect(optionsOf(tasks)?.modes).toEqual([
			"dev",
		]);
		expect(
			optionsOf(
				defineTasks({
					c: "x",
				}),
			),
		).toBeUndefined();
	});
});
