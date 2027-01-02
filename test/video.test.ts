import assert from "node:assert/strict";
import { test } from "node:test";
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
