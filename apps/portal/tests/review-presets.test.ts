import assert from "node:assert/strict";
import test from "node:test";

import { MOCK_REVIEW_PRESETS } from "../src/lib/mock/review-presets";
import { buildSamplePeriods, buildSampleStore } from "../src/components/review/method/sample";
import { toReviewResultItems } from "../src/lib/review-view";

test("每个模板都能生成一份过得了读形状的样例，三种形态都有内容", () => {
  assert.ok(MOCK_REVIEW_PRESETS.length >= 2);
  for (const preset of MOCK_REVIEW_PRESETS) {
    const store = buildSampleStore(preset);
    const view = store.result(null);
    assert.ok(view, preset.presetId);
    for (const item of preset.contract.items) {
      const result = view.items.find((candidate) => candidate.itemId === item.itemId)!;
      if (item.shape === "table") assert.ok(result.rows.length > 0, `${preset.presetId}.${item.itemId} 没有行`);
      if (item.shape === "entries") assert.ok(result.entries.length > 0, `${preset.presetId}.${item.itemId} 没有条目`);
      if (item.shape === "text") assert.ok(result.text, `${preset.presetId}.${item.itemId} 没有文本`);
    }
    // 带状态的条目：最近两期待决，更早的已判定，样例的状态清单才有东西可看。
    const summaryOf = (itemId: string) => view!.statusSummary.find((summary) => summary.itemId === itemId)!.byStatus;
    // 带状态的条目：最近两期待决，更早的已判定，样例的状态清单才有东西可看。
    for (const item of preset.contract.items.filter((candidate) => candidate.entries?.statuses)) {
      const statuses = summaryOf(item.itemId);
      const spec = item.entries!;
      assert.ok((statuses.find((entry) => entry.status === spec.statuses?.[0])?.count ?? 0) > 0);
      assert.ok(statuses.some((entry) => entry.status === spec.hit));
    }
    const chartItem = preset.contract.items.find((item) => item.shape === "table" && !item.table?.parent && item.table?.columns.some((column) => column.type === "number"))!;
    const series = store.series(chartItem.itemId, chartItem.table!.columns.find((column) => column.type === "number")!.key);
    assert.equal(series?.dates.length, 12);
    assert.ok(series!.series.length >= 4);
  }
});

test("样例是确定性的，且结论里写明了行动状态", () => {
  const [preset] = MOCK_REVIEW_PRESETS;
  assert.ok(preset);
  const view = buildSampleStore(preset).result(null);
  assert.deepEqual(buildSamplePeriods(preset), buildSamplePeriods(preset));
  assert.equal(view?.actionState, "继续观察");
});

test("读形状按契约分列，数字字符串可解析，缺的留空", () => {
  const [preset] = MOCK_REVIEW_PRESETS;
  assert.ok(preset);
  const table = preset.contract.items.find((item) => item.shape === "table")!;
  const [items] = toReviewResultItems(preset.contract, [{ itemId: table.itemId, rows: [{ name: "甲", date: "2026-12-04", change: "1.5", judgment: "走强" }] }]);
  assert.ok(items);
  const [row] = items.rows;
  assert.ok(row);
  assert.deepEqual(row.entity, { name: "甲" });
  assert.equal(row.values.change, 1.5);
  assert.equal(row.values.turnover_rate, null);
  assert.equal(row.texts.judgment, "走强");
});
