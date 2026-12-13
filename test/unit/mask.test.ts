/** Secret masking: which values count, how they are replaced, GitHub mask commands. */

import { describe, expect, test } from "bun:test";
import { ENV_PREFIX } from "~/core/identity";
import {
	createMasker,
	githubMaskCommands,
	isSecretKey,
	MASK,
	MIN_SECRET_LENGTH,
	maskingEnabled,
	secretsOf,
	secretValues,
	urlPasswords,
} from "~/core/mask";

describe("secret keys", () => {
	test("credential-looking names count, case-insensitively", () => {
		for (const key of [
			"API_KEY",
			"STRIPE_SECRET_KEY",
			"GITHUB_TOKEN",
			"DB_PASSWORD",
			"SMTP_PASSWD",
			"PRIVATE_KEY_PEM",
			"GCP_CREDENTIALS",
			"BETTER_AUTH_SECRET",
			"authToken",
			"oauth_client_id",
		]) {
			expect(isSecretKey(key)).toBe(true);
		}
	});

	test("ordinary names do not", () => {
		for (const key of [
			"PORT",
			"NODE_ENV",
			"SITE_ORIGIN",
			"DATABASE_URL",
			"LOG_LEVEL",
		]) {
			expect(isSecretKey(key)).toBe(false);
		}
	});
});

describe("secret values", () => {
	test("secret-named values of the minimum length or more", () => {
		const long = "a".repeat(MIN_SECRET_LENGTH);
		expect(
			secretValues([
				[
					"API_KEY",
					long,
				],
				[
					"SHORT_TOKEN",
					"a".repeat(MIN_SECRET_LENGTH - 1),
				],
				[
					"PORT",
					"3000000000",
				],
			]),
		).toEqual([
			long,
		]);
	});

	test("the password of a URL in any value, raw and decoded", () => {
		expect(urlPasswords("postgres://app:s3cret-pass@db:5432/app")).toEqual([
			"s3cret-pass",
		]);
		expect(urlPasswords("redis://:p%40ssword123@cache:6379")).toEqual([
			"p%40ssword123",
			"p@ssword123",
		]);
		expect(urlPasswords("https://example.com/path")).toEqual([]);
		expect(urlPasswords("https://user@example.com")).toEqual([]);
		expect(
			secretValues([
				[
					"DATABASE_URL",
					"postgres://app:s3cret-pass@db:5432/app",
				],
			]),
		).toEqual([
			"s3cret-pass",
		]);
	});

	test("a multi-line value also yields its lines; longest first; no duplicates", () => {
		const pem = "-----BEGIN KEY-----\nMIIEvQIBADANBgkqhkiG9w0B\n-----END KEY-----";
		const values = secretValues([
			[
				"PRIVATE_KEY",
				pem,
			],
			[
				"OTHER_SECRET",
				"MIIEvQIBADANBgkqhkiG9w0B",
			],
		]);
		expect(values).toContain(pem);
		expect(values).toContain("MIIEvQIBADANBgkqhkiG9w0B");
		expect(values).toContain("-----BEGIN KEY-----");
		expect(new Set(values).size).toBe(values.length);
		expect(values[0]).toBe(pem);
	});

	test("secretsOf reads a cascade's provenance map", () => {
		const keys = new Map([
			[
				"API_TOKEN",
				{
					value: "tok-123456789",
					source: ".env",
				},
			],
			[
				"PORT",
				{
					value: "3000",
					source: ".env",
				},
			],
		]);
		expect(secretsOf(keys)).toEqual([
			"tok-123456789",
		]);
	});
});

describe("masker", () => {
	test("replaces every occurrence, longest secret first", () => {
		const mask = createMasker([
			"abcdefgh",
			"abcdefgh-longer",
		]);
		expect(mask("a abcdefgh-longer b abcdefgh c abcdefgh")).toBe(`a ${MASK} b ${MASK} c ${MASK}`);
	});

	test("treats secrets literally, not as patterns", () => {
		const mask = createMasker([
			"a.b*c+d?(e)",
		]);
		expect(mask("x a.b*c+d?(e) y axbbbcd")).toBe(`x ${MASK} y axbbbcd`);
	});

	test("ignores short and multi-line strings; no secrets leaves text alone", () => {
		expect(
			createMasker([
				"short",
				"two\nlines here",
			])("short two"),
		).toBe("short two");
		expect(createMasker([])("anything")).toBe("anything");
	});
});

describe("GitHub Actions", () => {
	test("one ::add-mask:: line per single-line secret, escaped", () => {
		expect(
			githubMaskCommands([
				"plain-secret",
				"100%-secret\r",
				"multi\nline-secret",
				"short",
			]),
		).toEqual([
			"::add-mask::plain-secret",
			"::add-mask::100%25-secret%0D",
		]);
	});
});

describe("switch", () => {
	test(`${ENV_PREFIX}NO_MASK=1 turns masking off`, () => {
		expect(maskingEnabled({})).toBe(true);
		expect(
			maskingEnabled({
				[`${ENV_PREFIX}NO_MASK`]: "1",
			}),
		).toBe(false);
		expect(
			maskingEnabled({
				[`${ENV_PREFIX}NO_MASK`]: "0",
			}),
		).toBe(true);
	});
});
