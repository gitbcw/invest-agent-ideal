import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDailyReviewTaskPrompt,
  buildMarketWatchTaskPrompt,
  sanitizeScheduledReply,
} from "../src/runtime/scheduled-tasks.js";

/**
 * 定时任务的行为契约：发布是复盘的唯一完成路径；market-watch 只处理精确
 * NO_PUSH 或可投递正文，没有兜底简报。
 */

test("scheduled reply maps every no-push phrasing to NO_PUSH", () => {
  for (const reply of ["NO_PUSH", "NO_PUSH。", "当前无提醒。", "暂无提醒，今天不用打扰用户。", "无需推送：没有 P0/P1。"]) {
    assert.equal(sanitizeScheduledReply(reply), "NO_PUSH", reply);
  }
  assert.equal(sanitizeScheduledReply("我先核对低打扰规则，再调用本轮巡检接口。\nNO_PUSH"), "NO_PUSH");
});

test("scheduled reply keeps real push bodies and strips source URLs", () => {
  const cleaned = sanitizeScheduledReply("赛轮轮胎触发 P0，需要确认。");
  assert.match(cleaned, /赛轮轮胎/);
  assert.doesNotMatch(cleaned, /NO_PUSH/);

  const sourced = sanitizeScheduledReply([
    "数据来源：",
    "- 大盘指数：https://qt.gtimg.cn/q=sh000001,sz399001",
    "- 日K：https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=sh601058,day,,,320,qfq",
  ].join("\n"));
  assert.doesNotMatch(sourced, /https?:\/\//i);
  assert.match(sourced, /腾讯行情/);
  assert.match(sourced, /腾讯日K/);
});

test("review prompts make reviews.save the only completion path", () => {
  const daily = buildDailyReviewTaskPrompt();
  assert.match(daily, /必须调用 reviews\.save/);
  assert.match(daily, /若 reviews\.save 未成功，停止/);

  const marketWatch = buildMarketWatchTaskPrompt({ userId: "u1", instanceId: "i1", projectId: "p1", channel: "api" }, "exception_only");
  assert.match(marketWatch, /只输出：NO_PUSH/);
  assert.match(marketWatch, /只由 rule-alert-check 执行 alert_rules/);
});
