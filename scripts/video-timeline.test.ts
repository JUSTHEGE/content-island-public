import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  timeline,
  timelinePosition,
  trimEdit,
  moveEdit,
} from "../lib/video-workbench/timeline";
import {
  chooseCatalog,
  candidateSegments,
  searchTerms,
  relevance,
} from "../lib/video-workbench/retrieval";
import type { Asset, Edit, Segment } from "../lib/video-workbench/types";
const a = {
  id: randomUUID(),
  duration: 30,
  utterances: [
    { start: 1, end: 3, text: "问题" },
    { start: 6, end: 8, text: "方法" },
  ],
} as Asset;
const b = { ...a, id: randomUUID(), duration: 12 };
const edits: Edit[] = [
  { assetId: a.id, in: 1, out: 8, reason: "完整语义" },
  { assetId: b.id, in: 1, out: 3, reason: "衔接" },
];
const spans = timeline(edits, [a, b], true);
assert.equal(spans.length, 3);
assert.equal(spans[2].editIndex, 1);
assert.ok(Math.abs(spans[2].timelineStart - 4.24) < 1e-6);
assert.ok(
  Math.abs(timelinePosition(spans, 2.24)!.sourceTime - 6) < 1e-6,
  "preview skips the exact silence removed by renderer",
);
assert.equal(timelinePosition(spans, 4.24)!.span.assetId, b.id);
assert.equal(timelinePosition([], 2), null);
const multicam = { ...edits[0], videoAssetId: b.id, offset: -2 };
assert.equal(trimEdit(multicam, "in", -10, [a, b]).in, 2);
assert.equal(trimEdit(multicam, "out", 40, [a, b]).out, 14);
assert.equal(trimEdit(edits[0], "in", 50, [a]).in, 7.85);
const reordered = moveEdit(edits, 0, 1);
assert.equal(reordered[0].assetId, b.id);
assert.equal(edits[0].assetId, a.id);
assert.equal(reordered[1].in, 1);
const catalog = [
  { id: a.id, name: "学习方法", summary: "理解和练习", tags: "记忆" },
];
assert.deepEqual(chooseCatalog({ assetIds: [a.id] }, catalog), [a.id]);
assert.throws(() => chooseCatalog({ assetIds: [b.id] }, catalog));
assert.throws(() => chooseCatalog({ assetIds: [a.id, a.id] }, catalog));
assert.throws(() => chooseCatalog({ assetIds: [] }, catalog));
const terms = searchTerms("给我剪辑一个视频，讲遗忘和学习方法");
assert.ok(relevance("学习后遗忘", terms) > relevance("烹饪菜谱", terms));
const choices = Array.from({ length: 800 }, (_, i) => ({
  id: String(i),
  asset_id: a.id,
  start: i,
  end: i + 1,
  text: (i === 650 ? "遗忘" : "菜谱") + "文本".repeat(100),
  summary: "",
  tags: [],
  role: "观点",
})) as Segment[];
const filtered = candidateSegments(choices, "解释遗忘原因");
assert.ok(filtered.some((s) => s.id === "650"));
assert.ok(filtered.some((s) => s.id === "649"));
assert.ok(filtered.some((s) => s.id === "651"));
assert.ok(filtered.reduce((n, s) => n + JSON.stringify(s).length, 0) <= 58000);
console.log(
  "Timeline source mapping, ripple reorder, trim boundaries and library candidate validation passed.",
);
