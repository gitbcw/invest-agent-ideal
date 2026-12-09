#!/usr/bin/env node

import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const packageJson = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const markdownFiles = ["AGENTS.md", "apps/portal/AGENTS.md", ...walk("docs"), ...walk(".codex/skills")]
  .filter((file) => file.endsWith(".md") && !file.startsWith("docs/archive/") && !file.includes("/.system/"));
const contractFiles = new Set([
  "AGENTS.md",
  "docs/README.md",
  "docs/system-overview.md",
  "docs/service-tools-mcp.md",
  "docs/quality/test-system-health-review.md",
  ...markdownFiles.filter((file) => file.startsWith(".codex/skills/")),
]);
// Portal 的 AGENTS.md 写的是 apps/portal 自己的脚本名。
const packageFor = (file) => (file.startsWith("apps/portal/") ? "apps/portal/package.json" : "package.json");
const scriptsFor = new Map([[packageFor("AGENTS.md"), packageJson.scripts]]);
const errors = [];

for (const file of markdownFiles) {
  const content = readFileSync(path.join(root, file), "utf8");
  for (const match of content.matchAll(/\[[^\]]*\]\(([^)#]+)(?:#[^)]+)?\)/g)) {
    const reference = decodeURIComponent(match[1]);
    if (/^(https?:|mailto:)/.test(reference)) continue;
    checkPath(file, reference, lineAt(content, match.index), "markdown link");
  }
  if (contractFiles.has(file)) {
    for (const match of content.matchAll(/`((?:docs|src|scripts|tests|templates|\.codex)\/[^`\s]+)`/g)) {
      const reference = match[1].replace(/[.,:;]$/, "").replace(/:\d+(?::\d+)?$/, "");
      if (/[<>{}*]/.test(reference) || reference.endsWith("/")) continue;
      checkPath(file, reference, lineAt(content, match.index), "repository path", true);
    }
  }
  if (contractFiles.has(file) || file === "apps/portal/AGENTS.md") {
    for (const match of content.matchAll(/npm run ([a-zA-Z0-9:_-]+)/g)) {
      const scripts = scriptsFor.get(packageFor(file)) ?? JSON.parse(readFileSync(path.join(root, packageFor(file)), "utf8")).scripts;
      scriptsFor.set(packageFor(file), scripts);
      if (!scripts[match[1]]) {
        errors.push(`${file}:${lineAt(content, match.index)}: unknown npm script ${match[1]}`);
      }
    }
  }
}

checkMcpInventory();
checkSourceCommentPaths();

if (errors.length > 0) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log(`agent context ok: ${markdownFiles.length} markdown files, ${Object.keys(packageJson.scripts).length} npm scripts`);

// 源码注释里引用的仓库路径必须可解析：注释无法被编译或测试约束，
// 过期路径会把下一个读者（人和 Agent）引向不存在的事实。
function checkSourceCommentPaths() {
  const files = [...walk("src"), ...walk("apps/portal/src")].filter((file) => /\.(ts|tsx|mts)$/.test(file));
  const commentLine = /^\s*(\/\/|\*|\/\*)/;
  const referenced = /`((?:docs|src|scripts|tests|templates|apps)\/[^`\s]+)`|(?:^|[\s(（])docs\/[A-Za-z0-9_./-]+\.md/g;
  for (const file of files) {
    const lines = readFileSync(path.join(root, file), "utf8").split("\n");
    lines.forEach((text, index) => {
      if (!commentLine.test(text)) return;
      for (const match of text.matchAll(referenced)) {
        const reference = (match[1] ?? match[0].trim()).replace(/^[（(]+/, "").replace(/[.,:;。，：；）)]+$/, "").replace(/:\d+(?::\d+)?$/, "");
        if (/[<>{}*|%]/.test(reference) || reference.endsWith("/")) continue;
        checkPath(file, reference, index + 1, "repository path in comment", true);
      }
    });
  }
}

function walk(relativeDir) {
  const absoluteDir = path.join(root, relativeDir);
  if (!existsSync(absoluteDir)) return [];
  return readdirSync(absoluteDir, { withFileTypes: true }).flatMap((entry) => {
    const child = path.join(relativeDir, entry.name);
    if (entry.name === "archive" || entry.name === ".system") return [];
    return entry.isDirectory() ? walk(child) : [child];
  });
}

function checkPath(sourceFile, reference, line, label, fromRoot = false) {
  const clean = reference.split("#")[0];
  const resolved = fromRoot ? path.join(root, clean) : path.resolve(root, path.dirname(sourceFile), clean);
  if (!existsSync(resolved)) errors.push(`${sourceFile}:${line}: missing ${label} ${reference}`);
}

function lineAt(content, index) {
  return content.slice(0, index).split("\n").length;
}

function checkMcpInventory() {
  // Single source of truth since T-451: the MCP server registers whatever
  // tool-specs.ts declares (minus the Mastra-only spreadsheet bridge pair).
  const specsSource = readFileSync(path.join(root, "src/mastra/tools/tool-specs.ts"), "utf8");
  const allIds = [...specsSource.matchAll(/^\s*id: "([a-z_.]+)",?$/gm)].map((match) => match[1]);
  if (allIds.length < 30) errors.push("src/mastra/tools/tool-specs.ts: tool id extraction looks broken");
  const mcpExcluded = new Set(["spreadsheet.create", "spreadsheet.transform"]);
  const implementation = new Set(allIds.filter((name) => !mcpExcluded.has(name)));
  const docs = readFileSync(path.join(root, "docs/service-tools-mcp.md"), "utf8");
  const section = docs.match(/## Current Tools([\s\S]*?)## Verification/)?.[1] ?? "";
  const documented = new Set([...section.matchAll(/^- `([^`]+)`/gm)].map((match) => match[1]));
  for (const name of implementation) {
    if (!documented.has(name)) errors.push(`docs/service-tools-mcp.md: missing MCP tool ${name}`);
  }
  for (const name of documented) {
    if (!implementation.has(name)) errors.push(`docs/service-tools-mcp.md: stale MCP tool ${name}`);
  }
}
