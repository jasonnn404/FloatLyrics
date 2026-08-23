import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const {
  getLyrics,
  getActiveLyricIndex,
  parseLrc,
  selectBestLyricsCandidate
} = require("../.test-build/lyrics.js");
const {
  correctConservativeLyricDrift,
  getLyricSyncTrackKey
} = require("../.test-build/lyricTiming.js");

test("keeps the lyric timeline inactive during an instrumental intro", () => {
  const lines = [
    { timeMs: 19_360, text: "When I was young" },
    { timeMs: 23_960, text: "I grow up" }
  ];

  assert.equal(getActiveLyricIndex(lines, 0), -1);
  assert.equal(getActiveLyricIndex(lines, 19_359), -1);
  assert.equal(getActiveLyricIndex(lines, 19_360), 0);
});

test("prefers credible synced lyrics over a slightly better plain metadata match", () => {
  const query = {
    title: "Hopeless Romantic",
    artist: "Sarah Kang",
    durationMs: 272_000
  };
  const candidates = [
    {
      id: 1,
      trackName: "Hopeless Romantic",
      artistName: "Sarah Kang",
      duration: 272,
      plainLyrics: "When I was young\nI grow up"
    },
    {
      id: 2,
      trackName: "Hopeless Romantic",
      artistName: "Sarah Kang Music",
      duration: 272,
      syncedLyrics: "[00:19.36] When I was young\n[00:23.96] I grow up"
    }
  ];

  assert.equal(selectBestLyricsCandidate(query, candidates)?.id, 2);
});

test("rejects a synced candidate from a substantially different version", () => {
  const query = { title: "Test Song", artist: "Test Artist", durationMs: 200_000 };
  const candidates = [
    {
      id: 1,
      trackName: "Test Song",
      artistName: "Test Artist",
      duration: 200,
      plainLyrics: "Correct version"
    },
    {
      id: 2,
      trackName: "Test Song",
      artistName: "Test Artist",
      duration: 230,
      syncedLyrics: "[00:01.00]Wrong version"
    }
  ];

  assert.equal(selectBestLyricsCandidate(query, candidates)?.id, 1);
});

test("applies positive and negative standard LRC offsets", () => {
  assert.deepEqual(parseLrc("[offset:+750]\n[00:10.00] Later"), [
    { timeMs: 10_750, text: "Later" }
  ]);
  assert.deepEqual(parseLrc("[offset:-1250]\n[00:10.00] Earlier"), [
    { timeMs: 8750, text: "Earlier" }
  ]);
});

test("does not fabricate timestamps for plain lyrics", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => ({
    ok: true,
    status: 200,
    json: async () => String(input).includes("/api/search")
      ? []
      : {
          trackName: "Plain Song",
          artistName: "Test Artist",
          duration: 180,
          plainLyrics: "First line\nSecond line"
        }
  });

  try {
    assert.deepEqual(await getLyrics({
      title: "Plain Song",
      artist: "Test Artist",
      durationMs: 180_000
    }), []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("corrects small well-supported duration drift without moving the first vocal", () => {
  const lines = Array.from({ length: 12 }, (_, index) => ({
    timeMs: 20_000 + index * 18_000,
    text: `Line ${index + 1}`
  }));
  const corrected = correctConservativeLyricDrift(lines, 240_000, 243_000);

  assert.equal(corrected[0].timeMs, 20_000);
  assert.ok(corrected.at(-1).timeMs > lines.at(-1).timeMs);
  assert.equal(corrected.at(-1).timeMs, 220_700);
});

test("leaves sparse or substantially mismatched timelines untouched", () => {
  const sparse = [
    { timeMs: 20_000, text: "One" },
    { timeMs: 40_000, text: "Two" }
  ];

  assert.strictEqual(correctConservativeLyricDrift(sparse, 200_000, 203_000), sparse);
  const lines = Array.from({ length: 12 }, (_, index) => ({
    timeMs: 10_000 + index * 15_000,
    text: `Line ${index + 1}`
  }));
  assert.strictEqual(correctConservativeLyricDrift(lines, 200_000, 215_000), lines);
});

test("builds stable per-version keys for remembered manual sync", () => {
  assert.equal(
    getLyricSyncTrackKey("  Héllo  ", "ARTIST", 200_490),
    "héllo|artist|200"
  );
});
