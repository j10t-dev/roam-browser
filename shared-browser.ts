// The browser everyone shares: an ordinary Chromium with a window, which Roam's own machine starts and keeps running
// (deployment/). This plugin only connects to it. It never starts, configures or ends it.

import { type Browser, type BrowserContext, chromium, type Page } from "playwright";

/** Where the shared browser listens, on Roam's own machine only. */
export const SHARED_BROWSER_ADDRESS = "http://127.0.0.1:9222";

/** Where it puts downloads: the one folder both it and Roam may write to. Each leaves as soon as it is saved. */
export const SHARED_DOWNLOADS_FOLDER = "/var/lib/roam-browser-downloads";

/**
 * Connects to the browser at `address`, which puts its downloads into `downloadsFolder`. Pages an earlier connection left behind are closed. One blank page stays open
 * throughout, because Chromium ends with its last window. Closing the context closes every other page and disconnects.
 */
export async function connectSharedBrowser(
	address: string,
	downloadsFolder = SHARED_DOWNLOADS_FOLDER,
): Promise<BrowserContext> {
	const options = { timeout: 10_000, artifactsDir: downloadsFolder };
	const browser = await chromium.connectOverCDP(address, options).catch((cause: unknown) => {
		throw new Error(`The shared browser doesn't answer at ${address}. It has to run on Roam's own machine.`, {
			cause,
		});
	});
	const context = browser.contexts()[0];
	if (!context) throw new Error(`The browser at ${address} has no window to open tabs beside.`);
	const blank = context.pages().find((page) => page.url() === "about:blank") ?? (await openWindow(context));
	const closeOtherPages = () =>
		Promise.all(
			context
				.pages()
				.filter((page) => page !== blank)
				.map((page) => page.close().catch(() => {})),
		);
	await closeOtherPages();
	// Playwright would end the whole browser here.
	context.close = async () => {
		await closeOtherPages();
		await browser.close();
	};
	return context;
}

/** Where the browser for buying listens. Its machine starts it at the first connection, with an empty profile. */
export const SHOP_BROWSER_ADDRESS = "http://127.0.0.1:9223";

/**
 * Connects to the browser for buying, and never to one that was used before: that one is ended, and its machine starts an
 * empty one. Closing the context ends the browser too.
 */
export async function connectShopBrowser(
	address: string,
	downloadsFolder = SHARED_DOWNLOADS_FOLDER,
): Promise<BrowserContext> {
	for (let attempt = 0; attempt < 30; attempt++) {
		// The one before may still be ending: whatever fails then, the next try meets its successor.
		const context = await connectIfEmpty(address, downloadsFolder).catch(() => undefined);
		if (context) return context;
		await new Promise((resolve) => setTimeout(resolve, 500));
	}
	throw new Error("The browser for buying doesn't start. It has to run on Roam's own machine.");
}

/** Connects to the browser at `address`, or ends it and answers nothing where somebody used it. */
async function connectIfEmpty(address: string, downloadsFolder: string): Promise<BrowserContext | undefined> {
	const browser = await chromium.connectOverCDP(address, { timeout: 20_000, artifactsDir: downloadsFolder });
	const before = browser.contexts()[0];
	const empty = before?.pages().every((page) => page.url() === "about:blank") && (await before.cookies()).length === 0;
	if (!empty) {
		await endBrowser(browser);
		return undefined;
	}
	await browser.close();
	const context = await connectSharedBrowser(address, downloadsFolder);
	context.close = () => endBrowser(context.browser());
	return context;
}

async function endBrowser(browser: Browser | null) {
	// It may be gone before it answers.
	const session = await browser?.newBrowserCDPSession().catch(() => undefined);
	await session?.send("Browser.close").catch(() => {});
	await browser?.close().catch(() => {});
}

/** Opens a blank page in a window of its own, so that its size is no other page's. */
export async function openWindow(context: BrowserContext): Promise<Page> {
	const browser = context.browser();
	if (!browser) throw new Error("The shared browser is disconnected.");
	const session = await browser.newBrowserCDPSession();
	try {
		const target = Promise.withResolvers<string>();
		const opened = context.waitForEvent("page", {
			// Another page may close while it is asked.
			predicate: async (page) => (await targetOf(page).catch(() => undefined)) === (await target.promise),
		});
		opened.catch(() => {});
		const { targetId } = await session.send("Target.createTarget", { url: "about:blank", newWindow: true });
		target.resolve(targetId);
		const page = await opened;
		// Its tab bar comes a moment later, and takes its height from the page.
		await page.waitForFunction(() => outerHeight > innerHeight, undefined, { timeout: 2000 }).catch(() => {});
		return page;
	} finally {
		await session.detach().catch(() => {});
	}
}

async function targetOf(page: Page): Promise<string> {
	const session = await page.context().newCDPSession(page);
	try {
		return (await session.send("Target.getTargetInfo")).targetInfo.targetId;
	} finally {
		await session.detach().catch(() => {});
	}
}
