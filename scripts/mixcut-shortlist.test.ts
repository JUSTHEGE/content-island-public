import assert from "node:assert/strict";
import { shortlistIds } from "../lib/mixcut/shortlist";

// A completed supplier receipt mixed s-prefixed IDs and one numeric string.
// Continuing that receipt must select exactly the existing candidate, without
// dropping it, inventing another ID, mutating the receipt, or calling a model.
const receipt = Object.freeze(["s0", "s1", "2", "s3"]);
assert.deepEqual([...shortlistIds(receipt, 4)], ["s0", "s1", "s2", "s3"]);
assert.deepEqual(receipt, ["s0", "s1", "2", "s3"]);
assert.deepEqual([...shortlistIds(["s2", "2", "s0"], 3)], ["s2", "s0"]);
assert.deepEqual([...shortlistIds([], 0)], []);
for (const invalid of [
  undefined, {}, [2], ["s0", "s4"], ["4"], ["-1"], ["s-1"],
  ["2.0"], ["02"], ["s02"], ["S2"], [" 2"], ["s2 "],
  ["2e0"], ["9007199254740993"], [null], [""],
]) assert.throws(() => shortlistIds(invalid, 4), /素材筛选结果无效/);
console.log("Mixcut shortlist receipt recovery passed");
