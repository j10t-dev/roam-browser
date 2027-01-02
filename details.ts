import { randomBytes } from "node:crypto";
import { appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Detail } from "./protocol.ts";

/** What a shop may be told about the person, by the box it goes into. The password is a new one each time. */
export type Details = Record<Exclude<Detail, "newPassword">, string>;
export type Login = { shop: string; email: string; password: string };

/** Where the person's details come from, and where the logins of new accounts are kept. */
export type DetailsSource = {
	read: () => Promise<Details>;
	keepLogin: (login: Login) => Promise<void>;
};

/** Trial only: a made-up person in `made-up-details.json`, and the logins in a file beside it. */
export function madeUpPerson(folder: string): DetailsSource {
	return {
		read: async () => JSON.parse(await readFile(join(folder, "made-up-details.json"), "utf8")) as Details,
		keepLogin: (login) =>
			appendFile(join(folder, "made-up-logins.jsonl"), `${JSON.stringify(login)}\n`, { mode: 0o600 }),
	};
}

/** A password most shops take: long, with a capital, a small letter, a number and a sign. */
export function newPassword(): string {
	return `${randomBytes(15).toString("base64url")}-7aA`;
}
