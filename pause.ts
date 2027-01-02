import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Whether a person keeps the agents out of the browsers: one pause for all of them, which also outlives a restart. */
export class Pause {
	private readonly file: string;
	private access = new AbortController();
	private readonly cleaning: (() => Promise<void>)[] = [];

	/** The agents are paused for as long as `file` is there. */
	constructor(file: string) {
		this.file = file;
		if (existsSync(file)) this.keepOut();
	}

	/** Aborted from the moment a person pauses the agents until one resumes them. */
	get signal(): AbortSignal {
		return this.access.signal;
	}

	get holds(): boolean {
		return this.access.signal.aborted;
	}

	/** `clean` is done each time before the agents are let in again. */
	beforeEnd(clean: () => Promise<void>) {
		this.cleaning.push(clean);
	}

	start() {
		this.keepOut();
		mkdirSync(dirname(this.file), { recursive: true });
		writeFileSync(this.file, "");
	}

	async end() {
		if (!this.holds) return;
		const ending = this.access;
		await Promise.all(this.cleaning.map((clean) => clean()));
		// Somebody else ended it meanwhile, and it may be on again.
		if (ending !== this.access) return;
		rmSync(this.file, { force: true });
		this.access = new AbortController();
	}

	private keepOut() {
		this.access.abort(new Error("Pi is paused in this browser. Wait for a person to resume it."));
	}
}
