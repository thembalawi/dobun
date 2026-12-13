/**
 * Stands in for the `ssh` client in tests; never contacts a host. Each call
 * appends one JSON line to $FAKE_SSH_LOG: the options, target, remote
 * command and what arrived on stdin.
 *
 * - `-o ControlMaster=auto -o ControlPath=P`: creates P, like a master would.
 * - `-O exit`: removes P.
 * - $FAKE_SSH_RUN=1 (POSIX only): runs the remote command with `sh -c`.
 * - Otherwise prints `target=` and `command=` lines, then `stdin=` when
 *   something arrived. $FAKE_SSH_SLEEP (ms) waits first; $FAKE_EXIT sets
 *   the exit code.
 */

import { appendFileSync, existsSync, rmSync, writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
const options: string[] = [];
const flags: string[] = [];
let control: string | undefined;
let i = 0;
for (; i < argv.length; i++) {
	const arg = argv[i] as string;
	if (arg === "-o" || arg === "-p" || arg === "-O" || arg === "-i") {
		const value = argv[++i] as string;
		if (arg === "-o") {
			options.push(value);
		} else {
			flags.push(arg, value);
		}
		if (value.startsWith("ControlPath=")) {
			control = value.slice("ControlPath=".length);
		}
		continue;
	}
	if (arg.startsWith("-")) {
		flags.push(arg);
		continue;
	}
	break;
}
const target = argv[i];
const command = argv[i + 1];
const exitRequest = flags.includes("-O");
// With -t stdin is the terminal: reading it would wait for a person.
const stdin = exitRequest || flags.includes("-t") ? "" : await Bun.stdin.text();
const log = process.env.FAKE_SSH_LOG;
if (log !== undefined) {
	appendFileSync(
		log,
		`${JSON.stringify({
			options,
			flags,
			target,
			command,
			stdin,
		})}\n`,
	);
}
if (exitRequest) {
	if (control !== undefined) {
		rmSync(control, {
			force: true,
		});
	}
	process.exit(0);
}
if (control !== undefined && options.includes("ControlMaster=auto") && !existsSync(control)) {
	writeFileSync(control, "");
}
const sleep = Number(process.env.FAKE_SSH_SLEEP ?? "0");
if (sleep > 0) {
	await Bun.sleep(sleep);
}
if (process.env.FAKE_SSH_RUN === "1") {
	const proc = Bun.spawn(
		[
			"sh",
			"-c",
			command ?? "",
		],
		{
			stdin: new Blob([
				stdin,
			]),
			stdout: "inherit",
			stderr: "inherit",
		},
	);
	process.exit(await proc.exited);
}
console.log(`target=${target}`);
console.log(`command=${command}`);
if (stdin !== "") {
	console.log(`stdin=${stdin}`);
}
process.exit(Number(process.env.FAKE_EXIT ?? "0"));
