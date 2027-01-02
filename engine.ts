import { randomUUID } from "node:crypto";
import type { BrowserContext, CDPSession, Frame, Page } from "playwright";
import { keepFromAsking } from "./blocked.ts";
import { diagnostics, pageAction } from "./browser-page.ts";
import { type Buying, Checkout, isAgentsStep, isPersonsStep } from "./checkout.ts";
import { Downloads, type DownloadsOptions } from "./downloads.ts";
import type { Pause } from "./pause.ts";
import type { BrowserState, Command, Point, Reply, Scope, Viewport } from "./protocol.ts";
import { openWindow } from "./shared-browser.ts";
import { type SavedTab, TabStore } from "./tab-store.ts";
import { Turns, unlessAborted, within } from "./turns.ts";
import { Capturer, packChunks, TabVideo } from "./video.ts";

// Before a pane connects, agent-only tabs still need a deterministic viewport.
const viewport = { width: 1280, height: 800 };
const idleTimeout = 30 * 60 * 1000;
const agentTimeout = 2 * 60 * 1000;

// How long a pane's request waits for a frame before it answers without one: how late a pane without frames learns of
// a pause, a new tab or Pi at work.
const frameWaitMs = 250;
const titleIntervalMs = 500;
const rememberMs = 500;
/** How long a page that hangs may hold up what is asked of every tab. */
const hungMs = 1000;
let revision = 0;

/** What one mounted pane was sent of a tab's video, and its requests waiting for more, oldest first. */
type Viewer = {
	waiting: ((frame: Uint8Array<ArrayBuffer> | undefined) => void)[];
	/** The revision of the newest chunk it was sent: what is on its screen. */
	revision?: number;
	/** The last chunk it was sent (-1: it waits for a key frame). */
	seq: number;
};

class Tab {
	readonly id = randomUUID();
	readonly page: Page;
	readonly logs: ReturnType<typeof diagnostics>;
	readonly turns = new Turns();
	/** The newest revision when each frame last loaded a page: a picture up to that one shows what was there before. */
	readonly loaded = new WeakMap<Frame, number>();
	timer?: NodeJS.Timeout;
	fitPane = true;
	scroll?: Point;
	title = "";
	/** The address to open again: the page's, or where that is Chrome's own error page, the one it stands for. */
	address: string;
	private titleAt = 0;
	private readonly viewers = new Map<string, Viewer>();
	private input?: Promise<CDPSession>;
	/** The tab as video, the only way a pane sees it. */
	readonly video: TabVideo;
	private videoRevision = 0;
	private watching = false;
	private windowSize: Viewport = viewport;
	/** The size last asked for (a pane's, an agent's): the page's real one may differ by a few pixels. */
	private requested: Viewport = viewport;
	/** The size each pane last reported: only one that changed (a pane resized, or opened) resizes the page. */
	private readonly panes = new Map<string, string>();

	/** The default size for a new tab, unless a pane or an agent sized it already. */
	async startSize() {
		if (!this.sized) await this.resize(viewport, true);
	}

	/** Back to the panes' size: the next one to report it resizes the page. */
	refit() {
		this.panes.clear();
	}

	/** A pane's size, from its poll: the last pane to resize or open wins; the others show the page letterboxed. */
	async offer(viewer: string | undefined, size: Viewport) {
		// Only a mounted pane (it names itself) sizes the page: never an agent's call or a request without one.
		if (viewer === undefined) return;
		const key = `${size.width}x${size.height}`;
		if (this.panes.get(viewer) === key) return;
		this.panes.set(viewer, key);
		await this.resize(size);
	}
	/** A pane gave this tab its size (or it has a fixed one): the video starts only then, at that size. */
	private sized = false;
	private resizing?: Promise<void>;
	private resizeChain: Promise<void> = Promise.resolve();
	private wasLive = false;

	constructor(page: Page, paused: () => boolean, capturer: Capturer) {
		this.page = page;
		this.address = page.url();
		this.video = new TabVideo(
			this.id,
			page,
			capturer,
			() => this.videoChanged(),
			() => {
				this.videoRevision = ++revision;
				return this.videoRevision;
			},
		);
		this.logs = diagnostics(page, paused);
		// A page that only changes its address navigates too, but asks for nothing.
		const asked = new WeakSet<Frame>();
		page.on("request", (request) => {
			if (!request.isNavigationRequest()) return;
			try {
				asked.add(request.frame());
			} catch {
				asked.add(page.mainFrame()); // a page that just opened has no frame to name yet
			}
		});
		page.on("framenavigated", (frame) => {
			if (asked.delete(frame) || /^(about|data|blob):/.test(frame.url())) this.loaded.set(frame, revision);
			if (frame === page.mainFrame() && !frame.url().startsWith("chrome-error:")) this.address = frame.url();
		});
	}

	/** What opens this tab again. */
	saved(): SavedTab {
		return { url: this.address, ...(this.scroll && { scroll: this.scroll }) };
	}

	/** The page's size in CSS pixels: no emulated viewport, the window is the size. */
	size(): Viewport {
		return this.windowSize;
	}

	async resize({ width, height }: Viewport, force = false) {
		if (![width, height].every((size) => Number.isInteger(size) && size >= 100 && size <= 4096))
			throw new Error("Viewport dimensions must be integers between 100 and 4096");
		if (!force && this.requested.width === width && this.requested.height === height && this.sized) return;
		this.requested = { width, height };
		this.windowSize = { width, height };
		this.sized = true;
		// One resize at a time, in order: two at once would measure each other's window and get the frame wrong.
		const resizing = this.resizeChain.then(async () => {
			if (this.requested.width !== width || this.requested.height !== height) return; // a newer one follows
			this.input ??= this.page.context().newCDPSession(this.page);
			const session = await this.input;
			const { windowId } = await session.send("Browser.getWindowForTarget");
			const read = async () =>
				(
					await session.send("Runtime.evaluate", {
						expression: "[innerWidth, innerHeight, outerWidth, outerHeight, devicePixelRatio]",
						returnByValue: true,
					})
				).result.value as [number, number, number, number, number];
			// What the window adds around its page (its bars), from one reading of both, so a page that hasn't followed the window yet can't make it wrong.
			const clamp = (n: number) => Math.min(400, Math.max(0, n));
			let w = 0;
			let h = 0;
			let dpr = 1;
			// A page that just opened may not show its window's bars yet: measured again until the page has the size.
			for (let attempt = 0; attempt < 3 && (w !== width || h !== height); attempt++) {
				const [innerW, innerH, outerW, outerH] = await read();
				const frame = { width: clamp(outerW - innerW), height: clamp(outerH - innerH) };
				await session.send("Browser.setWindowBounds", {
					windowId,
					bounds: { width: width + frame.width, height: height + frame.height, windowState: "normal" },
				});
				// Until the page has the size (or a moment passed): its real size is what everyone lays out by.
				[w, h, , , dpr] = await read();
				for (let i = 0; i < 10 && (w !== width || h !== height); i++) {
					await new Promise((resolve) => setTimeout(resolve, 50));
					[w, h, , , dpr] = await read();
				}
			}
			// The page's real size is what panes lay out by: a window may not get exactly the size asked for.
			this.windowSize = { width: w, height: h };
			// The video starts over at the new size: nothing from before it is shown.
			this.video.resized(Math.round(w * dpr), Math.round(h * dpr), dpr);
		});
		this.resizeChain = resizing.catch(() => {});
		this.resizing = resizing;
		await resizing.catch(() => {});
		if (this.watching && this.resizing === resizing) void this.video.start();
	}

	/** Takes the page's title. Where it gives none, the last one known stays. */
	async readTitle() {
		this.title = await this.page.title().catch(() => this.title);
	}

	// A busy page answers late, so a pane's stream shows the last title known and never waits for it.
	refreshTitle() {
		if (performance.now() - this.titleAt < titleIntervalMs) return;
		this.titleAt = performance.now();
		void this.readTitle();
		void this.page
			.evaluate(() => ({ x: window.scrollX, y: window.scrollY }))
			.then(
				(scroll) => {
					this.scroll = scroll;
				},
				() => {},
			);
	}

	/** The newest revision a pane may have seen. */
	get shown(): number {
		return this.videoRevision;
	}

	/** The revision of what pane `id` was sent last, else the newest. */
	revisionFor(id: string | undefined): number {
		return (id && this.viewers.get(id)?.revision) || this.videoRevision;
	}

	private videoChanged() {
		// A capture that just started measures the page again: its first frames must have the pane's size.
		const live = this.video.live;
		if (live && !this.wasLive && this.sized) void this.resize(this.requested, true).catch(() => {});
		this.wasLive = live;
		for (const viewer of this.viewers.values()) this.deliver(viewer);
	}

	/** The video chunks `id`'s request gets that it was not sent yet; waits up to `frameWaitMs`. */
	next(id: string, since?: number): Promise<Uint8Array<ArrayBuffer> | undefined> {
		const viewer = this.viewers.get(id) ?? { waiting: [], seq: -1 };
		this.viewers.set(id, viewer);
		if (since === undefined) viewer.seq = -1; // a new or recovered pane has nothing on screen
		return new Promise((resolve) => {
			const answer = (frame: Uint8Array<ArrayBuffer> | undefined) => {
				clearTimeout(timer);
				resolve(frame);
			};
			const timer = setTimeout(() => {
				viewer.waiting.splice(viewer.waiting.indexOf(answer), 1);
				resolve(undefined);
			}, frameWaitMs);
			viewer.waiting.push(answer);
			this.deliver(viewer);
		});
	}

	private deliver(viewer: Viewer) {
		if (!viewer.waiting.length || !this.video.live || !this.video.ready) return;
		// Every chunk from a key frame on, in order: a pane that joins or falls behind waits for a new key frame.
		const chunks = this.video.chunks;
		if (!chunks.length) return;
		let from: number;
		if (viewer.seq < 0 || viewer.seq < chunks[0]!.seq - 1) {
			if (chunks.length > 30) return this.video.key();
			from = 0;
		} else {
			from = chunks.findIndex((chunk) => chunk.seq > viewer.seq);
			if (from < 0) return;
			if (chunks.length - from > 45) {
				viewer.seq = -1;
				return this.video.key();
			}
		}
		const sent = chunks.slice(from);
		viewer.seq = sent.at(-1)!.seq;
		viewer.revision = sent.at(-1)!.revision;
		viewer.waiting.shift()!(packChunks(sent));
	}

	/** Captures only for panes that are watching. */
	async watch() {
		clearTimeout(this.timer);
		// A pane polls several times a second: one that stopped (closed) ends the capture a moment later.
		this.timer = setTimeout(() => this.stop(), 1200).unref();
		this.watching = true;
		// With the pane's size first: a capture started at another one would show the page at the wrong size.
		if (this.sized || !this.fitPane) void this.video.start();
	}

	stop() {
		clearTimeout(this.timer);
		this.watching = false;
		this.video.stop();
		for (const { waiting } of this.viewers.values()) for (const answer of waiting) answer(undefined);
		this.viewers.clear();
		this.panes.clear();
	}
}

const mayMoveOn = (command: Command) =>
	(command.action === "mouse" && (command.event === "down" || command.event === "click")) ||
	(command.action === "key" && command.key.endsWith("Enter"));

/** One conversation's tabs. */
type Group = {
	readonly conversation: string;
	tabs: Tab[];
	active?: Tab;
	opening?: Promise<void>;
	/** Its tabs are open again: only then do they say what there is to keep. */
	opened?: true;
	agents: number;
	readonly checkout: Checkout;
	/** Closes the tabs once nobody has used them for a while. */
	idle?: NodeJS.Timeout;
	/** Keeps the tabs' addresses a moment after they were last looked at. */
	saving?: NodeJS.Timeout;
};

/** What a `BrowserEngine` is made of. */
export type EngineOptions = {
	connect: () => Promise<BrowserContext>;
	tabsFile: string;
	/** How long a conversation leaves its tabs unused before they close. */
	idleMs?: number;
	/** How long one call of an agent may take. */
	agentMs?: number;
	downloads: DownloadsOptions;
	/** Every browser's own engine has the same one. */
	pause: Pause;
	/**
	 * Makes this the browser for buying: it gets the person's details from here, serves one conversation at a time, keeps
	 * no addresses, and is let go of after each purchase.
	 */
	buysWith?: Buying;
};

/**
 * The tabs of every conversation, in the one browser they share. Conversations have tab groups of their own, but the same
 * cookies and the same pause: people and agents use the pages side by side until someone pauses the agents.
 */
export class BrowserEngine {
	private groups = new Map<string, Group>();
	private context?: Promise<BrowserContext>;
	private capturer?: Capturer;
	/** The conversations whose tabs closed unused: looking at the pane alone doesn't open them again. */
	private readonly idled = new Set<string>();
	private ended = false;
	private readonly pause: Pause;
	private readonly connect: () => Promise<BrowserContext>;
	private readonly savedTabs: TabStore;
	private readonly idleMs: number;
	private readonly agentMs: number;
	private readonly downloads: Downloads;
	private readonly buysWith: Buying | undefined;

	/** `connect` reaches the browser; the addresses of open tabs are kept in the file `tabsFile`. */
	constructor({
		connect,
		tabsFile,
		idleMs = idleTimeout,
		agentMs = agentTimeout,
		downloads,
		pause,
		buysWith,
	}: EngineOptions) {
		this.connect = connect;
		this.savedTabs = new TabStore(tabsFile);
		this.idleMs = idleMs;
		this.agentMs = agentMs;
		this.downloads = new Downloads(downloads);
		this.pause = pause;
		this.buysWith = buysWith;
		pause.beforeEnd(() => this.forgetPrivate());
	}

	/** Ends this engine for good: its tabs close, and the browser stays. */
	async close() {
		this.ended = true;
		this.downloads.close();
		for (const [conversation, group] of this.groups) this.save(group, conversation);
		this.savedTabs.flush();
		const context = this.context;
		this.forgetGroups();
		this.context = undefined;
		await (await context?.catch(() => undefined))?.close();
	}

	private forgetGroups() {
		for (const { idle, saving } of this.groups.values()) {
			clearTimeout(idle);
			clearTimeout(saving);
		}
		this.groups.clear();
	}

	/** Somebody used the tabs: they stay open for another while. */
	private touch(group: Group, conversation: string) {
		clearTimeout(group.idle);
		group.idle = setTimeout(() => {
			// A person may come back to pay hours later.
			if (group.checkout.underway) return this.touch(group, conversation);
			this.save(group, conversation);
			clearTimeout(group.saving);
			this.groups.delete(conversation);
			this.idled.add(conversation);
			for (const { page } of [...group.tabs]) void page.close().catch(() => {});
			if (this.buysWith) void this.letGo();
		}, this.idleMs).unref();
	}

	/** Takes `page` as a tab of `group`; its default size is set by the time the answer comes. */
	private track(group: Group, page: Page): Promise<void> {
		const tab = new Tab(page, () => this.pause.holds, this.capturer!);
		// A new window has whatever size Chromium gives it: every tab starts at the default, unless a pane sized it first.
		const sized = tab.startSize().catch(() => {});
		group.tabs.push(tab);
		group.active = tab;
		page.on("download", (download) => {
			// A shop's papers hold the person's details, and its agent works in the folder downloads go to.
			if (this.buysWith) void download.cancel().catch(() => {});
			else void this.downloads.take(group.conversation, download);
		});
		page.on("popup", (popup) => void this.track(group, popup));
		page.on("close", () => {
			tab.stop();
			group.tabs.splice(group.tabs.indexOf(tab), 1);
			if (group.active === tab) group.active = group.tabs.at(-1);
		});
		// Nothing can be done in a page that crashed, not even a reload.
		page.on("crash", () => void page.close().catch(() => {}));
		return sized;
	}

	private async create(group: Group) {
		if (this.ended) throw new Error("The browser plugin is restarting. Try again.");
		if (!this.context) {
			const opening: Promise<BrowserContext> = this.connect()
				.then(async (context) => {
					await keepFromAsking(context);
					if (!this.buysWith) await this.downloads.follow(context);
					context.setDefaultTimeout(10_000);
					context.setDefaultNavigationTimeout(30_000);
					this.capturer = new Capturer(context);
					// A browser that ended is connected to again at the next use.
					context.once("close", () => {
						if (this.context !== opening) return;
						this.context = undefined;
						this.forgetGroups();
					});
					return context;
				})
				.catch((error) => {
					this.context = undefined;
					throw error;
				});
			this.context = opening;
		}
		await this.track(group, await openWindow(await this.context));
	}

	/** Opens the conversation's tabs as they were kept, or one blank one; tells whether there were any. */
	private async reopen(group: Group, conversation: string): Promise<boolean> {
		await this.create(group);
		const saved = this.savedTabs.get(conversation)?.tabs.slice(0, 20) ?? [];
		if (!saved.some(({ url }) => /^https?:/.test(url))) return false;
		for (let i = 1; i < saved.length; i++) await this.create(group);
		const tabs = group.tabs.slice(-saved.length);
		await Promise.all(
			tabs.map(async (tab, i) => {
				const { url, scroll } = saved[i]!;
				if (!/^https?:/.test(url)) return;
				tab.address = url;
				await tab.page.goto(url, { waitUntil: "commit" }).catch(() => {});
				if (scroll && (scroll.x || scroll.y))
					void tab.page
						.waitForLoadState("load")
						.then(() => tab.page.evaluate(({ x, y }) => window.scrollTo(x, y), scroll))
						.catch(() => {});
			}),
		);
		const active = this.savedTabs.get(conversation)?.active ?? 0;
		group.active = tabs[active] ?? group.tabs.at(-1);
		return true;
	}

	/**
	 * Keeps the conversation's tabs as they are a moment from now. A browser that ends closes its pages one by one before
	 * it is known to have ended: saved at once, the tabs would be gone.
	 */
	private remember(group: Group, conversation: string) {
		group.saving ??= setTimeout(() => {
			group.saving = undefined;
			this.save(group, conversation);
		}, rememberMs).unref();
	}

	private save(group: Group, conversation: string) {
		if (this.buysWith || !this.context || !group.opened || this.groups.get(conversation) !== group) return;
		const tabs = group.tabs.map((tab) => tab.saved());
		const active = group.active ? group.tabs.indexOf(group.active) : 0;
		this.savedTabs.set(conversation, { tabs, active: Math.max(0, active) });
	}

	private async state(group: Group): Promise<BrowserState> {
		await Promise.all(group.tabs.map((tab) => within(tab.readTitle(), hungMs)));
		return this.snapshot(group);
	}

	/** What a pane shows, with the newest frame it has not seen. */
	private async watch(group: Group, since?: number, viewer?: string): Promise<BrowserState> {
		const active = group.active;
		group.checkout.lookForCardBoxes();
		await active?.watch();
		for (const tab of group.tabs) tab.refreshTitle();
		const frame = active && viewer ? await active.next(viewer, since) : undefined;
		// Another tab may have become active while this one waited.
		const current = group.active === active;
		return this.snapshot(group, current ? frame : undefined, current ? active?.revisionFor(viewer) : undefined);
	}

	private snapshot(group: Group, frame?: Uint8Array<ArrayBuffer>, revision?: number): BrowserState {
		const active = group.active;
		return {
			tabs: group.tabs.map((tab) => ({ id: tab.id, title: tab.title, url: tab.page.url() })),
			active: active?.id ?? "",
			fitPane: active?.fitPane ?? true,
			viewport: active?.size() ?? viewport,
			control: this.pause.holds ? "paused" : group.agents ? "agent" : "idle",
			revision: revision ?? active?.shown ?? 0,
			scroll: active?.scroll,
			downloads: this.downloads.of(group.conversation),
			checkout: group.checkout.view,
			frame,
			...(active?.video.failed && { error: `The page can't be shown: ${active.video.failed}` }),
		};
	}

	/** Whether `conversation` is in the middle of a purchase here. */
	buysNow(conversation: string): boolean {
		return this.groups.get(conversation)?.checkout.underway ?? false;
	}

	/** Does `command`. An agent's ends when the agents are paused, its own call is stopped (`stop`) or its time is up. */
	async run(scope: Scope, command: Command, stop?: AbortSignal): Promise<Reply> {
		const { agent, conversation } = scope;
		const { action } = command;
		if (agent && (["state", "pause", "resume", "fit"].includes(action) || isPersonsStep(command)))
			throw new Error("This action is reserved for people");
		const group: Group = this.groups.get(conversation) ?? {
			conversation,
			tabs: [],
			agents: 0,
			checkout: new Checkout(this.buysWith),
		};
		// An agent's own step in a purchase answers also where it makes the page private.
		const timeUp = new AbortController();
		const signals = [
			this.pause.signal,
			timeUp.signal,
			stop,
			isAgentsStep(command) ? undefined : group.checkout.signal,
		];
		const signal = agent ? AbortSignal.any(signals.filter((each) => each !== undefined)) : undefined;
		signal?.throwIfAborted();
		if (agent) group.checkout.admit(action);
		const poll = !agent && (action === "state" || action === "diagnostics");
		if (action === "resume") {
			await this.pause.end();
			return {};
		}
		if (action === "pause") {
			this.pause.start();
			return {};
		}
		const other = this.buysWith && [...this.groups.values()].find((each) => each.conversation !== conversation);
		if (other && !poll) {
			if (other.checkout.underway)
				throw new Error("Another chat is buying something. This browser serves one purchase at a time.");
			this.idled.add(other.conversation);
			await this.letGo();
			// A pane may have opened this conversation's tabs meanwhile.
			return this.run(scope, command, stop);
		}
		if (poll && (other || this.idled.has(conversation)))
			return command.action === "state" ? { state: await this.state(group) } : { result: [] };
		this.idled.delete(conversation);
		if (!poll || !this.groups.has(conversation)) this.touch(group, conversation);
		if (agent) group.agents++;
		const tooLong = new Error(
			`There was no answer within ${this.agentMs / 1000} seconds. What you asked for may still go on in the page, until that is reloaded.`,
		);
		const timer = agent ? setTimeout(() => timeUp.abort(tooLong), this.agentMs) : undefined;
		try {
			const first = !this.groups.has(conversation);
			let restored = false;
			if (first) {
				this.groups.set(conversation, group);
				group.opening = this.reopen(group, conversation)
					.then((again) => {
						restored = again;
						group.opened = true;
					})
					.catch((error) => {
						clearTimeout(group.idle);
						this.groups.delete(conversation);
						for (const { page } of [...group.tabs]) void page.close().catch(() => {});
						throw error;
					});
			}
			await group.opening;
			signal?.throwIfAborted();
			if ((!first || restored) && (action === "new" || (action === "navigate" && !group.active)))
				await this.create(group);
			signal?.throwIfAborted();
			const acting = this.act(group, command, scope, signal);
			const reply = await (signal ? unlessAborted(acting, signal) : acting);
			this.remember(group, conversation);
			return reply;
		} finally {
			clearTimeout(timer);
			if (agent) group.agents--;
			// Never deliver an answer (including an error containing page content)
			// from an operation that was still in flight when someone paused.
			signal?.throwIfAborted();
		}
	}

	/** What the pages did while the agents were paused stays unknown to them. */
	private async forgetPrivate() {
		const tabs = [...this.groups.values()].flatMap((group) => group.tabs);
		await Promise.all(
			tabs.map(({ page }) =>
				// A page that hangs does it once it answers again, before anything an agent asks of it then.
				within(
					page.evaluate(() => performance.clearResourceTimings()).catch(() => {}),
					hungMs,
				),
			),
		);
		for (const group of this.groups.values()) {
			for (const tab of group.tabs) {
				tab.stop();
				tab.logs.clearPrivate();
			}
		}
	}

	/** Throws the shop's browser away, and with it the sign-in and everything the shop knows of the person. */
	private async endPurchase(group: Group) {
		this.idled.add(group.conversation);
		await this.letGo();
	}

	/** Lets go of the browser, which closes every tab. The next use connects again. */
	private async letGo() {
		const context = this.context;
		this.context = undefined;
		this.forgetGroups();
		await (await context?.catch(() => undefined))?.close();
	}

	private async act(group: Group, command: Command, scope: Scope, signal?: AbortSignal): Promise<Reply> {
		if (command.action === "state") {
			if (group.active?.fitPane && command.pane) await group.active.offer(command.viewer, command.pane);
			const state = await this.watch(group, command.since, command.viewer);
			this.remember(group, scope.conversation);
			return { state };
		}
		const pages = group.tabs.map((tab) => tab.page);
		if (isPersonsStep(command)) return group.checkout.take(command, pages, () => this.endPurchase(group));
		// The page may move on with the person's next press, and show what they typed.
		if (!scope.agent && mayMoveOn(command)) await group.checkout.noteTyped(pages);
		if (command.action === "tabs") return { result: await this.state(group) };
		if (command.action === "switch" || command.action === "close") {
			const tab = group.tabs.find((tab) => tab.id === command.tab);
			if (!tab) throw new Error("Tab not found in this conversation");
			if (command.action === "close") await tab.page.close();
			else group.active = tab;
			return { result: await this.state(group) };
		}
		const named = "tab" in command ? command.tab : undefined;
		const tab = named ? group.tabs.find((tab) => tab.id === named) : group.active;
		if (!tab) {
			if (command.action === "mouse" && command.event === "up") return {}; // what it was pressed on is gone
			throw new Error(named ? "This tab is closed" : "Open a new browser tab first");
		}
		if (isAgentsStep(command)) return group.checkout.askOrPress(command, tab.page);
		if (command.action === "read" && scope.agent && group.checkout.isPrivate)
			return group.checkout.readChoices(tab.page);
		if (command.action === "diagnostics") return { result: tab.logs.read(command.panel) };
		if (command.action === "fit") {
			tab.fitPane = true;
			tab.refit();
			return {};
		}
		if (command.action === "resize") {
			await tab.resize(command);
			tab.fitPane = false;
			return { result: tab.size() };
		}
		const seen = "revision" in command ? command.revision : undefined;
		const changed = "The page changed just before, so nothing was copied or pasted.";
		function check(frames: Frame[]) {
			if (seen !== undefined && frames.some((frame) => (tab!.loaded.get(frame) ?? -1) >= seen))
				throw new Error(changed);
		}
		try {
			return await pageAction(tab, command, scope, check, signal);
		} catch (error) {
			// The page's own answer can come before the news of its successor.
			if (seen !== undefined && String(error).includes("context was destroyed")) throw new Error(changed);
			throw error;
		}
	}
}
