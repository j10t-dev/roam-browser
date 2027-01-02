// The whole way: a person clicks a file in the pane, and it is in the session's folder. The plugin is a copy that looks
// for the shared browser and its folder where this test has them. With PI_ROAM_SHOTS set, it saves a picture there.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { DESKTOP, type OpenedPage, openPage, owner } from "@earendil-works/pi-roam/v1/testing";
import { leftIn, startBrowser } from "./ordinary-browser.ts";
import { localServer, pluginRoot } from "./plugin-root.ts";

const LIST = '[aria-label="Downloads"]';
const PICTURE = '[aria-label="Browser page"]';
/** The choice "Browser" in the open menu of views. */
const choice = `[...document.querySelectorAll('[role^="menuitem"]')].find((item) => item.textContent.trim() === "Browser")`;

it("GIVEN the pane beside a chat WHEN a person clicks a model in it THEN the file is in the session's folder and the pane says where", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "pi-roam-browser-way-"));
	const [folder, passing] = [join(root, "3d-printing"), join(root, "passing")];
	await mkdir(folder);
	await mkdir(passing);
	const site = createServer((request, response) => {
		const name = request.url!.slice(1);
		if (name.includes(".")) {
			response.writeHead(200, { "content-disposition": `attachment; filename="${name}"` });
			response.end(Buffer.alloc(1_200_000, "solid "));
			return;
		}
		response.writeHead(200, { "content-type": "text/html" });
		// Each link is half of the page, so that a click finds it at any size of the pane.
		response.end(`<title>Finger splint</title><style>body{margin:0}
			a{display:grid;place-items:center;height:50vh;font:32px sans-serif;color:#fff;background:#1a7f5a}
			a+a{background:#555}</style>
			<a href="/splint.stl">Download STL</a><a href="/viewer.exe">Download viewer</a>`);
	});
	await new Promise<void>((done) => site.listen(0, "127.0.0.1", done));
	const { port } = site.address() as { port: number };
	const shared = await startBrowser(join(root, "profile"));
	const plugin = await pluginRoot(t);
	const where = join(plugin, "shared-browser.ts");
	const code = await readFile(where, "utf8");
	await writeFile(
		where,
		code.replace("http://127.0.0.1:9222", shared.address).replace("/var/lib/roam-browser-downloads", passing),
	);
	let opened: OpenedPage | undefined;
	t.after(async () => {
		await opened?.close(context);
		await shared.end();
		site.closeAllConnections();
		site.close();
		await rm(root, { recursive: true, force: true, maxRetries: 10 });
	});
	opened = await openPage({ ...localServer, plugins: [plugin], as: owner, viewport: DESKTOP }, context);
	const { as: person } = opened;
	const session = await opened.server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const by = { kind: "person", person: person.person } as const;
		const workspace = await things.pi({}, ctx);
		const project = { workspace, name: "3D printing", input: { folder }, by };
		const { workspace: place } = await makeWorkspace(things, Project, project, ctx);
		const chat = { workspace: place, name: "Finger splint", input: { model: null }, by };
		return (await makeWorkspace(things, SessionWorkspace, chat, ctx)).workspace;
	}, context);
	const page = opened.browser;
	await opened.open(`/at/w/${session}?from=pi.coding.app`);
	await page.click('[aria-label="Add a view"]');
	await page.wait(`${choice} !== undefined`);
	await page.evaluate(`${choice}.click()`);
	await page.type('[aria-label="Address"]', `http://127.0.0.1:${port}/`);
	await page.enter();
	await page.wait(`document.querySelector('[aria-label="Close Finger splint"]') !== null`);
	await page.wait(`document.querySelector('${PICTURE}') !== null`);
	// The page takes the pane's size a moment after it is shown. A click before that lands beside the page.
	await page.wait(`!document.querySelector('[aria-label="Responsive mode"]').textContent.includes("1280 × 800")`);
	await delay(1000);
	async function clickAt(down: number) {
		const { x, y, width, height } = await page.box(PICTURE);
		const at = { x: x + width / 2, y: y + height * down, button: "left", clickCount: 1 };
		for (const type of ["mousePressed", "mouseReleased"])
			await page.call("Input.dispatchMouseEvent", { type, ...at });
	}
	const rows = (count: number) =>
		page.wait(
			`document.querySelectorAll('${LIST} :is([data-state="saved"], [data-state="failed"])').length === ${count}`,
		);

	await clickAt(0.25);
	await rows(1);
	const saved = join(folder, "downloads", "splint.stl");
	assert.match(await page.text(LIST), new RegExp(`^splint\\.stl\\s*1\\.2 MB\\s*Saved on .+: ${saved}$`));
	assert.equal((await readFile(saved)).length, 1_200_000);
	await clickAt(0.75);
	await rows(2);
	assert.match(await page.text(LIST), /viewer\.exe.*Not saved\. viewer\.exe is not a model/s);
	if (process.env.PI_ROAM_SHOTS) await page.screenshot(join(process.env.PI_ROAM_SHOTS, "download-in-pane.png"));
	assert.deepEqual(await readdir(join(folder, "downloads")), ["splint.stl"]);
	assert.deepEqual(await leftIn(passing), []);
});
