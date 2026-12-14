import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { CLI, cliEnv, tempProject } from "./helpers";

/**
 * The worker hands its result over IPC and exits only after the parent's ack.
 * Exiting on the send callback alone lost results on Windows runners, so a
 * green task failed with "exited with code 0".
 */
describe("__worker result handshake", () => {
	test("the worker holds its result until the parent acks, then exits with the task's code", async () => {
		const dir = tempProject("worker-ack", {
			"do.ts": `import { defineTasks } from "{{dun}}";
export default defineTasks({ make: { run: () => ({ made: 1 }) } });
`,
		});
		const messages: unknown[] = [];
		let resolveResult: () => void = () => {};
		const result = new Promise<void>((done) => {
			resolveResult = done;
		});
		const proc = Bun.spawn(
			[
				process.execPath,
				"--no-env-file",
				CLI,
				"__worker",
			],
			{
				cwd: dir,
				env: cliEnv(),
				stdout: "ignore",
				stderr: "ignore",
				serialization: "advanced",
				ipc: (message: unknown) => {
					messages.push(message);
					resolveResult();
				},
			},
		);
		try {
			proc.send({
				type: "run",
				configPath: join(dir, "do.ts"),
				taskName: "make",
				fullName: "make",
				cwd: dir,
				env: {},
				shellEnv: {},
				args: {},
				rest: [],
				depsData: {},
				root: dir,
				mode: "",
			});
			await result;
			expect(messages).toEqual([
				{
					type: "result",
					ok: true,
					output: {
						made: 1,
					},
				},
			]);

			// No ack yet: the worker must still be alive.
			const early = await Promise.race([
				proc.exited.then(() => "exited"),
				new Promise<string>((done) => setTimeout(() => done("alive"), 500)),
			]);
			expect(early).toBe("alive");

			proc.send({
				type: "ack",
			});
			expect(await proc.exited).toBe(0);
		} finally {
			proc.kill();
		}
	});
});
