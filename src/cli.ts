#!/usr/bin/env bun
/**
 * dobun CLI entry. Keep this module's static imports minimal — everything
 * beyond parsing and error handling is loaded lazily per command.
 */

import { pathToFileURL } from "node:url";
import { localInstall } from "~/cli/local";
import { parseCli, wantsJsonErrors } from "~/cli/parse";
import { DobunError, EXIT } from "~/core/errors";
import { red, setColorMode, stderrLine } from "~/core/logger";

async function main(): Promise<number> {
	const { command, flags } = parseCli(process.argv.slice(2));
	setColorMode(flags.color);

	switch (command.kind) {
		case "help": {
			const { renderCommandHelp, renderHelp } = await import("~/cli/help");
			process.stdout.write(command.command === undefined ? renderHelp() : renderCommandHelp(command.command));
			return EXIT.ok;
		}
		case "version": {
			const { default: pkg } = await import("../package.json");
			console.log(pkg.version);
			return EXIT.ok;
		}
		case "list": {
			const { loadProjectFromCwd } = await import("~/cli/load");
			const { listJson, renderList } = await import("~/cli/list");
			const project = await loadProjectFromCwd(flags.filter);
			if (flags.json) {
				console.log(JSON.stringify(listJson(project), null, 2));
			} else {
				console.log(renderList(project));
			}
			const { refreshCompletionCache } = await import("~/cli/complete");
			refreshCompletionCache(project);
			return EXIT.ok;
		}
		case "run":
		case "ci":
		case "bg-start": {
			if (command.kind === "bg-start") {
				const { bgStart } = await import("~/cli/bg");
				return await bgStart(command, flags);
			}
			const { runCommand } = await import("~/cli/run");
			return await runCommand(command, flags);
		}
		case "bg-stop":
		case "bg-ps":
		case "bg-logs": {
			const bg = await import("~/cli/bg");
			if (command.kind === "bg-stop") {
				return await bg.bgStop(command.tasks);
			}
			if (command.kind === "bg-logs") {
				return await bg.bgLogs(command.task, command.follow);
			}
			return await bg.bgPs(flags);
		}
		case "ci-init": {
			const { ciInitCommand } = await import("~/cli/ci-init");
			return await ciInitCommand(flags);
		}
		case "affected": {
			const { affectedCommand } = await import("~/cli/affected");
			return await affectedCommand(command, flags);
		}
		case "hooks": {
			const { hooksCommand } = await import("~/cli/hooks");
			return await hooksCommand(command, flags);
		}
		case "prune": {
			const { pruneCommand } = await import("~/cli/prune");
			return await pruneCommand(command.out);
		}
		case "skill": {
			const { skillCommand } = await import("~/cli/skill");
			return await skillCommand(command.action, command.global, {
				force: flags.force,
			});
		}
		case "doctor": {
			const { doctorCommand } = await import("~/cli/doctor");
			return await doctorCommand(flags);
		}
		case "usage": {
			const { usageCommand } = await import("~/cli/usage");
			return await usageCommand(command, flags);
		}
		case "pick": {
			const { pickCommand } = await import("~/cli/pick");
			return await pickCommand(flags);
		}
		case "print-env": {
			const { printEnvCommand } = await import("~/cli/print-env");
			return await printEnvCommand(command.task, flags, {
				reveal: flags.reveal,
			});
		}
		case "explain": {
			const { explainCommand } = await import("~/cli/explain");
			return await explainCommand(command.task, flags);
		}
		case "graph": {
			const { graphCommand } = await import("~/cli/graph");
			return await graphCommand(command.dot, flags);
		}
		case "init": {
			const { initCommand } = await import("~/cli/init");
			return await initCommand();
		}
		case "completion": {
			const { completionCommand } = await import("~/cli/completion");
			return await completionCommand(command.shell);
		}
		case "complete": {
			const { completeCommand } = await import("~/cli/complete");
			return await completeCommand(command.words);
		}
		case "worker": {
			const { workerCommand } = await import("~/cli/worker");
			return await workerCommand();
		}
	}
}

const local = localInstall(process.argv[1], process.cwd(), process.env);
if (local !== undefined) {
	// Workers re-spawn `process.argv[1]`; point it at the local copy too.
	process.argv[1] = local;
	await import(pathToFileURL(local).href);
} else {
	try {
		process.exitCode = await main();
	} catch (error) {
		if (error instanceof DobunError) {
			const wantJson = wantsJsonErrors(process.argv.slice(2));
			if (wantJson) {
				stderrLine(
					JSON.stringify({
						error: {
							code: error.code,
							message: error.message,
							detail: error.detail ?? null,
						},
					}),
				);
			} else {
				stderrLine(`${red("error")} ${error.message}`);
			}
			process.exitCode = error.exitCode;
		} else {
			stderrLine(error);
			process.exitCode = EXIT.taskFailure;
		}
	}
}
