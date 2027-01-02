import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Capturer, TabVideo } from "../video.ts";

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
			return { route: nothing, goto: nothing, bringToFront: nothing, close: nothing };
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
		newPage: async () => ({ route: nothing, goto: nothing, bringToFront: nothing, close: nothing }),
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
