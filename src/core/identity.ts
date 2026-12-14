/**
 * The names this package goes by, read from package.json so a rename touches
 * one file: the npm package, the command, the state directory in a project and
 * the prefix of every environment variable it reads or sets.
 */

import pkg from "../../package.json";

export const PKG_NAME: string = pkg.name;
export const BIN: string = Object.keys(pkg.bin)[0] as string;
export const STATE_DIR = `.${BIN}`;
export const ENV_PREFIX = `${BIN.toUpperCase()}_`;
