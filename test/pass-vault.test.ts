import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { detailsIn, shoppingVault } from "../pass-vault.ts";

const KEY = "pst_made_up::KEY";

// Stands in for Proton's pass-cli, as its documentation describes it. It opens nothing real.
const standIn = (root: string) => `#!${process.execPath}
const fs = require("node:fs");
const [args, env] = [process.argv.slice(2), process.env];
const at = (name) => args[args.indexOf(name) + 1];
const session = env.PROTON_PASS_SESSION_DIR + "/signed-in";
fs.appendFileSync("${root}/calls", args.join(" ") + "\\n");
if (args[0] === "info") process.exit(fs.existsSync(session) ? 0 : 1);
if (args[0] === "login") {
	if (env.PROTON_PASS_PERSONAL_ACCESS_TOKEN !== "${KEY}") process.exit(1);
	fs.writeFileSync(session, ""); process.exit(0);
}
if (!fs.existsSync(session) || !env.PROTON_PASS_AGENT_REASON || at("--vault-name") !== "Shopping") process.exit(1);
if (args[1] === "list") console.log(fs.readFileSync(at("--filter-type") === "login" ? "${root}/logins.json" : "${root}/list.json", "utf8"));
if (args[1] === "view" && at("--field") === "password") console.log("password of " + at("--item-id"));
else if (args[1] === "view" && at("--field") === "email") console.log(at("--item-id") === "former" ? "old@example.com" : "robin@example.com");
else if (args[1] === "view") console.log(JSON.stringify({ item: { id: at("--item-id"), content: { title: "Me", content: { Identity: { full_name: "Robin Example", email: "robin@example.com", phone_number: "07700900123", street_address: "12 Madeup Lane", zip_or_postal_code: "AB99 9ZZ", city: "Testford", state_or_province: "Kent" } } } } }));
if (args[1] === "create") fs.writeFileSync("${root}/created.json", fs.readFileSync(0));
`;

describe("the vault Shopping", () => {
	let root: string;
	let vault: ReturnType<typeof shoppingVault>;
	before(async () => {
		root = await mkdtemp(join(tmpdir(), "pi-roam-browser-"));
		await writeFile(join(root, "pass-cli"), standIn(root));
		await chmod(join(root, "pass-cli"), 0o755);
		vault = shoppingVault({ command: join(root, "pass-cli"), folder: root });
	});
	after(() => rm(root, { recursive: true, force: true }));
	beforeEach(async () => {
		await rm(join(root, "session"), { recursive: true, force: true });
		await rm(join(root, "created.json"), { force: true });
		await writeFile(join(root, "key"), `${KEY}\n`);
		await writeFile(join(root, "logins.json"), '{"items":[]}');
		await writeFile(join(root, "list.json"), JSON.stringify({ items: [{ id: "one", title: "Me" }], folders: [] }));
	});

	it("GIVEN one identity in the vault WHEN the details are read THEN they are its name and address", async () => {
		assert.deepEqual(await vault.read(), {
			fullName: "Robin Example",
			firstName: "Robin",
			lastName: "Example",
			email: "robin@example.com",
			phone: "07700900123",
			street: "12 Madeup Lane",
			city: "Testford",
			county: "Kent",
			postcode: "AB99 9ZZ",
		});
	});

	it("GIVEN a shop without a login WHEN a password is asked for THEN a new one lies in the vault, and was in no program's arguments", async () => {
		const password = await vault.passwordFor("https://shop.example", "robin@example.com");
		const saved = JSON.parse(await readFile(join(root, "created.json"), "utf8"));
		const email = "robin@example.com";
		const urls = ["https://shop.example"];
		assert.deepEqual(saved, { title: "shop.example", username: email, email, password, urls });
		const calls = await readFile(join(root, "calls"), "utf8");
		assert.ok(!calls.includes(password) && !calls.includes("pst_"));
	});

	it("GIVEN a shop with a login in the vault WHEN a password is asked for THEN it is that one, and no second login is saved", async () => {
		const items = [
			{ id: "other", title: "other.example" },
			{ id: "former", title: "shop.example" },
			{ id: "newest", title: "shop.example" },
			{ id: "older", title: "shop.example" },
		];
		await writeFile(join(root, "logins.json"), JSON.stringify({ items }));
		assert.equal(await vault.passwordFor("https://shop.example", "robin@example.com"), "password of newest");
		await assert.rejects(readFile(join(root, "created.json")), { code: "ENOENT" });
	});

	for (const [given, prepare, error] of [
		["no key", () => rm(join(root, "key")), /isn't connected yet/],
		["a key that ran out", () => writeFile(join(root, "key"), "pst_old::KEY"), /doesn't accept the key/],
		["no identity", () => writeFile(join(root, "list.json"), '{"items":[]}'), /holds 0/],
		["two identities", () => writeFile(join(root, "list.json"), '{"items":[{"id":"a"},{"id":"b"}]}'), /holds 2/],
	] as const)
		it(`GIVEN ${given} WHEN the details are read THEN the person is told what to mend`, async () => {
			await prepare();
			await assert.rejects(vault.read(), error);
		});

	it("GIVEN a first and last name only WHEN the details are taken out THEN the whole name is made of them", () => {
		const { fullName } = detailsIn({ firstName: "Robin", lastName: "Example" });
		assert.equal(fullName, "Robin Example");
	});
});
