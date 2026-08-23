export type TimedLyricLine = {
  timeMs: number;
  text: string;
};

const minimumLinesForDriftCorrection = 12;
const minimumDurationDeltaMs = 1500;
const maximumDurationDeltaMs = 5000;
const maximumDurationRatioDelta = 0.015;
const maximumOutroWithoutLyricsMs = 30_000;

export function correctConservativeLyricDrift<T extends TimedLyricLine>(
  lines: T[],
  sourceDurationMs: number,
  playbackDurationMs: number
): T[] {
  if (
    lines.length < minimumLinesForDriftCorrection ||
    sourceDurationMs <= 60_000 ||
    playbackDurationMs <= 60_000
  ) return lines;

  const durationDeltaMs = playbackDurationMs - sourceDurationMs;
  const durationRatioDelta = Math.abs(durationDeltaMs) / sourceDurationMs;
  if (
    Math.abs(durationDeltaMs) < minimumDurationDeltaMs ||
    Math.abs(durationDeltaMs) > maximumDurationDeltaMs ||
    durationRatioDelta > maximumDurationRatioDelta
  ) return lines;

  const firstTimeMs = lines[0]?.timeMs ?? 0;
  const lastTimeMs = lines.at(-1)?.timeMs ?? 0;
  if (
    firstTimeMs < 0 ||
    lastTimeMs <= firstTimeMs ||
    sourceDurationMs - lastTimeMs > maximumOutroWithoutLyricsMs
  ) return lines;

  const sourceVocalSpanMs = sourceDurationMs - firstTimeMs;
  const playbackVocalSpanMs = playbackDurationMs - firstTimeMs;
  if (sourceVocalSpanMs <= 0 || playbackVocalSpanMs <= 0) return lines;

  const scale = playbackVocalSpanMs / sourceVocalSpanMs;
  if (!Number.isFinite(scale)) return lines;

  return lines.map((line) => ({
    ...line,
    timeMs: Math.max(0, Math.round(firstTimeMs + (line.timeMs - firstTimeMs) * scale))
  }));
}

export function getLyricSyncTrackKey(
  title: string,
  artist: string,
  durationMs: number
) {
  return [title, artist, Math.round(durationMs / 1000)]
    .map((value) => String(value).normalize("NFKC").toLowerCase().trim())
    .join("|");
}
