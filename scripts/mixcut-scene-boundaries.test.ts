import assert from "node:assert/strict";
import { trimSceneEdges } from "../lib/mixcut/scene-boundaries";
import type { Span } from "../lib/video-workbench/timeline";
const span: Span = { editIndex: 0, assetId: "a", videoAssetId: "a", start: 10, end: 20, offset: 0, timelineStart: 0 };
const speech = [{ start: 10.2, end: 19.8, text: "完整原话" }];
assert.deepEqual(trimSceneEdges(span, speech, [10.1, 19.9]), { ...span, start: 10.1, end: 19.9 });
// No model/ASR evidence: no destructive assumption that the whole clip is silent.
assert.deepEqual(trimSceneEdges(span, [], [10.1, 19.9]), span);
assert.deepEqual(trimSceneEdges(span, speech, [10.3, 19.7]), span);
assert.deepEqual(trimSceneEdges(span, speech, [10.195, 19.805]), span);
assert.deepEqual(trimSceneEdges(span, speech, [NaN, Infinity]), span);
assert.deepEqual(trimSceneEdges({ ...span, offset: 1 }, speech, [10.1, 19.9]), { ...span, offset: 1 });
assert.deepEqual(trimSceneEdges({ ...span, videoAssetId: "b" }, speech, [10.1, 19.9]), { ...span, videoAssetId: "b" });
// Never trust word timestamps that shorten the complete utterance, or sentence
// timestamps that omit a word. Both envelopes must be protected.
assert.deepEqual(trimSceneEdges(span, [{ ...speech[0], words: [{ start: 10.05, end: 19.95, text: "字音" }] }], [10.1, 19.9]), span);
assert.deepEqual(trimSceneEdges(span, [{ ...speech[0], words: [{ start: 11, end: 19, text: "字音" }] }], [10.3, 19.7]), span);
assert.deepEqual(trimSceneEdges(span, [...speech, { start: 19.85, end: 20.1, text: "相邻发音" }], [19.9]), span);
assert.deepEqual(trimSceneEdges(span, [{ ...speech[0], start: NaN }], [10.1, 19.9]), span);
assert.deepEqual(trimSceneEdges(span, [{ start: 11, end: 19, text: "完整原话" }], [10.6, 19.4]), span);
// Repeated cuts in leading padding: keep only the scene nearest the sentence;
// trailing padding: stop before the first unrelated scene.
assert.deepEqual(trimSceneEdges(span, speech, [19.95, 10.05, 19.9, 10.1]), { ...span, start: 10.1, end: 19.9 });
console.log("mixcut scene boundary speech protection passed");
