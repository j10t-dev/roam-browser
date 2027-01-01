// Where a conversation's downloads are saved: in `downloads` in the folder it works in, on the machine it works on.

import { createReadStream } from "node:fs";
import {
	appendedPath,
	BACKGROUND_CONTEXT,
	type Context,
	type Ctx,
	forbidden,
	type PiRoamPrincipal,
	type SessionId,
	until,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey, Location } from "@earendil-works/pi-roam/v1/harness";
import {
	callerKey,
	callerOfPrincipal,
	type ExecutionEnv,
	type FileError,
	type Result,
	SessionAccess,
	Things,
} from "@earendil-works/pi-roam/v1/server";
import { checkMachine, machineAnswer } from "@earendil-works/pi-roam/v1/server/environments";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";

/**
 * Where `conversation` works, read as the session's own agent (`ctx`'s principal): refused where that agent may not
 * work on the machine, so a download never reaches a folder the agent couldn't write to itself.
 */
export async function downloadPlace(
	session: SessionId,
	conversation: ConversationKey,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<Location> {
	const principal = ctx.principal;
	if (principal?.kind !== "worker") throw forbidden("Browser: a download is saved as the session's agent");
	const access = await ctx.get(SessionAccess, { session, callerKey: callerKey(principal) });
	const answer = await until(access.answer, (value) => value !== undefined, ctx);
	if (!answer) throw new Error("The session has ended, so there is nowhere to save the file.");
	const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: answer.agentThing });
	// As Roam decides it: the conversation's own choice, else the main one's, else the session's. `null` is a choice.
	const { rows } = await until(agent.settings, (value) => value !== undefined, ctx);
	const main = await until(agent.main, (value) => value !== undefined, ctx);
	const chosen = (by: ConversationKey | null) => rows.find((row) => row.conversation === by)?.location;
	const own = [chosen(conversation), chosen(main)].find((choice) => choice !== undefined);
	const location = own === undefined ? await until(agent.location, (value) => value !== undefined, ctx) : own;
	if (!location) throw new Error("This session works in no folder, so there is nowhere to save the file.");
	const caller = callerOfPrincipal(principal);
	const things = await ctx.get(Things, {});
	checkMachine(location.machine, caller, await machineAnswer(things, session, location.machine, caller, ctx));
	return location;
}

/** Each machine's namings, one at a time: two files of one name can't both find it free. */
const naming = new WeakMap<ExecutionEnv, Promise<unknown>>();

/**
 * Copies `file`, on Roam's own machine, to `downloads` in `folder` on `env`'s machine, and answers its full path there.
 * It never overwrites: a name that is taken gets a number. The file appears under its name only once it is whole.
 */
export async function saveInFolder(
	env: ExecutionEnv,
	folder: string,
	{ name, file }: { readonly name: string; readonly file: string },
	context: Context,
): Promise<string> {
	const downloads = appendedPath(folder, "downloads")!;
	try {
		must(await env.createDir(downloads, { recursive: true }, context));
		// `downloads` may be a link to a folder elsewhere, such as one that isn't backed up.
		const folder = must(await env.canonicalPath(downloads, context));
		const temp = appendedPath(folder, `.pi-browser-${uuidv7()}`)!;
		try {
			must(await env.writeFile(temp, new Uint8Array(), context));
			for await (const piece of createReadStream(file, { highWaterMark: 1_000_000 }))
				must(await env.appendFile(temp, piece, context));
			must(await env.flushFile(temp, context));
			const named = (naming.get(env) ?? Promise.resolve()).then(async () => {
				const path = await freePath(env, folder, name, context);
				must(await env.renameFile(temp, path, context));
				return path;
			});
			naming.set(
				env,
				named.catch(() => {}),
			);
			return await named;
		} catch (error) {
			// Also when the save itself was called off.
			await env.remove(temp, { force: true }, BACKGROUND_CONTEXT);
			throw error;
		}
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		throw new Error(`The file could not be saved in ${downloads}: ${reason}`, { cause: error });
	}
}

/** `name` in `folder`, or with the first number that is free: "part (2).stl". A link counts as taken. */
async function freePath(env: ExecutionEnv, folder: string, name: string, context: Context): Promise<string> {
	const dot = name.lastIndexOf(".");
	const [stem, ending] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
	for (let number = 1; ; number++) {
		const path = appendedPath(folder, number === 1 ? name : `${stem} (${number})${ending}`)!;
		const found = await env.fileInfo(path, context);
		if (!found.ok && found.error.code === "not_found") return path;
		must(found);
	}
}

function must<T>(result: Result<T, FileError>): T {
	if (!result.ok) throw result.error;
	return result.value;
}
