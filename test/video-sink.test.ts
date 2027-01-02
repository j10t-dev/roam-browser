// What the pane draws of the packets that come. Node has no video decoder: this one draws whatever it is given.
// roam-test: runs alone (the sink looks for the decoder as it loads)
import assert from "node:assert/strict";
import { before, beforeEach, describe, it } from "node:test";
import { packChunks } from "../video.ts";

describe("the pane's video", () => {
	let drawn: number[] = [];
	let VideoSink: typeof import("../video-sink.ts").VideoSink;
	const chunk = (seq: number, key = false) => ({
		seq,
		key,
		revision: 1,
		width: 8,
		height: 8,
		data: Buffer.from([seq]),
	});

	before(async () => {
		class VideoDecoder {
			static isConfigSupported = async () => ({ supported: true });
			state = "unconfigured";
			decodeQueueSize = 0;
			configure() {
				this.state = "configured";
			}
			close() {
				this.state = "closed";
			}
			decode({ data }: { data: Uint8Array }) {
				drawn.push(data[0]!);
			}
		}
		class EncodedVideoChunk {
			readonly data: Uint8Array;
			constructor({ data }: { data: Uint8Array }) {
				this.data = data;
			}
		}
		Object.assign(globalThis, { VideoDecoder, EncodedVideoChunk });
		({ VideoSink } = await import("../video-sink.ts"));
	});
	beforeEach(() => {
		drawn = [];
	});

	for (const { given, packets, want } of [
		{ given: "packets in order", packets: [[chunk(1, true)], [chunk(2)], [chunk(3)]], want: [1, 2, 3] },
		{ given: "a packet that overtook another", packets: [[chunk(1, true)], [chunk(3)], [chunk(2)]], want: [1, 2, 3] },
		{
			given: "a whole picture after a gap, then nothing",
			packets: [[chunk(1, true)], [chunk(5, true)]],
			want: [1, 5],
		},
		{
			given: "a whole picture that overtook older packets",
			packets: [[chunk(1, true)], [chunk(4, true), chunk(5)], [chunk(2), chunk(3)]],
			want: [1, 4, 5],
		},
	])
		it(`GIVEN ${given} WHEN they come THEN the pane draws ${want.join(", ")}`, async () => {
			const sink = new VideoSink(() => assert.fail("It may not start over"));
			for (const packet of packets) sink.push(packChunks(packet));
			await new Promise((resolve) => setTimeout(resolve, 20));
			assert.deepEqual(drawn, want);
		});
});
