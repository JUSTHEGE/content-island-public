import { mediaPath } from "../media";
import { command } from "../video-workbench/media";
import type { Span } from "../video-workbench/timeline";
import type { Asset, Utterance } from "../video-workbench/types";

const MAX_EDGE = 0.5;
const SPEECH_GUARD = 0.01;
export type BoundaryAdjustment = {
  editIndex: number;
  originalStart: number;
  originalEnd: number;
  start: number;
  end: number;
};

// Treat the complete utterance AND word envelope as speech. Missing/invalid
// timestamps are not evidence of silence; in that case leave the edit alone.
export function protectedSpeech(span: Span, utterances: Utterance[]) {
  const ranges = utterances.map((u) => ({
    start: Math.min(u.start, ...(u.words || []).map((w) => w.start)),
    end: Math.max(u.end, ...(u.words || []).map((w) => w.end)),
  }));
  if (ranges.some((r) => !Number.isFinite(r.start) || !Number.isFinite(r.end) || r.end <= r.start))
    return null;
  const inside = ranges.filter((r) => r.end > span.start && r.start < span.end);
  return inside.length
    ? { start: Math.min(...inside.map((r) => r.start)), end: Math.max(...inside.map((r) => r.end)) }
    : null;
}

export function trimSceneEdges(span: Span, utterances: Utterance[], cuts: number[]): Span {
  // Automatic mixcut currently uses synchronous picture and speech. Never
  // apply audio timestamps to a different camera/offset.
  if (span.assetId !== span.videoAssetId || span.offset !== 0) return { ...span };
  const speech = protectedSpeech(span, utterances);
  if (!speech) return { ...span };
  const valid = cuts.filter(Number.isFinite).sort((a, b) => a - b);
  const start = valid.filter((t) => t > span.start && t - span.start <= MAX_EDGE && t <= speech.start - SPEECH_GUARD).at(-1) ?? span.start;
  const end = valid.find((t) => t < span.end && span.end - t <= MAX_EDGE && t >= speech.end + SPEECH_GUARD) ?? span.end;
  return { ...span, start, end };
}

export async function sceneCuts(key: string, start: number, end: number) {
  const result = await command("ffmpeg", [
    "-nostdin", "-hide_banner", "-v", "info", "-threads", "1",
    // Keep timestamps on the source timeline (normalized to its start_time).
    // Adding the requested seek back to rounded relative PTS can shift a cut.
    "-copyts", "-start_at_zero",
    // Bound input decoding, not just output duration: select may otherwise
    // decode until the next distant scene to produce another output frame.
    "-ss", String(start), "-t", String(end - start), "-i", mediaPath(key),
    "-an", "-filter_threads", "1", "-vf",
    "scale=240:-2,select='gt(scene,0.25)',metadata=print:key=lavfi.scene_score",
    "-f", "null", "-",
  ], 60000);
  return [...result.stderr.matchAll(/pts_time:([\d.]+)/g)]
    .map((m) => Number(m[1]))
    .filter((t) => t > start && t < end);
}

export async function refineMixcutBoundaries(spans: Span[], assets: Asset[]) {
  const byId = new Map(assets.map((a) => [a.id, a]));
  const refined: Span[] = [], adjustments: BoundaryAdjustment[] = [];
  let cursor = 0;
  for (const span of spans) {
    const a = byId.get(span.assetId)!;
    const speech = protectedSpeech(span, a.utterances);
    const cuts: number[] = [];
    if (speech && span.assetId === span.videoAssetId && span.offset === 0) {
      const windows: [number, number][] = [];
      if (speech.start > span.start + SPEECH_GUARD)
        windows.push([Math.max(0, span.start - 0.1), Math.min(a.duration!, span.start + MAX_EDGE + 0.1)]);
      if (speech.end < span.end - SPEECH_GUARD)
        windows.push([Math.max(0, span.end - MAX_EDGE - 0.1), Math.min(a.duration!, span.end + 0.1)]);
      for (const [start, end] of windows) cuts.push(...await sceneCuts(a.object_key, start, end));
    }
    const next = trimSceneEdges(span, a.utterances, cuts);
    next.timelineStart = cursor;
    cursor += next.end - next.start;
    if (next.start !== span.start || next.end !== span.end)
      adjustments.push({ editIndex: span.editIndex, originalStart: span.start, originalEnd: span.end, start: next.start, end: next.end });
    refined.push(next);
  }
  return { spans: refined, adjustments };
}
