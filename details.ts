import { randomBytes } from "node:crypto";
import type { Detail } from "./protocol.ts";

/** What a shop may be told about the person, by the box it goes into. The password is a new one each time. */
export type Details = Record<Exclude<Detail, "newPassword">, string>;
export type Login = { shop: string; email: string; password: string };

/** Where the person's details come from, and where the logins of new accounts are kept. */
export type DetailsSource = {
	read: () => Promise<Details>;
	keepLogin: (login: Login) => Promise<void>;
};

/** A password most shops take: long, with a capital, a small letter, a number and a sign. */
export function newPassword(): string {
	return `${randomBytes(15).toString("base64url")}-7aA`;
}
