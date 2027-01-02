import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

const script = new URL("../deployment/connect-shopping-vault", import.meta.url).pathname;
const identity = {
	full_name: "Robin Example",
	email: "robin@example.com",
	street_address: "12 Madeup Lane",
	zip_or_postal_code: "AB99 9ZZ",
	city: "Testford",
};

// Stands in for Proton's pass-cli on both computers: a person who is signed in, or an agent with a key. Opens nothing real.
const passCli = (root: string) => `#!${process.execPath}
const fs = require("node:fs");
const file = "${root}/pass.json", pass = JSON.parse(fs.readFileSync(file, "utf8"));
const args = process.argv.slice(2), env = process.env, at = (name) => args[args.indexOf(name) + 1];
const save = () => fs.writeFileSync(file, JSON.stringify(pass));
const fail = () => process.exit(1);
const print = (value) => console.log(JSON.stringify(value));
const key = env.PROTON_PASS_PERSONAL_ACCESS_TOKEN, agent = pass.agents.find((each) => each.key === key);
if (key && !agent) fail();
const open = agent ? pass.vaults.filter(({ name }) => name in agent.roles) : pass.vaults;
const vault = open.find(({ name }) => name === at("--vault-name"));
const does = args.slice(0, 2).join(" ");
if (args[0] === "info" || args[0] === "login") process.exit(0);
if (does === "vault list") print({ vaults: open.map(({ name }) => ({ name })) });
if (does === "vault create") { pass.vaults.push({ name: at("--name"), items: [] }); save(); }
if (does === "item list") print({ items: vault.items.filter(({ type }) => type === at("--filter-type")).map(({ id }) => ({ id })) });
if (does === "item view") print({ item: { content: vault.items.find(({ id }) => id === at("--item-id")) } });
if (does === "item create") { if (agent.roles[vault.name] !== "editor") fail(); vault.items.push({ id: "new", type: "login", ...JSON.parse(fs.readFileSync(0)) }); save(); }
if (does === "item trash") { vault.items = vault.items.filter(({ title }) => title !== at("--item-title")); save(); }
if (does === "agent list") print({ agents: pass.agents.map(({ name }) => ({ name })) });
if (does === "agent create") { pass.agents.push({ name: args[2], key: "pst_first", roles: { ...pass.alsoOpens } }); save(); print({ token: "PROTON_PASS_PERSONAL_ACCESS_TOKEN=pst_first" }); }
if (does === "agent renew") { pass.agents[0].key = "pst_second"; save(); print({ token: "PROTON_PASS_PERSONAL_ACCESS_TOKEN=pst_second" }); }
if (does === "agent access") { pass.agents.find(({ name }) => name === args[3]).roles[at("--vault-name")] = at("--role"); save(); }
if (does === "agent delete") { pass.agents = pass.agents.filter(({ name }) => name !== args[2]); save(); }
`;

describe("the command that connects the vault Shopping", () => {
	let root: string;
	const executable = (path: string, text: string) => {
		writeFileSync(path, text);
		chmodSync(path, 0o755);
	};
	const pass = () => JSON.parse(readFileSync(join(root, "pass.json"), "utf8"));
	const keyFile = () => join(root, "home/.config/roam-shopping/key");
	const connect = () => {
		const env = { PATH: `${root}/bin:${process.env.PATH}`, HOME: root, ROAM_HOST: "roam-machine" };
		const { status, stdout, stderr } = spawnSync(script, { env, encoding: "utf8", timeout: 30_000 });
		return { status, said: stdout + stderr };
	};
	const withPass = (state: object) =>
		writeFileSync(
			join(root, "pass.json"),
			JSON.stringify({
				vaults: [
					{ name: "Personal", items: [] },
					{ name: "Shopping", items: [{ id: "me", type: "identity", ...identity }] },
				],
				agents: [],
				alsoOpens: {},
				...state,
			}),
		);

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "pi-roam-browser-"));
		mkdirSync(join(root, "bin"));
		mkdirSync(join(root, "home/.local/bin"), { recursive: true });
		mkdirSync(join(root, "home/.local/share/pi/install/node/one/bin"), { recursive: true });
		symlinkSync(process.execPath, join(root, "home/.local/share/pi/install/node/one/bin/node"));
		for (const path of ["bin/pass-cli", "home/.local/bin/pass-cli"]) executable(join(root, path), passCli(root));
		// Roam's machine and account are this one, with a home of their own.
		executable(join(root, "bin/ssh"), '#!/bin/bash\nexec bash -c "$2"\n');
		executable(
			join(root, "bin/sudo"),
			`#!/bin/bash\nwhile [ "$1" != bash ]; do shift; done\nHOME=${root}/home exec "$@"\n`,
		);
	});
	afterEach(() => rmSync(root, { recursive: true, force: true }));

	it("GIVEN an address in the vault WHEN it runs THEN Roam gets a key that opens the vault Shopping only, and nothing of it is printed", () => {
		withPass({});
		const { status, said } = connect();
		assert.equal(status, 0, said);
		assert.match(said, /opens Shopping only\. Found: fullName, firstName, lastName, email, street, city, postcode\./);
		assert.doesNotMatch(said, /pst_|Madeup|robin/i);
		assert.deepEqual(pass().agents, [{ name: "roam-shopping", key: "pst_first", roles: { Shopping: "editor" } }]);
		assert.equal(readFileSync(keyFile(), "utf8").trim(), "pst_first");
		assert.equal(statSync(keyFile()).mode & 0o777, 0o600);
		assert.deepEqual(pass().vaults[1].items, [{ id: "me", type: "identity", ...identity }]);
	});

	it("GIVEN it ran before WHEN it runs again THEN Roam gets the new key", () => {
		withPass({});
		connect();
		const { status, said } = connect();
		assert.equal(status, 0, said);
		assert.equal(readFileSync(keyFile(), "utf8").trim(), "pst_second");
	});

	it("GIVEN a key that opens another vault too WHEN it is tried THEN the key is deleted on both sides", () => {
		withPass({ alsoOpens: { Personal: "viewer" } });
		const { status, said } = connect();
		assert.equal(status, 1);
		assert.match(said, /opens 2 vaults/);
		assert.deepEqual([pass().agents, existsSync(keyFile())], [[], false]);
	});

	it("GIVEN an identity without a street WHEN it is tried THEN it says what is missing and keeps no key", () => {
		const { street_address: _, ...rest } = identity;
		withPass({ vaults: [{ name: "Shopping", items: [{ id: "me", type: "identity", ...rest }] }] });
		const { status, said } = connect();
		assert.equal(status, 1);
		assert.match(said, /lacks: street/);
		assert.equal(existsSync(keyFile()), false);
	});
});
