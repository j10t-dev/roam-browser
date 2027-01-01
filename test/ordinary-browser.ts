import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { CAPTURE_ARGS } from "../video.ts";

/**
 * Starts a Chromium of its own accord, as Roam's machine does, with its profile in `folder`. It has no window here, so
 * tests need no screen. Answers its address, and `end`, which waits until it has gone.
 */
export async function startBrowser(folder: string) {
	const flags = ["--headless=new", "--remote-debugging-port=0", "--no-first-run", "--password-store=basic"];
	const child = spawn(
		process.env.CHROMIUM_BIN ?? chromium.executablePath(),
		[...flags, `--user-data-dir=${folder}`, ...CAPTURE_ARGS, "about:blank"],
		{ stdio: "ignore" },
	);
	const ended = new Promise<void>((resolve) => child.once("exit", () => resolve()));
	const portFile = join(folder, "DevToolsActivePort");
	while (!existsSync(portFile) || !readFileSync(portFile, "utf8").includes("\n")) await delay(20);
	const [port] = readFileSync(portFile, "utf8").split("\n");
	return {
		address: `http://127.0.0.1:${port}`,
		end: async () => {
			child.kill();
			await ended;
		},
	};
}
