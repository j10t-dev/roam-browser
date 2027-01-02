import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { BrowserContext } from "playwright";
import { connectSharedBrowser } from "../shared-browser.ts";
import { Capturer, ORIGIN, TabVideo } from "../video.ts";
import { startBrowser } from "./ordinary-browser.ts";

test("a capture that a page load got in the way of starts again at the next poll; another failure waits", async () => {
	let error = "page.evaluate: Execution context was destroyed, most likely because of a navigation";
	let starts = 0;
	const capturer = {
		start: async () => {
			starts++;
			throw new Error(error);
		},
		stop: () => {},
	};
	const video = new TabVideo(
		"tab",
		{} as never,
		capturer as never,
		() => {},
		() => 1,
	);
	await video.start();
	assert.equal(video.failed, undefined);
	await video.start();
	assert.equal(starts, 2);
	error = "the capture did not start";
	await video.start();
	assert.match(video.failed!, /did not start/);
	await video.start();
	assert.equal(starts, 3);
});

test("GIVEN a capture that hangs as it starts WHEN the next one starts THEN it has a page of its own, and captures in the old one have ended", async () => {
	let hangs = false;
	let pages = 0;
	const nothing = async () => {};
	const context = {
		newPage: async () => {
			pages++;
			return { once: () => {}, route: nothing, goto: nothing, bringToFront: nothing, close: nothing };
		},
		newCDPSession: async () => ({
			on: () => {},
			send: (_: string, { expression = "" } = {}) =>
				hangs && expression.startsWith("__piStart") ? new Promise(() => {}) : Promise.resolve(),
		}),
		browser: () => ({ newBrowserCDPSession: async () => ({ send: async () => ({ targetInfos: [] }) }) }),
	};
	const capturer = new Capturer(context as never, 50);
	const target = { evaluate: async () => "title", bringToFront: nothing } as never;
	const told: string[] = [];
	const start = (id: string) =>
		capturer.start(
			id,
			1,
			target,
			() => true,
			(message) => told.push(`${id} ${message}`),
		);
	await start("running");
	hangs = true;
	await assert.rejects(start("hanging"), /did not start/);
	hangs = false;
	await start("hanging");
	assert.equal(pages, 2);
	assert.deepEqual(told, ["running 1|x", "hanging 1|x"]);
});

/** A capturer in a browser whose captures start at once, and whose pages have the given titles. */
function browserStandIn(titles: () => string[] = () => []) {
	const nothing = async () => {};
	const started: string[] = [];
	const context = {
		newPage: async () => ({ once: () => {}, route: nothing, goto: nothing, bringToFront: nothing, close: nothing }),
		newCDPSession: async () => ({
			on: () => {},
			send: async (_: string, { expression = "" } = {}) => {
				const id = /^__piStart\("(\w+)"/.exec(expression)?.[1];
				if (id) started.push(id);
			},
		}),
		browser: () => ({
			newBrowserCDPSession: async () => ({
				send: async () => ({ targetInfos: titles().map((title) => ({ title })) }),
			}),
		}),
	};
	const capturer = new Capturer(context as never, 200);
	const start = (id: string, target: object) =>
		capturer.start(
			id,
			1,
			target as never,
			() => true,
			() => {},
		);
	return { start, started, bringToFront: nothing };
}

test("GIVEN a page that doesn't answer WHEN another page's capture starts THEN it doesn't wait for the first", async () => {
	const { start, started, bringToFront } = browserStandIn();
	void start("silent", { evaluate: () => new Promise(() => {}), bringToFront });
	await Promise.race([start("other", { evaluate: async () => "title", bringToFront }), delay(1000)]);
	assert.deepEqual(started, ["other"]);
});

test("GIVEN a page that stops answering while its capture starts WHEN another one starts THEN it waits until the first has its own title back", async (t) => {
	const page = { title: "Mine" };
	Object.assign(globalThis, { document: page });
	t.after(() => Reflect.deleteProperty(globalThis, "document"));
	const { start, started, bringToFront } = browserStandIn(() => [page.title]);
	const evaluate = (script: (given: unknown) => unknown, given: unknown) => {
		if (page.title !== "Mine") return new Promise(() => {});
		return Promise.resolve(script(given));
	};
	void start("leaving", { evaluate, bringToFront }).catch(() => {});
	while (page.title === "Mine") await delay(5);
	await Promise.race([start("other", { evaluate: async () => "title", bringToFront }), delay(1000)]);
	assert.equal(page.title, "Mine");
	assert.deepEqual(started, ["leaving", "other"]);
});

test("GIVEN a page that hangs with the title of the one to capture WHEN another one starts THEN that fails, and never shows the wrong page", async () => {
	const { start, started, bringToFront } = browserStandIn(() => ["__pi_capture__ hung 1"]);
	await assert.rejects(
		start("other", { evaluate: async () => "title", bringToFront }),
		/another page in this browser hangs/,
	);
	assert.deepEqual(started, []);
});

describe("in a real browser", () => {
	let folder: string;
	let browser: Awaited<ReturnType<typeof startBrowser>>;
	let context: BrowserContext;

	before(async () => {
		folder = await mkdtemp(join(tmpdir(), "pi-roam-video-"));
		browser = await startBrowser(join(folder, "profile"));
		context = await connectSharedBrowser(browser.address, join(folder, "downloads"));
		await context.addInitScript(() => {
			const open = new Set<VideoEncoder>();
			globalThis.VideoEncoder = class extends VideoEncoder {
				constructor(init: VideoEncoderInit) {
					super(init);
					open.add(this);
				}
				override close() {
					super.close();
					open.delete(this);
				}
			};
			Object.assign(globalThis, { openEncoders: () => open.size });
		});
	});
	after(async () => {
		await context.close();
		await browser.end();
		await rm(folder, { recursive: true, force: true, maxRetries: 10 });
	});

	/** Captures a page of its own as `id`, and answers once its picture came. */
	async function shown(id: string) {
		const capturer = new Capturer(context);
		const told: string[] = [];
		await capturer.start(
			id,
			1,
			await context.newPage(),
			() => true,
			(message) => told.push(message.slice(0, 3)),
		);
		await until(() => told.includes("1|k"));
		const page = context.pages().findLast((page) => page.url().startsWith(ORIGIN))!;
		return { capturer, told, page };
	}

	test("GIVEN a tab's picture WHEN nobody watches it any more THEN its encoders are closed, not left to the garbage collector", async () => {
		const { capturer, page } = await shown("watched");
		const open = () => page.evaluate(() => (globalThis as unknown as { openEncoders(): number }).openEncoders());
		assert.equal(await open(), 2);
		capturer.stop("watched");
		await until(async () => (await open()) === 0);
		await page.close();
	});

	test("GIVEN a tab's picture WHEN the page that makes it crashes THEN the tab is told, so that its picture starts again", async () => {
		const { told } = await shown("crashing");
		// As the kernel does to a page that takes too much memory.
		const session = await context.browser()!.newBrowserCDPSession();
		const { processInfo } = await session.send("SystemInfo.getProcessInfo");
		for (const { type, id } of processInfo) if (type === "renderer") process.kill(id, "SIGKILL");
		await until(() => told.includes("1|x"));
	});
});

/** Waits until `done`, for five seconds at most. */
async function until(done: () => boolean | Promise<boolean>) {
	const end = performance.now() + 5000;
	while (!(await done())) {
		assert.ok(performance.now() < end, "it didn't happen within five seconds");
		await delay(25);
	}
}
