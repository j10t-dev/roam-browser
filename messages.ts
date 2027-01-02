import { browserPlugin } from "./plugin.ts";

export const messages = browserPlugin.messages({
	en: {
		title: "Browser",
		tools: "Browser tools",
		note: "Control the shared browser beside the conversation. Every session uses the same cookies. Pausing Pi stops the agents of every session.",
		hidden: "Agents cannot control the browser.",
		checkoutTools: "Checkout tools",
		checkoutNote: "Buy in the shared browser, up to your card. Your details go in without the agent seeing them.",
		checkoutHidden: "Agents cannot buy in the browser.",
		denied: "Browser requires permission to message this session.",
		switchedOff: "This browser tool is switched off here.",
		error: (reason: string) => reason,
		tool: (label: string) => label,
	},
});
