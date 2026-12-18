import type { Asset, Edit } from "./types";
export type Span = {
  editIndex: number;
  assetId: string;
  videoAssetId: string;
  start: number;
  end: number;
  offset: number;
  timelineStart: number;
};
export function timeline(
  edits: Edit[],
  assets: Asset[],
  trimPauses: boolean,
): Span[] {
  const byId = new Map(assets.map((a) => [a.id, a]));
  const spans: Span[] = [];
  let cursor = 0;
  for (const [editIndex, e] of edits.entries()) {
    const utterances = byId.get(e.assetId)!.utterances;
    let ranges = [{ start: e.in, end: e.out }];
    if (trimPauses && utterances.length) {
      const gaps: { start: number; end: number }[] = [];
      for (let i = 1; i < utterances.length; i++) {
        const start = utterances[i - 1].end + 0.12,
          end = utterances[i].start - 0.12;
        if (end - start > 0.45 && start >= e.in && end <= e.out)
          gaps.push({ start, end });
      }
      for (const gap of gaps)
        ranges = ranges.flatMap((r) =>
          gap.end <= r.start || gap.start >= r.end
            ? [r]
            : [
                { start: r.start, end: Math.max(r.start, gap.start) },
                { start: Math.min(r.end, gap.end), end: r.end },
              ].filter((v) => v.end - v.start > 0.08),
        );
    }
    for (const r of ranges) {
      spans.push({
        editIndex,
        assetId: e.assetId,
        videoAssetId: e.videoAssetId || e.assetId,
        ...r,
        offset: e.offset || 0,
        timelineStart: cursor,
      });
      cursor += r.end - r.start;
    }
  }
  return spans;
}

export function timelinePosition(spans: Span[], position: number) {
  const duration = spans.reduce(
    (n, s) => Math.max(n, s.timelineStart + s.end - s.start),
    0,
  );
  const at = Math.max(0, Math.min(position, Math.max(0, duration - 0.001)));
  const index = spans.findIndex(
    (s) => at < s.timelineStart + s.end - s.start - 1e-7,
  );
  const span = spans[index];
  return span
    ? {
        span,
        index,
        sourceTime: span.start + Math.max(0, at - span.timelineStart),
        duration,
      }
    : null;
}
export function trimEdit(
  edit: Edit,
  edge: "in" | "out",
  value: number,
  assets: Asset[],
): Edit {
  const audio = assets.find((a) => a.id === edit.assetId);
  const video = assets.find(
    (a) => a.id === (edit.videoAssetId || edit.assetId),
  );
  const offset = edit.offset || 0;
  const min = Math.max(0, -offset);
  const max = Math.min(
    audio?.duration || edit.out,
    (video?.duration || edit.out) - offset,
  );
  const rounded = Math.round(value * 100) / 100;
  return edge === "in"
    ? { ...edit, in: Math.max(min, Math.min(edit.out - 0.15, rounded)) }
    : { ...edit, out: Math.min(max, Math.max(edit.in + 0.15, rounded)) };
}
export function moveEdit(edits: Edit[], from: number, to: number) {
  const result = [...edits];
  if (from < 0 || from >= edits.length || to < 0 || to >= edits.length)
    return result;
  const [item] = result.splice(from, 1);
  result.splice(to, 0, item);
  return result;
}
