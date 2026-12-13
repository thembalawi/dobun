import { defineTasks } from "dobun";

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
