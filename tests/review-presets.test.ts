import assert from "node:assert/strict";
import test from "node:test";

import { normalizeReviewContract } from "../src/services/review-contract.js";
import { listReviewPresets, reviewPreset } from "../src/services/review-presets.js";
import { MG_INDUSTRY_REVIEW_CONTRACT } from "../src/services/review-import.js";

test("复盘模板都是合法契约：有且只有一个结论项，带状态的条目给了判定规则", () => {
  const presets = listReviewPresets();
  assert.ok(presets.length >= 2);
  assert.equal(new Set(presets.map((preset) => preset.presetId)).size, presets.length);
  for (const preset of presets) {
    assert.equal(preset.contract.name, preset.name);
    const contract = normalizeReviewContract(preset.contract);
    assert.equal(contract.items.filter((item) => item.conclusion).length, 1, preset.presetId);
    for (const item of contract.items.filter((candidate) => candidate.entries?.statuses)) {
      assert.ok(item.entries!.verify && (item.entries!.hit || item.entries!.miss));
    }
  }
  assert.equal(reviewPreset("nope"), null);
});

test("行业复盘模板就是 mg 工作簿还原出的那份契约，历史导入与模板共用", () => {
  assert.deepEqual(reviewPreset("industry")?.contract, MG_INDUSTRY_REVIEW_CONTRACT);
});
