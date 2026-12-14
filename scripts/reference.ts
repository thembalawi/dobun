/**
 * Write dist/reference.json: every command, flag and environment variable of
 * the CLI, from the registry (the same data `--help` renders). The site's CLI
 * page reads this file, so it never retypes a flag. Run after the build, which
 * empties dist/. An argument writes somewhere else: `bun scripts/reference.ts out.json`.
 */

import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { reference } from "~/cli/help";

const out =
	process.argv[2] !== undefined ? resolve(process.argv[2]) : join(import.meta.dir, "..", "dist", "reference.json");
mkdirSync(dirname(out), {
	recursive: true,
});
await Bun.write(out, `${JSON.stringify(reference(), null, "\t")}\n`);
console.log(`wrote ${out}`);
