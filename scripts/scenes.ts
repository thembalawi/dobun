/**
 * Captures the four README and site scenes by running the real CLI in the
 * example project at `media/scenes/project`, then writes
 * `media/scenes/1..4.json` (lines of styled spans) and `media/demo.svg`.
 *
 * Output is deterministic: colour is forced, the width is fixed, task
 * durations and fingerprints are replaced by fixed values, parallel output
 * is put in plan order, and no path or user name reaches a scene.
 *
 * Run it with `bun scripts/scenes.ts`. This file holds the only ANSI parser.
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { $ } from "bun";

export const ROOT = join(import.meta.dir, "..");

export const MEDIA = join(ROOT, "media");

export const PROJECT = join(MEDIA, "scenes", "project");

const CLI = join(ROOT, "src", "cli.ts");

/** The terminal width every scene is captured and drawn at. */
export const COLUMNS = 80;

export const COLOURS = [
	"black",
	"red",
	"green",
	"yellow",
	"blue",
	"magenta",
	"cyan",
	"white",
	"bright-black",
	"bright-red",
	"bright-green",
	"bright-yellow",
	"bright-blue",
	"bright-magenta",
	"bright-cyan",
	"bright-white",
] as const;

export type Colour = (typeof COLOURS)[number];

export interface Span {
	text: string;
	fg: Colour | null;
	bold: boolean;
	dim: boolean;
}

export type Line = Span[];

export interface SceneCommand {
	/** Shown after the prompt. */
	shown: string;
	/** Arguments to the CLI; empty for a shown-only shell line. */
	argv: string[];
	/** The exit code the command must end with. */
	exit: number;
}

export interface Scene {
	headline: string;
	columns: number;
	commands: SceneCommand[];
	lines: Line[];
}

// ---------------------------------------------------------------------------
// ANSI parser
// ---------------------------------------------------------------------------

interface Style {
	fg: Colour | null;
	bold: boolean;
	dim: boolean;
}

const ESC = String.fromCharCode(27);

const CSI = new RegExp(`${ESC}\\[([0-9;]*)([A-Za-z])`, "g");

function applyCodes(style: Style, codes: number[]): Style {
	const next = {
		...style,
	};
	for (const code of codes) {
		if (code === 0) {
			next.fg = null;
			next.bold = false;
			next.dim = false;
		} else if (code === 1) {
			next.bold = true;
		} else if (code === 2) {
			next.dim = true;
		} else if (code === 22) {
			next.bold = false;
			next.dim = false;
		} else if (code === 39) {
			next.fg = null;
		} else if (code >= 30 && code <= 37) {
			next.fg = COLOURS[code - 30] ?? null;
		} else if (code >= 90 && code <= 97) {
			next.fg = COLOURS[code - 90 + 8] ?? null;
		}
	}
	return next;
}

/**
 * Parse text with SGR sequences into lines of styled spans. Understood:
 * reset, bold, dim, normal intensity and the 16 foreground colours. Every
 * other escape sequence is dropped; `\r` is dropped. Adjacent spans with the
 * same style are merged, empty spans are removed and trailing blanks trimmed.
 */
export function parseAnsi(input: string): Line[] {
	const lines: Line[] = [
		[],
	];
	let style: Style = {
		fg: null,
		bold: false,
		dim: false,
	};

	const push = (text: string) => {
		const parts = text.replaceAll("\r", "").split("\n");
		parts.forEach((part, index) => {
			if (index > 0) {
				lines.push([]);
			}
			if (part === "") {
				return;
			}
			const line = lines.at(-1) as Line;
			const last = line.at(-1);
			if (last !== undefined && last.fg === style.fg && last.bold === style.bold && last.dim === style.dim) {
				last.text += part;
			} else {
				line.push({
					text: part,
					fg: style.fg,
					bold: style.bold,
					dim: style.dim,
				});
			}
		});
	};

	let cursor = 0;
	for (const match of input.matchAll(CSI)) {
		push(input.slice(cursor, match.index));
		cursor = match.index + match[0].length;
		if (match[2] === "m") {
			const raw = match[1] ?? "";
			style = applyCodes(
				style,
				raw === ""
					? [
							0,
						]
					: raw.split(";").map((code) => Number(code)),
			);
		}
	}
	push(input.slice(cursor));

	for (const line of lines) {
		const last = line.at(-1);
		if (last !== undefined) {
			last.text = last.text.trimEnd();
			if (last.text === "") {
				line.pop();
			}
		}
	}
	while (lines.length > 0 && lines.at(-1)?.length === 0) {
		lines.pop();
	}
	return lines;
}

/** Break lines at a column the way a terminal does: at the width, mid-word if need be. */
export function wrapLines(lines: Line[], columns: number): Line[] {
	const out: Line[] = [];
	for (const line of lines) {
		let row: Line = [];
		let used = 0;
		for (const span of line) {
			let rest = [
				...span.text,
			];
			while (rest.length > 0) {
				if (used === columns) {
					out.push(row);
					row = [];
					used = 0;
				}
				const take = rest.slice(0, columns - used);
				row.push({
					...span,
					text: take.join(""),
				});
				used += take.length;
				rest = rest.slice(take.length);
			}
		}
		out.push(row);
	}
	return out;
}

/** The text of a line without styling. */
export function plainOf(line: Line): string {
	return line.map((span) => span.text).join("");
}

// ---------------------------------------------------------------------------
// Normalising
// ---------------------------------------------------------------------------

/** Fixed durations, close to what the example tasks take. */
const DURATIONS: Record<string, string> = {
	lint: "430ms",
	typecheck: "630ms",
	test: "830ms",
	build: "20ms",
};

const TASK_ORDER = Object.keys(DURATIONS);

const DURATION = new RegExp(`(✓${ESC}\\[39m (\\w+) )${ESC}\\[2m\\(\\d+(?:\\.\\d+)?m?s\\)`, "g");

const FIRST_RUN_TOTAL = "— 4 ok · 880ms total · critical path 850ms (test → build)";

const CACHED_TOTAL = "— 4 ok (4 cached) · 8ms total";

const FINGERPRINT = "0123456789abcdef";

/**
 * Replace everything that varies between runs: durations, the total line and
 * fingerprints. A line this does not recognise but that still carries a
 * duration fails the capture rather than leaking a real timing.
 */
export function normalise(raw: string): string {
	const out = raw
		.replace(DURATION, (whole, head: string, name: string) => {
			const fixed = DURATIONS[name];
			return fixed === undefined ? whole : `${head}${ESC}[2m(${fixed})`;
		})
		.replace(/— 4 ok · [\d.]+m?s total · critical path [\d.]+m?s \(test → build\)/, FIRST_RUN_TOTAL)
		.replace(/— 4 ok \(4 cached\) · [\d.]+m?s total/, CACHED_TOTAL)
		.replace(/fingerprint [0-9a-f]{16}/g, `fingerprint ${FINGERPRINT}`);
	for (const line of out.split("\n")) {
		if (/\(\d+(?:\.\d+)?m?s\)/.test(line) && !/\((?:430|630|830|20)ms\)/.test(line)) {
			throw new Error(`unnormalised duration in scene output: ${JSON.stringify(line)}`);
		}
	}
	return out;
}

/**
 * Parallel tasks print in whatever order they finish. Put each task's output,
 * which ends at its result line, in plan order. The summary stays last.
 */
export function inPlanOrder(lines: Line[]): Line[] {
	const blocks: Line[][] = [];
	let current: Line[] = [];
	const tail: Line[] = [];
	for (const line of lines) {
		const text = plainOf(line);
		if (text.startsWith("— ")) {
			tail.push(line);
			continue;
		}
		current.push(line);
		if (text.startsWith("✓ ")) {
			blocks.push(current);
			current = [];
		}
	}
	const rank = (block: Line[]): number => {
		const result = plainOf(block.at(-1) as Line);
		const name = result.split(" ")[1] ?? "";
		const index = TASK_ORDER.indexOf(name);
		return index === -1 ? TASK_ORDER.length : index;
	};
	blocks.sort((a, b) => rank(a) - rank(b));
	return [
		...blocks.flat(),
		...current,
		...tail,
	];
}

// ---------------------------------------------------------------------------
// Capture
// ---------------------------------------------------------------------------

const HEADLINES = [
	"Every task in one typed file",
	"Runs in parallel, skips what did not change",
	"Flags checked before anything runs",
	"Says why it ran again",
] as const;

const TSCONFIG = join(PROJECT, "tsconfig.json");

function envOf(): Record<string, string> {
	return {
		PATH: process.env.PATH ?? "",
		HOME: process.env.HOME ?? "",
		TERM: "xterm-256color",
		FORCE_COLOR: "1",
		COLUMNS: String(COLUMNS),
		DOBUN_NO_USAGE: "1",
	};
}

async function runCli(argv: string[]): Promise<{
	out: string;
	exit: number;
}> {
	// One pipe for both streams, so output keeps the order a terminal shows.
	const result = await $`${process.execPath} ${CLI} ${argv} 2>&1`.cwd(PROJECT).env(envOf()).nothrow().quiet();
	return {
		out: result.text(),
		exit: result.exitCode,
	};
}

function promptLine(shown: string): Line {
	return [
		{
			text: "$ ",
			fg: null,
			bold: false,
			dim: true,
		},
		{
			text: shown,
			fg: null,
			bold: true,
			dim: false,
		},
	];
}

function clean(): void {
	for (const entry of [
		".dobun",
		"dist",
	]) {
		rmSync(join(PROJECT, entry), {
			recursive: true,
			force: true,
		});
	}
}

async function capture(
	headline: string,
	steps: {
		shown: string;
		argv: string[];
		exit: number;
		before?: () => void;
	}[],
): Promise<Scene> {
	const lines: Line[] = [];
	const commands: SceneCommand[] = [];
	for (const step of steps) {
		if (lines.length > 0) {
			lines.push([]);
		}
		step.before?.();
		lines.push(promptLine(step.shown));
		commands.push({
			shown: step.shown,
			argv: step.argv,
			exit: step.exit,
		});
		if (step.argv.length === 0) {
			continue;
		}
		const result = await runCli(step.argv);
		if (result.exit !== step.exit) {
			throw new Error(`"${step.shown}" exited ${result.exit}, expected ${step.exit}:\n${result.out}`);
		}
		lines.push(...wrapLines(inPlanOrder(parseAnsi(normalise(result.out))), COLUMNS));
	}
	return {
		headline,
		columns: COLUMNS,
		commands,
		lines,
	};
}

/** Run the four scenes. Leaves the example project exactly as it found it. */
export async function captureScenes(): Promise<Scene[]> {
	const original = readFileSync(TSCONFIG, "utf8");
	clean();
	try {
		// Plain `dobun` lists the tasks; the capture passes `ls`, which is the same command.
		const one = await capture(HEADLINES[0], [
			{
				shown: "dobun",
				argv: [
					"ls",
				],
				exit: 0,
			},
		]);

		const two = await capture(HEADLINES[1], [
			{
				shown: "dobun build",
				argv: [
					"build",
				],
				exit: 0,
			},
			{
				shown: "dobun build",
				argv: [
					"build",
				],
				exit: 0,
			},
		]);

		const three = await capture(HEADLINES[2], [
			{
				shown: "dobun deploy --env prod",
				argv: [
					"deploy",
					"--env",
					"prod",
				],
				exit: 2,
			},
			{
				shown: "dobun deploy --replicas 12",
				argv: [
					"deploy",
					"--replicas",
					"12",
				],
				exit: 2,
			},
		]);

		const four = await capture(HEADLINES[3], [
			{
				shown: `echo '{ "strict": true }' > tsconfig.json`,
				argv: [],
				exit: 0,
				before: () => writeFileSync(TSCONFIG, '{ "strict": true }\n'),
			},
			{
				shown: "dobun explain build",
				argv: [
					"explain",
					"build",
				],
				exit: 0,
			},
		]);

		return [
			one,
			two,
			three,
			four,
		];
	} finally {
		writeFileSync(TSCONFIG, original);
		clean();
	}
}

// ---------------------------------------------------------------------------
// demo.svg
// ---------------------------------------------------------------------------

const INK = "#121315";

const PAPER = "#F2EFEA";

const CHROME = "#1C1E21";

const GREY = "#3A3D42";

/** Terminal colours tuned for the ink ground; every one is at least 4.5:1 on it. */
const PALETTE: Record<Colour, string> = {
	black: "#7E7C7D",
	red: "#FF7B7B",
	green: "#5FD08F",
	yellow: "#F2B84B",
	blue: "#7C9BFF",
	magenta: "#D68DF5",
	cyan: "#4CC9E8",
	white: PAPER,
	"bright-black": "#9A989A",
	"bright-red": "#FF9A9A",
	"bright-green": "#82E0A8",
	"bright-yellow": "#F7CB74",
	"bright-blue": "#9DB4FF",
	"bright-magenta": "#E3A9F8",
	"bright-cyan": "#7ADBF0",
	"bright-white": "#FFFFFF",
};

const FONT_SIZE = 14;

const CELL = 8.4;

const LINE = 20;

const PAD_X = 24;

const BAR = 36;

const PAD_Y = 16;

const FONT = "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', 'DejaVu Sans Mono', monospace";

function escapeXml(text: string): string {
	return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function number(value: number): string {
	return String(Math.round(value * 100) / 100);
}

/**
 * A terminal window drawn from a scene. Every span is placed at its column
 * and stretched to its width, so the columns line up in whatever monospace
 * font the viewer has.
 */
export function renderSvg(scene: Scene, label: string): string {
	const width = PAD_X * 2 + scene.columns * CELL;
	const height = BAR + PAD_Y * 2 + scene.lines.length * LINE;
	const rows: string[] = [];
	scene.lines.forEach((line, row) => {
		const baseline = BAR + PAD_Y + row * LINE + FONT_SIZE;
		let column = 0;
		for (const span of line) {
			const length = [
				...span.text,
			].length;
			const body = span.text.trimStart();
			const lead =
				length
				- [
					...body,
				].length;
			if (body.trim() !== "") {
				const shown = body.trimEnd();
				const cells = [
					...shown,
				].length;
				const attributes = [
					`x="${number(PAD_X + (column + lead) * CELL)}"`,
					`y="${baseline}"`,
					`fill="${span.fg === null ? PAPER : PALETTE[span.fg]}"`,
					`textLength="${number(cells * CELL)}"`,
					'lengthAdjust="spacingAndGlyphs"',
				];
				if (span.bold) {
					attributes.push('font-weight="700"');
				}
				if (span.dim) {
					attributes.push('opacity="0.6"');
				}
				rows.push(`\t\t<text ${attributes.join(" ")} xml:space="preserve">${escapeXml(shown)}</text>`);
			}
			column += length;
		}
	});
	return [
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${number(width)} ${height}" width="${number(width)}" height="${height}" role="img" aria-label="${escapeXml(label)}">`,
		`\t<title>${escapeXml(label)}</title>`,
		`\t<rect width="${number(width)}" height="${height}" rx="12" fill="${INK}"/>`,
		`\t<path fill="${CHROME}" d="M0 12A12 12 0 0 1 12 0H${number(width - 12)}A12 12 0 0 1 ${number(width)} 12V${BAR}H0z"/>`,
		`\t<circle cx="24" cy="18" r="5" fill="${GREY}"/>`,
		`\t<circle cx="42" cy="18" r="5" fill="${GREY}"/>`,
		`\t<circle cx="60" cy="18" r="5" fill="${GREY}"/>`,
		`\t<g font-family="${FONT}" font-size="${FONT_SIZE}">`,
		...rows,
		"\t</g>",
		"</svg>",
		"",
	].join("\n");
}

// ---------------------------------------------------------------------------
// Write
// ---------------------------------------------------------------------------

export function writeMedia(scenes: Scene[]): void {
	scenes.forEach((scene, index) => {
		const file = join(MEDIA, "scenes", `${index + 1}.json`);
		mkdirSync(dirname(file), {
			recursive: true,
		});
		writeFileSync(file, `${JSON.stringify(scene, null, "\t")}\n`);
	});
	const second = scenes[1] as Scene;
	writeFileSync(
		join(MEDIA, "demo.svg"),
		renderSvg(second, "dobun build run twice: four tasks run in parallel, then all four are skipped from the cache"),
	);
}

if (import.meta.main) {
	writeMedia(await captureScenes());
	console.log("wrote media/scenes/1..4.json and media/demo.svg");
}
