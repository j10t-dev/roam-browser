// What a download may be called and may be. A file comes from a stranger: nothing here opens, runs or unpacks it.

import { type FileHandle, open } from "node:fs/promises";

const models = "stl 3mf obj step stp iges igs amf ply f3d f3z fcstd scad dxf dwg gltf glb mtl";
const pictures = "png jpg jpeg webp gif bmp tif tiff svg";
const texts = "pdf txt md csv";
const savedTypes = new Set(`${models} ${pictures} ${texts}`.split(" "));
/** Files that come along in a zip and are no program, whatever their name ends with. */
const companions = /^(licen[cs]e|readme|copying|\.ds_store|thumbs\.db)$/i;

const nameLimit = 200;

/** `suggested`, a name a site gave, as a plain file name: no folders, no hidden characters, not hidden, not too long. */
export function cleanName(suggested: string): string {
	const last = suggested.split(/[\\/]/).at(-1) ?? "";
	// Cut before anything else looks at it: a name of a whole megabyte would hold up Roam.
	const short = last.length > nameLimit ? last.slice(0, nameLimit - 20) + last.slice(-20) : last;
	const plain = short
		.normalize("NFC")
		.replace(/[\p{C}<>:"|?*]/gu, "")
		.replace(/^[\s.-]+|[\s.]+$/g, "");
	if (plain === "") return "download";
	const ending = /\.[a-z0-9]{1,10}$/i.exec(plain)?.[0] ?? "";
	let stem = plain.slice(0, plain.length - ending.length);
	while (Buffer.byteLength(stem + ending) > nameLimit) stem = [...stem].slice(0, -1).join("");
	return stem + ending;
}

/** Why a file called `name` is not saved; nothing where it may be. */
export function refusedType(name: string): string | undefined {
	const type = typeOf(name);
	if (type === "zip" || savedTypes.has(type)) return undefined;
	if (type === "gcode" || type === "bgcode")
		return `${name} is sliced for somebody's printer, so it was not saved. Take the model itself: STL, 3MF or STEP.`;
	return `${name} is not a model, picture, PDF, text file or zip. It could be a program, so it was not saved.`;
}

/** Why the zip at `path`, called `name`, is not saved, by the names of the files in it; nothing where it may be. */
export async function refusedZip(name: string, path: string): Promise<string | undefined> {
	const file = await open(path);
	try {
		const names = await namesInZip(file);
		if (names === undefined) return `What is inside ${name} could not be checked, so it was not saved.`;
		const odd = names.find((entry) => !companions.test(entry) && !savedTypes.has(typeOf(entry)));
		return odd === undefined
			? undefined
			: `${name} holds ${cleanName(odd)}, which could be a program, so it was not saved.`;
	} finally {
		await file.close();
	}
}

/** Whether `name` is a zip's, whose contents `refusedZip` has to check. */
export function isZip(name: string): boolean {
	return typeOf(name) === "zip";
}

function typeOf(name: string): string {
	return /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? "";
}

const endMark = Buffer.from([0x50, 0x4b, 5, 6]);
const endSize = 22;
const entrySize = 46;
// More names than this is no set of models, and reading them all would take memory.
const listLimit = 10_000_000;

/**
 * The names of the files a zip lists, without their folders; nothing for what is no whole, ordinary zip. Programs that
 * unpack one differ in where they look for the list and for a name, so anything they could read differently is refused.
 */
async function namesInZip(file: FileHandle): Promise<string[] | undefined> {
	const { size } = await file.stat();
	// The list's place is at the end, before a comment of at most 65535 bytes.
	const tail = await read(file, Math.max(0, size - endSize - 0xffff), Math.min(size, endSize + 0xffff));
	const end = tail.lastIndexOf(endMark);
	if (end < 0 || tail.length - end < endSize) return undefined;
	const count = tail.readUInt16LE(end + 10);
	const length = tail.readUInt32LE(end + 12);
	const start = tail.readUInt32LE(end + 16);
	const endsWithComment = end + endSize + tail.readUInt16LE(end + 20) === tail.length;
	const listEndsHere = start + length === size - tail.length + end;
	if (length > listLimit || !endsWithComment || !listEndsHere) return undefined;
	const list = await read(file, start, length);
	const paths: string[] = [];
	let entries = 0;
	let at = 0;
	while (at + entrySize <= list.length && list.readUInt32LE(at) === 0x02014b50) {
		const nameEnd = at + entrySize + list.readUInt16LE(at + 28);
		const extraEnd = nameEnd + list.readUInt16LE(at + 30);
		paths.push(list.toString("utf8", at + entrySize, nameEnd), ...secondNames(list.subarray(nameEnd, extraEnd)));
		entries++;
		at = extraEnd + list.readUInt16LE(at + 32);
	}
	if (at !== list.length || entries !== count || paths.some((path) => /\p{Cc}/u.test(path))) return undefined;
	const files = paths.filter((path) => !path.endsWith("/"));
	return files.map((path) => path.split(/[\\/]/).at(-1)!);
}

/** The names in an entry's extra fields that a program may use instead of its first one. */
function secondNames(extra: Buffer): string[] {
	const names: string[] = [];
	for (let at = 0; at + 4 <= extra.length; at += 4 + extra.readUInt16LE(at + 2)) {
		const fieldEnd = at + 4 + extra.readUInt16LE(at + 2);
		// After the field's head: a version and a checksum, five bytes.
		if (extra.readUInt16LE(at) === 0x7075) names.push(extra.toString("utf8", at + 9, fieldEnd));
	}
	return names;
}

async function read(file: FileHandle, position: number, length: number): Promise<Buffer> {
	const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, position);
	return buffer.subarray(0, bytesRead);
}
