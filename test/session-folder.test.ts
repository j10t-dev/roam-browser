import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { NodeExecutionEnv } from "@earendil-works/pi-roam/v1/server";
import { saveInFolder } from "../session-folder.ts";

async function session(t: TestContext) {
	const root = await mkdtemp(join(tmpdir(), "pi-roam-browser-save-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const folder = join(root, "session");
	await mkdir(folder);
	const file = join(root, "came from the browser");
	// Larger than one piece of it.
	const bytes = Buffer.alloc(2_500_000, "solid ");
	await writeFile(file, bytes);
	const env = new NodeExecutionEnv({ cwd: root });
	return { root, folder, file, bytes, save: (name: string) => saveInFolder(env, folder, { name, file }, context) };
}

it("GIVEN a session's folder THEN the file lands whole in its downloads folder, and can't be run", async (t) => {
	const { folder, bytes, save } = await session(t);
	const path = await save("part.stl");
	assert.equal(path, join(folder, "downloads", "part.stl"));
	assert.ok((await readFile(path)).equals(bytes));
	assert.equal((await stat(path)).mode & 0o111, 0);
	assert.deepEqual(await readdir(join(folder, "downloads")), ["part.stl"]);
});

it("GIVEN files of that name are there, also two at once THEN none is overwritten", async (t) => {
	const { folder, save } = await session(t);
	await mkdir(join(folder, "downloads"));
	await writeFile(join(folder, "downloads", "part.stl"), "mine");
	await symlink("nowhere", join(folder, "downloads", "part (2).stl"));
	const paths = await Promise.all([save("part.stl"), save("part.stl")]);
	assert.deepEqual(paths.sort(), [
		join(folder, "downloads", "part (3).stl"),
		join(folder, "downloads", "part (4).stl"),
	]);
	assert.equal(await readFile(join(folder, "downloads", "part.stl"), "utf8"), "mine");
});

it("GIVEN downloads is a link to another folder THEN the file lands there, and the path says where that is", async (t) => {
	const { root, folder, save } = await session(t);
	await mkdir(join(root, "not-backed-up"));
	await symlink(join(root, "not-backed-up"), join(folder, "downloads"));
	assert.equal(await save("part.stl"), join(root, "not-backed-up", "part.stl"));
});

it("GIVEN the folder can't be written THEN it says so and leaves nothing behind", async (t) => {
	const { folder, save } = await session(t);
	await writeFile(join(folder, "downloads"), "a file, not a folder");
	await assert.rejects(save("part.stl"), /^Error: The file could not be saved in .*downloads: /);
	assert.deepEqual(await readdir(folder), ["downloads"]);
});

it("GIVEN one machine that doesn't answer WHEN a file is saved on another THEN it doesn't wait for the first", async (t) => {
	const { root, file, folder, save } = await session(t);
	const silent = new NodeExecutionEnv({ cwd: root });
	silent.fileInfo = () => new Promise(() => {});
	void saveInFolder(silent, folder, { name: "stuck.stl", file }, context);
	assert.equal(await save("part.stl"), join(folder, "downloads", "part.stl"));
});
