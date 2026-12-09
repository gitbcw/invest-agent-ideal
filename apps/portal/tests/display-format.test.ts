import assert from "node:assert/strict";
import test from "node:test";

import { beijingDateLabel, beijingDayKey, beijingHour, formatClockTime, formatMonthDayTime, formatTimestamp } from "../src/lib/format";
import { extensionLabel, formatBytes } from "../src/components/chat/media-helpers";

// 文件大小、文件角标曾经各有 2–3 份相同的本地实现，现在各只有一份。
test("formatBytes shows zero for missing or invalid sizes and picks the largest unit that fits", () => {
  for (const invalid of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(formatBytes(invalid), "0B");
  assert.equal(formatBytes(1), "1B");
  assert.equal(formatBytes(1023), "1023B");
  assert.equal(formatBytes(1024), "1KB");
  assert.equal(formatBytes(1536), "2KB");
  assert.equal(formatBytes(1024 * 1024), "1.0MB");
  assert.equal(formatBytes(1.5 * 1024 * 1024), "1.5MB");
});

test("extensionLabel upper-cases a short extension and falls back to FILE", () => {
  assert.equal(extensionLabel("研究资料.md"), "MD");
  assert.equal(extensionLabel("report.final.xlsx"), "XLSX");
  assert.equal(extensionLabel("archive.toolongext"), "TOOL");
  // 没有扩展名时取文件名的前 4 个字符（既有行为）；只有以点结尾才落到 FILE
  assert.equal(extensionLabel("README"), "READ");
  assert.equal(extensionLabel("archive."), "FILE");
  assert.equal(extensionLabel(".env"), "ENV");
});

test("时间戳按北京时间显示：UTC 的 23:33 是北京的次日 7:33", () => {
  // 待办页与任务详情页曾经直接截取时间串，早上 7:33 的运行显示成前一天 23:33
  assert.equal(formatTimestamp("2026-12-08T23:33:00.000Z"), "2026/12/9 07:33");
  assert.equal(formatTimestamp("2026-12-08T07:33:00+08:00"), "2026/12/8 07:33");
  for (const empty of [null, undefined, "", "不是时间"]) assert.equal(formatTimestamp(empty), "—");
});

test("月日时分、时分两种写法也按北京时间；空值分别返回空串、破折号", () => {
  assert.equal(formatMonthDayTime("2026-12-08T23:33:00.000Z"), "12/9 07:33");
  for (const empty of [null, undefined, "", "不是时间"]) assert.equal(formatMonthDayTime(empty), "");
  assert.equal(formatClockTime("2026-12-08T16:05:00.000Z"), "00:05");
  for (const empty of [null, undefined, "", "不是时间"]) assert.equal(formatClockTime(empty), "—");
});

test("首页的问候语、日期与“今天”按北京时间算，与运行环境的时区无关", () => {
  const utcEvening = new Date("2026-12-08T17:30:00.000Z");
  for (const zone of ["Asia/Shanghai", "America/New_York", "UTC"]) {
    process.env.TZ = zone;
    try {
      assert.equal(beijingHour(utcEvening), 1, zone);
      assert.equal(beijingDayKey(utcEvening), "2026-12-09", zone);
      assert.equal(beijingDateLabel(utcEvening), "12月9日星期三", zone);
      assert.equal(formatClockTime("2026-12-08T16:05:00.000Z"), "00:05", zone);
    } finally {
      process.env.TZ = "Asia/Shanghai";
    }
  }
});
