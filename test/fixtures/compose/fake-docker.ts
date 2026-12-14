/**
 * Stands in for `docker` in tests; never runs Docker. Each call appends one
 * JSON line to $FAKE_DOCKER_LOG: argv, cwd, stdin and the env keys tests
 * look at. Stdin is read only with $FAKE_DOCKER_STDIN=1 (an inherited stdin
 * may never end). $FAKE_EXIT sets the exit code; $FAKE_DOCKER_SLEEP (ms)
 * waits first.
 */

import { appendFileSync } from "node:fs";

const stdin = process.env.FAKE_DOCKER_STDIN === "1" ? await Bun.stdin.text() : "";
const log = process.env.FAKE_DOCKER_LOG;
if (log !== undefined) {
	appendFileSync(
		log,
		`${JSON.stringify({
			argv: process.argv.slice(2),
			cwd: process.cwd(),
			stdin,
			COMPOSE_BAKE: process.env.COMPOSE_BAKE ?? null,
			TASK_VALUE: process.env.TASK_VALUE ?? null,
		})}\n`,
	);
}
const sleep = Number(process.env.FAKE_DOCKER_SLEEP ?? "0");
if (sleep > 0) {
	await Bun.sleep(sleep);
}
process.exit(Number(process.env.FAKE_EXIT ?? "0"));
