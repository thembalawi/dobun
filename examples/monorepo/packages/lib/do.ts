import { defineTasks } from "@mbalawi/dun";

export default defineTasks({
	build: {
		desc: "Build the shared library",
		inputs: [
			"src/**/*.ts",
		],
		outputs: [
			"dist/**",
		],
		run: "bun build src/index.ts --outdir dist --target bun",
	},
});
