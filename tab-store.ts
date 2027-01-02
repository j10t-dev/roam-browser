// Each conversation's tabs (address, order, the active one, where it was scrolled), kept in a file so that a plugin
// reload or a browser that ended opens them again.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Point } from "./protocol.ts";

export type SavedTab = { url: string; scroll?: Point };
export type SavedTabs = { tabs: SavedTab[]; active: number };

export class TabStore {
	private data: Record<string, SavedTabs> = {};
	private text = "{}";
	private timer?: NodeJS.Timeout;
	private file: string;

	constructor(file: string) {
		this.file = file;
		try {
			this.data = JSON.parse(readFileSync(file, "utf8")) as Record<string, SavedTabs>;
			this.text = JSON.stringify(this.data);
		} catch {}
	}

	get(conversation: string): SavedTabs | undefined {
		return this.data[conversation];
	}

	set(conversation: string, tabs: SavedTabs) {
		if (tabs.tabs.length) this.data[conversation] = tabs;
		else delete this.data[conversation];
		const text = JSON.stringify(this.data);
		if (text === this.text) return;
		this.text = text;
		this.timer ??= setTimeout(() => {
			this.timer = undefined;
			mkdirSync(dirname(this.file), { recursive: true });
			void writeFile(this.file, this.text).catch(() => {});
		}, 400);
		this.timer.unref?.();
	}

	flush() {
		if (!this.timer) return;
		clearTimeout(this.timer);
		this.timer = undefined;
		try {
			mkdirSync(dirname(this.file), { recursive: true });
			writeFileSync(this.file, this.text);
		} catch {}
	}
}
