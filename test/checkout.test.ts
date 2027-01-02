import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { chromium } from "playwright";
import type { Login } from "../details.ts";
import { BrowserEngine } from "../engine.ts";
import type { Command } from "../protocol.ts";
import { connectShopBrowser } from "../shared-browser.ts";
import { startAnew } from "./ordinary-browser.ts";

const person = {
	firstName: "Robin",
	lastName: "Example",
	fullName: "Robin Example",
	email: "robin@example.com",
	phone: "07700900123",
	street: "12 Madeup Lane",
	city: "Testford",
	county: "Kent",
	postcode: "AB99 9ZZ",
};
const boxes = {
	fullName: "#name",
	email: "#email",
	street: "#street",
	postcode: "#postcode",
	newPassword: "#password",
};
const card = { action: "card", number: "4242 4242 4242 4242", expiry: "12/2030", code: "123" } as const;

// Tells the page around it what was typed, so that a test can see it.
const cardBoxes = `<body oninput="parent.postMessage([...document.querySelectorAll('input')].map((box) => box.value).join(), '*')">
	<input autocomplete="cc-number"><input autocomplete="cc-exp"><input autocomplete="cc-csc">`;
const shopPage = (cardAddress: string) => `<!doctype html><title>Shop</title>
	<h1>Checkout</h1><form onsubmit="return false"><input id="name"><input id="email"><input id="street"><input id="postcode"><input id="password" type="password"></form>
	<label><input type="radio" name="way">Standard delivery, £3.50</label>
	<button id="go" onclick="next.hidden=false; to.textContent='Deliver to '+street.value.toUpperCase(); code.textContent=postcode.value.replace(' ','')">Continue</button>
	<div id="next" hidden><h2 id="to"></h2><h2 id="code"></h2><h2>Arrives Monday</h2><iframe src="${cardAddress}/card"></iframe>
	<button onclick="document.title='Ordered'">Place order</button><button onclick="document.title='Ordered'">Confirm</button></div>
	<script>document.cookie="basket=1; path=/"; onmessage = ({ data }) => { window.typed = data }</script>`;

describe("a purchase", () => {
	let root: string;
	let browser: Awaited<ReturnType<typeof startAnew>>;
	let engine: BrowserEngine;
	let shop: string;
	let cardCompany: string;
	let conversation = 0;
	const logins: Login[] = [];
	const servers: ReturnType<typeof createServer>[] = [];
	const agent = (command: Command) => engine.run({ conversation: `c${conversation}`, agent: true }, command);
	const human = (command: Command) => engine.run({ conversation: `c${conversation}`, agent: false }, command);
	const evaluate = async (script: string) => (await human({ action: "evaluate", script })).result;
	const read = async () => String((await agent({ action: "read" })).result);
	const stage = async () => (await human({ action: "state" })).state?.checkout;
	const choose = async (name: string) => {
		const choice = Number(new RegExp(`^(\\d+)\\. ${name}`, "m").exec(await read())?.[1]);
		return agent({ action: "choose", choice });
	};
	const serve = async (body: () => string) => {
		const server = createServer((_, response) =>
			response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(body()),
		);
		await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
		servers.push(server);
		return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	};

	before(async () => {
		root = await mkdtemp(join(tmpdir(), "pi-roam-browser-"));
		browser = await startAnew(root);
		cardCompany = await serve(() => cardBoxes);
		shop = await serve(() => shopPage(cardCompany));
		engine = new BrowserEngine({
			connect: () => connectShopBrowser(browser.address, join(root, "downloads")),
			tabsFile: join(root, "tabs.json"),
			downloads: {
				folder: join(root, "downloads"),
				listFile: join(root, "downloads.json"),
				save: () => assert.fail(),
			},
			buysWith: { read: async () => person, keepLogin: async (login) => void logins.push(login) },
		});
	});
	after(async () => {
		await engine.close();
		await browser.end();
		for (const server of servers) server.close();
		await rm(root, { recursive: true, force: true, maxRetries: 10 });
	});
	beforeEach(async () => {
		// The chat before gives the browser back.
		if (await stage()) await human({ action: "stop" });
		conversation++;
		await agent({ action: "navigate", url: shop });
	});
	const filledIn = async () => {
		await agent({ action: "details", boxes });
		return human({ action: "allow" });
	};

	it("GIVEN an agent asked for details WHEN nobody has answered THEN no box is filled and the pane names the shop and what it asks for", async () => {
		await agent({ action: "details", boxes });
		assert.equal(await evaluate("email.value + street.value"), "");
		const asks = "name, email, street, postcode, a new password";
		assert.deepEqual(await stage(), { at: "asking", shop: new URL(shop).host, asks });
	});

	it("GIVEN the person allows it WHEN the boxes are filled THEN the agent hears only their names and the new login is kept", async () => {
		const reply = await filledIn();
		assert.equal(
			await evaluate("[document.querySelector('#name').value, email.value, postcode.value].join()"),
			"Robin Example,robin@example.com,AB99 9ZZ",
		);
		assert.equal(reply.result, "Use my details here. Filled in: name, email, street, postcode, a new password.");
		const login = { shop, email: person.email, password: await evaluate("password.value") };
		assert.deepEqual(logins.at(-1), login);
	});

	it("GIVEN the page moved to another address after the agent asked WHEN the person allows it THEN nothing is filled in", async () => {
		await agent({ action: "details", boxes });
		await agent({ action: "navigate", url: shop.replace("127.0.0.1", "localhost") });
		await assert.rejects(human({ action: "allow" }), /moved on/);
		assert.equal(await evaluate("email.value"), "");
	});

	it("GIVEN a box in another company's frame WHEN the details go in THEN that box stays empty and is named", async () => {
		await evaluate("next.hidden = false");
		const email = 'iframe >> internal:control=enter-frame >> input[autocomplete="cc-number"]';
		await agent({ action: "details", boxes: { fullName: "#name", email } });
		const { result } = await human({ action: "allow" });
		assert.equal(result, "Use my details here. Filled in: name. Not filled in: email.");
	});

	it("GIVEN the details are in WHEN the agent reads THEN it gets the choices, without the details in any spelling", async () => {
		await filledIn();
		await choose("Continue");
		const text = await read();
		assert.match(text, /^\d+\. Standard delivery, £3\.50 \(radio\)$/m);
		assert.match(text, /^Arrives Monday$/m);
		assert.equal(text.match(/^\(your details\)$/gm)?.length, 2);
		assert.doesNotMatch(text, /madeup|ab99|robin/i);
	});

	for (const command of [
		{ action: "screenshot" },
		{ action: "evaluate", script: "street.value" },
		{ action: "navigate", url: "https://example.com" },
		{ action: "click", selector: "text=12" },
		{ action: "diagnostics", panel: "network" },
		{ action: "tabs" },
	] satisfies Command[])
		it(`GIVEN the details are in WHEN the agent tries ${command.action} THEN it is refused`, async () => {
			await filledIn();
			await assert.rejects(agent(command), /details are in this page/);
		});

	it("GIVEN the details are in WHEN the agent looks for what buys THEN it has no number to choose", async () => {
		await filledIn();
		await choose("Continue");
		const text = await read();
		assert.match(text, /^- Place order \(button, only for the person\)$/m);
		assert.match(text, /^- Confirm \(button, only for the person\)$/m);
	});

	it("GIVEN an agent's look was under way WHEN the person lets the details in THEN its answer never arrives", async () => {
		await agent({ action: "details", boxes });
		const look = agent({
			action: "evaluate",
			script: "new Promise((done) => setTimeout(() => done(street.value), 1500))",
		});
		const refused = assert.rejects(look, /became private/);
		await human({ action: "allow" });
		await refused;
	});

	it("GIVEN the agent handed over to pay WHEN the person sends their card THEN it is typed into the card company's frame and the agent sees nothing", async () => {
		await filledIn();
		await choose("Continue");
		await agent({ action: "hand_over", reason: "pay" });
		await human(card);
		// The frame tells it a moment later.
		await evaluate("new Promise((done) => setTimeout(done, 200))");
		assert.equal(await evaluate("typed"), "4242424242424242,1230,123");
		for (const action of ["read", "screenshot"] as const)
			await assert.rejects(agent({ action }), /A person has this page/);
		assert.equal((await stage())?.at, "paying");
	});

	it("GIVEN no card boxes on the page WHEN the person sends their card THEN they are told to type it in the page", async () => {
		await filledIn();
		await agent({ action: "hand_over", reason: "pay" });
		await assert.rejects(human(card), /card boxes weren't found/);
	});

	it("GIVEN the details aren't in WHEN the agent hands over to pay THEN it is refused", async () => {
		await assert.rejects(agent({ action: "hand_over", reason: "pay" }), /details first/);
	});

	it("GIVEN a robot check WHEN the person has done it THEN the agent goes on where it was", async () => {
		await agent({ action: "hand_over", reason: "check" });
		await assert.rejects(read(), /A person has this page/);
		await human({ action: "checked" });
		assert.match(await read(), /Checkout/);
	});

	for (const action of ["paid", "stop"] as const)
		it(`GIVEN the person pressed ${action} WHEN the agent opens the shop again THEN another browser does, which knows nothing of them`, async () => {
			await filledIn();
			await evaluate("localStorage.street = street.value");
			const before = browser.starts();
			await human({ action });
			assert.deepEqual([await stage(), (await human({ action: "state" })).state?.tabs], [undefined, []]);
			await agent({ action: "navigate", url: cardCompany });
			const cookie = await evaluate("document.cookie");
			await agent({ action: "navigate", url: shop });
			assert.deepEqual([cookie, await evaluate("localStorage.street ?? ''")], ["", ""]);
			assert.equal(browser.starts(), before + 1);
		});

	it("GIVEN Roam ended in the middle of a purchase WHEN an agent opens the shop THEN it gets an empty browser", async () => {
		await filledIn();
		// It had no time to let go of its browser.
		const left = await chromium.connectOverCDP(browser.address);
		const context = await connectShopBrowser(browser.address, join(root, "downloads"));
		assert.deepEqual(await context.cookies(), []);
		assert.deepEqual(
			context.pages().map((page) => page.url()),
			["about:blank"],
		);
		await left.close();
		await context.close();
	});

	it("GIVEN a purchase in one chat WHEN another chat's agent uses the browser THEN it is refused", async () => {
		await filledIn();
		const other = engine.run({ conversation: "other", agent: true }, { action: "read" });
		await assert.rejects(other, /one purchase at a time/);
	});

	it("GIVEN a detail the vault doesn't have WHEN the person lets the others in THEN the agent hears which is missing", async () => {
		const { phone } = person;
		person.phone = "";
		await agent({ action: "details", boxes: { fullName: "#name", phone: "#email" } });
		const { result } = await human({ action: "allow" });
		person.phone = phone;
		assert.equal(result, "Use my details here. Filled in: name. Not filled in: phone.");
	});

	it("GIVEN an agent WHEN it presses for the person THEN it is refused", async () => {
		await agent({ action: "details", boxes });
		await assert.rejects(agent({ action: "allow" }), /reserved for people/);
	});
});
