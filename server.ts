import { homedir } from "node:os";
import { join } from "node:path";
import {
	allow,
	BACKGROUND_CONTEXT,
	contribute,
	defineFacet,
	deny,
	invalid,
	isChordError,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { callerOfPrincipal, givesTo, ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { MachineConnections, reachMachine } from "@earendil-works/pi-roam/v1/server/environments";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { browserScope, buysHere } from "./access.ts";
import { BROWSER_SWITCHES, Browser, BrowserToolsKind, CHECKOUT_SWITCHES, CheckoutToolsKind } from "./contract.ts";
import type { SaveDownload } from "./downloads.ts";
import { BrowserEngine } from "./engine.ts";
import { messages } from "./messages.ts";
import { shoppingVault } from "./pass-vault.ts";
import { browserPlugin } from "./plugin.ts";
import type { Reply } from "./protocol.ts";
import { downloadPlace, saveInFolder } from "./session-folder.ts";
import {
	connectSharedBrowser,
	connectShopBrowser,
	SHARED_BROWSER_ADDRESS,
	SHARED_DOWNLOADS_FOLDER,
	SHOP_BROWSER_ADDRESS,
} from "./shared-browser.ts";

const switches = browserPlugin.thingValue(BrowserToolsKind, "switches", switchesValue(BROWSER_SWITCHES));
const checkoutSwitches = browserPlugin.thingValue(
	CheckoutToolsKind,
	"checkout-switches",
	switchesValue(CHECKOUT_SWITCHES),
);
/** Outside Roam's data, which is backed up. */
const SHOPPING_KEY = {
	command: join(homedir(), ".local/bin/pass-cli"),
	folder: join(homedir(), ".config/roam-shopping"),
};
const present = allow({});
const absent = deny("Browser: access denied", messages.message("denied"));

/** `reply` as the contract carries it: the frame's bytes beside the JSON. */
function answer(reply: Reply) {
	const frame = reply.state?.frame;
	if (!frame) return { reply: JSON.stringify(reply) };
	return { reply: JSON.stringify({ ...reply, state: { ...reply.state, frame: undefined } }), frame };
}

export default defineFacet((host) => {
	serveToolSwitches(host, BrowserToolsKind, BROWSER_SWITCHES, switches);
	serveToolSwitches(host, CheckoutToolsKind, CHECKOUT_SWITCHES, checkoutSwitches);
	// The engines belong to this facet, not the page's transient remote hold.
	let engines: { shared: BrowserEngine; buying: BrowserEngine } | undefined;
	contribute(host, browserPlugin.id("runtime"), (self) => {
		const runtime = self.registry(ServerRuntime);
		const connections = self.registry(MachineConnections);
		// As the session's agent: a download goes only where that agent could write itself.
		const save: SaveDownload = ({ conversation: scope, name, file }) => {
			const [session, conversation] = scope.split(":") as [SessionId, ConversationKey];
			return runtime.value.host.root(
				async (ctx) => {
					const { machine, folder } = await downloadPlace(session, conversation, ctx);
					const things = await ctx.get(Things, {});
					const host = await reachMachine(things, connections.value, session, machine, ctx);
					if (!host) throw new Error("The session's machine can't be reached now, so the file was not saved.");
					const path = await saveInFolder(host.env, folder, { name, file }, ctx);
					return { path, machine: (await things.nameOf({ thing: machine }, ctx)) ?? "its machine" };
				},
				BACKGROUND_CONTEXT,
				{ principal: { kind: "worker", session } },
			);
		};
		self.open(
			async () => {
				const folder = join(runtime.value.dataDir, browserPlugin.name);
				const engineFor = (name: string) => ({
					tabsFile: join(folder, `${name}tabs.json`),
					downloads: {
						folder: SHARED_DOWNLOADS_FOLDER,
						listFile: join(folder, `${name}downloads.json`),
						save,
					},
				});
				engines = {
					shared: new BrowserEngine({
						...engineFor(""),
						connect: () => connectSharedBrowser(SHARED_BROWSER_ADDRESS),
					}),
					buying: new BrowserEngine({
						...engineFor("shop-"),
						connect: () => connectShopBrowser(SHOP_BROWSER_ADDRESS),
						buysWith: shoppingVault(SHOPPING_KEY),
					}),
				};
				return engines;
			},
			async ({ shared, buying }) => {
				await Promise.all([shared.close(), buying.close()]);
			},
		);
	});
	// A pane asks many times a second, and the switches hardly ever change.
	const buying = new Map<SessionId, { at: number; here: Promise<boolean> }>();
	function buysIn(session: SessionId, ask: () => Promise<boolean>): Promise<boolean> {
		const known = buying.get(session);
		if (known && performance.now() - known.at < 5000) return known.here;
		const here = ask();
		buying.set(session, { at: performance.now(), here });
		here.catch(() => buying.delete(session));
		return here;
	}
	host.serve(
		Browser,
		({ session }) => {
			return {
				run: async ({ conversation, command }, ctx) => {
					const scope = await browserScope(session, conversation, command.action, ctx);
					if (!engines) throw invalid("args", "Browser is not ready");
					const engine = (await buysIn(session, () => buysHere(session, ctx))) ? engines.buying : engines.shared;
					try {
						return answer(await engine.run(scope, command));
					} catch (error) {
						if (isChordError(error)) throw error;
						const reason = error instanceof Error ? error.message : "Browser action failed";
						throw invalid("args", reason, { message: messages.message("error", reason) });
					}
				},
			};
		},
		{
			admit: ({ session }, principal, self) => {
				const answers = givesTo(self, session, callerOfPrincipal(principal));
				return self.derive([answers], ([given]) => (Object.hasOwn(given, session) ? present : absent));
			},
		},
	);
});
