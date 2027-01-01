import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, until, withTicks } from "@earendil-works/pi-roam/v1";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { ids, owner, TEST_MODEL_PROVIDER, testHarness, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { BROWSER_SWITCHES, BrowserToolsKind } from "../contract.ts";
import { localServer, pluginRoot } from "./plugin-root.ts";

it("GIVEN a fresh install WHEN an agent looks for browser tools THEN it has none until they are switched on", async (t) => {
	const root = await pluginRoot(t);
	const server = await testServer({ ...localServer, plugins: [root, TEST_MODEL_PROVIDER] }, context);
	t.after(() => server.close(context));
	const harness = await testHarness(server, { plugins: [root] }, context);
	t.after(() => harness.close(context));
	const offered = async () => {
		const code = `return ${JSON.stringify(BROWSER_SWITCHES)}.filter((name) => "j10t__browser__tools__" + name in tools).length`;
		harness.respond([
			fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("ok")]),
		]);
		await harness.ask("Which browser tools are there?", context);
		return harness.results().findLast((entry) => entry.tool === "codemode")?.text ?? "";
	};
	const before = await offered();
	const principal = await owner(server, context);
	await server.host.root(
		async (ctx) => {
			const pi = await (await ctx.get(Things, {})).pi({}, ctx);
			const seeded = await ctx.get(OneThing, { kind: BrowserToolsKind.name });
			const thing = await until(seeded.thing, (id) => id !== "", within("Browser tools", ctx));
			const switches = await ctx.get(BrowserToolsKind.contract, {
				workspace: pi,
				thing: ids.thing(thing, BrowserToolsKind),
			});
			for (const tool of BROWSER_SWITCHES) await withTicks(switches, "edit")!.switchTool({ tool, on: true }, ctx);
		},
		context,
		{ principal },
	);
	const after = await offered();
	assert.match(before, /\n?0$/);
	assert.match(after, new RegExp(`\\n?${BROWSER_SWITCHES.length}$`));
});
