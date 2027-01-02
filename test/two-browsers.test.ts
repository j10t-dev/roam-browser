// Which browser a chat works in. The plugin is a copy that looks for both where this test has them.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeThing, makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, ROOT_CONVERSATION, testServer } from "@earendil-works/pi-roam/v1/testing";
import { Browser, CheckoutToolsKind } from "../contract.ts";
import type { Command, Reply } from "../protocol.ts";
import { startAnew, startBrowser } from "./ordinary-browser.ts";
import { localServer, pluginRoot } from "./plugin-root.ts";

it("GIVEN a chat with Checkout tools and one without WHEN a page is opened in each THEN the first is in the browser for buying and the other in the shared one, and a pause in one holds in both", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "pi-roam-browser-two-"));
	await mkdir(join(root, "passing"));
	const shared = await startBrowser(join(root, "shared"));
	const buying = await startAnew(root);
	const plugin = await pluginRoot(t);
	const where = join(plugin, "shared-browser.ts");
	const code = (await readFile(where, "utf8"))
		.replace("http://127.0.0.1:9222", shared.address)
		.replace("http://127.0.0.1:9223", buying.address)
		.replace("/var/lib/roam-browser-downloads", join(root, "passing"));
	await writeFile(where, code);
	const server = await testServer({ ...localServer, plugins: [plugin] }, context);
	t.after(async () => {
		await server.close(context);
		await shared.end();
		await buying.end();
		await rm(root, { recursive: true, force: true, maxRetries: 10 });
	});
	const principal = await owner(server, context);
	const by = { kind: "person", person: principal.person } as const;
	const things = await server.host.get(Things, {}, context);
	t.after(() => things.release());
	const pi = await things.pi({}, context);
	const project = { workspace: pi, name: "Shopping", input: { folder: server.home }, by };
	const { workspace } = await makeWorkspace(things, Project, project, context);
	const chat = async () => {
		const made = { workspace, name: "Chat", input: { shared: false }, by };
		return (await makeWorkspace(things, SessionWorkspace, made, context)).workspace;
	};
	const [shops, talks] = [await chat(), await chat()];
	await makeThing(
		things,
		CheckoutToolsKind,
		{ workspace: shops, name: "Checkout tools", input: { disabled: [] }, by },
		context,
	);
	const run = (session: typeof shops, command: Command) =>
		server.host.root(
			async (ctx) => {
				const browser = await ctx.get(Browser, { session: session as never });
				return JSON.parse((await browser.run({ conversation: ROOT_CONVERSATION, command }, ctx)).reply) as Reply;
			},
			context,
			{ principal },
		);
	const openIn = async (address: string) => {
		const pages = (await (await fetch(`${address}/json/list`)).json()) as { url: string }[];
		return pages.map(({ url }) => url).filter((url) => url.startsWith("data:") || url.includes("/json/version"));
	};

	await run(shops, { action: "navigate", url: `${shared.address}/json/version?shops` });
	await run(talks, { action: "navigate", url: `${shared.address}/json/version?talks` });

	assert.deepEqual(await openIn(buying.address), [`${shared.address}/json/version?shops`]);
	assert.deepEqual(await openIn(shared.address), [`${shared.address}/json/version?talks`]);

	await run(talks, { action: "pause" });
	assert.equal((await run(shops, { action: "state" })).state?.control, "paused");
});
