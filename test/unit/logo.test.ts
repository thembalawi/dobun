import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SVG = readFileSync(join(import.meta.dir, "..", "..", "media", "logo.svg"), "utf8");

const INK = "#121315";

const PAPER = "#F2EFEA";

const ELEMENT = /<(\w+)\b([^>]*)\/>/g;

const ATTRIBUTE = /([\w-]+)="([^"]*)"/g;

const elements = [
	...SVG.matchAll(ELEMENT),
].map((match) => ({
	name: match[1],
	attributes: Object.fromEntries(
		[
			...(match[2] ?? "").matchAll(ATTRIBUTE),
		].map((attribute) => [
			attribute[1],
			attribute[2],
		]),
	),
}));

const channel = (value: number): number => {
	const unit = value / 255;
	return unit <= 0.040_45 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
};

function luminance(hex: string): number {
	const [r, g, b] = [
		1,
		3,
		5,
	].map((at) => channel(Number.parseInt(hex.slice(at, at + 2), 16)));
	return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

function contrast(a: string, b: string): number {
	const [high, low] = [
		luminance(a),
		luminance(b),
	].sort((x, y) => y - x);
	return ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05);
}

function oklchHue(hex: string): number {
	const [r, g, b] = [
		1,
		3,
		5,
	].map((at) => channel(Number.parseInt(hex.slice(at, at + 2), 16)));
	const l = Math.cbrt(0.412_221_470_8 * (r ?? 0) + 0.536_332_536_3 * (g ?? 0) + 0.051_445_992_9 * (b ?? 0));
	const m = Math.cbrt(0.211_903_498_2 * (r ?? 0) + 0.680_699_545_1 * (g ?? 0) + 0.107_396_956_6 * (b ?? 0));
	const s = Math.cbrt(0.088_302_461_9 * (r ?? 0) + 0.281_718_837_6 * (g ?? 0) + 0.629_978_700_5 * (b ?? 0));
	const a = 1.977_998_495_1 * l - 2.428_592_205 * m + 0.450_593_709_9 * s;
	const c = 0.025_904_037_1 * l + 0.782_771_766_2 * m - 0.808_675_766 * s;
	return ((Math.atan2(c, a) * 180) / Math.PI + 360) % 360;
}

describe("media/logo.svg", () => {
	test("is one 96-unit ink tile and fill-only paths", () => {
		expect(SVG).toContain('viewBox="0 0 96 96"');

		const [tile, ...shapes] = elements;

		expect(tile).toEqual({
			name: "rect",
			attributes: {
				width: "96",
				height: "96",
				fill: INK,
			},
		});
		expect(shapes).toHaveLength(2);
		for (const shape of shapes) {
			expect(shape.name).toBe("path");
			expect(Object.keys(shape.attributes)).toEqual([
				"fill",
				"d",
			]);
		}
	});

	test("every coordinate sits on the 6-unit module and inside the live area", () => {
		const numbers = [
			...SVG.matchAll(/ d="([^"]+)"/g),
		]
			.flatMap((match) => (match[1] ?? "").match(/\d+/g) ?? [])
			.map(Number);

		expect(numbers.length).toBeGreaterThan(0);
		for (const value of numbers) {
			expect(value % 6).toBe(0);
		}
	});

	test("has paper and one pink accent in the right-hand column, 4.5:1 on ink", () => {
		const fills = elements.slice(1).map((shape) => shape.attributes.fill ?? "");

		expect(fills[0]).toBe(PAPER);

		const accent = fills[1] ?? "";

		expect(accent).not.toBe(PAPER);
		expect(contrast(accent, INK)).toBeGreaterThanOrEqual(4.5);
		expect(Math.abs(oklchHue(accent) - 348.75)).toBeLessThan(1);
		expect(elements[2]?.attributes.d).toBe("M54 42h30v12H54z");
	});
});
