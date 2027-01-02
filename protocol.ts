import { bytes, int, lit, num, obj, oneOf, opt, type Static, str, union } from "@earendil-works/pi-roam/v1";

/** Whose tabs a command is for, and whether an agent sent it. */
export type Scope = { conversation: string; agent: boolean };
export type Point = { x: number; y: number };
export type Viewport = { width: number; height: number };
export type Region = Point & Viewport;

/** A captured selection. Screenshots use JPEG base64 without a data URL prefix. */
export type Annotation = {
	scroll?: Point;
	url: string;
	viewport: Viewport;
	region: Region;
	screenshot: string;
	element?: string;
	styles?: Record<string, string>;
	comment: string;
};

const position = { x: num(), y: num() };
const selector = str({ min: 1, max: 16384 });
const panel = oneOf("console", "errors", "network");
export type Panel = Static<typeof panel>;

/** What a shop may ask of the person, by the box it goes into. */
export const DETAILS = [
	"firstName",
	"lastName",
	"fullName",
	"email",
	"phone",
	"street",
	"city",
	"county",
	"postcode",
	"newPassword",
] as const;
export type Detail = (typeof DETAILS)[number];
const box = opt(selector);
const boxes = obj({
	firstName: box,
	lastName: box,
	fullName: box,
	email: box,
	phone: box,
	street: box,
	city: box,
	county: box,
	postcode: box,
	newPassword: box,
});

const url = str({ min: 1, max: 65536 });
const tab = { tab: str({ min: 1, max: 128 }) };
const size = int({ min: 100, max: 4096 });
// A page's link to its server carries at most 1 MiB at once and closes above it. A character takes up to 3 bytes.
export const pasteLimit = 300_000;
export const pictureLimit = 1_000_000;
const picture = obj({ type: oneOf("image/png", "image/jpeg"), bytes: bytes({ max: pictureLimit }) });
export type Picture = Static<typeof picture>;

export const parameters = {
	new: { url: opt(url) },
	navigate: { url },
	switch: tab,
	close: tab,
	back: {},
	forward: {},
	reload: {},
	tabs: {},
	screenshot: {},
	read: {},
	resize: { width: size, height: size },
	click: { selector },
	fill: { selector, text: str() },
	type: { text: str() },
	key: { key: str({ max: 128 }) },
	mouse: { event: oneOf("down", "up", "move", "click"), ...position, button: opt(oneOf("left", "middle", "right")) },
	scroll: { dx: num(), dy: num(), x: opt(num()), y: opt(num()) },
	evaluate: { script: str({ max: 1_000_000 }) },
	diagnostics: { panel },
	inspect: position,
	details: { boxes },
	choose: { choice: int({ min: 1 }) },
	hand_over: { reason: oneOf("pay", "check") },
} as const;

/** The tab a person sees, which may no longer be the active one once their command arrives. */
const inTab = { tab: opt(tab.tab) };
/** The picture they see: what they copy or paste is for no page that came after. */
const seen = { ...inTab, revision: opt(int()) };

export const Command = union([
	// With `viewer` (one mounted pane) the answer waits for that pane's next frame, each frame answering one request.
	obj({
		action: lit("state"),
		since: opt(int()),
		pane: opt(obj(parameters.resize)),
		viewer: opt(str({ min: 1, max: 64 })),
	}),
	obj({ action: oneOf("pause", "resume", "fit") }),
	obj({ action: lit("annotate"), ...inTab, ...position, width: opt(num()), height: opt(num()) }),
	obj({ action: oneOf("back", "forward", "reload"), ...inTab }),
	obj({ action: oneOf("tabs", "screenshot", "read") }),
	obj({ action: lit("new"), ...parameters.new }),
	obj({ action: lit("navigate"), ...inTab, ...parameters.navigate }),
	obj({ action: lit("switch"), ...parameters.switch }),
	obj({ action: lit("close"), ...parameters.close }),
	obj({ action: lit("resize"), ...parameters.resize }),
	obj({ action: lit("click"), ...parameters.click }),
	obj({ action: lit("fill"), ...parameters.fill }),
	obj({ action: lit("type"), ...inTab, ...parameters.type }),
	obj({ action: lit("paste"), ...seen, text: opt(str({ max: pasteLimit })), picture: opt(picture) }),
	obj({ action: lit("key"), ...seen, ...parameters.key }),
	obj({ action: lit("mouse"), ...inTab, ...parameters.mouse }),
	obj({ action: lit("scroll"), ...inTab, ...parameters.scroll }),
	obj({ action: lit("evaluate"), ...parameters.evaluate }),
	obj({ action: lit("diagnostics"), ...parameters.diagnostics }),
	obj({ action: lit("inspect"), ...inTab, ...parameters.inspect }),
	obj({ action: lit("details"), ...parameters.details }),
	obj({ action: lit("choose"), ...parameters.choose }),
	obj({ action: lit("hand_over"), ...parameters.hand_over }),
	// Only a person's, in a checkout. `id` says what was on their screen.
	obj({ action: oneOf("allow", "refuse", "checked", "give_back", "paid", "stop"), id: str({ max: 64 }) }),
	obj({
		action: lit("card"),
		id: str({ max: 64 }),
		/** The host the person was told their card goes to. */
		to: str({ max: 300 }),
		number: str({ max: 30 }),
		expiry: str({ max: 10 }),
		code: str({ max: 6 }),
	}),
]);
export type Command = Static<typeof Command>;
/** A download as the pane and the agent see it. Sizes are in bytes; `size` is missing while a site hasn't told it. */
export type DownloadRow = { readonly id: string; readonly name: string } & (
	| { readonly state: "getting"; readonly received: number; readonly size?: number }
	| { readonly state: "saving"; readonly size: number }
	| { readonly state: "saved"; readonly size: number; readonly path: string; readonly machine: string }
	| { readonly state: "failed"; readonly size?: number; readonly why: string }
);

/** A purchase as the pane shows it: an agent asks for details, they are in, or the person has the page. */
export type CheckoutView = { id: string; shop: string } & (
	| { at: "asking"; asks: string }
	| { at: "filled" | "checking" }
	// `cardTo` is who gets the card, where the page has card boxes of somebody who may.
	| { at: "paying"; cardTo?: string }
);

export type BrowserState = {
	scroll?: Point;
	tabs: { id: string; title: string; url: string }[];
	active: string;
	fitPane: boolean;
	viewport: Viewport;
	/** Who acts now: `agent` while one of its calls runs, `paused` while a person keeps agents out. */
	control: "agent" | "paused" | "idle";
	revision: number;
	/** This conversation's downloads, oldest first. */
	downloads: DownloadRow[];
	checkout?: CheckoutView;
	/** The page's video: chunks from a key frame on (`packChunks`). */
	frame?: Uint8Array<ArrayBuffer>;
	/** Why the page can't be shown. */
	error?: string;
};
export type Reply = {
	state?: BrowserState;
	result?: unknown;
	annotation?: Annotation;
	screenshot?: string;
	/** What the page copied or cut at the person's own key press. */
	copied?: string;
};

/** A size for people: "950 kB", "8.2 MB". */
export function sizeText(bytes: number): string {
	const [amount, unit] = bytes < 1_000_000 ? [bytes / 1000, "kB"] : [bytes / 1_000_000, "MB"];
	return `${amount.toLocaleString("en", { maximumFractionDigits: amount < 10 ? 1 : 0 })} ${unit}`;
}
