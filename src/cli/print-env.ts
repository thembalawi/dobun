/**
 * `--print-env <task>`: cascade provenance and schema validation, never runs.
 *
 * A secret-looking value (`isSecretKey` names, URL passwords; see
 * `core/mask.ts`) is shown as `***` in the text and in `--json`, unless the
 * caller asks for `reveal`. Validation messages are masked the same way, since
 * a schema may quote the value it rejected.
 */

import { loadProjectFromCwd } from "~/cli/load";
import type { GlobalFlags } from "~/cli/parse";
import { resolveMode } from "~/cli/plan";
import { resolveSingleTask } from "~/cli/resolve-task";
import { layerEnvFiles, resolveEnv, validateTaskEnv } from "~/core/envresolve";
import { EXIT } from "~/core/errors";
import { bold, cyan, dim, green, red } from "~/core/logger";
import { createMasker, MASK, secretsOf } from "~/core/mask";

export interface PrintEnvOptions {
	/** Show secret values as they are (`--reveal`). */
	reveal?: boolean;
}

export async function printEnvCommand(
	taskName: string,
	flags: GlobalFlags,
	options: PrintEnvOptions = {},
): Promise<number> {
	const project = await loadProjectFromCwd(flags.filter);
	const task = resolveSingleTask(project, taskName);

	const mode = resolveMode(project, flags.mode);
	const processEnv: Record<string, string | undefined> = {
		...process.env,
		...(mode !== ""
			? {
					DOBUN_MODE: mode,
				}
			: {}),
	};
	const resolved = layerEnvFiles(
		resolveEnv(project.rootDir, processEnv, project.modes.length > 0 ? mode : undefined),
		task.envFiles,
		mode,
		project.rootDir,
	);
	const validation = await validateTaskEnv(task, resolved.env);
	const ok = validation.issues.length === 0;
	const mask = options.reveal === true ? (text: string) => text : createMasker(secretsOf(resolved.keys));
	const shown = new Map(
		[
			...resolved.keys,
		].map(([key, entry]) => {
			const value = mask(entry.value);
			return [
				key,
				{
					value,
					masked: value !== entry.value,
				},
			] as const;
		}),
	);
	const anyMasked = [
		...shown.values(),
	].some((entry) => entry.masked);

	if (flags.json) {
		console.log(
			JSON.stringify(
				{
					task: task.name,
					...(mode !== ""
						? {
								mode,
							}
						: {}),
					loadedFiles: resolved.loadedFiles,
					env: Object.fromEntries(
						[
							...resolved.keys.entries(),
						].map(([key, entry]) => [
							key,
							{
								value: shown.get(key)?.value ?? MASK,
								...(shown.get(key)?.masked === true
									? {
											masked: true,
										}
									: {}),
								source: entry.source,
								overrides: entry.overrides,
							},
						]),
					),
					validation: {
						ok,
						issues: validation.issues.map((issue) => ({
							path: issue.path,
							message: mask(issue.message),
						})),
					},
				},
				null,
				2,
			),
		);
		return ok ? EXIT.ok : EXIT.config;
	}

	console.log(bold(`env for task "${task.name}"${mode !== "" ? ` (mode ${mode})` : ""}`));
	console.log(
		dim(
			resolved.loadedFiles.length > 0
				? `loaded: ${resolved.loadedFiles.join(" -> ")} (process env wins)`
				: "no .env files found",
		),
	);
	if (resolved.keys.size > 0) {
		console.log("");
		const width = Math.max(
			...[
				...resolved.keys.keys(),
			].map((k) => k.length),
		);
		for (const [key, entry] of resolved.keys) {
			const overridden = entry.overrides.length > 0 ? dim(` (overrides ${entry.overrides.join(", ")})`) : "";
			console.log(
				`  ${cyan(key.padEnd(width))}  ${shown.get(key)?.value ?? MASK}  ${dim(`<- ${entry.source}`)}${overridden}`,
			);
		}
		if (anyMasked) {
			console.log(dim(`\n  ${MASK} = secret value hidden; --reveal shows it`));
		}
	}

	console.log("");
	if (task.env === undefined) {
		console.log(dim("no env schema declared for this task"));
		return EXIT.ok;
	}
	if (ok) {
		console.log(`${green("✓")} schema valid`);
		return EXIT.ok;
	}
	console.log(`${red("✗")} schema invalid:`);
	for (const issue of validation.issues) {
		console.log(`    ${issue.path === "" ? "" : `${cyan(issue.path)} — `}${mask(issue.message)}`);
	}
	return EXIT.config;
}
