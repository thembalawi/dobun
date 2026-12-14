/**
 * Type budget: inline typing must stay cheap for a large do.ts. A generated
 * 200-task file (commands, deps, flags, env lists and schemas, steps, a
 * namespace, `from`) is type-checked with `tsc --extendedDiagnostics`, and the
 * test gates on the instantiation count and the memory tsc reports. Time is
 * not gated: it varies too much between machines and CI runners.
 *
 * The limits sit about 50% above the counts measured when this test was
 * written (see BASELINE). A failure means a type change made every user's
 * editor slower: find the cause before raising a limit.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO = join(import.meta.dir, "..", "..");
const TASKS = 200;

/** Measured on Linux, Bun 1.4.5, TypeScript 6.0.3. */
const BASELINE = {
	instantiations: 438_840,
	memoryKb: 387_000,
};
const LIMITS = {
	instantiations: Math.ceil(BASELINE.instantiations * 1.5),
	memoryKb: Math.ceil(BASELINE.memoryKb * 1.5),
};

const scratch = mkdtempSync(join(tmpdir(), "dun-types-budget-"));
afterAll(() => {
	rmSync(scratch, {
		recursive: true,
		force: true,
	});
});

/** One task per shape, cycling, each depending on earlier tasks so the name checks have work to do. */
function taskSource(i: number): string {
	const name = `t${i}`;
	switch (i % 6) {
		case 0:
			return `\t${name}: "echo ${name}",`;
		case 1:
			return `\t${name}: { desc: "Task ${i}", deps: ["t${i - 1}"], inputs: ["src/**/*.ts"], outputs: ["dist/${name}/**"], run: "bun build src/${name}.ts" },`;
		case 2:
			return `\t${name}: {
		args: { name: { type: "string", default: "x" }, flag: { type: "boolean" }, pick: { type: "string", choices: ["a", "b"] } },
		positional: ["name"],
		env: ["API_URL", "TOKEN_${i}"],
		run: ({ args, env }) => { args.name.toUpperCase(); args.pick?.length; env.API_URL.length; env.TOKEN_${i}.length; },
	},`;
		case 3:
			return `\t${name}: {
		deps: ["t${i - 1}", "t${i - 2}"],
		env: z.object({ PORT_${i}: z.coerce.number().default(${i}) }),
		run: async ({ $, env }) => { await $\`echo \${env.PORT_${i}}\`; },
	},`;
		case 4:
			return `\t${name}: { steps: ["t${i - 4}", "t${i - 3}"], modes: ["prod"], help: "Long help ${i}" },`;
		default:
			return `\t${name}: { deps: [from("version", version)], run: ({ deps }) => deps.version.tag.length },`;
	}
}

function generate(): string {
	const lines = [
		`import { z } from "zod";`,
		`import { defineTasks, from, ns, task } from "@mbalawi/dun";`,
		"",
		`const version = task({ run: () => ({ tag: "1.2.3" }) });`,
		"",
		"export default defineTasks(",
		"{",
		"\tversion,",
	];
	for (let i = 0; i < TASKS - 10; i++) {
		lines.push(taskSource(i));
	}
	lines.push("\tgroup: ns({");
	for (let i = 0; i < 10; i++) {
		lines.push(`\t\tn${i}: { deps: ["t${i}"], run: "echo n${i}" },`);
	}
	lines.push("\t}),", "},", `{ modes: ["dev", "prod"] },`, ");", "");
	return lines.join("\n");
}

function tsconfig(): string {
	const repo = REPO.replaceAll("\\", "/");
	return JSON.stringify({
		extends: `${repo}/tsconfig.json`,
		compilerOptions: {
			typeRoots: [
				`${repo}/node_modules/@types`,
			],
			paths: {
				"~/*": [
					`${repo}/src/*`,
				],
				"@mbalawi/dun": [
					`${repo}/src/index.ts`,
				],
				zod: [
					`${repo}/node_modules/zod`,
				],
			},
		},
		include: [
			"do.ts",
		],
		exclude: [],
	});
}

/** A number from a `--extendedDiagnostics` line such as `Instantiations:  12345` or `Memory used:  9000K`. */
function stat(output: string, label: string): number {
	const match = new RegExp(`^${label}:\\s+([\\d,]+)`, "m").exec(output);
	if (match === null) {
		throw new Error(`tsc printed no "${label}" line:\n${output}`);
	}
	return Number((match[1] as string).replaceAll(",", ""));
}

describe("type budget", () => {
	test(
		`a ${TASKS}-task do.ts stays within the instantiation and memory limits`,
		async () => {
			writeFileSync(join(scratch, "do.ts"), generate());
			writeFileSync(join(scratch, "tsconfig.json"), tsconfig());
			const proc = Bun.spawn(
				[
					process.execPath,
					join(REPO, "node_modules", "typescript", "bin", "tsc"),
					"-p",
					scratch,
					"--extendedDiagnostics",
				],
				{
					cwd: scratch,
					stdout: "pipe",
					stderr: "pipe",
				},
			);
			const [stdout, stderr, code] = await Promise.all([
				new Response(proc.stdout).text(),
				new Response(proc.stderr).text(),
				proc.exited,
			]);
			const output = `${stdout}${stderr}`;
			// The generated file must type-check: a budget over broken code means nothing.
			expect(output).not.toContain("error TS");
			expect(code).toBe(0);
			const instantiations = stat(output, "Instantiations");
			const memoryKb = stat(output, "Memory used");
			console.log(`types budget: ${instantiations} instantiations, ${memoryKb}K memory`);
			expect(instantiations).toBeLessThanOrEqual(LIMITS.instantiations);
			expect(memoryKb).toBeLessThanOrEqual(LIMITS.memoryKb);
		},
		{
			timeout: 120_000,
		},
	);
});
