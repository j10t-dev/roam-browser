// Every tab as real video: a hidden page of our own on a secure origin (https://pi-capture.invalid, answered by the
// engine) captures each tab (getDisplayMedia, which Chrome lets pick the tab whose title carries a marker without a
// prompt: `--auto-select-tab-capture-source-by-title`) and encodes it as VP9 with WebCodecs. Each encoded chunk comes
// back through a CDP binding of that page. A tab's capture outlives its navigations, plain http pages included: the
// page itself is never asked for anything. When the picture stops moving, the last frame is sent once more as a sharp
// key frame.

import { setTimeout as delay } from "node:timers/promises";
import type { BrowserContext, CDPSession, Page } from "playwright";
import { unanswered, within } from "./turns.ts";

export const ORIGIN = "https://pi-capture.invalid";
const BINDING = "__piVideo";
const MARKER = "__pi_capture__";
/** Most chunks a tab keeps: those since its last key frame, at most. */
const KEEP = 600;

/** What Chrome needs for it: captures accepted without a prompt, and never slowed down in the background. */
export const CAPTURE_ARGS = [
	"--auto-accept-this-tab-capture",
	`--auto-select-tab-capture-source-by-title=${MARKER}`,
	"--disable-background-timer-throttling",
	"--disable-backgrounding-occluded-windows",
	"--disable-renderer-backgrounding",
	"--disable-ipc-flooding-protection",
];

export type Chunk = { seq: number; revision: number; key: boolean; width: number; height: number; data: Buffer };

// The capturer page's script. Messages: "<id>|<generation>|" then "s" (it captures), "e…" (it can't), "x" (it ended),
// or "k"/"d" (a key or delta chunk), its size and its bytes in base64.
const CAPTURER = `(() => {
	const captures = new Map();
	const sendFor = (id, generation) => (text) => globalThis.${BINDING}(id + "|" + generation + "|" + text);
	const base64 = (chunk) => {
		const bytes = new Uint8Array(chunk.byteLength);
		chunk.copyTo(bytes);
		let text = "";
		for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
		return btoa(text);
	};
	globalThis.__piStop = (id) => {
		const capture = captures.get(id);
		captures.delete(id);
		if (!capture) return;
		capture.over = true;
		try { capture.track.stop(); } catch {}
		try { capture.last?.close(); } catch {}
	};
	// The page's device pixel ratio: a moving picture is encoded at 1x, a still one at it.
	globalThis.__piScale = (id, scale) => {
		const capture = captures.get(id);
		if (capture && capture.scale !== scale) { capture.scale = scale; capture.rescale = true; }
	};
	globalThis.__piKey = (id) => {
		const capture = captures.get(id);
		if (!capture) return;
		capture.key = true;
		// A still page sends no new frame: its last one goes again, as a sharp key frame.
		capture.sharpen?.();
	};
	globalThis.__piStart = async (id, generation, scale = 1) => {
		globalThis.__piStop(id);
		const send = sendFor(id, generation);
		let stream;
		try {
			stream = await navigator.mediaDevices.getDisplayMedia({
				video: { frameRate: 30, resizeMode: "none", width: { max: 4096 }, height: { max: 4096 } },
				audio: false,
				preferCurrentTab: false,
				selfBrowserSurface: "exclude",
			});
		} catch (error) {
			send("e" + error);
			return;
		}
		const track = stream.getVideoTracks()[0];
		const capture = { track, key: true, over: false, last: undefined, still: undefined, scale, rescale: false };
		captures.set(id, capture);
		track.addEventListener("ended", () => { if (!capture.over) send("x"); });
		send("s");
		// The capture runs on its own: starting it answers now.
		void run(capture, send);
	};
	const run = async (capture, send) => {
		const reader = new MediaStreamTrackProcessor({ track: capture.track }).readable.getReader();
		let encoder, sharp, width = 0, height = 0, movingWidth = 0, movingHeight = 0, count = 0;
		const send2 = (chunk, w, h) => send((chunk.type === "key" ? "k" : "d") + w + "x" + h + "|" + base64(chunk));
		const configure = (w, h) => {
			for (const old of [encoder, sharp]) try { if (old && old.state !== "closed") old.close(); } catch {}
			width = w;
			height = h;
			// While it moves, the picture is encoded at 1x (the encoder scales it): a quarter of the pixels at 2x.
			const scale = Math.max(1, capture.scale || 1);
			movingWidth = Math.max(2, Math.round(w / scale / 2) * 2);
			movingHeight = Math.max(2, Math.round(h / scale / 2) * 2);
			capture.rescale = false;
			// An encoder that fails is made again at the next frame, with a key frame.
			encoder = new VideoEncoder({ output: (chunk) => send2(chunk, movingWidth, movingHeight), error: () => { encoder = undefined; } });
			encoder.configure({ codec: "vp09.00.10.08", width: movingWidth, height: movingHeight, bitrate: Math.min(4_000_000, Math.max(1_500_000, movingWidth * movingHeight * 3)), framerate: 30, latencyMode: "realtime", bitrateMode: "variable" });
			// The still picture: one key frame at full density and a fixed, low quantizer.
			sharp = new VideoEncoder({ output: (chunk) => send2(chunk, width, height), error: () => { sharp = undefined; } });
			sharp.configure({ codec: "vp09.00.10.08", width: w, height: h, bitrateMode: "quantizer", latencyMode: "realtime" });
			capture.key = true;
		};
		const sharpen = () => {
			const frame = capture.last;
			if (!frame || capture.over) return;
			try {
				if (sharp?.state === "configured") sharp.encode(frame, { keyFrame: true, vp9: { quantizer: 8 } });
				else if (encoder?.state === "configured") encoder.encode(frame, { keyFrame: true });
				// The next moving frame can't follow on from the sharp one: it starts anew.
				capture.key = true;
			} catch {}
		};
		capture.sharpen = sharpen;
		for (;;) {
			let value;
			try {
				({ value } = await reader.read());
			} catch {
				break;
			}
			if (!value) break;
			if (capture.over) { value.close(); break; }
			try {
				if (!encoder || encoder.state !== "configured" || capture.rescale || value.displayWidth !== width || value.displayHeight !== height)
					configure(value.displayWidth, value.displayHeight);
				clearTimeout(capture.still);
				try { capture.last?.close(); } catch {}
				capture.last = value.clone();
				capture.still = setTimeout(sharpen, 300);
				if (encoder.encodeQueueSize <= 2) {
					const key = capture.key || count % 600 === 0;
					capture.key = false;
					count++;
					encoder.encode(value, { keyFrame: key });
				}
			} catch {
				// A frame that can't be encoded is left out; the next one starts with a key frame.
				try { encoder?.close(); } catch {}
				encoder = undefined;
			}
			value.close();
		}
		clearTimeout(capture.still);
		try { capture.last?.close(); } catch {}
		// Left to the garbage collector, each pair stays for minutes: over 100 MB for every tab that was shown.
		for (const old of [encoder, sharp]) try { old?.close(); } catch {}
		if (!capture.over) send("x");
	};
})()`;

/**
 * Runs in the page to capture: gives it a title with the marker, and answers the one it had. It takes that back after
 * `ms`, as the page may have left for a slow site by then, and nobody can ask it anything.
 */
function markTitle({ marker, ms }: { marker: string; ms: number }): string {
	const title = document.title;
	document.title = marker;
	setTimeout(() => {
		if (document.title === marker) document.title = title;
	}, ms);
	return title;
}

/** One context's capturer page, made at the first capture. */
export class Capturer {
	private opened?: Promise<CDPSession>;
	private browser?: Promise<CDPSession>;
	private readonly handlers = new Map<string, { generation: number; take: (payload: string) => void }>();
	private readonly context: BrowserContext;
	private readonly startMs: number;
	private page?: Page;

	/** `startMs`: how long a capture may take to start. */
	constructor(context: BrowserContext, startMs = 8000) {
		this.context = context;
		this.startMs = startMs;
	}

	private open(): Promise<CDPSession> {
		if (this.opened) return this.opened;
		const opening = (async () => {
			const page = await this.context.newPage();
			this.page = page;
			page.once("crash", () => {
				if (this.page === page) this.startOver();
			});
			await page.route(`${ORIGIN}/**`, (route) =>
				route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Pi capture</title>" }),
			);
			await page.goto(`${ORIGIN}/`);
			const session = await this.context.newCDPSession(page);
			session.on("Runtime.bindingCalled", ({ name, payload }) => {
				if (name !== BINDING) return;
				const bar = payload.indexOf("|");
				this.handlers.get(payload.slice(0, bar))?.take(payload.slice(bar + 1));
			});
			await session.send("Runtime.enable");
			await session.send("Runtime.addBinding", { name: BINDING });
			await session.send("Runtime.evaluate", { expression: CAPTURER });
			return session;
		})();
		this.opened = opening;
		opening.catch(() => {
			if (this.opened === opening) this.opened = undefined;
		});
		return opening;
	}

	private starts = Promise.resolve();

	/**
	 * Starts capturing `target` as `id`: its messages go to `handler`. One start at a time, because Chromium takes the
	 * first tab whose title has the marker. Skipped where it is no longer `wanted` at its turn.
	 */
	async start(
		id: string,
		generation: number,
		target: Page,
		wanted: () => boolean,
		handler: (payload: string) => void,
	) {
		// A page may not answer for minutes, as while it waits for a site: it gets its turn only once it does.
		await target.evaluate(() => {});
		const turn = this.starts.then(async () => {
			if (wanted()) await this.startNow(id, generation, target, handler);
		});
		this.starts = turn.catch(() => {});
		await turn;
	}

	private async startNow(id: string, generation: number, target: Page, handler: (payload: string) => void) {
		this.handlers.set(id, { generation, take: handler });
		const session = await this.open();
		await this.noneMarked();
		const until = performance.now() + this.startMs;
		const left = () => until - performance.now();
		// Chrome picks the tab whose title has the marker, for as long as it takes to start.
		const marker = `${MARKER} ${id} ${generation}`;
		const marked = target.evaluate(markTitle, { marker, ms: this.startMs });
		if (!(await within(marked, left()))) throw unanswered();
		const title = await marked;
		try {
			// Chrome only starts a capture from the page in front: ours, for that moment.
			await this.page?.bringToFront().catch(() => {});
			const started = session.send("Runtime.evaluate", {
				expression: `__piStart(${JSON.stringify(id)}, ${generation}, ${this.scales.get(id) ?? 1})`,
				awaitPromise: true,
				userGesture: true,
			});
			if (!(await within(started, left()))) {
				this.startOver();
				throw new Error("the capture did not start");
			}
		} finally {
			const restored = target.evaluate(
				({ marker, title }) => {
					if (document.title === marker) document.title = title;
				},
				{ marker, title },
			);
			await within(
				Promise.all([target.bringToFront(), restored]).catch(() => {}),
				left(),
			);
		}
	}

	/**
	 * Waits until no page has the marker. One that stopped answering as its capture started may have it still: Chrome would
	 * take that page for the next one, and a person would click on what they don't see.
	 */
	private async noneMarked() {
		this.browser ??= this.context.browser()!.newBrowserCDPSession();
		const browser = await this.browser;
		for (let attempt = 0; attempt < 20; attempt++) {
			const { targetInfos } = await browser.send("Target.getTargets");
			if (!targetInfos.some(({ title }) => title.includes(MARKER))) return;
			await delay(50);
		}
		throw new Error("another page in this browser hangs. It has to answer or be closed first.");
	}

	/** The page hangs or crashed, and so would every later start in it. It goes, and the captures in it have ended. */
	private startOver() {
		const page = this.page;
		this.page = undefined;
		this.opened = undefined;
		void page?.close().catch(() => {});
		for (const { generation, take } of this.handlers.values()) take(`${generation}|x`);
	}

	stop(id: string) {
		this.handlers.delete(id);
		void this.opened
			?.then((session) => session.send("Runtime.evaluate", { expression: `__piStop(${JSON.stringify(id)})` }))
			.catch(() => {});
	}

	/** The page's device pixel ratio, for the moving picture at 1x. */
	scale(id: string, scale: number) {
		this.scales.set(id, scale);
		void this.opened
			?.then((session) =>
				session.send("Runtime.evaluate", { expression: `__piScale(${JSON.stringify(id)}, ${scale})` }),
			)
			.catch(() => {});
	}
	private readonly scales = new Map<string, number>();

	key(id: string) {
		void this.opened
			?.then((session) => session.send("Runtime.evaluate", { expression: `__piKey(${JSON.stringify(id)})` }))
			.catch(() => {});
	}
}

/** One tab's video: whether its capture runs, and its chunks since the last key frame. */
export class TabVideo {
	/** The capture runs now. */
	live = false;
	/** Why it doesn't, for the pane to say; tried again after a while. */
	failed?: string;
	chunks: Chunk[] = [];
	seq = 0;
	/** A key frame came in this capture. */
	ready = false;
	private failedAt = 0;
	private generation = 0;
	private starting = false;
	private keyAt = 0;
	/** The size in pixels the next key frame must have (a pane resized the tab), and until when it waits for it. */
	private expected?: { width: number; height: number; scale: number; until: number };
	/** The first moments of a capture may show what was there before: they are left out. */
	private warmUntil = 0;
	private readonly id: string;
	private readonly page: Page;
	private readonly capturer: Capturer;
	private readonly changed: () => void;
	private readonly revise: () => number;

	constructor(id: string, page: Page, capturer: Capturer, changed: () => void, revise: () => number) {
		this.id = id;
		this.page = page;
		this.capturer = capturer;
		this.changed = changed;
		this.revise = revise;
	}

	private take(generation: number, payload: string) {
		if (generation !== this.generation) return;
		const kind = payload[0];
		if (kind === "s") {
			this.live = true;
			this.failed = undefined;
			this.warmUntil = performance.now() + 250;
			setTimeout(() => this.key(true), 260);
			return this.changed();
		}
		if (kind === "e" || kind === "x") {
			this.live = false;
			this.ready = false;
			this.fail(kind === "e" ? payload.slice(1, 300) : "the capture ended");
			return;
		}
		if (kind !== "k" && kind !== "d") return;
		const bar = payload.indexOf("|");
		const [width, height] = payload.slice(1, bar).split("x").map(Number) as [number, number];
		const key = kind === "k";
		if (performance.now() < this.warmUntil) return;
		const expected = this.expected;
		if (expected) {
			// Until a key frame of the new size comes, nothing is shown: a frame from before the resize would be.
			// At full density (still) or at 1x (moving).
			const near = (w: number, h: number) => Math.abs(width - w) <= 2 && Math.abs(height - h) <= 2;
			const fits =
				near(expected.width, expected.height) ||
				near(expected.width / expected.scale, expected.height / expected.scale);
			if (!key || (!fits && performance.now() < expected.until)) {
				if (key) this.key(true);
				return;
			}
			this.expected = undefined;
		}
		if (!key && !this.chunks.length) return;
		if (key) this.ready = true;
		const chunk = {
			seq: ++this.seq,
			revision: this.revise(),
			key,
			width,
			height,
			data: Buffer.from(payload.slice(bar + 1), "base64"),
		};
		if (key) this.chunks = [];
		this.chunks.push(chunk);
		if (this.chunks.length > KEEP) this.chunks.shift();
		this.changed();
	}

	private fail(why: string) {
		this.failed = why;
		this.failedAt = performance.now();
		this.changed();
	}

	/** Starts the capture, unless it runs, starts, or failed a moment ago. */
	async start() {
		if (this.live || this.starting || (this.failed && performance.now() - this.failedAt < 5000)) return;
		const generation = ++this.generation;
		this.starting = true;
		try {
			const wanted = () => generation === this.generation;
			await this.capturer.start(this.id, generation, this.page, wanted, (message) => {
				const bar = message.indexOf("|");
				this.take(Number(message.slice(0, bar)), message.slice(bar + 1));
			});
			if (!wanted()) this.capturer.stop(this.id);
		} catch (error) {
			// A start given up on may still succeed: it must not run on unseen.
			this.capturer.stop(this.id);
			// A page that loads just then takes its title away before anything started, or doesn't answer: the pane's next
			// poll tries again.
			const left = /context was destroyed|isn't answering/.test(String(error));
			if (generation === this.generation && !left) this.fail(String(error).slice(0, 300));
		} finally {
			this.starting = false;
		}
	}

	/** The page now has `width` × `height` pixels: the next key frame of that size starts the video over. */
	resized(width: number, height: number, scale = 1) {
		this.chunks = [];
		this.expected = { width, height, scale, until: performance.now() + 1000 };
		this.capturer.scale(this.id, scale);
		this.key(true);
	}

	/** Asks for a key frame, at most every half second unless `now`. */
	key(now = false) {
		if ((!now && performance.now() - this.keyAt < 500) || !this.live) return;
		this.keyAt = performance.now();
		this.capturer.key(this.id);
	}

	/** Ends the capture: nobody watches. */
	stop() {
		this.generation++;
		this.live = false;
		this.ready = false;
		this.chunks = [];
		this.capturer.stop(this.id);
	}
}

/** Chunks as the frame field carries them: 0x00 'P' 'V' 1, a count, then each one's seq, key, size, length and bytes. */
export function packChunks(chunks: readonly Chunk[]): Uint8Array<ArrayBuffer> {
	const size = 6 + chunks.reduce((sum, chunk) => sum + 13 + chunk.data.length, 0);
	const out = new Uint8Array(size);
	const view = new DataView(out.buffer);
	out.set([0, 0x50, 0x56, 1]);
	view.setUint16(4, chunks.length);
	let at = 6;
	for (const chunk of chunks) {
		view.setUint32(at, chunk.seq);
		out[at + 4] = chunk.key ? 1 : 0;
		view.setUint16(at + 5, chunk.width);
		view.setUint16(at + 7, chunk.height);
		view.setUint32(at + 9, chunk.data.length);
		out.set(chunk.data, at + 13);
		at += 13 + chunk.data.length;
	}
	return out;
}
