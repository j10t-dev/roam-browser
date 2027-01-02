import type { Locator, Page } from "playwright";

/** Who takes cards for shops, in frames of their own. A card goes into no other company's page. */
export const CARD_COMPANIES: readonly string[] = [
	"adyen.com",
	"braintreegateway.com",
	"checkout.com",
	"cybersource.com",
	"elavon.com",
	"globalpay.com",
	"mollie.com",
	"opayo.co.uk",
	"paypal.com",
	"realexpayments.com",
	"sagepay.com",
	"shopifycs.com",
	"shopifyinc.com",
	"squarecdn.com",
	"squareup.com",
	"stripe.com",
	"worldpay.com",
];

export type Card = { number: string; expiry: string; code: string };
type Part = keyof Card;
const PARTS = ["number", "expiry", "code"] as const;
const AUTOCOMPLETE = { number: "cc-number", expiry: "cc-exp", code: "cc-csc" } satisfies Record<Part, string>;

/** The page's three card boxes, all of one owner: `host` is where the card would go. */
export type CardBoxes = { host: string; boxes: Record<Part, Locator> };

/** Finds the card boxes of the shop itself, or of one of `companies`. Boxes of anybody else are as good as none. */
export async function findCardBoxes(
	page: Page,
	shop: string,
	companies: readonly string[],
): Promise<CardBoxes | undefined> {
	const byOwner = new Map<string, Partial<Record<Part, Locator>>>();
	for (const frame of page.frames()) {
		const origin = originOf(frame.url());
		if (origin !== shop && !isOneOf(frame.url(), companies)) continue;
		const owner = byOwner.get(origin) ?? {};
		byOwner.set(origin, owner);
		for (const part of PARTS) {
			const box = frame.locator(`input[autocomplete~="${AUTOCOMPLETE[part]}"]`).filter({ visible: true }).first();
			if (!owner[part] && (await box.count().catch(() => 0)) > 0) owner[part] = box;
		}
	}
	for (const [origin, { number, expiry, code }] of byOwner)
		if (number && expiry && code) return { host: new URL(origin).host, boxes: { number, expiry, code } };
	return undefined;
}

/** Types the card into its boxes. What goes wrong is told without the card in it. */
export async function typeCard({ boxes }: CardBoxes, card: Card): Promise<void> {
	const digits = { ...card, expiry: monthAndYear(card.expiry) };
	try {
		for (const part of PARTS) {
			await boxes[part].fill("");
			await boxes[part].pressSequentially(digits[part].replace(/\D/g, ""));
		}
	} catch {
		throw new Error("The card didn't go in completely. Look at the page below and type it there.");
	}
}

/** Whether anything stands in a card number box of the page, whoever it belongs to. */
export async function holdsCard(page: Page): Promise<boolean> {
	const filled = await Promise.all(
		page.frames().map((frame) =>
			frame
				.locator('input[autocomplete~="cc-number"]')
				.evaluateAll((boxes) => boxes.some((box) => (box as HTMLInputElement).value !== ""))
				.catch(() => false),
		),
	);
	return filled.includes(true);
}

function isOneOf(address: string, companies: readonly string[]): boolean {
	const { protocol, host, hostname } = new URL(address === "" ? "about:blank" : address);
	if (protocol !== "https:" && hostname !== "127.0.0.1") return false;
	return companies.some((company) => host === company || hostname.endsWith(`.${company}`));
}

const originOf = (address: string) => (address === "" ? "null" : new URL(address).origin);

/** "03/2029" and "03 / 29" as shops' boxes take it: 0329. */
function monthAndYear(expiry: string): string {
	const [month = "", year = ""] = expiry.split(/\D+/).filter(Boolean);
	return year ? month.padStart(2, "0") + year.slice(-2) : month;
}
