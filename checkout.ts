import type { ElementHandle, Page } from "playwright";
import { type Details, type DetailsSource, newPassword } from "./details.ts";
import { hideDetails } from "./hidden-details.ts";
import { type CheckoutView, type Command, DETAILS, type Detail, type Reply } from "./protocol.ts";

type Boxes = Extract<Command, { action: "details" }>["boxes"];
type Filled = { at: "filled"; shop: string; hidden: readonly string[] };
type Stage =
	| { at: "none" }
	| { at: "asking"; shop: string; page: Page; boxes: Boxes }
	| Filled
	| { at: "paying"; shop: string; hidden: readonly string[] }
	| { at: "checking"; shop: string; before: { at: "none" } | Filled };

/** What a person presses or sends in a checkout. */
export type PersonsStep = Extract<Command, { action: "allow" | "refuse" | "checked" | "paid" | "stop" | "card" }>;
/** What an agent asks for in one. */
export type AgentsStep = Extract<Command, { action: "details" | "choose" | "hand_over" }>;

const PERSONS = ["allow", "refuse", "checked", "paid", "stop", "card"];
const AGENTS = ["details", "choose", "hand_over"];
export const isPersonsStep = (command: Command): command is PersonsStep => PERSONS.includes(command.action);
export const isAgentsStep = (command: Command): command is AgentsStep => AGENTS.includes(command.action);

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
	newPassword: "a new password",
};
const listed = (details: readonly Detail[]) => details.map((detail) => NAMES[detail]).join(", ");

/**
 * One conversation's purchase. An agent asks for the person's details to be put into a shop's boxes, and never gets to
 * see them: from then on it is offered only the page's choices, and nothing at all once the person pays.
 */
export class Checkout {
	private stage: Stage = { at: "none" };
	private choices: readonly ElementHandle[] = [];
	private looking = new AbortController();
	private filling = false;
	private readonly details: DetailsSource | undefined;

	/** Without `details` this browser isn't for buying, and every step of a purchase is refused. */
	constructor(details: DetailsSource | undefined) {
		this.details = details;
	}

	/** Ends what the agent still had under way when the page became private: its answer must not arrive. */
	get signal(): AbortSignal {
		return this.looking.signal;
	}

	get underway(): boolean {
		return this.stage.at !== "none";
	}

	/** Whether the shop has the person's details, so that its addresses must not be kept. */
	get holdsDetails(): boolean {
		return this.stage.at === "filled" || this.stage.at === "paying" || this.stage.at === "checking";
	}

	/** What the pane shows of it. */
	get view(): CheckoutView | undefined {
		const { stage } = this;
		if (stage.at === "none") return undefined;
		const shop = new URL(stage.shop).host;
		return stage.at === "asking" ? { at: "asking", shop, asks: listed(asked(stage.boxes)) } : { at: stage.at, shop };
	}

	/** Refuses an agent what it may not do at this point. */
	admit(action: Command["action"]) {
		if (this.stage.at === "paying" || this.stage.at === "checking")
			throw new Error("A person has this page now. End your turn: you get a message when they are done.");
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
				return this.choose(page, command.choice);
			case "hand_over":
				return this.handOver(page, command.reason);
		}
	}

	private ask(page: Page, boxes: Boxes): Reply {
		if (!this.details) throw new Error("Nothing is bought in this browser.");
		if (asked(boxes).length === 0) throw new Error("Name at least one box.");
		this.stage = { at: "asking", shop: safeShop(page), page, boxes };
		return { result: "The person is asked in the browser pane. End your turn: you get a message when they answer." };
	}

	private handOver(page: Page, reason: "pay" | "check"): Reply {
		const { stage } = this;
		if (reason === "check") {
			const before = stage.at === "filled" ? stage : ({ at: "none" } as const);
			this.stage = { at: "checking", shop: new URL(page.url()).origin, before };
		} else {
			if (stage.at !== "filled") throw new Error("Ask for the details first.");
			this.stage = { ...stage, at: "paying" };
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
		const found = await page.evaluateHandle<ReturnType<typeof findChoices>>(`(${findChoices})(${nameOf})`);
		const lines = await found.evaluate((all) => all.map(({ kind, text }) => ({ kind, text })));
		const elements = await found.evaluateHandle((all) => all.map(({ element }) => element));
		const properties = await elements.getProperties();
		const handles = lines.map((_, i) => properties.get(String(i))?.asElement() ?? undefined);
		const choices: ElementHandle[] = [];
		const text = lines.map((line, i) => {
			const shown = hideDetails(line.text, stage.hidden);
			const handle = handles[i];
			if (line.kind === "text" || !handle) return shown;
			if (buys(line.text)) return `- ${shown} (${line.kind}, only for the person)`;
			choices.push(handle);
			return `${choices.length}. ${shown} (${line.kind})`;
		});
		this.choices = choices;
		return { result: text.join("\n") };
	}

	private async choose(page: Page, choice: number): Promise<Reply> {
		const element = this.choices[choice - 1];
		if (!element) throw new Error("No such choice. Read the page again.");
		this.choices = [];
		// What it says may have changed since it was listed.
		if (buys(await element.evaluate(nameOf))) throw new Error("Only the person buys. Hand over to them.");
		await element.click({ timeout: 10_000 });
		await page.waitForLoadState("domcontentloaded").catch(() => {});
		return { result: "Pressed. Read the choices again." };
	}

	/** Does what a person pressed, and answers what the agent should be told of it. */
	async take(command: PersonsStep, page: Page | undefined, endPurchase: () => Promise<void>): Promise<Reply> {
		const { stage } = this;
		switch (command.action) {
			case "allow": {
				if (stage.at !== "asking") throw new Error("Nobody asks for your details now.");
				if (this.filling) throw new Error("Your details are going in already.");
				this.filling = true;
				try {
					return { result: await this.fillIn(stage) };
				} finally {
					this.filling = false;
				}
			}
			case "refuse":
				this.stage = { at: "none" };
				return { result: "Don't use my details at this shop." };
			case "card":
				if (stage.at !== "paying" || !page) throw new Error("There is nothing to pay now.");
				await fillCard(page, command);
				return {};
			case "checked":
				if (stage.at !== "checking") throw new Error("There is no check to do now.");
				this.stage = stage.before;
				return { result: "I've done the shop's check. Read the page again and go on." };
			case "paid":
			case "stop": {
				this.stage = { at: "none" };
				if (stage.at !== "none") await endPurchase();
				return {
					result:
						command.action === "paid" ? "I've paid. The order is placed." : "I've stopped. Nothing is bought.",
				};
			}
		}
	}

	private async fillIn({ page, shop, boxes }: Extract<Stage, { at: "asking" }>): Promise<string> {
		if (!this.details) throw new Error("Nothing is bought in this browser.");
		const moved = "The page has moved on, so nothing more was filled in. Ask the agent to try again.";
		if (new URL(page.url()).origin !== shop) throw new Error(moved);
		const person = await this.details.read();
		const missing = asked(boxes).filter((detail) => detail !== "newPassword" && !person[detail]);
		const password = newPassword();
		if (boxes.newPassword) await this.details.keepLogin({ shop, email: person.email, password });
		if (new URL(page.url()).origin !== shop) throw new Error(moved);
		// Private first: nothing the agent still has under way may see them go in.
		this.stage = { at: "filled", shop, hidden: [...Object.values(person), password].filter(Boolean) };
		this.hideFromAgent();
		const filled: Detail[] = [];
		const missed: Detail[] = [...missing];
		for (const detail of asked(boxes).filter((detail) => !missing.includes(detail))) {
			const value = detail === "newPassword" ? password : person[detail as keyof Details];
			const done = await fillBox(page, shop, boxes[detail]!, value).catch(() => false);
			(done ? filled : missed).push(detail);
		}
		const rest = missed.length > 0 ? ` Not filled in: ${listed(missed)}.` : "";
		return `Use my details here. Filled in: ${listed(filled) || "nothing"}.${rest}`;
	}

	private hideFromAgent() {
		this.choices = [];
		this.looking.abort(new Error("The page became private. Nothing of it can be read now."));
		this.looking = new AbortController();
	}
}

const asked = (boxes: Boxes) => DETAILS.filter((detail) => boxes[detail] !== undefined);

/** The page's own address, where details may go: nobody on the way can read them. */
function safeShop(page: Page): string {
	const { protocol, hostname, origin } = new URL(page.url());
	if (protocol !== "https:" && hostname !== "localhost" && hostname !== "127.0.0.1")
		throw new Error("This page isn't encrypted (https), so no details go into it.");
	return origin;
}

/** Fills one box, if it belongs to the shop itself and not to a page within its page. */
async function fillBox(page: Page, shop: string, selector: string, value: string): Promise<boolean> {
	const box = await page.locator(selector).first().elementHandle({ timeout: 3000 });
	const frame = await box?.ownerFrame();
	if (!box || !frame || new URL(frame.url()).origin !== shop) return false;
	if (await box.evaluate((element) => element instanceof HTMLSelectElement)) await box.selectOption({ label: value });
	else await box.fill(value, { timeout: 3000 });
	return true;
}

const CARD_BOXES = { number: "cc-number", expiry: "cc-exp", code: "cc-csc" } as const;

/** Types the card into the shop's own card boxes, which usually stand in frames of the company that takes the money. */
async function fillCard(page: Page, card: Extract<Command, { action: "card" }>) {
	const boxes = await Promise.all(
		(["number", "expiry", "code"] as const).map(async (part) => {
			for (const frame of page.frames()) {
				const box = frame.locator(`input[autocomplete~="${CARD_BOXES[part]}"]`).filter({ visible: true }).first();
				if (await box.count().catch(() => 0))
					return { box, digits: part === "expiry" ? monthAndYear(card.expiry) : card[part].replace(/\D/g, "") };
			}
			return undefined;
		}),
	);
	if (boxes.some((found) => !found))
		throw new Error("The shop's card boxes weren't found. Press into the page below and type the card there.");
	for (const found of boxes) {
		await found!.box.fill("");
		await found!.box.pressSequentially(found!.digits);
	}
}

/** "03/2029" and "03 / 29" as shops' boxes take it: 0329. */
function monthAndYear(expiry: string): string {
	const [month = "", year = ""] = expiry.split(/\D+/).filter(Boolean);
	return year ? month.padStart(2, "0") + year.slice(-2) : month;
}

const buys = (name: string) =>
	/\b(pay|buy|order|purchase|subscribe)\b|^\W*(confirm|submit|complete|finish)\W*$/i.test(name);

// These run in the page.
function nameOf(element: Node): string {
	const own = element as HTMLInputElement;
	const labels = [...(own.labels ?? [])].map((label) => label.innerText).join(" ");
	return (own.getAttribute("aria-label") || labels || own.innerText || own.value || own.title || "")
		.replace(/\s+/g, " ")
		.trim();
}
function findChoices(name: typeof nameOf) {
	const pressed =
		'button, a[href], input:is([type="submit"], [type="button"], [type="radio"], [type="checkbox"]), [role="button"], [role="radio"], [role="checkbox"]';
	const told = 'h1, h2, h3, legend, [role="alert"], [aria-invalid="true"]';
	return [...document.querySelectorAll<HTMLElement>(`${pressed}, ${told}`)]
		.filter((element) => element.checkVisibility({ visibilityProperty: true, opacityProperty: false }))
		.map((element) => {
			const { type, checked } = element as HTMLInputElement;
			const chosen = (type === "radio" || type === "checkbox") && checked ? ", chosen" : "";
			const kind = !element.matches(pressed)
				? "text"
				: element.matches("a")
					? "link"
					: type === "radio" || type === "checkbox"
						? `${type}${chosen}`
						: "button";
			const invalid = element.matches('input[aria-invalid="true"]');
			return {
				element,
				kind,
				text: invalid ? `Not accepted: ${element.getAttribute("name") ?? ""}` : name(element).slice(0, 160),
			};
		})
		.filter(({ text }) => text !== "");
}
