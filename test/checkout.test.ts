import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { BrowserEngine } from "../engine.ts";
import { newPassword } from "../pass-vault.ts";
import { Pause } from "../pause.ts";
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
	newPassword: ".secret",
};
const card = { action: "card", number: "4242 4242 4242 4242", expiry: "12/2030", code: "123" } as const;

// Tells the page around it what was typed, so that a test can see it.
const cardBoxes = `<body oninput="parent.postMessage([...document.querySelectorAll('input')].map((box) => box.value).join(), '*')">
	<input autocomplete="cc-number"><input autocomplete="cc-exp"><input autocomplete="cc-csc">`;
const shopPage = (cardAddress: string) => `<!doctype html><title>Shop</title>
	<h1>Checkout</h1><form onsubmit="return false"><input id="name"><input id="email"><input id="street"><input id="postcode"><input class="secret" type="password" hidden><input id="password" type="password" class="secret"><label>Confirm password<input id="again" type="password" class="secret"></label><label>County<input id="county"></label><textarea id="note"></textarea></form>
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
	/** The password of each shop, as the vault keeps it. */
	const logins = new Map<string, string>();
	/** While set, Proton Pass hasn't answered yet. */
	let reading: Promise<void> | undefined;
	const servers: ReturnType<typeof createServer>[] = [];
	const agent = (command: Command) => engine.run({ conversation: `c${conversation}`, agent: true }, command);
	const human = (command: Command) => engine.run({ conversation: `c${conversation}`, agent: false }, command);
	const evaluate = async (script: string) => (await human({ action: "evaluate", script })).result;
	const read = async () => String((await agent({ action: "read" })).result);
	/** Presses what the person sees now. */
	const press = async (action: "allow" | "refuse" | "checked" | "give_back" | "paid" | "stop") =>
		human({ action, id: (await stage())?.id ?? "" });
	const sendCard = async (to = new URL(cardCompany).host) => human({ ...card, id: (await stage())?.id ?? "", to });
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
			pause: new Pause(join(root, "paused")),
			downloads: {
				folder: join(root, "downloads"),
				listFile: join(root, "downloads.json"),
				save: () => assert.fail(),
			},
			buysWith: {
				details: {
					read: async () => {
						await reading;
						return person;
					},
					passwordFor: async (shop) => {
						const password = logins.get(shop) ?? newPassword();
						logins.set(shop, password);
						return password;
					},
				},
				cardCompanies: [new URL(cardCompany).host],
			},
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
		if (await stage()) await press("stop");
		conversation++;
		await agent({ action: "navigate", url: shop });
	});
	const filledIn = async () => {
		await agent({ action: "details", boxes });
		return press("allow");
	};

	it("GIVEN an agent asked for details WHEN nobody has answered THEN no box is filled and the pane names the shop and what it asks for", async () => {
		await agent({ action: "details", boxes });
		assert.equal(await evaluate("email.value + street.value"), "");
		const asks = "name, email, street, postcode, a password for this shop";
		const { id: _, ...shown } = (await stage())!;
		assert.deepEqual(shown, { at: "asking", shop: new URL(shop).host, asks });
	});

	it("GIVEN the person allows it WHEN the boxes are filled THEN the agent hears only their names and the new login is kept", async () => {
		const reply = await filledIn();
		assert.equal(
			await evaluate("[document.querySelector('#name').value, email.value, postcode.value].join()"),
			"Robin Example,robin@example.com,AB99 9ZZ",
		);
		assert.equal(
			reply.result,
			"Use my details here. Filled in: name, email, street, postcode, a password for this shop.",
		);
		assert.equal(await evaluate("password.value"), logins.get(shop));
	});

	it("GIVEN a form that wants the password twice WHEN the agent names both boxes THEN both get the same", async () => {
		await filledIn();
		assert.deepEqual(await evaluate("[password.value, again.value]"), [logins.get(shop), logins.get(shop)]);
	});

	it("GIVEN a box nobody filled WHEN the agent reads THEN it hears the box's name, and no longer once the person filled it", async () => {
		await agent({ action: "details", boxes: { ...boxes, newPassword: "#password" } });
		await press("allow");
		assert.match(await read(), /^Confirm password \(empty box\)$/m);
		await evaluate("again.value = password.value");
		assert.doesNotMatch(await read(), /Confirm password/);
	});

	for (const [at, handOver] of [
		["the details are in", false],
		["the page is theirs to pay", true],
	] as const)
		it(`GIVEN ${at} WHEN the person gives the page back THEN basket and form are as they were, and the agent goes on with the choices`, async () => {
			await filledIn();
			if (handOver) await agent({ action: "hand_over", reason: "pay" });
			await evaluate("street.value = '7 Otherway Court'");
			const starts = browser.starts();
			const { result } = await press("give_back");
			assert.match(String(result), /Read it again and go on/);
			assert.equal((await stage())?.at, "filled");
			assert.deepEqual(
				[await evaluate("document.cookie"), await evaluate("email.value"), browser.starts()],
				["basket=1", person.email, starts],
			);
			// What the person typed themselves stays theirs too.
			await choose("Continue");
			assert.doesNotMatch(await read(), /otherway/i);
			await assert.rejects(agent({ action: "screenshot" }), /details are in this page/);
		});

	it("GIVEN a card in the page WHEN the person gives the page back THEN it stays theirs", async () => {
		await filledIn();
		await choose("Continue");
		await agent({ action: "hand_over", reason: "pay" });
		await sendCard();
		await assert.rejects(press("give_back"), /A card was put in here/);
		// The next page shows it, and has no box for it any more.
		await evaluate("document.querySelector('iframe').remove()");
		await assert.rejects(press("give_back"), /A card was put in here/);
		assert.equal((await stage())?.at, "paying");
	});

	it("GIVEN a card typed into a box that isn't named as one WHEN the person gives the page back THEN it stays theirs", async () => {
		await filledIn();
		await evaluate("county.value = '4242 4242 4242 4242'");
		await assert.rejects(press("give_back"), /A card was put in here/);
	});

	it("GIVEN the person typed another street and went on to the next page WHEN they give it back THEN the agent doesn't read it there", async () => {
		await filledIn();
		await evaluate("street.value = '7 Otherway Court'; note.value = 'Please leave with the neighbour'");
		await human({ action: "mouse", event: "down", x: 1, y: 1 });
		await evaluate(
			"street.remove(); note.remove(); document.querySelector('h1').textContent = 'To 7 Otherway Court'",
		);
		await press("give_back");
		const text = await read();
		assert.doesNotMatch(text, /otherway/i);
		// A note's single words hide nothing.
		await evaluate("document.querySelector('h1').textContent = 'With the post'");
		assert.match(await read(), /With the post/);
	});

	it("GIVEN the person typed a card once the details were in WHEN the agent reads THEN it can only hand over", async () => {
		await filledIn();
		await evaluate("county.value = '4242 4242 4242 4242'");
		await assert.rejects(read(), /Hand over to pay/);
		await agent({ action: "hand_over", reason: "pay" });
	});

	it("GIVEN the details are still going in WHEN the agent reads THEN it waits for the message", async () => {
		// It waits three seconds for a box that isn't there.
		await agent({ action: "details", boxes: { fullName: "#name", phone: "#missing" } });
		const going = press("allow");
		while ((await stage())?.at !== "filled") await delay(5);
		await assert.rejects(read(), /still going in/);
		await assert.rejects(press("give_back"), /changed meanwhile/);
		await going;
		assert.match(await read(), /Checkout/);
	});

	it("GIVEN the shop opened another tab and the person typed there WHEN they give it back THEN the agent doesn't read it there either", async () => {
		await filledIn();
		const before = (await human({ action: "state" })).state?.active;
		await evaluate("void window.open(location.href)");
		while ((await human({ action: "state" })).state?.active === before) await delay(5);
		await evaluate("new Promise((done) => setTimeout(done, 300))");
		await evaluate("street.value = '7 Otherway Court'; document.querySelector('h1').textContent = street.value");
		await press("give_back");
		assert.doesNotMatch(await read(), /otherway/i);
	});

	it("GIVEN the page moved to another address after the agent asked WHEN the person allows it THEN nothing is filled in", async () => {
		await agent({ action: "details", boxes });
		await agent({ action: "navigate", url: shop.replace("127.0.0.1", "localhost") });
		await assert.rejects(press("allow"), /moved on/);
		assert.equal(await evaluate("email.value"), "");
	});

	it("GIVEN a box in another company's frame WHEN the details go in THEN that box stays empty and is named", async () => {
		await evaluate("next.hidden = false");
		const email = 'iframe >> internal:control=enter-frame >> input[autocomplete="cc-number"]';
		await agent({ action: "details", boxes: { fullName: "#name", email } });
		const { result } = await press("allow");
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
		// It waits for a box that never comes.
		const look = agent({ action: "click", selector: "#never" });
		const refused = assert.rejects(look, /became private/);
		await press("allow");
		await refused;
	});

	it("GIVEN the agent handed over to pay WHEN the person sends their card THEN it is typed into the card company's frame and the agent sees nothing", async () => {
		await filledIn();
		await choose("Continue");
		await agent({ action: "hand_over", reason: "pay" });
		await sendCard();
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
		await assert.rejects(sendCard(), /card boxes have changed/);
	});

	it("GIVEN the details aren't in WHEN the agent hands over to pay THEN it is refused", async () => {
		await assert.rejects(agent({ action: "hand_over", reason: "pay" }), /details first/);
	});

	it("GIVEN a robot check WHEN the person has done it THEN the agent goes on where it was", async () => {
		await agent({ action: "hand_over", reason: "check" });
		await assert.rejects(read(), /A person has this page/);
		await press("checked");
		assert.match(await read(), /Checkout/);
	});

	for (const action of ["paid", "stop"] as const)
		it(`GIVEN the person pressed ${action} WHEN the agent opens the shop again THEN another browser does, which knows nothing of them`, async () => {
			await filledIn();
			await evaluate("localStorage.street = street.value");
			const before = browser.starts();
			await press(action);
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
		const { result } = await press("allow");
		person.phone = phone;
		assert.equal(result, "Use my details here. Filled in: name. Not filled in: phone.");
	});

	it("GIVEN the browser for buying WHEN an agent runs a script THEN it is refused, as the script could outlive the handover", async () => {
		await assert.rejects(agent({ action: "evaluate", script: "1" }), /No scripts run/);
	});

	it("GIVEN card boxes of somebody else on the page WHEN the person pays THEN the card isn't asked for, nor typed there", async () => {
		await filledIn();
		await evaluate(
			"document.querySelector('iframe').src = location.origin.replace('127.0.0.1', 'localhost'); next.hidden = false",
		);
		await evaluate("new Promise((done) => setTimeout(done, 300))");
		await agent({ action: "hand_over", reason: "pay" });
		await human({ action: "state", viewer: "pane" });
		const shown = await stage();
		assert.equal(shown?.at === "paying" && shown.cardTo, undefined);
		await assert.rejects(sendCard(), /card boxes have changed/);
	});

	it("GIVEN the card boxes of a known company WHEN the person pays THEN they are told who gets their card", async () => {
		await filledIn();
		await choose("Continue");
		await agent({ action: "hand_over", reason: "pay" });
		const end = Date.now() + 10_000;
		let to: string | undefined;
		while (!to && Date.now() < end) {
			const shown = (await human({ action: "state", viewer: "pane" })).state?.checkout;
			to = shown?.at === "paying" ? shown.cardTo : undefined;
			await delay(5); // as from a page: a loop of its own would keep the browser's answers from arriving
		}
		assert.equal(to, new URL(cardCompany).host);
	});

	it("GIVEN the details are in WHEN the page sends a file THEN it is neither kept nor listed", async () => {
		await filledIn();
		await evaluate(
			"const a = document.createElement('a'); a.download = 'invoice.txt'; a.href = URL.createObjectURL(new Blob([street.value])); a.click()",
		);
		await evaluate("new Promise((done) => setTimeout(done, 500))");
		assert.deepEqual((await human({ action: "state" })).state?.downloads, []);
	});

	it("GIVEN the person is asked about a shop WHEN the agent asks for another THEN it is refused", async () => {
		await agent({ action: "details", boxes });
		await agent({ action: "navigate", url: shop.replace("127.0.0.1", "localhost") });
		await assert.rejects(agent({ action: "details", boxes }), /about another shop/);
	});

	for (const action of ["allow", "refuse", "stop"] as const)
		it(`GIVEN the details went in meanwhile WHEN an old screen sends ${action} THEN nothing happens`, async () => {
			await agent({ action: "details", boxes });
			const id = (await stage())!.id;
			await human({ action: "allow", id });
			await assert.rejects(human({ action, id }), /changed meanwhile/);
			assert.equal((await stage())?.at, "filled");
		});

	it("GIVEN Proton Pass is still being read WHEN the person says no after all THEN nothing is filled in", async () => {
		const { promise, resolve } = Promise.withResolvers<void>();
		reading = promise;
		await agent({ action: "details", boxes });
		const allowed = assert.rejects(press("allow"), /nothing was filled in/);
		await press("refuse");
		resolve();
		await allowed;
		reading = undefined;
		assert.equal(await evaluate("email.value"), "");
	});

	it("GIVEN something with the details on it covers a button WHEN the agent chooses it THEN the error doesn't say what", async () => {
		await filledIn();
		const text = await read();
		await evaluate(
			"const cover = document.body.appendChild(document.createElement('div')); cover.title = cover.textContent = street.value; cover.style = 'position:fixed;inset:0;z-index:9'",
		);
		const choice = Number(/^(\d+)\. Continue/m.exec(text)?.[1]);
		await assert.rejects(agent({ action: "choose", choice }), {
			message: "It couldn't be pressed. Read the page again, or hand over to the person.",
		});
	});

	it("GIVEN a press that waits for its button WHEN the agent hands over at the same time THEN it is refused", async () => {
		await filledIn();
		const text = await read();
		await evaluate("go.disabled = true");
		const waits = assert.rejects(agent({ action: "choose", choice: Number(/^(\d+)\. Continue/m.exec(text)?.[1]) }));
		await assert.rejects(agent({ action: "hand_over", reason: "pay" }), /still being pressed/);
		await waits;
	});

	it("GIVEN a card in the page WHEN the person ends a robot check THEN the agent doesn't get the page back", async () => {
		await evaluate(
			"next.hidden = false; document.body.insertAdjacentHTML('beforeend', `<input autocomplete='cc-number' value='4242'>`)",
		);
		await agent({ action: "hand_over", reason: "check" });
		await assert.rejects(press("checked"), /There is a card in this page/);
		await assert.rejects(read(), /A person has this page/);
	});

	it("GIVEN an empty tab WHEN the agent hands it over THEN it is refused", async () => {
		await agent({ action: "navigate", url: "about:blank" });
		await assert.rejects(agent({ action: "hand_over", reason: "check" }), /no shop on this page/);
	});

	it("GIVEN an agent WHEN it presses for the person THEN it is refused", async () => {
		await agent({ action: "details", boxes });
		await assert.rejects(agent({ action: "allow", id: (await stage())?.id ?? "" }), /reserved for people/);
	});

	it("GIVEN another chat has the browser WHEN a pane looks while an agent takes it over THEN the agent's page opens where the pane shows it", async () => {
		conversation++;
		const opened = agent({ action: "navigate", url: shop });
		await human({ action: "state" });
		await opened;
		assert.match(await read(), /Checkout/);
	});
});
