import {
	type Ctx,
	forbidden,
	idOf,
	type PiRoamPrincipal,
	type SessionId,
	ThingsList,
	until,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { callerKey, SessionAccess, WorkspaceKindOf } from "@earendil-works/pi-roam/v1/server";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import { actionOf, BROWSER_SWITCHES, BrowserToolsKind } from "./contract.ts";
import { messages } from "./messages.ts";
import type { Command, Scope } from "./protocol.ts";

function denied() {
	return forbidden("Browser requires permission to message this session.", { message: messages.message("denied") });
}

function switchedOff() {
	return forbidden("Browser: this tool is switched off here.", { message: messages.message("switchedOff") });
}

/**
 * Refuses an agent the action unless Browser tools is in effect at its session with that tool on: the nearest not
 * hidden there, held with Use, read as the agent. An agent's side checks the same, but runs where its session works.
 */
async function checkSwitchedOn(
	session: SessionId,
	action: Command["action"],
	ctx: Ctx<PiRoamPrincipal>,
): Promise<void> {
	const tool = BROWSER_SWITCHES.find((name) => actionOf(name) === action);
	if (tool === undefined) throw switchedOff();
	const things = await ctx.get(ThingsList, { workspace: session, kind: BrowserToolsKind.name, from: "" });
	// The list is sent only while followed: one look, then let go.
	const listed = await things.list.watch(ctx);
	const nearest = listed.value.rows.findLast((row) => !row.hidden);
	await listed.stop();
	const id = nearest && idOf(BrowserToolsKind, nearest);
	if (id === undefined) throw switchedOff();
	const switches = withTicks(await ctx.get(BrowserToolsKind.contract, { workspace: session, thing: id }), "use");
	if (switches === undefined) throw switchedOff();
	const disabled = await until(switches.disabled, (value) => value !== undefined, ctx);
	if (disabled.includes(tool)) throw switchedOff();
}

/**
 * Resolves every command from the live session, never from browser or tool arguments. People need to be able to message
 * the session; its own agents need the tool switched on there. Neither needs a role on This device, where the browser
 * runs: a place may hide that machine to keep agents' shells off it and still have the browser.
 */
export async function browserScope(
	session: SessionId,
	conversation: ConversationKey,
	action: Command["action"],
	ctx: Ctx<PiRoamPrincipal>,
): Promise<Scope> {
	const principal = ctx.principal;
	if (!principal || principal.kind === "server") throw denied();
	if (principal.kind === "worker" && principal.session !== session) throw denied();

	const access = await ctx.get(SessionAccess, { session, callerKey: callerKey(principal) });
	const answer = await until(access.answer, (value) => value !== undefined, ctx);
	if (!answer?.ticks.includes(principal.kind === "person" ? "send" : "read")) throw denied();

	const place = await ctx.get(Workspace, { workspace: session });
	const info = place.info.value;
	if (!info.present || !info.parent) throw denied();
	const parent = await ctx.get(WorkspaceKindOf, { workspace: info.parent });
	if (parent.kind.value === null) throw denied();

	const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: answer.agentThing });
	const main = agent.main.value;
	if (main === null) throw denied();
	if (conversation !== main) {
		const { rows } = await until(agent.subagents, (value) => value !== undefined, ctx);
		if (!rows.some((row) => row.conversation === conversation)) throw denied();
	}

	if (principal.kind === "worker") await checkSwitchedOn(session, action, ctx);
	ctx.abortSignal?.throwIfAborted();
	return { conversation: `${session}:${conversation}`, agent: principal.kind === "worker" };
}
