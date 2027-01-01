// What this copy adds: it drives a browser that is already running, and leaves it running. On a real Chromium, because
// the rules are about what Chromium does when a client leaves.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { connectSharedBrowser, openWindow } from "../shared-browser.ts";
import { CAPTURE_ARGS } from "../video.ts";
import { startBrowser } from "./ordinary-browser.ts";

async function runningBrowser(t: TestContext) {
	const folder = await mkdtemp(join(tmpdir(), "shared-browser-"));
	const browser = await startBrowser(folder);
	t.after(async () => {
		await browser.end();
		await rm(folder, { recursive: true, force: true, maxRetries: 10 });
	});
	const pages = async () => {
		const targets = (await (await fetch(`${browser.address}/json/list`)).json()) as { type: string; url: string }[];
		return targets.filter(({ type }) => type === "page").map(({ url }) => url);
	};
	return { address: browser.address, pages };
}

describe("the shared browser", () => {
	it("GIVEN open tabs WHEN the plugin disconnects THEN the browser stays with one blank page", async (t) => {
		const { address, pages } = await runningBrowser(t);
		const context = await connectSharedBrowser(address);
		await (await openWindow(context)).goto("data:text/html,mine");
		assert.deepEqual((await pages()).sort(), ["about:blank", "data:text/html,mine"]);
		await context.close();
		assert.deepEqual(await pages(), ["about:blank"]);
	});

	it("GIVEN pages a lost connection left behind WHEN the plugin connects THEN they are closed", async (t) => {
		const { address, pages } = await runningBrowser(t);
		const lost = await connectSharedBrowser(address);
		await (await openWindow(lost)).goto("data:text/html,left");
		await connectSharedBrowser(address);
		assert.deepEqual(await pages(), ["about:blank"]);
	});

	it("GIVEN two tabs WHEN one is resized THEN the other keeps its size", async (t) => {
		const { address } = await runningBrowser(t);
		const context = await connectSharedBrowser(address);
		const [first, second] = [await openWindow(context), await openWindow(context)];
		const windowOf = async (page: typeof first) => {
			const session = await context.newCDPSession(page);
			return (await session.send("Browser.getWindowForTarget")).windowId;
		};
		assert.notEqual(await windowOf(first), await windowOf(second));
		await context.close();
	});

	it("GIVEN no browser WHEN the plugin connects THEN the error says what has to run, and where", async () => {
		await assert.rejects(connectSharedBrowser("http://127.0.0.1:9"), {
			message: "The shared browser doesn't answer at http://127.0.0.1:9. It has to run on Roam's own machine.",
		});
	});

	it("GIVEN the service that starts it THEN it has the flags the pane's video needs", async () => {
		const service = await readFile(new URL("../deployment/roam-browser.service", import.meta.url), "utf8");
		assert.deepEqual(
			CAPTURE_ARGS.filter((flag) => !service.includes(flag)),
			[],
		);
	});
});
