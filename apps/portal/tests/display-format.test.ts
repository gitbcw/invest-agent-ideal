import assert from "node:assert/strict";
import test from "node:test";

import { formatIsoMinute, formatLocalMinute } from "../src/lib/format";
import { extensionLabel, formatBytes } from "../src/components/chat/media-helpers";

// 文件大小、文件角标、ISO 时间显示曾经各有 2–3 份相同的本地实现，现在各只有一份。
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

test("formatIsoMinute keeps the time as written in the string, to the minute", () => {
  assert.equal(formatIsoMinute("2026-12-08T10:00:00.000Z"), "2026-12-08 10:00");
  assert.equal(formatIsoMinute("2026-12-08T10:00:00+08:00"), "2026-12-08 10:00");
  assert.equal(formatIsoMinute("2026-12-08T10:00"), "2026-12-08 10:00");
  for (const empty of [null, undefined, ""]) assert.equal(formatIsoMinute(empty), "—");
});

test("formatLocalMinute converts to the local timezone and shows month, day, hour and minute", () => {
  // 回测页与选股页曾经各有一份相同的实现；显示格式跟随运行环境的时区与区域设置
  const expected = new Date("2026-12-08T10:05:00.000Z").toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
  assert.equal(formatLocalMinute("2026-12-08T10:05:00.000Z"), expected);
  assert.equal(formatLocalMinute("2026-12-08T10:05:00+08:00"), new Date("2026-12-08T10:05:00+08:00").toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }));
  for (const empty of [null, undefined, "", "不是时间"]) assert.equal(formatLocalMinute(empty), "");
});
