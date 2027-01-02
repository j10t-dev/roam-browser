import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { CAPTURE_ARGS } from "../video.ts";

/**
 * Starts a Chromium of its own accord, as Roam's machine does, with its profile in `folder`. It has no window here, so
 * tests need no screen. Answers its address, and `end`, which waits until it has gone.
 */
export async function startBrowser(folder: string, port = 0) {
	const flags = ["--headless=new", `--remote-debugging-port=${port}`, "--no-first-run", "--password-store=basic"];
	const child = spawn(
		process.env.CHROMIUM_BIN ?? chromium.executablePath(),
		[...flags, `--user-data-dir=${folder}`, ...CAPTURE_ARGS, "about:blank"],
		{ stdio: "ignore" },
	);
	const ended = new Promise<void>((resolve) => child.once("exit", () => resolve()));
	const portFile = join(folder, "DevToolsActivePort");
	// It writes the file only where it chose the port itself.
	const ready = () =>
		port
			? fetch(`http://127.0.0.1:${port}/json/version`).then(
					() => true,
					() => false,
				)
			: existsSync(portFile) && readFileSync(portFile, "utf8").includes("\n");
	while (!(await ready())) await delay(20);
	const listens = port || Number(readFileSync(portFile, "utf8").split("\n")[0]);
	return {
		address: `http://127.0.0.1:${listens}`,
		ended,
		end: async () => {
			child.kill();
			await ended;
		},
	};
}

/** A browser as Roam's machine runs the one for buying: when it ends, an empty one starts at the same address. */
export async function startAnew(root: string) {
	let count = 0;
	let over = false;
	let current = await startBrowser(join(root, `shop-${count}`));
	const port = Number(new URL(current.address).port);
	const keep = async () => {
		for (;;) {
			await current.ended;
			if (over) return;
			current = await startBrowser(join(root, `shop-${++count}`), port);
			if (over) return current.end();
		}
	};
	const kept = keep();
	return {
		address: current.address,
		starts: () => count + 1,
		end: async () => {
			over = true;
			await current.end();
			await kept;
		},
	};
}

/** What is left in `folder` once the browser had time to remove what it gave up: a row says so a moment earlier. */
export async function leftIn(folder: string): Promise<string[]> {
	const end = Date.now() + 10_000;
	let left = await readdir(folder);
	while (left.length > 0 && Date.now() < end) {
		await delay(50);
		left = await readdir(folder);
	}
	return left;
}
