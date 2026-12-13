/**
 * Secret masking for piped logs and `--print-env`.
 *
 * A value is secret when an env file defines its key and the key name looks
 * like a credential (`isSecretKey`), or when it is the password of a
 * `scheme://user:pass@host` URL in an env-file value. Only values of
 * `MIN_SECRET_LENGTH` characters or more are masked: a short value such as
 * "1" or "dev" would turn ordinary words in the log into `***`.
 *
 * Keys only the shell exports are not scanned by name: the shell carries
 * paths and sockets with names like `SSH_AUTH_SOCK`, and CI services mask
 * their own secrets. A shell value that overrides an env-file key is masked,
 * because it is that key's value.
 *
 * Masking works on whole lines; a secret split across two output chunks is
 * not seen, so callers mask after splitting into lines.
 */

import { ENV_PREFIX } from "~/core/identity";

/** What a masked value is replaced with (the same mark GitHub Actions uses). */
export const MASK = "***";

/** Values shorter than this are never masked. */
export const MIN_SECRET_LENGTH = 8;

const SECRET_KEY = /SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE|KEY|CREDENTIAL|AUTH/i;

const URL_PASSWORD = /[a-z][a-z0-9+.-]*:\/\/[^\s:/?#@]*:([^\s/?#@]+)@/gi;

/** Whether a key name looks like it holds a credential (`API_KEY`, `DB_PASSWORD`, `authToken`). */
export function isSecretKey(key: string): boolean {
	return SECRET_KEY.test(key);
}

/** Passwords of every `scheme://user:pass@` URL inside a value, raw and percent-decoded. */
export function urlPasswords(value: string): string[] {
	const found: string[] = [];
	for (const match of value.matchAll(URL_PASSWORD)) {
		const raw = match[1] as string;
		found.push(raw);
		try {
			const decoded = decodeURIComponent(raw);
			if (decoded !== raw) {
				found.push(decoded);
			}
		} catch {
			// not valid percent-encoding: the raw form is all there is
		}
	}
	return found;
}

/**
 * The strings to mask for these env-file entries: secret-named values and URL
 * passwords, `MIN_SECRET_LENGTH` or longer. A multi-line value also yields
 * each of its long-enough lines, so line-by-line masking still catches it.
 * Longest first, without duplicates.
 */
export function secretValues(
	entries: Iterable<
		readonly [
			key: string,
			value: string,
		]
	>,
): string[] {
	const found = new Set<string>();
	const add = (value: string): void => {
		if (value.length < MIN_SECRET_LENGTH) {
			return;
		}
		found.add(value);
		if (value.includes("\n")) {
			for (const line of value.split(/\r?\n/)) {
				if (line.length >= MIN_SECRET_LENGTH) {
					found.add(line);
				}
			}
		}
	};
	for (const [key, value] of entries) {
		if (isSecretKey(key)) {
			add(value);
		}
		for (const password of urlPasswords(value)) {
			add(password);
		}
	}
	return [
		...found,
	].sort((a, b) => b.length - a.length);
}

/** `secretValues` for the provenance map of a resolved cascade (every key an env file defines). */
export function secretsOf(
	keys: ReadonlyMap<
		string,
		{
			readonly value: string;
		}
	>,
): string[] {
	return secretValues(
		[
			...keys,
		].map(
			([key, entry]) =>
				[
					key,
					entry.value,
				] as const,
		),
	);
}

function escapeRegExp(text: string): string {
	return text.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A function that replaces every occurrence of any secret in a line with `MASK`. */
export function createMasker(secrets: readonly string[]): (text: string) => string {
	const usable = secrets
		.filter((secret) => secret.length >= MIN_SECRET_LENGTH && !secret.includes("\n"))
		.sort((a, b) => b.length - a.length);
	if (usable.length === 0) {
		return (text) => text;
	}
	const pattern = new RegExp(usable.map(escapeRegExp).join("|"), "g");
	return (text) => text.replace(pattern, MASK);
}

/**
 * GitHub Actions workflow commands that hide each secret in the job log,
 * one `::add-mask::` line per single-line secret. `%`, CR and LF are escaped
 * the way workflow commands require.
 */
export function githubMaskCommands(secrets: readonly string[]): string[] {
	return secrets
		.filter((secret) => secret.length >= MIN_SECRET_LENGTH && !secret.includes("\n"))
		.map((secret) => `::add-mask::${secret.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A")}`);
}

/** Masking in piped logs is on unless `<PREFIX>NO_MASK=1`. */
export function maskingEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
	return env[`${ENV_PREFIX}NO_MASK`] !== "1";
}
