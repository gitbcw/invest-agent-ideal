/**
 * screen 命令族的模拟数据。
 *
 * 目前是空表：协议里没有 screen.* 命令。选股页不直接连连接器——方案就是任务名以“选股”开头的自动化任务
 * （automation.* 命令族），候选表读运行产出的 xlsx（asset.version.get），表单默认值存在 Portal 自己的库里
 * （/api/ui-preferences）。等以后出现独立的选股命令再在这里加。
 */
import type { MockCommandTable } from "./types";

export const screenCommands: MockCommandTable = {};
