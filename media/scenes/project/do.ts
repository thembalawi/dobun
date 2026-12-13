import { z } from "zod";
import { defineTasks, task } from "../../../src/index";

export default defineTasks({
	lint: {
		group: "Verify",
		desc: "Lint the sources",
		inputs: [
			"src/**/*.ts",
		],
		run: async ({ $ }) => {
			await $`sleep 0.4`;
			console.log("checked 12 files");
		},
	},
	typecheck: {
		group: "Verify",
		desc: "Type-check the sources",
		inputs: [
			"src/**/*.ts",
			"tsconfig.json",
		],
		run: async ({ $ }) => {
			await $`sleep 0.6`;
			console.log("no type errors");
		},
	},
	test: {
		group: "Verify",
		desc: "Run the test suite",
		inputs: [
			"src/**/*.ts",
		],
		run: async ({ $ }) => {
			await $`sleep 0.8`;
			console.log("48 passed");
		},
	},
	build: {
		group: "Release",
		desc: "Bundle the app",
		deps: [
			"lint",
			"typecheck",
			"test",
		],
		inputs: [
			"src/**/*.ts",
		],
		outputs: [
			"dist/**",
		],
		run: async ({ $ }) => {
			await $`mkdir -p dist`;
			await Bun.write("dist/app.js", "console.log('app');\n");
			console.log("wrote dist/app.js");
		},
	},
	deploy: task({
		group: "Release",
		desc: "Ship a build to an environment",
		deps: [
			"build",
		],
		args: {
			env: {
				type: "string",
				choices: [
					"staging",
					"production",
				],
				default: "staging",
				description: "target environment",
			},
			replicas: z.coerce.number().int().min(1).max(8).default(2),
		},
		env: z.object({
			DEPLOY_TOKEN: z.string().min(8),
		}),
		run: async ({ args, log }) => {
			log.info(`deployed to ${args.env} on ${args.replicas} instances`);
		},
	}),
});
