/**
 * Multiplexed child output. `stream` prefixes lines live; `grouped` buffers
 * per task and flushes atomically on completion (failures always flush,
 * unless --output-logs=none). In GitHub Actions (`dobun ci`) each flush is a
 * collapsible `::group::`, and failed tasks' lines are kept so they can be
 * printed again, unfolded, at the end of the run.
 *
 * Every line is masked (`mask`) before it is shown, kept for the recap or
 * captured for the cache. A plan of one task streams its lines without a
 * prefix: there is nothing to tell apart.
 */

import { dim, prefixColor } from "~/core/logger";

export type LogOrder = "stream" | "grouped";
export type OutputLogs = "full" | "errors-only" | "none";

/** Buffer cap per task (services never finish; sessions can run for days). */
const MAX_BUFFERED_LINES = 10_000;

export interface TaskSink {
	stdout(chunk: Uint8Array): void;
	stderr(chunk: Uint8Array): void;
	/** Flush buffered output (grouped mode). ok=false always flushes. */
	finish(ok: boolean): void;
}

export interface SinkOptions {
	/** Sees every raw line before masking (readiness log probes). */
	onLine?: (line: string) => void;
	/** Receives every masked line (the cache keeps a task's log for replay). */
	capture?: (line: string) => void;
}

export interface MultiplexerOptions {
	/** `dobun ci`: keep failed tasks' lines for the recap; `groups` wraps flushes in GitHub `::group::`. */
	ci?: {
		groups: boolean;
	};
	/** Applied to each line before it is shown, kept or captured. */
	mask?: (line: string) => string;
}

export interface FailedOutput {
	name: string;
	/** Raw lines (no prefix), stdout and stderr interleaved in arrival order. */
	lines: string[];
}

export class OutputMultiplexer {
	readonly #order: LogOrder;
	readonly #logs: OutputLogs;
	readonly #labelWidth: number;
	readonly #dest: NodeJS.WriteStream;
	readonly #githubGroups: boolean;
	readonly #keepFailures: boolean;
	readonly #mask: (line: string) => string;
	readonly #prefixed: boolean;
	/** Output of tasks that failed, for the end-of-run recap (CI mode). */
	readonly failures: FailedOutput[] = [];

	constructor(
		order: LogOrder,
		logs: OutputLogs,
		taskNames: readonly string[],
		dest: NodeJS.WriteStream = process.stdout,
		options: MultiplexerOptions = {},
	) {
		this.#order = order;
		this.#logs = logs;
		this.#labelWidth = Math.max(0, ...taskNames.map((name) => name.length));
		// Task-stdout destination — redirected to stderr under `--json` so
		// stdout carries exactly one machine-readable document.
		this.#dest = dest;
		this.#githubGroups = options.ci?.groups === true;
		this.#keepFailures = options.ci !== undefined;
		this.#mask = options.mask ?? ((line) => line);
		this.#prefixed = taskNames.length !== 1;
	}

	sink(name: string, options: SinkOptions = {}): TaskSink {
		const { onLine, capture } = options;
		const color = prefixColor(name);
		const prefix = this.#prefixed ? `${color(`${name.padEnd(this.#labelWidth)} |`)} ` : "";
		// One STREAMING decoder per channel: a multi-byte character split across
		// chunks (or interleaved between stdout/stderr) must not become U+FFFD —
		// a readiness log probe matching a non-ASCII needle depends on this.
		const outDecoder = new TextDecoder();
		const errDecoder = new TextDecoder();
		let outTail = "";
		let errTail = "";
		// errors-only must buffer even in stream order — whether to show output
		// is only known once the task settles.
		const buffering = this.#order === "grouped" || this.#logs === "errors-only";
		const buffered: {
			text: string;
			isErr: boolean;
		}[] = [];
		const raw: string[] = [];
		let truncated = false;

		const emit = (rawLine: string, isErr: boolean): void => {
			// Observers (readiness log probes) see every raw line regardless of
			// grouping or --output-logs.
			onLine?.(rawLine);
			const line = this.#mask(rawLine);
			capture?.(line);
			if (this.#keepFailures) {
				raw.push(line);
				if (raw.length > MAX_BUFFERED_LINES) {
					raw.shift();
				}
			}
			if (this.#logs === "none") {
				return;
			}
			const text = `${prefix}${line}\n`;
			if (buffering) {
				buffered.push({
					text,
					isErr,
				});
				// A persistent service never "finishes" — cap the buffer so it
				// cannot grow without bound over a long session.
				if (buffered.length > MAX_BUFFERED_LINES) {
					buffered.shift();
					truncated = true;
				}
			} else {
				(isErr ? process.stderr : this.#dest).write(text);
			}
		};

		const push = (chunk: Uint8Array, isErr: boolean): void => {
			const decoder = isErr ? errDecoder : outDecoder;
			const text =
				(isErr ? errTail : outTail)
				+ decoder.decode(chunk, {
					stream: true,
				});
			const lines = text.split("\n");
			const tail = lines.pop() ?? "";
			if (isErr) {
				errTail = tail;
			} else {
				outTail = tail;
			}
			for (const line of lines) {
				emit(line.endsWith("\r") ? line.slice(0, -1) : line, isErr);
			}
		};

		return {
			stdout: (chunk) => push(chunk, false),
			stderr: (chunk) => push(chunk, true),
			finish: (ok) => {
				// Flush any bytes still held by the streaming decoders.
				outTail += outDecoder.decode();
				errTail += errDecoder.decode();
				if (outTail !== "") {
					emit(outTail, false);
					outTail = "";
				}
				if (errTail !== "") {
					emit(errTail, true);
					errTail = "";
				}
				if (buffering && buffered.length > 0) {
					const show = this.#logs === "full" || (!ok && this.#logs !== "none");
					if (show) {
						// A group must wrap both streams on one fd, or the runner splits it.
						const groups = this.#githubGroups;
						if (groups) {
							this.#dest.write(`::group::${name}${ok ? "" : " (failed)"}\n`);
						}
						if (truncated) {
							this.#dest.write(`${prefix}${dim("[earlier output truncated]")}\n`);
						}
						// Preserve fd routing on flush, matching stream order.
						for (const entry of buffered) {
							(entry.isErr && !groups ? process.stderr : this.#dest).write(entry.text);
						}
						if (groups) {
							this.#dest.write("::endgroup::\n");
						}
					}
					buffered.length = 0;
					truncated = false;
				}
				if (!ok && this.#keepFailures) {
					this.failures.push({
						name,
						lines: [
							...raw,
						],
					});
				}
				raw.length = 0;
			},
		};
	}

	/** Consume a ReadableStream into a sink channel. */
	static async pipe(stream: ReadableStream<Uint8Array>, write: (chunk: Uint8Array) => void): Promise<void> {
		const reader = stream.getReader();
		for (;;) {
			const { done, value } = await reader.read();
			if (done) {
				break;
			}
			if (value !== undefined) {
				write(value);
			}
		}
	}
}
