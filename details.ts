import type { Detail } from "./protocol.ts";

/** What a shop may be told about the person, by the box it goes into. */
export type Details = Record<Exclude<Detail, "newPassword">, string>;

/** Where the person's details come from, and where the logins of their shops are kept. */
export type DetailsSource = {
	read: () => Promise<Details>;
	/** The password kept for this shop, or a new one, kept before any shop gets it. */
	passwordFor: (shop: string, email: string) => Promise<string>;
};
