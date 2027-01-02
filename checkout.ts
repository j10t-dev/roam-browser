import { randomUUID } from "node:crypto";
import type { ElementHandle, Page } from "playwright";
import { type CardBoxes, findCardBoxes, holdsCard, typeCard } from "./card-boxes.ts";
import { type Found, findChoices, mayBuy, namesOf } from "./choices.ts";
import type { Details, DetailsSource } from "./details.ts";
import { hideDetails } from "./hidden-details.ts";
import { type CheckoutView, type Command, DETAILS, type Detail, type Reply } from "./protocol.ts";
import { unanswered, within } from "./turns.ts";

/** What a browser for buying needs: the person's details, and the companies that may take their card. */
export type Buying = { details: DetailsSource; cardCompanies: readonly string[] };

/** What a person presses or sends in a checkout. */
export type PersonsStep = Extract<
	Command,
	{ action: "allow" | "refuse" | "checked" | "give_back" | "paid" | "stop" | "card" }
>;
/** What an agent asks for in one. */
export type AgentsStep = Extract<Command, { action: "details" | "choose" | "hand_over" }>;

const PERSONS = ["allow", "refuse", "checked", "give_back", "paid", "stop", "card"];
const AGENTS = ["details", "choose", "hand_over"];
export const isPersonsStep = (command: Command): command is PersonsStep => PERSONS.includes(command.action);
export const isAgentsStep = (command: Command): command is AgentsStep => AGENTS.includes(command.action);

type Boxes = Extract<Command, { action: "details" }>["boxes"];
type None = { at: "none" };
/** `id` is new at every stage: a person's press counts only for what was on their screen. */
type Asking = { at: "asking"; id: string; shop: string; page: Page; boxes: Boxes };
type Filled = { at: "filled"; id: string; shop: string };
type Paying = { at: "paying"; id: string; shop: string; page: Page; card?: CardBoxes };
type Checking = { at: "checking"; id: string; shop: string; page: Page; before: None | Filled };
type Stage = None | Asking | Filled | Paying | Checking;

// Shops forget a basket long before.
const forgottenMs = 12 * 60 * 60 * 1000;
const lookAgainMs = 1000;
const patienceMs = 3000;

/**
 * One conversation's purchase. An agent asks for the person's details to be put into a shop's boxes, and never gets to
 * see them: from then on it is offered only the page's choices, and nothing at all once the person pays.
 */
export class Checkout {
	private stage: Stage = { at: "none" };
	private since = performance.now();
	private choices: readonly ElementHandle[] = [];
	private choosing = 0;
	private looking = new AbortController();
	private filling = false;
	private cardLookedAt = 0;
	/** What the agent may never read in this purchase: the person's details, and what they typed themselves. */
	private readonly hidden = new Set<string>();
	/** A card was in one of its pages. */
	private cardSeen = false;
	private readonly buying: Buying | undefined;

	/** Without `buying` every step of a purchase is refused. */
	constructor(buying: Buying | undefined) {
		this.buying = buying;
	}

	/** Ends what the agent still had under way when the page became private: its answer must not arrive. */
	get signal(): AbortSignal {
		return this.looking.signal;
	}

	/** Whether a purchase is going on that somebody may come back to. */
	get underway(): boolean {
		return this.stage.at !== "none" && performance.now() - this.since < forgottenMs;
	}

	/** Whether the agent may see only the page's choices. */
	get isPrivate(): boolean {
		return this.stage.at === "filled";
	}

	/** What the pane shows of it. */
	get view(): CheckoutView | undefined {
		const { stage } = this;
		if (stage.at === "none") return undefined;
		const about = { id: stage.id, shop: new URL(stage.shop).host };
		switch (stage.at) {
			case "asking":
				return { at: "asking", ...about, asks: listed(asked(stage.boxes)) };
			case "paying":
				return { at: "paying", ...about, cardTo: stage.card?.host };
			default:
				return { at: stage.at, ...about };
		}
	}

	/** Refuses an agent what it may not do at this point. */
	admit(action: Command["action"]) {
		// What a script leaves behind in the page would still be there when the details and the card go in.
		if (this.buying && action === "evaluate") throw new Error("No scripts run in the browser for buying.");
		if (this.stage.at === "paying" || this.stage.at === "checking")
			throw new Error("A person has this page now. End your turn: you get a message when they are done.");
		if (this.stage.at === "filled" && this.filling)
			throw new Error("The details are still going in. End your turn: you get a message when they are in.");
		if (this.stage.at === "filled" && !["read", "choose", "hand_over"].includes(action))
			throw new Error(
				"The person's details are in this page. Only read, choose and hand_over work until they're done.",
			);
		if (this.stage.at !== "filled" && action === "choose")
			throw new Error("choose is for after the details are filled in. Use click.");
	}

	askOrPress(command: AgentsStep, page: Page): Promise<Reply> | Reply {
		switch (command.action) {
			case "details":
				return this.ask(page, command.boxes);
			case "choose":
				return this.choose(command.choice);
			case "hand_over":
				return this.handOver(page, command.reason);
		}
	}

	private ask(page: Page, boxes: Boxes): Reply {
		if (!this.buying) throw new Error(nothingBought);
		if (asked(boxes).length === 0) throw new Error("Name at least one box.");
		const shop = safeShop(page);
		// The shop may not change under the person's finger.
		if (this.stage.at === "asking" && this.stage.shop !== shop)
			throw new Error(
				"The person is being asked about another shop. End your turn: you get a message when they answer.",
			);
		this.enter({ at: "asking", id: randomUUID(), shop, page, boxes });
		return { result: "The person is asked in the browser pane. End your turn: you get a message when they answer." };
	}

	private handOver(page: Page, reason: "pay" | "check"): Reply {
		const { stage } = this;
		if (!this.buying) throw new Error(nothingBought);
		if (this.choosing > 0) throw new Error("A choice is still being pressed. Read the page first.");
		const { protocol, origin } = new URL(page.url());
		if (!["http:", "https:"].includes(protocol)) throw new Error("There is no shop on this page.");
		if (reason === "check") {
			const before = stage.at === "filled" ? stage : ({ at: "none" } as const);
			this.enter({ at: "checking", id: randomUUID(), shop: origin, page, before });
		} else {
			if (stage.at !== "filled") throw new Error("Ask for the details first.");
			this.enter({ at: "paying", id: randomUUID(), shop: stage.shop, page });
		}
		this.hideFromAgent();
		return { result: "Handed over. End your turn: you get a message when they are done." };
	}

	/** The page's choices, numbered for `choose`, for an agent that may not see the page itself. */
	async readChoices(page: Page): Promise<Reply> {
		const { stage } = this;
		if (stage.at !== "filled") throw new Error("The details aren't filled in yet.");
		if (new URL(page.url()).origin !== stage.shop)
			return { result: "The page has left the shop's own address. Hand over to the person." };
		await this.noteTyped([page]);
		if (this.cardSeen) throw new Error("There is a card in this page. Hand over to pay: the person goes on alone.");
		// What the page or Playwright says when this fails may hold the details.
		const found = await choicesOf(page).catch(() => {
			throw new Error("The page couldn't be read. Try again, or hand over to the person.");
		});
		if (this.stage !== stage) throw new Error("The page changed hands meanwhile. Read it again.");
		const choices: ElementHandle[] = [];
		const lines = found.map(({ kind, text, names, handle }) => {
			const shown = hideDetails(text, [...this.hidden]);
			if (kind === "text" || !handle) return shown;
			if (kind === "empty box") return `${shown} (${kind})`;
			if (mayBuy(names)) return `- ${shown} (${kind}, only for the person)`;
			choices.push(handle);
			return `${choices.length}. ${shown} (${kind})`;
		});
		this.choices = choices;
		return { result: lines.join("\n") };
	}

	private async choose(choice: number): Promise<Reply> {
		const element = this.choices[choice - 1];
		if (!element) throw new Error("No such choice. Read the page again.");
		this.choices = [];
		const { signal } = this.looking;
		this.choosing++;
		try {
			await element.waitForElementState("enabled", { timeout: 5000 });
			// What it says may have changed since it was listed.
			if (mayBuy(await element.evaluate(namesOf)))
				return { result: "Not pressed: only the person buys. Hand over to them." };
			signal.throwIfAborted();
			await element.click({ timeout: 2000, signal });
		} catch {
			throw new Error("It couldn't be pressed. Read the page again, or hand over to the person.");
		} finally {
			this.choosing--;
		}
		return { result: "Pressed. Read the choices again." };
	}

	/** Looks now and then for the card boxes, which may come only once the person has chosen to pay by card. */
	lookForCardBoxes() {
		const { stage, buying } = this;
		if (stage.at !== "paying" || !buying || performance.now() - this.cardLookedAt < lookAgainMs) return;
		this.cardLookedAt = Number.POSITIVE_INFINITY; // one look at a time
		void findCardBoxes(stage.page, stage.shop, buying.cardCompanies)
			.then(
				(found) => {
					stage.card = found;
				},
				() => {},
			)
			.finally(() => {
				this.cardLookedAt = performance.now();
			});
	}

	/** Does what a person pressed in the purchase with these `pages`, and answers what the agent should be told of it. */
	async take(command: PersonsStep, pages: readonly Page[], endPurchase: () => Promise<void>): Promise<Reply> {
		const { stage } = this;
		const changed = new Error("This has changed meanwhile. Look at it again.");
		if (stage.at === "none" || command.id !== stage.id) throw changed;
		switch (command.action) {
			case "allow": {
				if (stage.at !== "asking" || this.filling) throw changed;
				this.filling = true;
				try {
					return { result: await this.fillIn(stage) };
				} finally {
					this.filling = false;
				}
			}
			case "refuse":
				if (stage.at !== "asking") throw changed;
				this.enter({ at: "none" });
				return { result: "Don't use my details at this shop." };
			case "card": {
				if (stage.at !== "paying" || !this.buying) throw changed;
				const boxes = await findCardBoxes(stage.page, stage.shop, this.buying.cardCompanies);
				if (boxes?.host !== command.to)
					throw new Error("The card boxes have changed. Look at the page below again.");
				if (this.stage !== stage) throw changed;
				this.cardSeen = true;
				await typeCard(boxes, command);
				return {};
			}
			case "checked":
				if (stage.at !== "checking") throw changed;
				if (await cardIn(pages))
					throw new Error(
						"There is a card in this page, so it can't go back to Pi. Empty the card box, or press Stop.",
					);
				if (this.stage !== stage) throw changed;
				this.enter(stage.before);
				return { result: "I've done the shop's check. Read the page again and go on." };
			case "give_back": {
				if ((stage.at !== "filled" && stage.at !== "paying") || this.filling) throw changed;
				if (!(await this.noteTyped(pages))) throw unanswered();
				if (this.stage !== stage) throw changed;
				if (this.cardSeen)
					throw new Error("A card was put in here, so the page can't go back to Pi. Buy it below, or press Stop.");
				this.enter({ at: "filled", id: randomUUID(), shop: stage.shop });
				this.hideFromAgent();
				return { result: "Here is the page again, as I left it. Read it again and go on." };
			}
			case "paid":
			case "stop":
				this.enter({ at: "none" });
				await endPurchase();
				return {
					result:
						command.action === "paid" ? "I've paid. The order is placed." : "I've stopped. Nothing is bought.",
				};
		}
	}

	private async fillIn(asking: Asking): Promise<string> {
		const { page, shop, boxes } = asking;
		if (!this.buying) throw new Error(nothingBought);
		const check = () => {
			if (this.stage !== asking) throw new Error("You were asked anew meanwhile, so nothing was filled in.");
			if (new URL(page.url()).origin !== shop) throw new Error("The page has moved on, so nothing was filled in.");
		};
		check();
		const { details } = this.buying;
		const person = await details.read();
		check();
		const password = boxes.newPassword ? await details.passwordFor(shop, person.email) : "";
		check();
		// Private first: nothing the agent still has under way may see them go in.
		for (const detail of [...Object.values(person), password]) if (detail) this.hidden.add(detail);
		this.enter({ at: "filled", id: randomUUID(), shop });
		this.hideFromAgent();
		const filled: Detail[] = [];
		const missed: Detail[] = [];
		for (const detail of asked(boxes)) {
			const value = detail === "newPassword" ? password : person[detail as keyof Details];
			const done = value !== "" && (await fillBoxes(page, shop, boxes[detail]!, value, detail).catch(() => false));
			(done ? filled : missed).push(detail);
		}
		const rest = missed.length > 0 ? ` Not filled in: ${listed(missed)}.` : "";
		return `Use my details here. Filled in: ${listed(filled) || "nothing"}.${rest}`;
	}

	/**
	 * Notes what the person typed into the pages, and whether a card is there: the next page may show it, and its boxes
	 * are gone by then. Answers whether every page let itself be looked at.
	 */
	async noteTyped(pages: readonly Page[]): Promise<boolean> {
		const { at } = this.stage;
		if (at !== "filled" && at !== "paying") return true;
		const looking = Promise.all([cardIn(pages), ...pages.map(typedInto)]).then(([card, ...typed]) => {
			if (card) this.cardSeen = true;
			for (const text of typed.flat()) this.hidden.add(text);
		});
		return within(looking, patienceMs).catch(() => false);
	}

	private enter(stage: Stage) {
		if (stage.at === "none") {
			this.hidden.clear();
			this.cardSeen = false;
		}
		this.stage = stage;
		this.since = performance.now();
	}

	private hideFromAgent() {
		this.choices = [];
		this.looking.abort(new Error("The page became private. Nothing of it can be read now."));
		this.looking = new AbortController();
	}
}

const nothingBought = "Nothing is bought in this browser.";

const NAMES: Record<Detail, string> = {
	firstName: "first name",
	lastName: "last name",
	fullName: "name",
	email: "email",
	phone: "phone",
	street: "street",
	city: "town",
	county: "county",
	postcode: "postcode",
	newPassword: "a password for this shop",
};
const listed = (details: readonly Detail[]) => details.map((detail) => NAMES[detail]).join(", ");
const asked = (boxes: Boxes) => DETAILS.filter((detail) => boxes[detail] !== undefined);

/** The page's own address, where details may go: nobody on the way can read them. */
function safeShop(page: Page): string {
	const { protocol, hostname, origin } = new URL(page.url());
	if (protocol !== "https:" && hostname !== "localhost" && hostname !== "127.0.0.1")
		throw new Error("This page isn't encrypted (https), so no details go into it.");
	return origin;
}

/** Fills the box of a detail. A password goes into every box named, as most shops want it twice. */
async function fillBoxes(page: Page, shop: string, selector: string, value: string, detail: Detail): Promise<boolean> {
	if (detail !== "newPassword")
		return fillBox(await page.locator(selector).first().elementHandle({ timeout: 3000 }), shop, value);
	// Many shops keep a closed sign-in form in the page as well.
	const boxes = page.locator(selector).filter({ visible: true });
	await boxes.first().waitFor({ timeout: 3000 });
	const filled: boolean[] = [];
	for (const box of await boxes.elementHandles()) filled.push(await fillBox(box, shop, value));
	return filled.every(Boolean);
}

/** Fills one box, if it belongs to the shop itself and not to a page within its page. */
async function fillBox(box: ElementHandle | null, shop: string, value: string): Promise<boolean> {
	const frame = await box?.ownerFrame();
	if (!box || !frame || new URL(frame.url()).origin !== shop) return false;
	if (await box.evaluate((element) => element instanceof HTMLSelectElement)) await box.selectOption({ label: value });
	else await box.fill(value, { timeout: 3000 });
	return true;
}

const cardIn = async (pages: readonly Page[]) => (await Promise.all(pages.map(holdsCard))).includes(true);

/** What stands in the page's boxes. A note counts as a whole: its single words would hide half the page. */
function typedInto(page: Page): Promise<string[]> {
	return page.locator("input, textarea").evaluateAll((boxes) =>
		boxes
			.map((box) => box as HTMLInputElement)
			.filter(({ type }) => !/^(hidden|submit|button|reset|image|checkbox|radio|range|color|file)$/.test(type))
			.map(({ type, value }) => (type === "textarea" ? value.replace(/\s/g, "") : value.trim()))
			.filter(Boolean),
	);
}

async function choicesOf(page: Page): Promise<(Omit<Found, "element"> & { handle: ElementHandle | undefined })[]> {
	const found = await page.evaluateHandle<Found[]>(`(${findChoices})(${namesOf})`);
	const lines = await found.evaluate((all) => all.map(({ kind, text, names }) => ({ kind, text, names })));
	const elements = await (await found.evaluateHandle((all) => all.map(({ element }) => element))).getProperties();
	return lines.map((line, i) => ({ ...line, handle: elements.get(String(i))?.asElement() ?? undefined }));
}
