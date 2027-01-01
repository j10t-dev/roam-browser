import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { cleanName, refusedType, refusedZip } from "../download-rules.ts";
import { zipOf } from "./zip-of.ts";

describe("cleanName", () => {
	for (const [suggested, expected] of [
		["Finger splint v2.stl", "Finger splint v2.stl"],
		["../../.ssh/authorized_keys", "authorized_keys"],
		["C:\\Users\\me\\part.step", "part.step"],
		["-rf.stl", "rf.stl"],
		[".bashrc", "bashrc"],
		["model\u202elts.exe", "modellts.exe"],
		['a\n\tb<>:"|?*.3mf', "ab.3mf"],
		["Großer Würfel №5.obj", "Großer Würfel №5.obj"],
		["...", "download"],
		["", "download"],
	])
		it(`GIVEN a site suggests ${JSON.stringify(suggested)} THEN the file is called ${JSON.stringify(expected)}`, () => {
			assert.equal(cleanName(suggested!), expected);
		});

	it("GIVEN a very long name THEN it is cut to fit a file system and keeps its ending", () => {
		const name = cleanName(`${"ü".repeat(400)}.stl`);
		assert.ok(Buffer.byteLength(name) <= 200);
		assert.match(name, /ü\.stl$/);
	});

	it("GIVEN a name made to be slow to clean THEN it takes no time that holds up Roam", () => {
		const started = performance.now();
		for (const name of ["x".repeat(65_000), ". ".repeat(32_000), "ü".repeat(65_000)]) cleanName(`${name}.exe`);
		assert.ok(performance.now() - started < 200);
	});
});

describe("refusedType", () => {
	for (const name of ["a.stl", "a.STL", "a.3mf", "a.step", "a.obj", "a.jpg", "a.pdf", "a.zip", "a.txt"])
		it(`GIVEN ${name} THEN it may be saved`, () => assert.equal(refusedType(name), undefined));
	for (const name of ["a.exe", "a.sh", "a.stl.exe", "a.py", "a.html", "a.desktop", "a.7z", "run", "a."])
		it(`GIVEN ${name} THEN it is refused, and the reason names it`, () => {
			assert.equal(
				refusedType(name),
				`${name} is not a model, picture, PDF, text file or zip. It could be a program, so it was not saved.`,
			);
		});
	it("GIVEN a file sliced for a printer THEN it is refused, and the reason says what to take instead", () => {
		for (const name of ["a.gcode", "a.bgcode"])
			assert.equal(
				refusedType(name),
				`${name} is sliced for somebody's printer, so it was not saved. Take the model itself: STL, 3MF or STEP.`,
			);
	});
});

describe("refusedZip", () => {
	async function check(t: TestContext, bytes: Buffer) {
		const folder = await mkdtemp(join(tmpdir(), "pi-roam-browser-zip-"));
		t.after(() => rm(folder, { recursive: true, force: true }));
		await writeFile(join(folder, "file"), bytes);
		return refusedZip("parts.zip", join(folder, "file"));
	}
	it("GIVEN a zip of models, pictures and a licence THEN it may be saved", async (t) => {
		const names = ["files/", "files/a.stl", "images/a.png", "LICENSE.txt", "README", "__MACOSX/._a.stl", ".DS_Store"];
		assert.equal(await check(t, zipOf(names)), undefined);
	});
	it("GIVEN a zip with a program among the models THEN it is refused, and the reason names the program", async (t) => {
		assert.equal(
			await check(t, zipOf(["a.stl", "tools/setup.exe"])),
			"parts.zip holds setup.exe, which could be a program, so it was not saved.",
		);
	});
	it("GIVEN a zip inside the zip THEN it is refused, because nobody looked inside", async (t) => {
		assert.match((await check(t, zipOf(["more.zip"])))!, /holds more\.zip/);
	});
	it("GIVEN a file with a second, harmful name THEN the zip is refused", async (t) => {
		assert.match((await check(t, zipOf(["a.stl"], "evil.exe")))!, /holds evil\.exe/);
		assert.equal(await check(t, zipOf(["a.stl"], "ä.stl")), undefined);
	});
	for (const [what, bytes] of [
		["a name with a hidden character", zipOf(["evil.exe\0.stl"])],
		[
			"a second list of files behind the one it points to",
			(() => {
				const [shown, hidden] = [zipOf(["a.stl"]), zipOf(["evil.exe"])];
				return Buffer.concat([shown.subarray(0, -22), hidden.subarray(0, -22), shown.subarray(-22)]);
			})(),
		],
		["something after its end", Buffer.concat([zipOf(["a.stl"]), Buffer.from("more")])],
		["something else called .zip", Buffer.from("MZ not a zip at all")],
		["a zip that was cut short", zipOf(["a.stl"]).subarray(0, 60)],
		[
			"a zip that lists fewer files than it says",
			(() => {
				const zip = zipOf(["a.stl"]);
				zip.writeUInt16LE(2, zip.length - 12);
				return zip;
			})(),
		],
	] as const)
		it(`GIVEN ${what} THEN it is refused, because its contents can't be checked`, async (t) => {
			assert.equal(await check(t, bytes), "What is inside parts.zip could not be checked, so it was not saved.");
		});
});
