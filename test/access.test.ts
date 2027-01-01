import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type KindName,
	type PiRoamPrincipal,
	type SessionId,
	sessionOf,
	type ThingId,
	until,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import {
	callerKey,
	makeThing,
	makeWorkspace,
	OneThing,
	SessionAccess,
	Things,
} from "@earendil-works/pi-roam/v1/server";
import { AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids, owner, person, ROOT_CONVERSATION, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { browserScope } from "../access.ts";
import { type BROWSER_SWITCHES, BrowserToolsKind } from "../contract.ts";
import type { Command } from "../protocol.ts";
import { downloadPlace } from "../session-folder.ts";
import { localServer, pluginRoot } from "./plugin-root.ts";

const look: Command["action"] = "tabs";

/** A Pi with this plugin, its owner, and the project "Web" in it. Browser tools are off everywhere, as installed. */
async function piWithProject(t: TestContext) {
	const server = await testServer({ ...localServer, plugins: [await pluginRoot(t)] }, context);
	t.after(() => server.close(context));
	const user = await owner(server, context);
	const by = { kind: "person", person: user.person } as const;
	const things = await server.host.get(Things, {}, context);
	t.after(() => things.release());
	const pi = await things.pi({}, context);
	const project = await makeWorkspace(
		things,
		Project,
		{ workspace: pi, name: "Web", input: { folder: server.home }, by },
		context,
	);
	return {
		server,
		user,
		things,
		pi,
		project: project.workspace,
		async createSession(workspace: WorkspaceId, shared: boolean) {
			const made = await makeWorkspace(
				things,
				SessionWorkspace,
				{ workspace, name: "Test", input: { shared }, by },
				context,
			);
			return sessionOf(made.workspace);
		},
		/** Browser tools of `workspace`'s own, with every tool on but `disabled`. */
		switchOn: (workspace: WorkspaceId, disabled: (typeof BROWSER_SWITCHES)[number][] = []) =>
			makeThing(things, BrowserToolsKind, { workspace, name: "Browser tools", input: { disabled }, by }, context),
		async hide(workspace: WorkspaceId, kind: KindName) {
			await server.host.root(
				async (ctx) => {
					const one = await ctx.get(OneThing, { kind });
					const thing = (await until(one.thing, (id) => id !== "", within(kind, ctx))) as ThingId;
					const place = withTicks(await ctx.get(Workspace, { workspace }), "hide")!;
					await place.hideThing({ thing, shown: false }, ctx);
				},
				context,
				{ principal: user },
			);
		},
		scope: (
			principal: PiRoamPrincipal,
			session: SessionId,
			{ conversation = ROOT_CONVERSATION, action = look } = {},
		) => server.host.root((ctx) => browserScope(session, conversation, action, ctx), context, { principal }),
	};
}

it("GIVEN Browser tools switched on at a project WHEN This device is hidden there THEN its session's agent still gets the browser", async (t) => {
	const { project, createSession, switchOn, hide, scope } = await piWithProject(t);
	await switchOn(project);
	await hide(project, ThisDevice.name);
	const session = await createSession(project, true);
	assert.deepEqual(await scope({ kind: "worker", session }, session), {
		conversation: `${session}:${ROOT_CONVERSATION}`,
		agent: true,
	});
});

it("GIVEN Browser tools switched on at one project WHEN an agent elsewhere asks THEN it is refused", async (t) => {
	const { pi, project, createSession, switchOn, scope } = await piWithProject(t);
	await switchOn(project);
	const elsewhere = await createSession(pi, true);
	await assert.rejects(scope({ kind: "worker", session: elsewhere }, elsewhere), /switched off here/);
});

it("GIVEN no Browser tools in effect WHEN an agent asks THEN it is refused", async (t) => {
	const { project, createSession, hide, scope } = await piWithProject(t);
	await hide(project, BrowserToolsKind.name);
	const session = await createSession(project, true);
	await assert.rejects(scope({ kind: "worker", session }, session), /switched off here/);
});

it("GIVEN one tool switched off WHEN an agent calls it THEN only that tool is refused", async (t) => {
	const { project, createSession, switchOn, scope } = await piWithProject(t);
	await switchOn(project, ["evaluate", "select"]);
	const session = await createSession(project, true);
	const worker = { kind: "worker", session } as const;
	await assert.rejects(scope(worker, session, { action: "evaluate" }), /switched off here/);
	// The tool "select" sends the action "switch".
	await assert.rejects(scope(worker, session, { action: "switch" }), /switched off here/);
	// A pane's own action, which no tool sends.
	await assert.rejects(scope(worker, session, { action: "paste" }), /switched off here/);
	assert.equal((await scope(worker, session, { action: "read" })).agent, true);
});

it("GIVEN This device hidden and no tools on WHEN a person who may message the session opens the pane THEN they get it", async (t) => {
	const { server, user, project, createSession, hide, scope } = await piWithProject(t);
	await hide(project, ThisDevice.name);
	const session = await createSession(project, true);
	assert.equal((await scope(user, session, { action: "state" })).agent, false);
	const viewer = await person(server, { name: "Viewer", in: [session], role: "viewer" }, context);
	await assert.rejects(scope(viewer, session, { action: "state" }), /permission to message/);
});

it("GIVEN a session that works in a folder WHEN a download is to be saved THEN it goes to that folder and machine", async (t) => {
	const { server, project, createSession } = await piWithProject(t);
	const session = await createSession(project, true);
	const place = await server.host.root((ctx) => downloadPlace(session, ROOT_CONVERSATION, ctx), context, {
		principal: { kind: "worker", session },
	});
	assert.equal(place.folder, server.home);
	assert.match(place.machine, /./);
});

it("GIVEN a subagent with a folder of its own WHEN it is archived during a download THEN the file still goes to that folder", async (t) => {
	const { server, user, project, createSession } = await piWithProject(t);
	const session = await createSession(project, true);
	const worker = { kind: "worker", session } as const;
	const sub = ids.conversation("2");
	const folder = await mkdtemp(join(server.home, "own-"));
	const place = (conversation = sub) =>
		server.host.root((ctx) => downloadPlace(session, conversation, ctx), context, { principal: worker });
	const { machine } = await place(ROOT_CONVERSATION);
	const agentOf = async (ctx: Ctx<PiRoamPrincipal>) => {
		const access = await ctx.get(SessionAccess, { session, callerKey: callerKey(ctx.principal!) });
		const answer = await until(access.answer, (value) => value !== undefined, ctx);
		return ctx.get(AgentKind.contract, { workspace: session, thing: answer!.agentThing });
	};
	await server.host.root(
		async (ctx) =>
			withTicks(await agentOf(ctx), "spawn")!.addAgent(
				{ conversation: sub, name: "Finder", location: { machine, folder } },
				ctx,
			),
		context,
		{ principal: worker },
	);
	assert.equal((await place()).folder, folder);
	await server.host.root(
		async (ctx) => withTicks(await agentOf(ctx), "archive")!.archiveAgent({ conversation: sub, archived: true }, ctx),
		context,
		{ principal: user },
	);
	assert.equal((await place()).folder, folder);
});

it("GIVEN a session whose machine is hidden from it WHEN a download is to be saved THEN it is refused", async (t) => {
	const { server, project, createSession, hide } = await piWithProject(t);
	const session = await createSession(project, true);
	await hide(project, ThisDevice.name);
	await assert.rejects(
		server.host.root((ctx) => downloadPlace(session, ROOT_CONVERSATION, ctx), context, {
			principal: { kind: "worker", session },
		}),
		/not available|no folder/,
	);
});

it("lets in the session's own agent and whoever may message it, and checks that on each call", async (t) => {
	const { server, user, pi, project, createSession, switchOn, scope: scopeAt } = await piWithProject(t);
	await switchOn(project);
	const session = await createSession(project, true);
	const worker = { kind: "worker", session } as const;
	const scope = (principal: PiRoamPrincipal, at: SessionId = session, conversation = ROOT_CONVERSATION) =>
		scopeAt(principal, at, { conversation });
	const expected = { conversation: `${session}:${ROOT_CONVERSATION}`, agent: false };
	const agentAccess = { ...expected, agent: true };
	assert.deepEqual(await scope(user), expected);
	assert.deepEqual(await scope(worker), agentAccess);
	const denied = /permission to message/;
	const sub = ids.conversation("2");
	await assert.rejects(scope(user, session, sub), denied);
	const agentThing = await server.host.root(
		async (ctx) => {
			const access = await ctx.get(SessionAccess, { session, callerKey: callerKey(worker) });
			const thing = access.answer.value?.agentThing;
			assert.ok(thing);
			const agent = await ctx.get(AgentKind.contract, { workspace: session, thing });
			await withTicks(agent, "spawn")!.addAgent({ conversation: sub, name: "Reviewer" }, ctx);
			return thing;
		},
		context,
		{ principal: worker },
	);
	assert.deepEqual(await scope(worker, session, sub), { ...agentAccess, conversation: `${session}:${sub}` });
	await server.host.root(
		async (ctx) => {
			const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: agentThing });
			await withTicks(agent, "archive")!.archiveAgent({ conversation: sub, archived: true }, ctx);
		},
		context,
		{ principal: user },
	);
	await assert.rejects(scope(worker, session, sub), denied);
	assert.deepEqual(await scope(worker), agentAccess);
	await assert.rejects(scope({ kind: "server" }), denied);
	const other = await createSession(pi, false);
	assert.equal((await scope(user, other)).conversation, `${other}:${ROOT_CONVERSATION}`);
	await assert.rejects(scope(worker, other), denied);

	const add = (name: string, role: "viewer" | "participant" | "editor") =>
		person(server, { name, in: [session], role }, context);
	await assert.rejects(scope(await add("Viewer", "viewer")), denied);
	const participant = await add("Participant", "participant");
	// Messaging the session is enough: a participant has no Use on This device.
	assert.deepEqual(await scope(participant), expected);
	assert.deepEqual(await scope(await add("Editor", "editor")), expected);
	// Company changes nothing for those already here, and opens no other session.
	assert.deepEqual(await scope(user), expected);
	assert.deepEqual(await scope(worker), agentAccess);
	await assert.rejects(scope(participant, other), denied);
	// An archived session's pane may still ask: refused.
	await server.host.root(
		async (ctx) => {
			const above = withTicks(await ctx.get(Workspace, { workspace: project }), "move")!;
			await above.archiveWorkspace({ workspace: session, archived: true }, ctx);
		},
		context,
		{ principal: user },
	);
	await assert.rejects(scope(user));
	await assert.rejects(scope(worker));
});
