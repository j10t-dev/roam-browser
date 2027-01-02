import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Pause } from "../pause.ts";

test("GIVEN two presses of Resume WHEN a person pauses again before the second is done THEN the agents stay paused", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "pi-roam-browser-pause-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const pause = new Pause(join(root, "kept", "paused"));
	const cleaned: (() => void)[] = [];
	pause.beforeEnd(() => new Promise((done) => cleaned.push(done)));
	pause.start();
	const first = pause.end();
	const second = pause.end();
	cleaned[0]!();
	await first;
	assert.equal(pause.holds, false);

	pause.start();
	cleaned[1]!();
	await second;

	assert.equal(pause.holds, true);
	assert.equal(new Pause(join(root, "kept", "paused")).holds, true);
});
