/** `--help` and the reference, rendered from the registry. */

import { describe, expect, test } from "bun:test";
import { argUsage, flagLabel, reference, renderCommandHelp, renderHelp } from "~/cli/help";
import { FLAGS, type FlagSpec } from "~/cli/registry";

const flag = (name: string): FlagSpec => (FLAGS as readonly FlagSpec[]).find((f) => f.name === name) as FlagSpec;

describe("help", () => {
	test("flag labels: short alias, value placeholder, choices, optional values", () => {
		expect(flagLabel(flag("mode"))).toBe("-m, --mode <name>");
		expect(flagLabel(flag("continue"))).toBe("    --continue");
		expect(flagLabel(flag("color"))).toBe("    --color <auto|always|never>");
		expect(flagLabel(flag("dry"))).toBe("    --dry[=json]");
		expect(flagLabel(flag("affected"))).toBe("    --affected[=<rev>]");
	});

	test("argument usage", () => {
		expect(
			argUsage({
				name: "task",
				values: "tasks",
				required: true,
				variadic: true,
			}),
		).toBe("<task...>");
		expect(
			argUsage({
				name: "run",
				values: "bg-runs",
				required: false,
				variadic: false,
			}),
		).toBe("[run]");
	});

	test("the global help: groups, flags, the after-task note, environment", () => {
		const text = renderHelp();
		for (const heading of [
			"Usage",
			"Tasks",
			"Background runs",
			"CI / CD",
			"More",
			"Flags",
			"Environment",
			"Set for every task",
		]) {
			expect(text).toContain(`\n${heading}\n`);
		}
		expect(text).toContain("dobun hooks run <hook>");
		expect(text).toContain("dobun skill path");
		expect(text).toContain("--mode, --yes, --from and --until may also follow the task name.");
		expect(text).not.toContain("__worker");
		expect(text).not.toContain("history");
	});

	test("a command's help: usage, actions with the default marked, its own flags", () => {
		const text = renderCommandHelp("skill");
		expect(text).toContain("dobun skill install");
		expect(text).toContain("(default)");
		expect(text).toContain("--global");
		expect(renderCommandHelp("graph")).toContain("--dot");
		expect(renderCommandHelp("__worker")).toBe(renderHelp());
	});

	test("the reference is JSON-safe and complete", () => {
		const ref = reference();
		expect(JSON.parse(JSON.stringify(ref))).toEqual(ref);
		expect(ref.commands.some((command) => command.name === "__complete")).toBe(false);
		expect(ref.flags.find((f) => f.name === "reveal")?.label).toBe("--reveal");
		expect(ref.env.every((variable) => variable.kind === "read" || variable.kind === "set")).toBe(true);
	});
});
