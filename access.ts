import {
	type Ctx,
	forbidden,
	type PiRoamPrincipal,
	type Reference,
	type SessionId,
	type ThingId,
	until,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	callerKey,
	callerOfPrincipal,
	OneThing,
	SessionAccess,
	type Things,
	WorkspaceKindOf,
} from "@earendil-works/pi-roam/v1/server";
import { checkMachine, machineAnswer } from "@earendil-works/pi-roam/v1/server/environments";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import { messages } from "./messages.ts";
import type { Scope } from "./protocol.ts";

function denied() {
	return forbidden("Browser requires permission to message this session.", { message: messages.message("denied") });
}

/**
 * Resolves every command from the live session, never from browser or tool arguments. The browser runs on This device,
 * whichever machine the session works on: an agent needs Work there, a person Use, and both must belong to the session.
 */
export async function browserScope(
	things: Reference<typeof Things>,
	session: SessionId,
	conversation: ConversationKey,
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

	const device = await ctx.get(OneThing, { kind: ThisDevice.name });
	const machine = (await until(device.thing, (id) => id !== "", ctx)) as ThingId;
	const caller = callerOfPrincipal(principal);
	checkMachine(machine, caller, await machineAnswer(things, session, machine, caller, ctx));
	ctx.abortSignal?.throwIfAborted();
	return { conversation: `${session}:${conversation}`, agent: principal.kind === "worker" };
}
