import assert from "node:assert/strict";
import {
  countRange,
  automaticMixTitle,
  compactMixTitle,
  speechBounds,
  validateCuts,
  similarity,
  type Candidate,
} from "../lib/mixcut/rules";
assert.deepEqual(countRange(30), { min: 10, max: 20 });
assert.deepEqual(countRange(5), { min: 2, max: 3 });
assert.deepEqual(countRange(3), { min: 0, max: 0 });
assert.equal(compactMixTitle("  一条短标题  "), "  一条短标题  ", "Valid titles preserve cached audit fingerprints");
assert.equal(compactMixTitle("学习英语要听要输入，" + "这是模型给出的长标题".repeat(10)), "学习英语要听要输入");
assert.equal(compactMixTitle("字".repeat(47) + "😀尾"), "字".repeat(47));
assert.equal(compactMixTitle(null), null, "Malformed titles must still fail schema validation");
const titleClips = [
  { text: "双十一大促，299元学英语。", role: "观点" },
  { text: "跟田磊一起学习英语。", role: "观点" },
  { text: "每天用故事练习英语听力。", role: "观点" },
] as Candidate[];
assert.equal(automaticMixTitle(titleClips, 0, ["田磊"]), "每天用故事练习英语听力 01");
assert.equal(automaticMixTitle(titleClips.slice(0, 2), 1, ["田磊"]), "口播混剪 02");
const utterances = [
  {
    start: 0,
    end: 2,
    text: "学会阅读。",
    words: [{ start: 0.1, end: 1.9, text: "学会阅读" }],
  },
  {
    start: 2.05,
    end: 5,
    text: "每天练习。",
    words: [{ start: 2.08, end: 4.9, text: "每天练习" }],
  },
];
const bounds = speechBounds(utterances, 1, 1, 6, [{ start: 1.9, end: 2.08 }]);
assert.ok(bounds.start >= 2 && bounds.start <= 2.08);
assert.ok(bounds.end >= 4.9);
assert.equal(bounds.warnings.length, 0);
assert.ok(
  speechBounds(
    [
      utterances[0],
      {
        ...utterances[1],
        words: [{ start: 2.02, end: 4.9, text: "每天练习" }],
      },
    ],
    1,
    1,
    6,
  ).warnings.length,
);
assert.equal(similarity("你好，世界！", "你好世界"), 1);
const texts = [
  "阅读理解需要联系上下文找出线索，先看问题再带着目的阅读全文。",
  "儿童学习单词时可以观察实物，把听到的声音同日常场景结合起来。",
  "掌握语法要先看句子结构，找到主语谓语再分析其他部分的关系。",
  "家长陪孩子学习时应该给予具体反馈，指出进步的地方和下一步目标。",
  "遇到陌生表达先保留疑问，完成这一段阅读之后再回头查词和整理。",
  "今晚来到直播间领取这份阅读清单，我们一起练习并解决学习问题。",
];
const c: Candidate[] = texts.map((text, i) => ({
  id: "" + i,
  assetId: "a" + i,
  hash: "h" + i,
  name: "素材" + i,
  start: 0,
  end: 14,
  text,
  role: i === 5 ? "行动引导" : "方法",
  warnings: [],
  placement: {
    kind: "body",
    by: "vision",
    reason: "教学讲解",
    version: "visual-placement-v1",
  },
}));
const raw = {
    videos: [
      { title: "一", segmentIds: ["0", "1", "2", "5"] },
      { title: "二", segmentIds: ["0", "3", "4", "5"] },
    ],
  },
  opt = {
    count: 2,
    target: 60,
    aspect: "9:16" as const,
    resolution: "1080" as const,
  };
assert.equal(validateCuts(raw, c, opt, 6).length, 2);
assert.throws(() => validateCuts(raw, c, { ...opt, count: 6 }, 6));
assert.throws(
  () => validateCuts({ videos: [raw.videos[0], raw.videos[0]] }, c, opt, 6),
  /重复/,
);
assert.throws(
  () =>
    validateCuts(
      {
        videos: [
          { title: "一", segmentIds: ["0", "5", "1", "2"] },
          raw.videos[1],
        ],
      },
      c,
      opt,
      6,
    ),
  /引导/,
);
assert.throws(
  () =>
    validateCuts(
      raw,
      c.map((x, i) => (i === 0 ? { ...x, end: 30 } : x)),
      opt,
      6,
    ),
  /30%/,
);
assert.throws(
  () =>
    validateCuts(
      raw,
      c.map((x, i) => (i === 1 ? { ...x, text: c[0].text } : x)),
      opt,
      6,
    ),
  /重复/,
);
console.log(
  "Mixcut range, phoneme margins, diversity, CTA and duplicate checks passed",
);

import { planChoices, planBundles } from "../lib/mixcut/choices";
const choices = planChoices(c, opt, []);
assert.ok(choices.length > 1);
for (const choice of choices) {
  assert.ok(new Set(choice.clips.map((c) => c.hash)).size >= 4);
  assert.ok(
    choice.duration >= opt.target * 0.83 &&
      choice.duration <= opt.target * 1.22,
  );
  const totals = new Map<string, number>();
  for (const clip of choice.clips)
    totals.set(clip.hash, (totals.get(clip.hash) || 0) + clip.end - clip.start);
  assert.ok([...totals.values()].every((v) => v / choice.duration <= 0.30001));
  const ctas = choice.clips.filter((c) => c.role === "行动引导");
  assert.ok(ctas.length <= 1);
  if (ctas.length) assert.equal(choice.clips.at(-1)?.role, "行动引导");
}
assert.equal(
  planChoices(
    c.map((x) => ({ ...x, end: 80 })),
    opt,
    [],
  ).length,
  0,
);
import { conflictingClaims, isCta } from "../lib/mixcut/rules";
assert.equal(
  isCta({
    ...c[0],
    text: "下周开始开课，名额已经不多，请报名。",
    role: "课程介绍",
  }),
  true,
);
assert.equal(
  conflictingClaims([
    { ...c[0], text: "9个小时的课程" },
    { ...c[1], text: "12个小时的直播课程" },
  ]),
  true,
);
assert.equal(
  conflictingClaims([
    { ...c[0], text: "9个小时的课程" },
    { ...c[1], text: "9小时的练习" },
  ]),
  false,
);

const bundles = planBundles(choices, opt.count);
assert.ok(bundles.length);
for (const b of bundles)
  validateCuts(
    {
      videos: b.plans.map((p, i) => ({
        title: String(i),
        segmentIds: p.clips.map((c) => c.id),
      })),
    },
    c,
    opt,
    6,
  );
assert.equal(planBundles(choices, 40).length, 0);

// Visual pre-rolls remain opening-only even when the text sounds like a method.
import {
  validatePlacement,
  placementKind,
  usableCandidate,
} from "../lib/mixcut/rules";
import {
  parseOpening,
  openingFrames,
  splitOpening,
  defaultPlacements,
} from "../lib/mixcut/placement";
const pre = {
  ...c[0],
  placement: { ...c[0].placement!, kind: "opening" as const },
};
validatePlacement([pre, c[1], c[2], c[3]]);
assert.throws(() => validatePlacement([c[1], pre, c[2], c[3]]), /前贴/);
assert.throws(() => validatePlacement([c[1], c[2], c[3], pre]), /前贴/);
assert.throws(
  () => validatePlacement([pre, { ...pre, id: "second" }, c[2], c[3]]),
  /前贴/,
);
assert.throws(
  () => validatePlacement([{ ...c[0], placement: undefined }, c[1]]),
  /待确认/,
);
assert.equal(
  usableCandidate({
    ...c[0],
    placement: { ...c[0].placement!, kind: "exclude" },
  }),
  false,
);
const frontChoices = planChoices([pre, ...c.slice(1)], opt, []);
assert.ok(frontChoices.some((v) => v.clips.includes(pre)));
for (const choice of frontChoices) validatePlacement(choice.clips);
const twoFronts = planChoices(
  [pre, { ...c[1], placement: pre.placement }, ...c.slice(2)],
  opt,
  [],
);
for (const choice of twoFronts)
  assert.ok(
    choice.clips.filter((x) => placementKind(x) === "opening").length <= 1,
  );
assert.equal(
  placementKind({ ...c[0], placement: { ...c[0].placement!, version: "old" } }),
  "review",
);
const times = openingFrames(14);
assert.equal(times.length, 12);
assert.equal(times.at(-1), 13.8);
assert.equal(openingFrames(300).at(-1), 30);
const rawOpening = {
  openingEnd: 4,
  confidence: 0.96,
  reason: "剧情转为讲解",
  openingFrame: times[2],
  bodyFrame: times[4],
};
assert.equal(parseOpening(rawOpening, times).end, times[4]);
assert.equal(parseOpening({ ...rawOpening, confidence: 0.5 }, times).end, null);
assert.equal(parseOpening({ ...rawOpening, bodyFrame: 999 }, times).end, null);
assert.equal(
  parseOpening({ ...rawOpening, openingEnd: null }, times).end,
  null,
);
assert.equal(
  parseOpening({ ...rawOpening, bodyFrame: times[1] }, times).end,
  null,
);
assert.throws(() => parseOpening({}, times));
assert.equal(defaultPlacements(c, 14)[0].placement?.by, "unmarked");
const u = [
  {
    start: 0.2,
    end: 3.5,
    text: "前贴完整第一句。",
    words: [{ start: 0.2, end: 3.5, text: "前贴完整第一句。" }],
  },
  {
    start: 4,
    end: 8,
    text: "交界处也要保留完整一句。",
    words: [{ start: 4, end: 8, text: "交界处也要保留完整一句。" }],
  },
  {
    start: 9,
    end: 13.7,
    text: "正文完整一句。",
    words: [{ start: 9, end: 13.7, text: "正文完整一句。" }],
  },
];
const split = splitOpening([c[0]], u, 14, { end: 5, reason: "确认转换" });
assert.equal(split.length, 2);
assert.equal(split[0].placement?.kind, "opening");
assert.ok(
  split[0].end >= 8 && split[0].end <= 9,
  "never cut in the middle of a spoken sentence",
);
assert.equal(split[0].text, u[0].text + u[1].text);
assert.equal(split[1].text, u[2].text);
assert.ok(split[1].start >= split[0].end);
assert.ok(
  split[1].visualStart! >= split[0].end,
  "manual adjustment cannot move body into pre-roll",
);
validatePlacement(split);
assert.ok(
  splitOpening([c[0]], u, 14, { end: null, reason: "未知" }).every(
    (c) => !usableCandidate(c),
  ),
);
console.log(
  "Opt-in prefix sampling, sentence-aligned split and opening-only guards passed",
);

assert.ok(
  splitOpening(
    [c[0]],
    [
      u[0],
      { ...u[1], end: 10, words: [{ start: 4, end: 10, text: u[1].text }] },
      u[2],
    ],
    14,
    { end: 5, reason: "重叠时间点" },
  ).every((c) => !usableCandidate(c)),
);
