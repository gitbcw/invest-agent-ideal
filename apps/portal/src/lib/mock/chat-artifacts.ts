import { createHash } from "node:crypto";
import { nanoid } from "nanoid";

import type { ArtifactDescriptor } from "@/lib/protocol";
import { PNG_1x1_BASE64 } from "./retention-fixtures";

/**
 * 提示词带 `mock:artifact=<modes>`（逗号分隔：md / html / png / csv / bin）时，
 * mock 的回复携带对应产物：用来在浏览器里验收「对话中新产出的文件自动在右栏
 * 打开」（T-828）和卡片点击打开。不带标记的提示词行为不变。
 */
const MARKER = /mock:artifact=([a-z,]+)/;

const MODES = ["md", "html", "png", "csv", "bin"] as const;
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
  }
};

export interface MockChatArtifact {
  descriptor: ArtifactDescriptor;
  base64: string;
}

/** 按提示词里声明的顺序生成产物；无法识别的模式名忽略。 */
export function mockChatArtifacts(userText: string, createdAt: string): MockChatArtifact[] {
  const match = MARKER.exec(userText);
  if (!match) return [];
  return match[1].split(",").flatMap((raw): MockChatArtifact[] => {
    if (!(MODES as readonly string[]).includes(raw)) return [];
    const { body, ...spec } = SPECS[raw as Mode];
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
