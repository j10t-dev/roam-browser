/**
 * The bytes of a zip that holds empty files of these names, as a site would pack them. `unicode` is the second name
 * some programs write beside the first, and others then use instead.
 */
export function zipOf(names: readonly string[], unicode?: string): Buffer {
	const extra = unicode === undefined ? Buffer.alloc(0) : Buffer.concat([Buffer.alloc(9), Buffer.from(unicode)]);
	if (unicode !== undefined) {
		extra.writeUInt16LE(0x7075, 0);
		extra.writeUInt16LE(extra.length - 4, 2);
		extra.writeUInt8(1, 4);
	}
	const local: Buffer[] = [];
	const listed: Buffer[] = [];
	let offset = 0;
	for (const name of names) {
		const bytes = Buffer.from(name);
		const file = Buffer.alloc(30);
		file.writeUInt32LE(0x04034b50, 0);
		file.writeUInt16LE(bytes.length, 26);
		const entry = Buffer.alloc(46);
		entry.writeUInt32LE(0x02014b50, 0);
		entry.writeUInt16LE(bytes.length, 28);
		entry.writeUInt16LE(extra.length, 30);
		entry.writeUInt32LE(offset, 42);
		local.push(file, bytes);
		listed.push(entry, bytes, extra);
		offset += file.length + bytes.length;
	}
	const list = Buffer.concat(listed);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(names.length, 8);
	end.writeUInt16LE(names.length, 10);
	end.writeUInt32LE(list.length, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...local, list, end]);
}
