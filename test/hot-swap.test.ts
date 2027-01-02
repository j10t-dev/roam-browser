// An applied new version leaves nothing of the old one alive, with the pane open on a page: its video, its timers and
// the connection to the browser. The plugin is a copy that connects to a browser of this test's.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { hotSwapProbe } from "@earendil-works/pi-roam/v1/testing";
import { startBrowser } from "./ordinary-browser.ts";
import { pluginRoot } from "./plugin-root.ts";

it(
	"GIVEN the browser pane open WHEN the plugin is applied again and again THEN nothing of its old code stays",
	{ timeout: 900_000 },
	async (t) => {
		const root = await mkdtemp(join(tmpdir(), "pi-roam-browser-swap-"));
		const shared = await startBrowser(join(root, "profile"));
		t.after(async () => {
			await shared.end();
			await rm(root, { recursive: true, force: true, maxRetries: 10 });
		});
		const plugin = await pluginRoot(t);
		const where = join(plugin, "shared-browser.ts");
		const code = await readFile(where, "utf8");
		await writeFile(
			where,
			code
				.replace("http://127.0.0.1:9222", shared.address)
				.replace("/var/lib/roam-browser-downloads", join(root, "passing")),
		);

		const report = await hotSwapProbe({ lane: "together", plugins: [plugin] }, context);

		assert.ok(
			report.toured.some((where) => where.startsWith("session side entry j10t.browser")),
			report.text,
		);
		assert.deepEqual([...report.retained, ...report.applyFailures], [], report.text);
	},
);
