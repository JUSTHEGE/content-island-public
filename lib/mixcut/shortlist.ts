import { VideoError } from "../video-workbench/types";

/** Consume a completed model receipt without reissuing a paid request. The
 * input prompt numbers candidates s0...sN; a missing s prefix is unambiguous.
 * All other malformed or unknown IDs still reject the whole selection. */
export function shortlistIds(raw: unknown, candidateCount: number): Set<string> {
  const invalid = () => new VideoError("素材筛选结果无效，请继续原任务核对", 422);
  if (!Array.isArray(raw) || !Number.isSafeInteger(candidateCount) || candidateCount < 0)
    throw invalid();
  const selected = new Set<string>();
  for (const value of raw) {
    if (typeof value !== "string" || !/^(?:s)?(?:0|[1-9]\d*)$/.test(value))
      throw invalid();
    const index = Number(value.startsWith("s") ? value.slice(1) : value);
    if (!Number.isSafeInteger(index) || index >= candidateCount) throw invalid();
    selected.add("s" + index);
  }
  return selected;
}
