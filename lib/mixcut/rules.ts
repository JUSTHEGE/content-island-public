import { z } from "zod";
import { VideoError, type Utterance } from "../video-workbench/types";
export const CHUNK = 8 * 1024 ** 2;
export const MAX_BATCH_BYTES = 3 * 1024 ** 3;
export const MAX_FILE_BYTES = 512 * 1024 ** 2;
export const MAX_FILES = 60;
export const ASR_VERSION = "seedasr-2-standard-mixcut-v1";
export const createSchema = z
  .object({
    requestId: z.string().uuid(),
    name: z.string().trim().min(1).max(100),
    brief: z.string().max(2000).default(""),
    retention: z.enum(["transcript", "none"]).default("transcript"),
  })
  .strict();
export const optionsSchema = z
  .object({
    count: z.number().int().min(1).max(40),
    target: z.number().int().min(30).max(120).default(60),
    aspect: z.enum(["9:16", "16:9", "1:1"]).default("9:16"),
    resolution: z.enum(["720", "1080"]).default("1080"),
  })
  .strict();
export type Options = z.infer<typeof optionsSchema>;
export const PLACEMENT_VERSION = "visual-placement-v1";
export type Placement = {
  kind: "opening" | "body" | "review" | "exclude";
  by: "vision" | "manual" | "unmarked";
  reason: string;
  version: string;
};
export type Candidate = {
  id: string;
  assetId: string;
  hash: string;
  name: string;
  start: number;
  end: number;
  text: string;
  role: string;
  warnings: string[];
  placement?: Placement;
  visualStart?: number;
  visualEnd?: number;
};
export type Cut = { title: string; clips: Candidate[]; warnings: string[] };
export function placementKind(c: Candidate) {
  return c.placement?.version === PLACEMENT_VERSION
    ? c.placement.kind
    : "review";
}
export function usableCandidate(c: Candidate) {
  return ["opening", "body"].includes(placementKind(c));
}
export function validatePlacement(clips: Candidate[]) {
  if (clips.some((c) => !usableCandidate(c)))
    throw new VideoError("片段画面用途待确认或已排除，请先确认前贴/正文");
  if (clips.some((c, i) => placementKind(c) === "opening" && i !== 0))
    throw new VideoError(
      "前贴只能出现在开头，每条最多一段，不能插入中段或结尾",
    );
}
export function countRange(n: number) {
  return {
    min: n === 4 ? 1 : n > 4 ? Math.ceil(n / 3) : 0,
    max: n >= 4 ? Math.floor((n * 2) / 3) : 0,
  };
}
export function textKey(s: string) {
  return s.replace(/[\s\p{P}\p{S}]/gu, "").toLowerCase();
}
export function similarity(a: string, b: string) {
  const grams = (s: string) =>
    new Set(
      Array.from({ length: Math.max(0, s.length - 2) }, (_, i) =>
        s.slice(i, i + 3),
      ),
    );
  const x = grams(textKey(a)),
    y = grams(textKey(b));
  if (!x.size || !y.size) return textKey(a) === textKey(b) ? 1 : 0;
  return [...x].filter((g) => y.has(g)).length / Math.min(x.size, y.size);
}
// An ASR boundary is a proposal, never a guaranteed phoneme boundary. Use gaps
// outside every neighbouring spoken word, then flag boundaries with no margin.
export function speechBounds(
  utterances: Utterance[],
  from: number,
  to: number,
  duration: number,
  quiet: { start: number; end: number }[] = [],
) {
  const first = utterances[from],
    last = utterances[to];
  if (!first || !last || to < from) throw new VideoError("语句区间无效");
  const start = first.words?.[0]?.start ?? first.start,
    end = last.words?.at(-1)?.end ?? last.end;
  const prev = from ? utterances[from - 1].end : 0,
    next = utterances[to + 1]?.start ?? duration;
  const left = Math.max(0, Math.min(start, prev)),
    right = Math.min(duration, Math.max(end, next));
  let a = Math.max(left, start - 0.15),
    b = Math.min(right, end + 0.22);
  const before = quiet.filter((q) => q.end <= start && q.end >= left).at(-1);
  const after = quiet.find((q) => q.start >= end && q.start <= right);
  if (before) a = Math.max(a, Math.min(start, (before.start + before.end) / 2));
  if (after) b = Math.min(b, Math.max(end, (after.start + after.end) / 2));
  const warnings: string[] = [];
  if (start - a < 0.06 || b - end < 0.08)
    warnings.push("切点附近语音连续，请试听句首尾");
  if (!first.words?.length || !last.words?.length)
    warnings.push("仅有句级时间点，请核对切点");
  if (/^(但是|而且|然后|所以|这个|它)/.test(first.text))
    warnings.push("片段可能依赖前文，请核对语义");
  if (/(因为|所以|但是|以及|的|然后)[，,、\s]*$/.test(last.text))
    warnings.push("句尾可能未说完");
  return { start: a, end: b, warnings };
}
export function isCta(c: Candidate) {
  return (
    c.role === "行动引导" ||
    /报(?:名|班)|(?:买|听|错过|点击|领取).{0,5}(?:这个班|保命班|保明班|保名班|直播间)|优惠名额|名额.{0,6}(?:有限|不多|没)|我在课堂上等|给我一次机会/.test(
      c.text,
    )
  );
}
export function courseHours(c: Candidate) {
  // Course duration is distinct from a practice time or one lesson's duration.
  return new Set(
    [
      ...c.text.matchAll(
        /(\d+(?:\.\d+)?)\s*(?:个)?小时.{0,6}(?:课程|精华课|直播课)/g,
      ),
    ].map((m) => m[1]),
  );
}
export function conflictingClaims(clips: Candidate[]) {
  const values = clips.map(courseHours).filter((s) => s.size);
  return values.some((a, i) =>
    values.slice(i + 1).some((b) => ![...a].some((n) => b.has(n))),
  );
}
/** Cosmetic title repair only. Never alters the chosen speech or its timing. */
export function compactMixTitle(value: unknown): unknown {
  if (typeof value !== "string") return value;
  // Preserve existing valid titles verbatim, including cached audit inputs.
  if (value.length <= 48) return value;
  const clean = value.replace(/\s+/g, " ").trim();
  if (clean.length <= 48) return clean;
  let prefix = "";
  for (const char of clean) {
    if (prefix.length + char.length > 48) break;
    prefix += char;
  }
  const clause = prefix.split(/[，。！？；：,.!?;:]/u)[0].trim();
  return clause.length >= 6 ? clause : prefix.replace(/[，。！？；：,.!?;:、\s]+$/u, "");
}

export function automaticMixTitle(clips: Candidate[], index: number, otherTeachers: string[]) {
  const promotion = /双(?:十[一二]|11|12)|618|限时|大促|优惠|特价|到手价|低至|原价|赠送|送给|[￥¥]|[0-9零〇一二两三四五六七八九十百千万]+(?:\.\d+)?\s*(?:元|块(?:钱)?|折)/u;
  const title = clips
    .filter((clip) => !isCta(clip) && !promotion.test(clip.text))
    .flatMap((clip) => clip.text.split(/[，。！？；：,.!?;:\n]/u))
    .map((clause) => clause.trim().replace(/\s+/g, " "))
    .find((clause) => clause.length >= 6 && clause.length <= 20 &&
      !otherTeachers.some((name) => name && clause.includes(name)));
  return `${title || "口播混剪"} ${String(index + 1).padStart(2, "0")}`;
}

export function validateCuts(
  raw: unknown,
  candidates: Candidate[],
  options: Options,
  n: number,
  history: Cut[] = [],
): Cut[] {
  const bounds = countRange(n);
  if (options.count < bounds.min || options.count > bounds.max || !bounds.max)
    throw new VideoError(
      `当前 ${n} 条有效素材，可生成 ${bounds.min}–${bounds.max} 条`,
    );
  const input = z
    .object({
      videos: z
        .array(
          z.object({
            title: z.string().min(1).max(48),
            segmentIds: z.array(z.string()).min(4).max(6),
          }),
        )
        .length(options.count),
    })
    .parse(raw);
  const byId = new Map(candidates.map((c) => [c.id, c]));
  const result: Cut[] = [];
  for (const row of input.videos) {
    const clips = row.segmentIds.map((id) => {
      const c = byId.get(id);
      if (!c) throw new VideoError("混剪方案引用了不存在的原话");
      return c;
    });
    if (new Set(row.segmentIds).size !== clips.length)
      throw new VideoError("同一成片不能重复使用片段");
    validatePlacement(clips);
    const duration = clips.reduce((s, c) => s + c.end - c.start, 0),
      sources = new Map<string, number>();
    for (const c of clips)
      sources.set(c.hash, (sources.get(c.hash) || 0) + c.end - c.start);
    if (
      sources.size < 4 ||
      [...sources.values()].some((s) => s / duration > 0.30001)
    )
      throw new VideoError("每条成片需至少四个来源，单一来源不超过 30%");
    if (duration < options.target * 0.83 || duration > options.target * 1.22)
      throw new VideoError(
        "完整语句组合超出目标时长范围，请调整时长或补充素材",
      );
    if (conflictingClaims(clips))
      throw new VideoError("方案混用了不同课程时长口径，请使用同一产品素材");
    if (conflictingClaims([...result.flatMap((c) => c.clips), ...clips]))
      throw new VideoError(
        "同一批次成片不能混用不同课程时长，请全部选择同一课程口径",
      );
    const ctas = clips.map((c, i) => (isCta(c) ? i : -1)).filter((i) => i >= 0);
    if (ctas.length > 1 || (ctas.length === 1 && ctas[0] !== clips.length - 1))
      throw new VideoError("每条仅允许结尾出现一次行动引导");
    for (let i = 0; i < clips.length; i++)
      for (let j = i + 1; j < clips.length; j++)
        if (similarity(clips[i].text, clips[j].text) > 0.82)
          throw new VideoError("成片包含近似重复语句");
    for (const previous of [...history, ...result]) {
      const shared = clips
        .filter((c) =>
          previous.clips.some((p) => similarity(c.text, p.text) > 0.82),
        )
        .reduce((s, c) => s + c.end - c.start, 0);
      if (shared / duration > 0.65)
        throw new VideoError("成片之间内容重复过多，请补充素材或减少数量");
    }
    result.push({
      title: row.title,
      clips,
      warnings: [...new Set(clips.flatMap((c) => c.warnings))],
    });
  }
  return result;
}
