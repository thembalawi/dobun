/**
 * Compile-time checks for `modes`, `help`, `env` as a key list and `ctx.exec`.
 * Gated by `tsc --noEmit`; every @ts-expect-error must actually error.
 */

import { z } from "zod";
import type { ExecResult } from "~/index";
import { defineTasks, ns, task } from "~/index";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
declare function assertTrue<T extends true>(): void;

// --- env as a key list types ctx.env with exactly those keys -------------------
defineTasks({
	build: {
		env: [
			"API_URL",
			"TOKEN",
		],
		run: ({ env }) => {
			assertTrue<
				Equal<
					typeof env,
					Readonly<{
						API_URL: string;
						TOKEN: string;
					}>
				>
			>();
			// @ts-expect-error — MISSING is not listed
			env.MISSING;
		},
	},
	pure: {
		env: [],
		run: ({ env }) => {
			// @ts-expect-error — an empty list means no env at all
			env.PATH;
		},
	},
	schema: {
		env: z.object({
			PORT: z.coerce.number(),
		}),
		run: ({ env }) => {
			assertTrue<Equal<typeof env.PORT, number>>();
		},
	},
	raw: {
		run: ({ env }) => {
			assertTrue<Equal<typeof env, Readonly<Record<string, string | undefined>>>>();
		},
	},
	listed: ns({
		inner: {
			env: [
				"DB_URL",
			],
			run: ({ env }) => {
				assertTrue<Equal<typeof env.DB_URL, string>>();
			},
		},
	}),
	built: task({
		env: [
			"DEPLOY_HOST",
		],
		run: ({ env }) => {
			assertTrue<Equal<typeof env.DEPLOY_HOST, string>>();
			// @ts-expect-error — not listed
			env.OTHER;
		},
	}),
	// @ts-expect-error — env entries are key names, not values
	wrong: {
		env: [
			1,
		],
		run: () => {},
	},
});

// --- modes: only declared modes; help is free text -----------------------------
defineTasks(
	{
		deploy: {
			desc: "Deploy",
			help: "Ships the current build.\nRun from a clean tree.",
			modes: [
				"prod",
			],
			run: ({ mode }) => {
				assertTrue<Equal<typeof mode, "dev" | "prod">>();
			},
		},
		// @ts-expect-error — "staging" is not a declared mode
		broken: {
			modes: [
				"staging",
			],
			run: "echo",
		},
		// @ts-expect-error — help is text
		badHelp: {
			help: 3,
			run: "echo",
		},
	},
	{
		modes: [
			"dev",
			"prod",
		],
	},
);

// --- ctx.exec ------------------------------------------------------------------
defineTasks({
	release: {
		run: async ({ exec }) => {
			const result = await exec(
				[
					"bun",
					"pm",
					"pack",
				],
				{
					stdout: "pipe",
					stdin: "input text",
					nothrow: true,
				},
			);
			assertTrue<Equal<typeof result, ExecResult>>();
			assertTrue<Equal<typeof result.stdout, string>>();
			await exec(
				[
					"ls",
				],
				{
					// @ts-expect-error — stdout is "inherit" or "pipe"
					stdout: "ignore",
				},
			);
			// @ts-expect-error — argv is a list, not a command line
			await exec("ls -la");
		},
	},
});
