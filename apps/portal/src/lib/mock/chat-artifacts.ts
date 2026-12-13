import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
import { nanoid } from "nanoid";

import type { ArtifactDescriptor } from "@/lib/protocol";
import { XLSX_MIME_TYPE } from "@/lib/xlsx";
import { SCREEN_COLUMNS } from "@/lib/screen-scheme";
import { PNG_1x1_BASE64 } from "./retention-fixtures";

/**
 * 提示词带 `mock:artifact=<modes>`（逗号分隔：md / html / png / csv / xlsx / bin /
 * backtest）时，mock 的回复携带对应产物：用来在浏览器里验收「对话中新产出的文件
 * 自动在右栏打开」（T-828）、卡片点击打开和回测报告右栏视图（T-832）。不带标记的行为不变。
 */
const MARKER = /mock:artifact=([a-z,]+)/;

const MODES = ["md", "html", "png", "csv", "xlsx", "bin", "backtest"] as const;
type Mode = (typeof MODES)[number];

interface Spec extends Omit<ArtifactDescriptor, "artifactId" | "createdAt" | "sizeBytes" | "checksum"> {
  body: Buffer;
}

const SPECS: Record<Mode, Spec> = {
  md: {
    title: "Mock Markdown 报告",
    fileName: "mock-report.md",
    mimeType: "text/markdown",
    kind: "report",
    previewMode: "markdown",
    body: Buffer.from("# Mock Markdown 报告\n\n由 mock connector 生成，用于验收右栏自动打开。\n")
  },
  html: {
    title: "Mock HTML 报告",
    fileName: "mock-report.html",
    mimeType: "text/html",
    kind: "report",
    previewMode: "html",
    body: Buffer.from("<!doctype html><html lang=\"zh\"><body style=\"font-family: sans-serif; padding: 24px\"><h1>Mock HTML 报告</h1><p>由 mock connector 生成，用于验收右栏自动打开。</p></body></html>")
  },
  png: {
    title: "Mock 图表",
    fileName: "mock-chart.png",
    mimeType: "image/png",
    kind: "chart",
    previewMode: "image",
    body: Buffer.from(PNG_1x1_BASE64, "base64")
  },
  csv: {
    title: "Mock 数据表",
    fileName: "mock-data.csv",
    mimeType: "text/csv",
    kind: "data",
    previewMode: "table",
    body: Buffer.from("指标,数值\nZZLKP,75\n主力净流入,12.4亿\n")
  },
  bin: {
    title: "Mock 二进制文件",
    fileName: "mock-data.bin",
    mimeType: "application/octet-stream",
    kind: "data",
    previewMode: "unsupported",
    body: Buffer.from("mock binary payload")
  },
  /**
   * 与生产一致：运行时给 xlsx 的持久化 previewMode 就是 unsupported，右栏靠 Portal
   * 侧的工作簿解析渲染成表格。字节由 warmMockChatArtifacts() 在 mock 启动时生成。
   */
  xlsx: {
    title: "Mock Excel 表格",
    fileName: "mock-data.xlsx",
    mimeType: XLSX_MIME_TYPE,
    kind: "data",
    previewMode: "unsupported",
    body: Buffer.alloc(0)
  },
  /**
   * 回测报告（T-832）：文件名沿用生产的 `backtest-<day>-<suffix>.xlsx` 约定，
   * ARTIFACT_GET 会带 backtest 标记、BACKTEST_REPORT_GET 返回夹具数据，
   * 右栏据此渲染交互图表报告。字节在 warmMockChatArtifacts() 生成。
   */
  backtest: {
    title: "回测报告 2026-11-28-mock0001",
    fileName: "backtest-2026-11-28-mock0001.xlsx",
    mimeType: XLSX_MIME_TYPE,
    kind: "data",
    previewMode: "unsupported",
    body: Buffer.alloc(0)
  }
};

let xlsxFixture: Promise<Buffer> | null = null;
let screenFixture: Buffer | null = null;

export const MOCK_SCREEN_ASSET_ID = "mock_asset_screen_candidates";
export const MOCK_SCREEN_VERSION_ID = "mock_version_mock_asset_screen_candidates";
export const MOCK_SCREEN_FILE_NAME = "screen-candidates-mock.xlsx";

/** 生成 xlsx 夹具字节并写回 SPECS。ExcelJS 的写入是异步的，而 mockChatArtifacts 是同步的。 */
export function warmMockChatArtifacts(): Promise<Buffer> {
  xlsxFixture ??= (async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("板块涨幅", { views: [{ state: "frozen", ySplit: 1 }] });
    sheet.columns = [{ width: 18 }, { width: 12 }];
    sheet.addRow(["板块", "涨幅"]);
    sheet.getRow(1).font = { bold: true };
    sheet.addRow(["半导体", 3.2]);
    sheet.addRow(["光伏", -1.1]);
    sheet.addRow(["白酒", 0.4]);
    SPECS.xlsx.body = Buffer.from(await workbook.xlsx.writeBuffer());

    const report = buildMockBacktestWorkbook();
    SPECS.backtest.body = Buffer.from(await report.xlsx.writeBuffer());
    const screen = buildMockScreenWorkbook();
    screenFixture = Buffer.from(await screen.xlsx.writeBuffer());
    return SPECS.xlsx.body;
  })();
  return xlsxFixture;
}

/** 回测报告夹具工作簿：与「数据表格」视图对应的最小概览。 */
function buildMockBacktestWorkbook(): ExcelJS.Workbook {
  const workbook = new ExcelJS.Workbook();
  const overview = workbook.addWorksheet("概览");
  overview.getColumn(1).width = 26;
  overview.getColumn(2).width = 48;
  for (const [label, value] of [
    ["运行状态", "succeeded"], ["初始资金", 1000000], ["期末总值", 1123456.78],
    ["累计收益", 0.1235], ["最大回撤", -0.0421], ["夏普比率", 1.86],
  ] as Array<[string, string | number]>) {
    overview.addRow([label, value]).getCell(1).font = { bold: true };
  }
  return workbook;
}

function buildMockScreenWorkbook(): ExcelJS.Workbook {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("候选", { views: [{ state: "frozen", ySplit: 1 }] });
  sheet.columns = SCREEN_COLUMNS.map((_header, index) => ({ width: [14, 14, 14, 12, 12, 38, 28, 38][index] }));
  sheet.addRow([...SCREEN_COLUMNS]).font = { bold: true };
  sheet.addRow(["SH600519", "贵州茅台", "白酒", 1468, "+1.23%", "站上20日均线；成交额放大", "趋势转强，等待量价确认", "回踩20日均线不破且成交量维持"]);
  sheet.addRow(["SZ300750", "宁德时代", "电力设备", 268.5, "-0.85%", "主力净流入转正；换手率低于10%", "观察，尚未确认突破", "放量突破近期高点后再评估"]);
  return workbook;
}

export function mockScreenWorkbookBase64(): string {
  if (!screenFixture) throw new Error("mock screen workbook is not ready: call warmMockChatArtifacts() first");
  return screenFixture.toString("base64");
}

export interface MockChatArtifact {
  descriptor: ArtifactDescriptor;
  base64: string;
}

/** 按提示词里声明的顺序生成产物；无法识别的模式名忽略。 */
export function mockChatArtifacts(userText: string, createdAt: string): MockChatArtifact[] {
  const match = MARKER.exec(userText);
  if (!match) return [];
  const modes = match[1];
  if (!modes) return [];
  return modes.split(",").flatMap((raw): MockChatArtifact[] => {
    if (!(MODES as readonly string[]).includes(raw)) return [];
    const { body, ...spec } = SPECS[raw as Mode];
    if (!body.length) throw new Error(`mock chat artifact "${raw}" is not ready: call warmMockChatArtifacts() first`);
    return [{
      descriptor: {
        ...spec,
        artifactId: `mock_chat_${raw}_${nanoid(8)}`,
        createdAt,
        sizeBytes: body.length,
        checksum: createHash("sha256").update(body).digest("hex")
      },
      base64: body.toString("base64")
    }];
  });
}
