// The downloads of the shared browser. Playwright tells which tab started one and has the browser write it, under a
// random name, into a folder Roam can read too. From there it is checked, saved where its conversation works, and the
// browser's copy is removed. The downloads that ended are kept in a file, so that the list is still there after a
// restart; one under way is not.

import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { access, constants, readdir, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { BrowserContext, Download } from "playwright";
import { cleanName, isZip, refusedType, refusedZip } from "./download-rules.ts";
import { type DownloadRow, sizeText } from "./protocol.ts";

/** Saves `file` as `name` where `conversation` works, and tells where that is. Its error is shown to the person. */
export type SaveDownload = (download: {
	readonly conversation: string;
	readonly name: string;
	readonly file: string;
}) => Promise<{ readonly path: string; readonly machine: string }>;

export type DownloadsOptions = {
	/** The folder the browser writes into, used for nothing else: what is left in it is removed. */
	readonly folder: string;
	readonly save: SaveDownload;
	/** The file that keeps the downloads that ended. */
	readonly listFile: string;
	/** The most bytes a file may have. */
	readonly sizeLimit?: number;
	/** How long a file may stop coming before it is given up. */
	readonly stallMs?: number;
};

type Progress = { guid: string; url: string; name: string; received: number; total: number };
/** What is kept of a download once it ended. */
type Kept = { row: DownloadRow; readonly startedAt: number };
/** A download; one kept from before a restart has only what was kept. */
type Entry = Kept & {
	readonly download?: Download;
	progress?: Progress;
	/** Gives the download up, unless more of it comes first. */
	stalled?: NodeJS.Timeout;
	/** The browser's copy, while it is checked and saved. */
	file?: string;
};

function ended({ row }: Kept): boolean {
	return row.state === "saved" || row.state === "failed";
}

const defaultSizeLimit = 200_000_000;
const defaultStallMs = 60_000;
const hourMs = 60 * 60 * 1000;
const hourlyLimit = 30;

/** Every conversation's downloads. */
export class Downloads {
	private readonly entries = new Map<string, Entry[]>();
	/** What the browser says of each download under way, until it ended. */
	private readonly underWay = new Map<string, Progress>();
	private readonly folder: string;
	private readonly save: SaveDownload;
	private readonly listFile: string;
	private closed = false;
	private readonly sizeLimit: number;
	private readonly stallMs: number;

	constructor({ folder, save, listFile, sizeLimit = defaultSizeLimit, stallMs = defaultStallMs }: DownloadsOptions) {
		this.folder = folder;
		this.save = save;
		this.listFile = listFile;
		this.sizeLimit = sizeLimit;
		this.stallMs = stallMs;
		this.load();
	}

	/** Keeps nothing more: what ends because the browser is let go is no download that ended by itself. */
	close(): void {
		this.closed = true;
	}

	/** The downloads of `conversation`, oldest first. */
	of(conversation: string): DownloadRow[] {
		return (this.entries.get(conversation) ?? []).map(({ row }) => row);
	}

	/** Follows how far downloads are in a browser just connected to, and removes what an earlier connection left. */
	async follow(context: BrowserContext): Promise<void> {
		this.underWay.clear();
		const used = new Set(this.all().map(({ file }) => file));
		const left = (await readdir(this.folder).catch(() => [])).map((name) => join(this.folder, name));
		await Promise.all(
			left.filter((file) => !used.has(file)).map((file) => rm(file, { force: true }).catch(() => {})),
		);
		const session = await context.browser()!.newBrowserCDPSession();
		session.on("Browser.downloadWillBegin", ({ guid, url, suggestedFilename }) => {
			this.underWay.set(guid, { guid, url, name: suggestedFilename, received: 0, total: 0 });
		});
		session.on("Browser.downloadProgress", ({ guid, receivedBytes, totalBytes, state }) => {
			const progress = this.underWay.get(guid);
			if (!progress) return;
			progress.received = receivedBytes;
			progress.total = totalBytes;
			for (const entry of this.all()) this.update(entry);
			if (state !== "inProgress") this.underWay.delete(guid);
		});
		// The same as Playwright asked for: only who asks is told how far a download is.
		await session.send("Browser.setDownloadBehavior", {
			behavior: "allowAndName",
			downloadPath: this.folder,
			eventsEnabled: true,
		});
	}

	/** Takes a download that a tab of `conversation` started, until it is saved or refused. */
	async take(conversation: string, download: Download): Promise<void> {
		const entries = this.entries.get(conversation) ?? [];
		this.entries.set(conversation, entries);
		const recent = entries.filter(({ startedAt }) => Date.now() - startedAt < hourMs);
		if (recent.length > hourlyLimit) {
			await download.cancel().catch(() => {});
			await download.delete().catch(() => {});
			return;
		}
		const name = cleanName(download.suggestedFilename());
		const entry: Entry = {
			row: { id: randomUUID(), name, state: "getting", received: 0 },
			startedAt: Date.now(),
			download,
		};
		// Older ones than an hour go once there are many.
		if (entries.length > hourlyLimit) entries.splice(0, entries.length - Math.max(recent.length, hourlyLimit));
		entries.push(entry);
		try {
			if (recent.length === hourlyLimit)
				throw new Error(`There were ${hourlyLimit} downloads in the last hour. This one and more are not saved.`);
			const refused = refusedType(name);
			if (refused) throw new Error(refused);
			this.waitForMore(entry);
			this.update(entry);
			await this.finish(conversation, entry, download);
		} catch (error) {
			this.fail(entry, error instanceof Error ? error.message : String(error));
			await download.cancel().catch(() => {});
		} finally {
			clearTimeout(entry.stalled);
			entry.file = undefined;
			this.keep();
			await download.delete().catch(() => {});
		}
	}

	private async finish(conversation: string, entry: Entry, download: Download): Promise<void> {
		const { name } = entry.row;
		if (await download.failure()) {
			const usable = await access(this.folder, constants.R_OK | constants.W_OK).then(
				() => true,
				() => false,
			);
			throw new Error(
				usable
					? "The download stopped before it was complete."
					: `The browser has no folder to download into: ${this.folder} is missing on Roam's machine.`,
			);
		}
		clearTimeout(entry.stalled);
		const file = await download.path();
		entry.file = file;
		const { size } = await stat(file);
		entry.row = { id: entry.row.id, name, state: "saving", size };
		if (size > this.sizeLimit) throw new Error(this.tooLarge());
		const refused = isZip(name) ? await refusedZip(name, file) : undefined;
		if (refused) throw new Error(refused);
		const { path, machine } = await this.save({ conversation, name, file });
		entry.row = { id: entry.row.id, name, state: "saved", size, path, machine };
	}

	/** Brings a row up to what the browser said last, and stops a file that is too large. */
	private update(entry: Entry): void {
		const { download } = entry;
		if (!download || entry.row.state !== "getting") return;
		entry.progress ??= this.unclaimed(download);
		if (!entry.progress) return;
		const { received, total } = entry.progress;
		if (received !== entry.row.received) this.waitForMore(entry);
		entry.row = { id: entry.row.id, name: entry.row.name, state: "getting", received, ...(total && { size: total }) };
		if (Math.max(received, total) > this.sizeLimit) this.stop(entry, this.tooLarge());
	}

	private waitForMore(entry: Entry): void {
		clearTimeout(entry.stalled);
		const seconds = Math.ceil(this.stallMs / 1000);
		const giveUp = () =>
			this.stop(entry, `Nothing more of the file came for ${seconds} seconds, so it was given up.`);
		entry.stalled = setTimeout(giveUp, this.stallMs).unref();
	}

	private stop(entry: Entry, why: string): void {
		this.fail(entry, why);
		void entry.download?.cancel().catch(() => {});
	}

	private load(): void {
		try {
			const kept = JSON.parse(readFileSync(this.listFile, "utf8")) as Record<string, Kept[]>;
			for (const [conversation, entries] of Object.entries(kept)) this.entries.set(conversation, entries);
		} catch {} // none kept yet
	}

	/** Written at once: a few short rows, and Roam may end at any moment. */
	private keep(): void {
		if (this.closed) return;
		const kept = [...this.entries].map(([conversation, entries]) => [
			conversation,
			entries.filter(ended).map(({ row, startedAt }) => ({ row, startedAt })),
		]);
		try {
			mkdirSync(dirname(this.listFile), { recursive: true });
			writeFileSync(this.listFile, JSON.stringify(Object.fromEntries(kept)));
		} catch {} // the downloads themselves go on without it
	}

	private all(): Entry[] {
		return [...this.entries.values()].flat();
	}

	/** The progress of `download`. Two at once of one address and name can't be told apart, and needn't be. */
	private unclaimed(download: Download): Progress | undefined {
		const claimed = new Set(this.all().map(({ progress }) => progress));
		return [...this.underWay.values()].find(
			(progress) =>
				!claimed.has(progress) && progress.url === download.url() && progress.name === download.suggestedFilename(),
		);
	}

	/** The first reason stands: a file stopped for its size then also "stops before it is complete". */
	private fail(entry: Entry, why: string): void {
		if (entry.row.state === "failed") return;
		const { id, name, size } = entry.row;
		entry.row = { id, name, state: "failed", ...(size !== undefined && { size }), why };
	}

	private tooLarge(): string {
		return `The file is larger than ${sizeText(this.sizeLimit)}, the most that is saved.`;
	}
}
