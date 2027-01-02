import { bytes, method, obj, opt, Server, SessionId, str } from "@earendil-works/pi-roam/v1";
import { ConversationKey, toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { browserPlugin } from "./plugin.ts";
import { Command } from "./protocol.ts";

export const BROWSER_SWITCHES = [
	"new",
	"navigate",
	"select",
	"close",
	"back",
	"forward",
	"reload",
	"tabs",
	"read",
	"screenshot",
	"resize",
	"click",
	"fill",
	"type",
	"key",
	"mouse",
	"scroll",
	"evaluate",
	"diagnostics",
	"inspect",
] as const;
export type Tool = (typeof BROWSER_SWITCHES)[number];

/** The action a tool sends. The harness keeps the tool name "switch" for the switches themselves. */
export function actionOf(tool: Tool) {
	return tool === "select" ? "switch" : tool;
}

const browserTools = toolSwitches(BROWSER_SWITCHES, "Browser tools");
/** The agents' tools, switched off everywhere until a place switches them on. */
export const BrowserToolsKind = browserPlugin.thing("tools", {
	...browserTools,
	seed: { ...browserTools.seed, input: { disabled: [...BROWSER_SWITCHES] } },
});

export const CHECKOUT_SWITCHES = ["details", "choose", "hand_over"] as const;
export type CheckoutTool = (typeof CHECKOUT_SWITCHES)[number];
const checkoutTools = toolSwitches(CHECKOUT_SWITCHES, "Checkout tools");
/** The agents' tools for buying, a set of their own: a place may have the browser without them. Off everywhere at first. */
export const CheckoutToolsKind = browserPlugin.thing("checkout", {
	...checkoutTools,
	seed: { ...checkoutTools.seed, input: { disabled: [...CHECKOUT_SWITCHES] } },
});

export const Browser = browserPlugin.remote("browser", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		/** Answers the `Reply` as JSON, and its state's frame beside it: bytes cross a link as they are, never as base64. */
		run: method(obj({ conversation: ConversationKey, command: Command }), obj({ reply: str(), frame: opt(bytes()) })),
	},
});
