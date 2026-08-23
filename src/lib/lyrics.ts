import { correctConservativeLyricDrift } from "./lyricTiming";

export type LyricLine = {
  timeMs: number;
  text: string;
};

export type LyricsQuery = {
  title: string;
  artist: string;
  durationMs: number;
};

export type LrcLibResponse = {
  id?: number;
  trackName?: string;
  artistName?: string;
  duration?: number;
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
  instrumental?: boolean;
};

type CachedLyrics = {
  cachedAt: number;
  lines: LyricLine[];
};

type CachedLyricsIndexItem = {
  key: string;
  cachedAt: number;
};

const lyricsCachePrefix = "floatlyrics.lyrics.v2.";
const lyricsCacheIndexKey = `${lyricsCachePrefix}index`;
const maxCachedLyricsEntries = 80;

export async function getLyrics(query: LyricsQuery): Promise<LyricLine[]> {
  const cachedLyrics = readCachedLyrics(query);
  const params = new URLSearchParams({
    track_name: query.title,
    artist_name: query.artist,
    duration: String(Math.round(query.durationMs / 1000))
  });

  try {
    const response = await fetch(`https://lrclib.net/api/get?${params.toString()}`);
    let primaryCandidate: LrcLibResponse | null = null;

    if (response.ok) {
      primaryCandidate = (await response.json()) as LrcLibResponse;
    } else if (response.status !== 404) {
      throw new Error(`Lyrics lookup failed (${response.status}).`);
    }

    if (primaryCandidate?.instrumental) return [];

    const candidates = primaryCandidate ? [primaryCandidate] : [];
    if (!primaryCandidate?.syncedLyrics) {
      const searchParams = new URLSearchParams({
        track_name: query.title,
        artist_name: query.artist
      });

      try {
        const searchResponse = await fetch(
          `https://lrclib.net/api/search?${searchParams.toString()}`
        );
        if (searchResponse.ok) {
          const searchCandidates = (await searchResponse.json()) as LrcLibResponse[];
          if (Array.isArray(searchCandidates)) candidates.push(...searchCandidates);
        }
      } catch {
        // The exact result and local cache remain valid fallbacks.
      }
    }

    const data = selectBestLyricsCandidate(query, candidates);
    if (!data) return cachedLyrics ?? [];

    if (data.syncedLyrics) {
      const lines = correctConservativeLyricDrift(
        parseLrc(data.syncedLyrics),
        Math.round((data.duration ?? query.durationMs / 1000) * 1000),
        query.durationMs
      );
      writeCachedLyrics(query, lines);
      return lines;
    }

    // Plain text has no trustworthy relationship to playback time. Showing no
    // synced lyrics is better than inventing a cadence that drifts every line.
    return cachedLyrics ?? [];
  } catch (error) {
    if (cachedLyrics) return cachedLyrics;
    throw error;
  }
}

export function selectBestLyricsCandidate(
  query: LyricsQuery,
  candidates: LrcLibResponse[]
) {
  const ranked = candidates
    .filter((candidate) => (
      !candidate.instrumental &&
      Boolean(candidate.syncedLyrics || candidate.plainLyrics)
    ))
    .map((candidate, sourceIndex) => ({
      candidate,
      sourceIndex,
      metadataScore: getLyricsCandidateMetadataScore(query, candidate),
      hasSyncedLyrics: Boolean(candidate.syncedLyrics)
    }));

  if (ranked.length === 0) return null;
  const bestMetadataScore = Math.max(...ranked.map((candidate) => candidate.metadataScore));
  const metadataCompatibleCandidates = ranked.filter(
    (candidate) => candidate.metadataScore >= bestMetadataScore - 120
  );

  metadataCompatibleCandidates.sort((left, right) => (
    Number(right.hasSyncedLyrics) - Number(left.hasSyncedLyrics) ||
    right.metadataScore - left.metadataScore ||
    left.sourceIndex - right.sourceIndex
  ));

  return metadataCompatibleCandidates[0]?.candidate ?? null;
}

function getLyricsCandidateMetadataScore(query: LyricsQuery, candidate: LrcLibResponse) {
  const queryTitle = normalizeLookupText(query.title);
  const candidateTitle = normalizeLookupText(candidate.trackName ?? "");
  const queryArtist = normalizeLookupText(query.artist);
  const candidateArtist = normalizeLookupText(candidate.artistName ?? "");
  const titleScore = queryTitle === candidateTitle
    ? 420
    : candidateTitle.includes(queryTitle) || queryTitle.includes(candidateTitle)
      ? 240
      : getTokenOverlap(queryTitle, candidateTitle) * 190;
  const artistScore = queryArtist === candidateArtist
    ? 320
    : candidateArtist.includes(queryArtist) || queryArtist.includes(candidateArtist)
      ? 190
      : getTokenOverlap(queryArtist, candidateArtist) * 160;
  const queryDurationSeconds = query.durationMs / 1000;
  const durationDifference = Number.isFinite(candidate.duration)
    ? Math.abs((candidate.duration ?? 0) - queryDurationSeconds)
    : 10;
  const durationScore = Math.max(0, 260 - durationDifference * 45);

  return titleScore + artistScore + durationScore + (candidate.syncedLyrics ? 60 : 0);
}

function normalizeLookupText(value: string) {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function getTokenOverlap(left: string, right: string) {
  const leftTokens = new Set(left.split(" ").filter(Boolean));
  const rightTokens = new Set(right.split(" ").filter(Boolean));
  if (leftTokens.size === 0 || rightTokens.size === 0) return 0;
  const overlap = [...leftTokens].filter((token) => rightTokens.has(token)).length;
  return (2 * overlap) / (leftTokens.size + rightTokens.size);
}

export function getActiveLyricIndex(lines: LyricLine[], progressMs: number) {
  if (lines.length === 0) return 0;

  let low = 0;
  let high = lines.length - 1;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);

    if (lines[mid].timeMs <= progressMs) {
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return high;
}

export function formatTime(milliseconds: number) {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = String(totalSeconds % 60).padStart(2, "0");

  return `${minutes}:${seconds}`;
}

export function parseLrc(lrc: string): LyricLine[] {
  const lines: LyricLine[] = [];
  const offsetMatches = [...lrc.matchAll(/\[offset:\s*([+-]?\d+)\s*\]/giu)];
  const offsetMs = Number(offsetMatches.at(-1)?.[1] ?? 0);

  for (const rawLine of lrc.split("\n")) {
    const timestamps = [...rawLine.matchAll(/\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g)];
    if (timestamps.length === 0) continue;

    const text = rawLine.replace(/\[[^\]]+\]/g, "").trim();
    if (!text) continue;

    for (const timestamp of timestamps) {
      const minutes = Number(timestamp[1]);
      const seconds = Number(timestamp[2]);
      const fraction = timestamp[3] ?? "0";
      const milliseconds = Number(fraction.padEnd(3, "0"));

      lines.push({
        timeMs: Math.max(0, minutes * 60_000 + seconds * 1000 + milliseconds + offsetMs),
        text
      });
    }
  }

  return lines.sort((a, b) => a.timeMs - b.timeMs);
}

function readCachedLyrics(query: LyricsQuery) {
  const rawEntry = safeLocalStorageGet(getLyricsCacheKey(query));
  if (!rawEntry) return null;

  try {
    const entry = JSON.parse(rawEntry) as CachedLyrics;
    if (!Array.isArray(entry.lines)) return null;

    const lines = entry.lines.filter(
      (line) => Number.isFinite(line.timeMs) && typeof line.text === "string" && line.text
    );

    return lines.length > 0 ? lines : null;
  } catch {
    return null;
  }
}

function writeCachedLyrics(query: LyricsQuery, lines: LyricLine[]) {
  if (lines.length === 0) return;

  const key = getLyricsCacheKey(query);
  const cachedAt = Date.now();
  const entry: CachedLyrics = { cachedAt, lines };

  try {
    localStorage.setItem(key, JSON.stringify(entry));
    updateLyricsCacheIndex(key, cachedAt);
  } catch {
    // Cache failures should never block live lyrics.
  }
}

function updateLyricsCacheIndex(key: string, cachedAt: number) {
  const rawIndex = safeLocalStorageGet(lyricsCacheIndexKey);
  const index = parseLyricsCacheIndex(rawIndex)
    .filter((item) => item.key !== key)
    .concat({ key, cachedAt })
    .sort((a, b) => b.cachedAt - a.cachedAt);

  for (const staleItem of index.slice(maxCachedLyricsEntries)) {
    localStorage.removeItem(staleItem.key);
  }

  localStorage.setItem(lyricsCacheIndexKey, JSON.stringify(index.slice(0, maxCachedLyricsEntries)));
}

function parseLyricsCacheIndex(rawIndex: string | null): CachedLyricsIndexItem[] {
  if (!rawIndex) return [];

  try {
    const index = JSON.parse(rawIndex) as CachedLyricsIndexItem[];

    return Array.isArray(index)
      ? index.filter((item) => typeof item.key === "string" && Number.isFinite(item.cachedAt))
      : [];
  } catch {
    return [];
  }
}

function getLyricsCacheKey(query: LyricsQuery) {
  const durationSeconds = Math.round(query.durationMs / 1000);
  const normalizedQuery = [
    normalizeCachePart(query.title),
    normalizeCachePart(query.artist),
    String(durationSeconds)
  ].join("|");

  return `${lyricsCachePrefix}${encodeURIComponent(normalizedQuery)}`;
}

function normalizeCachePart(value: string) {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function safeLocalStorageGet(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
