import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { madeUpPerson } from "../details.ts";
import { Downloads, type DownloadsOptions } from "../downloads.ts";
import { BrowserEngine } from "../engine.ts";
import type { BrowserState, DownloadRow } from "../protocol.ts";
import { connectSharedBrowser } from "../shared-browser.ts";
import { startBrowser } from "./ordinary-browser.ts";
import { zipOf } from "./zip-of.ts";

// One browser and one engine for the file: each case is a conversation of its own.
let root: string;
let folder: string;
let url: string;
let engine: BrowserEngine;
let downloadsOptions: DownloadsOptions;
const ends: (() => unknown)[] = [];
const saved: { conversation: string; name: string; text: string }[] = [];
/** What saving a file does instead, by the file's name. */
const savings = new Map<string, () => Promise<never>>();
const slow = Promise.withResolvers<void>();

before(async () => {
	root = await mkdtemp(join(tmpdir(), "pi-roam-browser-downloads-"));
	folder = join(root, "downloads");
	await mkdir(folder);
	await writeFile(join(folder, "left by an earlier run"), "x");
	const files: Record<string, string | Buffer> = {
		"part.stl": "solid part",
		"setup.exe": "MZ",
		"bad.zip": zipOf(["a.stl", "run.bat"]),
		"lost.stl": "solid lost",
	};
	const server = createServer((request, response) => {
		const name = decodeURIComponent(request.url!.slice(1));
		if (name === "slow.stl") {
			response.writeHead(200, {
				"content-type": "model/stl",
				"content-disposition": "attachment",
				"content-length": 2000,
			});
			response.write("x".repeat(1000));
			void slow.promise.then(() => response.end("x".repeat(1000)));
			return;
		}
		if (name === "stalled.stl") {
			response.writeHead(200, { "content-type": "model/stl", "content-disposition": "attachment" });
			response.write("x");
			return;
		}
		if (name === "big.stl") {
			// It never says its size, and never ends by itself.
			response.writeHead(200, { "content-disposition": "attachment" });
			const more = setInterval(() => response.write("x".repeat(1000)), 50);
			response.once("close", () => clearInterval(more));
			return;
		}
		if (name in files) {
			response.writeHead(200, { "content-disposition": `attachment; filename="${name}"` });
			response.end(files[name]);
			return;
		}
		response.writeHead(200, { "content-type": "text/html" });
		response.end(`<title>Models</title>
			${[...Object.keys(files), "slow.stl", "big.stl", "stalled.stl"].map((file) => `<a href="/${file}">${file}</a>`).join("")}
			<a target="_blank" rel="noopener" href="/part.stl">new tab</a>
			<button onclick="const link = document.createElement('a');
				link.href = window.URL.createObjectURL(new Blob(['made here'])); link.download = 'made.3mf'; link.click()">made</button>`);
	});
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	const address = server.address();
	assert(address && typeof address !== "string");
	url = `http://127.0.0.1:${address.port}/`;
	const browser = await startBrowser(join(root, "profile"));
	const save: DownloadsOptions["save"] = async ({ conversation, name, file }) => {
		await savings.get(name)?.();
		saved.push({ conversation, name, text: await readFile(file, "utf8") });
		return { path: `/work/downloads/${name}`, machine: "laptop" };
	};
	downloadsOptions = { folder, save, listFile: join(root, "kept", "downloads.json"), sizeLimit: 4000, stallMs: 1500 };
	engine = new BrowserEngine({
		connect: () => connectSharedBrowser(browser.address, folder),
		tabsFile: join(root, "tabs.json"),
		downloads: downloadsOptions,
		details: madeUpPerson(root),
	});
	ends.push(
		() => engine.close(),
		() => browser.end(),
		() => server.close(),
		() => rm(root, { recursive: true, force: true, maxRetries: 10 }),
	);
});
after(async () => {
	slow.resolve();
	for (const end of ends) await end();
});

/** A conversation with the page of models open, and what its agent does there. */
async function conversation(name: string) {
	const run = (command: Parameters<BrowserEngine["run"]>[1]) =>
		engine.run({ conversation: name, agent: true }, command);
	await run({ action: "navigate", url });
	const downloads = async () => ((await run({ action: "tabs" })).result as BrowserState).downloads;
	return {
		click: (text: string) => run({ action: "click", selector: `text="${text}"` }),
		downloads,
		async settled(count = 1): Promise<DownloadRow[]> {
			for (let waited = 0; waited < 10_000; waited += 50) {
				const rows = await downloads();
				if (rows.length === count && rows.every(({ state }) => state === "saved" || state === "failed"))
					return rows;
				await delay(50);
			}
			assert.fail(`still waiting: ${JSON.stringify(await downloads())}`);
		},
	};
}
const withoutId = (rows: readonly DownloadRow[]) => rows.map(({ id: _, ...row }) => row);

it("GIVEN files an earlier run left WHEN the browser is connected to THEN they are removed", async () => {
	await conversation("earlier");
	assert.deepEqual(await readdir(folder), []);
});

it("GIVEN a click on a file WHEN it has come THEN it is saved for that conversation and the browser's copy is gone", async () => {
	const { click, settled } = await conversation("one");
	const { downloads } = await conversation("another");
	await click("part.stl");
	assert.deepEqual(withoutId(await settled()), [
		{ name: "part.stl", state: "saved", size: 10, path: "/work/downloads/part.stl", machine: "laptop" },
	]);
	assert.deepEqual(saved.splice(0), [{ conversation: "one", name: "part.stl", text: "solid part" }]);
	assert.deepEqual(await readdir(folder), []);
	assert.deepEqual(await downloads(), []);
});

it("GIVEN a link that opens a new tab, and a file the page makes itself WHEN clicked THEN both are saved", async () => {
	const { click, settled } = await conversation("kinds");
	await click("new tab");
	await settled();
	await engine.run({ conversation: "kinds", agent: true }, { action: "navigate", url });
	await click("made");
	assert.deepEqual(
		(await settled(2)).map(({ name, state }) => [name, state]),
		[
			["part.stl", "saved"],
			["made.3mf", "saved"],
		],
	);
	assert.equal(saved.splice(0).at(-1)?.text, "made here");
});

it("GIVEN a file on its way WHEN looked at THEN it says how much of it is there", async () => {
	const { click, downloads, settled } = await conversation("slow");
	await click("slow.stl");
	let rows = await downloads();
	for (let i = 0; i < 100 && !rows.some((row) => row.state === "getting" && row.received > 0); i++) {
		await delay(50);
		rows = await downloads();
	}
	assert.deepEqual(withoutId(rows), [{ name: "slow.stl", state: "getting", received: 1000, size: 2000 }]);
	slow.resolve();
	assert.equal((await settled())[0]?.state, "saved");
	saved.length = 0;
});

for (const [what, file, why] of [
	["a program", "setup.exe", /^setup\.exe is not a model.*could be a program/],
	["a zip with a program in it", "bad.zip", /^bad\.zip holds run\.bat/],
	["a file over the size limit", "big.stl", /^The file is larger than 4 kB, the most that is saved\.$/],
	["a file that stops coming", "stalled.stl", /^Nothing more of the file came for 2 seconds/],
] as const)
	it(`GIVEN ${what} WHEN clicked THEN it is not saved, and the row says why`, async () => {
		const { click, settled } = await conversation(file);
		await click(file);
		const [row] = await settled();
		assert(row?.state === "failed");
		assert.match(row.why, why);
		assert.deepEqual(saved, []);
		assert.deepEqual(await readdir(folder), []);
	});

it("GIVEN the session's machine can't be reached WHEN a file has come THEN the row says so and no copy stays", async () => {
	savings.set("lost.stl", () => Promise.reject(new Error("The laptop doesn't answer.")));
	const { click, settled } = await conversation("lost");
	await click("lost.stl");
	assert.deepEqual(withoutId(await settled()), [
		{ name: "lost.stl", state: "failed", size: 10, why: "The laptop doesn't answer." },
	]);
});

it("GIVEN a page that starts one download after another WHEN there were 30 in an hour THEN the rest are stopped, said once", async () => {
	const { click, settled } = await conversation("flood");
	for (let i = 0; i < 33; i++) await click("part.stl");
	const rows = await settled(31);
	const last = rows.at(-1);
	saved.length = 0;
	assert(last?.state === "failed");
	assert.match(last.why, /30 downloads in the last hour/);
	for (let i = 0; i < 40 && (await readdir(folder)).length > 0; i++) await delay(50);
	assert.deepEqual(await readdir(folder), []);
});

// Last in the file: it ends the engine.
it("GIVEN downloads saved, refused and under way WHEN Roam restarts THEN the ones that had ended are still listed", async () => {
	const { click, downloads, settled } = await conversation("kept");
	await click("part.stl");
	await settled();
	await engine.run({ conversation: "kept", agent: true }, { action: "navigate", url });
	await click("setup.exe");
	const ended = await settled(2);
	await engine.run({ conversation: "kept", agent: true }, { action: "navigate", url });
	await click("stalled.stl");
	while ((await downloads()).length < 3) await delay(20);
	saved.length = 0;
	await engine.close();
	// Longer than the stalled file is waited for: what ends because the browser is let go is not kept either.
	await delay(2000);
	assert.deepEqual(new Downloads(downloadsOptions).of("kept"), ended);
});
