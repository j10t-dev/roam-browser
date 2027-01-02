import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Details, DetailsSource } from "./details.ts";

const VAULT = "Shopping";

/** Where Proton Pass's command line tool is, and the folder that holds its key (`key`) and its sign-in. */
export type PassVault = { command: string; folder: string };

/**
 * The person's details from the one identity in the Proton Pass vault "Shopping", and the logins of shops in that vault.
 * The key in `folder` opens nothing else. What Pass says when it fails may hold what it was given, so it is never passed on.
 */
export function shoppingVault(vault: PassVault): DetailsSource {
	return {
		read: async () => {
			const listed = ["item", "list", "--vault-name", VAULT, "--filter-type", "identity", "--output", "json"];
			const identities = ids(JSON.parse(await pass(vault, listed, "Find the address to shop with")));
			const [identity] = identities;
			if (identities.length !== 1 || identity === undefined)
				throw new Error(
					`The vault Shopping must hold one identity with your address. It holds ${identities.length}.`,
				);
			const view = ["item", "view", "--vault-name", VAULT, "--item-id", identity, "--output", "json"];
			return detailsIn(JSON.parse(await pass(vault, view, "Fill in the address at a shop you said yes to")));
		},
		passwordFor: async (shop, email) => {
			const title = new URL(shop).hostname;
			const view = async (id: string, field: "email" | "password") => {
				const args = ["item", "view", "--vault-name", VAULT, "--item-id", id, "--field", field];
				return (await pass(vault, args, "Use this shop's login again")).trim();
			};
			const filter = ["--filter-type", "login", "--filter-state", "active", "--sort-by", "created-desc"];
			const listed = ["item", "list", "--vault-name", VAULT, ...filter, "--output", "json"];
			const { items }: Listed = JSON.parse(await pass(vault, listed, "Look whether this shop has a login"));
			for (const id of ids({ items: items?.filter((item) => item.title === title) }))
				if ((await view(id, "email")) === email) return view(id, "password");
			const password = newPassword();
			const login = { title, username: email, email, password, urls: [shop] };
			const create = ["item", "create", "login", "--vault-name", VAULT, "--from-template", "-"];
			// By its input, as anyone on the machine can read a program's arguments.
			await pass(vault, create, "Save the login of a new shop account", JSON.stringify(login));
			return password;
		},
	};
}

/** A password most shops take: long, with a capital, a small letter, a number and a sign. */
export function newPassword(): string {
	return `${randomBytes(15).toString("base64url")}-7aA`;
}

/** The names of all vaults the key opens. */
export async function vaultsOpenTo(vault: PassVault): Promise<string[]> {
	const listed = JSON.parse(await pass(vault, ["vault", "list", "--output", "json"], "Check what the key opens"));
	const vaults: readonly { name: string }[] = Array.isArray(listed) ? listed : listed.vaults;
	return vaults.map(({ name }) => name);
}

/** Puts the login called `title` into the vault's bin. */
export async function trashLogin(vault: PassVault, title: string): Promise<void> {
	await pass(
		vault,
		["item", "trash", "--vault-name", VAULT, "--item-title", title],
		"Remove the login made as a check",
	);
}

/** Runs pass-cli with the key and answers what it prints. `reason` stands in the record that Proton Pass keeps. */
async function pass(
	{ command, folder }: PassVault,
	args: readonly string[],
	reason: string,
	input = "",
): Promise<string> {
	const key = await readFile(join(folder, "key"), "utf8").catch(() => undefined);
	if (!key) throw new Error("Proton Pass isn't connected yet: the key for the vault Shopping is missing.");
	await mkdir(join(folder, "session"), { recursive: true, mode: 0o700 });
	const env = {
		PATH: process.env.PATH,
		HOME: folder,
		PROTON_PASS_SESSION_DIR: join(folder, "session"),
		PROTON_PASS_KEY_PROVIDER: "fs",
		PROTON_PASS_NO_UPDATE_CHECK: "1",
		PROTON_PASS_DISABLE_TELEMETRY: "1",
		PASS_LOG_LEVEL: "off",
		PROTON_PASS_PERSONAL_ACCESS_TOKEN: key.trim(),
		PROTON_PASS_AGENT_REASON: reason,
	};
	// A sign-in lasts two hours.
	if (!(await run(command, ["info"], env)).done && !(await run(command, ["login"], env)).done)
		throw new Error("Proton Pass doesn't accept the key for the vault Shopping. It may have run out.");
	const { done, output } = await run(command, args, env, input);
	if (!done) throw new Error(`Proton Pass couldn't do this: ${args.slice(0, 2).join(" ")}.`);
	return output;
}

type Listed = { items?: readonly Record<string, unknown>[] };

/** The ids of the listed items: `items[].id`, or `item_id`. */
function ids(listed: Listed): string[] {
	return (listed.items ?? []).map((item) => item.item_id ?? item.id).filter((id) => typeof id === "string");
}

const plain = (key: string) => key.toLowerCase().replace(/[^a-z]/g, "");

/** An identity's fields, wherever in the item they stand and however their names are written. */
export function detailsIn(item: unknown): Details {
	const fields = new Map<string, string>();
	(function collect(value: unknown) {
		if (typeof value !== "object" || value === null) return;
		for (const [key, inner] of Object.entries(value)) {
			if (typeof inner === "string" && inner.trim() && !fields.has(plain(key))) fields.set(plain(key), inner.trim());
			else collect(inner);
		}
	})(item);
	const field = (...names: readonly string[]) => names.map((name) => fields.get(name)).find(Boolean) ?? "";
	const whole = field("fullname") || [field("firstname"), field("lastname")].filter(Boolean).join(" ");
	const names = whole.split(/\s+/);
	return {
		fullName: whole,
		firstName: field("firstname") || (names[0] ?? ""),
		lastName: field("lastname") || names.slice(1).join(" "),
		email: field("email"),
		phone: field("phonenumber", "phone"),
		street: field("streetaddress"),
		city: field("city"),
		county: field("county", "stateorprovince"),
		postcode: field("ziporpostalcode"),
	};
}

type Result = { done: boolean; output: string };

function run(command: string, args: readonly string[], env: NodeJS.ProcessEnv, input = ""): Promise<Result> {
	return new Promise((resolve) => {
		const child = spawn(command, args, { env, stdio: ["pipe", "pipe", "ignore"], timeout: 30_000 });
		let output = "";
		child.stdout.setEncoding("utf8").on("data", (text: string) => {
			output += text;
		});
		child.stdin.on("error", () => {}); // it may end without reading
		child.stdin.end(input);
		child.on("error", () => resolve({ done: false, output: "" }));
		child.on("close", (code) => resolve({ done: code === 0, output }));
	});
}
