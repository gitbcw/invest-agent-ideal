#!/usr/bin/env node
/**
 * AGENTS.md 里能判定的规则，做成确定性门禁：任一失败 exit 1 并打印文件行号。
 * 这些规则写不进 lint，是因为判断要看导入解析后的落点，或多个文件之间的关系。
 *
 *   B1  Portal 不得引用运行时内部：apps/portal 下的相对导入，解析后必须仍落在 apps/portal 内。
 *   B2  生产代码与脚本不得把 test-projects/ 当实现来源。
 *   R1  不得把已退役的目标当生产目标：旧系统线（archive/pre-mastra）、旧 Portal 仓库的服务器目录。
 *   D1  deploy-volcano.sh 里带 --delete 的 rsync 必须同时带 --exclude-from=deploy-excludes.txt；
 *       release-increment.mjs 的拉取与预演同样要用这份清单。
 *   D2  deploy-excludes.txt 必须含运行数据与生产专有路径：普通发布只同步代码。
 *   D3  不含斜杠与通配符的排除模式不得命中仓库里的生产代码。这类模式匹配任意深度，
 *       发布时服务器上的同名路径会被删（2026-12-01 裸 `artifacts` 误删制品路由）。
 *   D4  发布脚本不得 git push：代码发布不等于授权推送。
 *
 * 运行：node scripts/check-guardrails.mjs
 */

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SELF = "scripts/check-guardrails.mjs";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const violations = [];
const report = (file, line, message) => violations.push(`${file}:${line}  ${message}`);

const PORTAL = "apps/portal";
const SKIP_DIRS = /^node_modules$|^\.next|^dist$|^out$/;
const lineAt = (text, index) => text.slice(0, index).split("\n").length;
const read = (file) => readFileSync(path.join(root, file), "utf8");

function sources(dir) {
  return readdirSync(path.join(root, dir), { recursive: true })
    .map((name) => `${dir}/${String(name).split(path.sep).join("/")}`)
    .filter((file) => !file.split("/").some((segment) => SKIP_DIRS.test(segment)))
    .filter((file) => /\.(?:[cm]?[jt]sx?)$/.test(file));
}

const productionFiles = ["src", "scripts", PORTAL].flatMap(sources);

// ─── B1 / B2 / R1：代码里的引用 ─────────────────────────────────────
const importPatterns = [
  [/\bfrom\s+["']([^"']+)["']/g, "import"],
  [/\bimport\s*\(\s*["']([^"']+)["']/g, "import()"],
  [/\brequire\s*\(\s*["']([^"']+)["']/g, "require()"],
];
const portalRoot = path.join(root, PORTAL);
const testProjectsRoot = path.join(root, "test-projects");
const retiredTargets = [
  [/\/home\/claude\/invest-agent-portal(?![\w-])/g, "旧 Portal 仓库的服务器目录"],
  [/\b(?:archive|legacy)\/pre-mastra\b/g, "旧系统线"],
];

for (const file of productionFiles) {
  const text = read(file);
  if (file !== SELF) {
    for (const [pattern, label] of retiredTargets) {
      for (const match of text.matchAll(pattern)) report(file, lineAt(text, match.index), `R1: 引用了${label}，不得当作生产目标`);
    }
  }
  for (const [pattern, kind] of importPatterns) {
    for (const [match, specifier] of text.matchAll(pattern)) {
      if (!specifier.startsWith(".")) continue;
      const target = path.resolve(root, path.dirname(file), specifier);
      if (file.startsWith(`${PORTAL}/`) && !target.startsWith(`${portalRoot}${path.sep}`)) {
        report(file, lineAt(text, match.index), `B1: ${kind} 引用了 Portal 之外的 ${specifier}（Portal 不得引用运行时内部）`);
      }
      if (target.startsWith(`${testProjectsRoot}${path.sep}`)) {
        report(file, lineAt(text, match.index), `B2: ${kind} 引用了 test-projects/（不得作为实现来源）`);
      }
    }
  }
}

// ─── D1–D4：发布只同步代码 ─────────────────────────────────────────
const DEPLOY = "scripts/deploy-volcano.sh";
const DELETE = /--delete(?:-delay|-before|-during|-after)?\b/;
const EXCLUDE_FROM = /--exclude-from=\S*deploy-excludes\.txt/;

// 续行符把一条命令摊在多行：从 rsync 那一行起，把以反斜杠结尾的行拼成一条命令。
const deployLines = read(DEPLOY).split("\n");
for (let index = 0; index < deployLines.length; index++) {
  if (!/^\s*rsync\b/.test(deployLines[index])) continue;
  const command = [deployLines[index]];
  while (command.at(-1).trimEnd().endsWith("\\")) command.push(deployLines[++index]);
  const text = command.join(" ");
  if (DELETE.test(text) && !EXCLUDE_FROM.test(text)) {
    report(DEPLOY, index - command.length + 2, "D1: 带删除的 rsync 没有用 deploy-excludes.txt，会删掉服务器上的运行数据");
  }
}

// release-increment.mjs 把参数写在数组里：每次 rsync 调用的参数表里，有删除参数就得有排除清单。
// 参数表里还会嵌一层 rsyncArgsFor(target, [...]) 的数组，所以收到语句结尾的 `]);` 为止。
// 清单位置可以写成变量，变量得是从 deploy-excludes.txt 这个文件名算出来的。
const INCREMENT = "scripts/release-increment.mjs";
const incrementText = read(INCREMENT);
const rsyncCalls = [...incrementText.matchAll(/\brun\(rsyncBin,\s*\[([\s\S]*?)\]\);/g)];
if (rsyncCalls.length === 0) report(INCREMENT, 1, "D1: 找不到 rsync 调用，检查脚本需要同步更新");
for (const match of rsyncCalls) {
  const args = match[1];
  const lists = [...args.matchAll(/--exclude-from=(?:\$\{(?:join\()?[^}]*deploy-excludes\.txt|\$\{(\w+)\})/g)];
  const guarded = lists.length > 0 && lists.every(([, name]) => !name || new RegExp(`const ${name} = [^\\n]*deploy-excludes\\.txt`).test(incrementText));
  if (DELETE.test(args) && !guarded) {
    report(INCREMENT, lineAt(incrementText, match.index), "D1: 带删除的 rsync 没有用 deploy-excludes.txt，会删掉服务器上的运行数据");
  }
}

const EXCLUDES = "scripts/deploy-excludes.txt";
const excludePatterns = read(EXCLUDES).split("\n")
  .map((entry, index) => ({ pattern: entry.trim(), line: index + 1 }))
  .filter((entry) => entry.pattern && !entry.pattern.startsWith("#"));
const excludesPath = (name) => excludePatterns.some((entry) => entry.pattern.replace(/^\//, "") === name.replace(/^\//, ""));
for (const required of [".env", "data", "logs", "reviews", ".state", ".tmp", ".local", "workspaces", "*.db", "*.db-wal", "*.db-shm", "/artifacts"]) {
  if (!excludesPath(required)) report(EXCLUDES, 1, `D2: 缺少 ${required}，发布时会覆盖或删掉它在服务器上的内容`);
}

// 生产代码清单问 git：未被跟踪的目录不会随发布同步，不在检查范围。
const tracked = spawnSync("git", ["ls-files", "-z", "--", "src", `${PORTAL}/src`], { cwd: root, encoding: "utf8" });
if (tracked.status !== 0) {
  report(EXCLUDES, 1, "D3: 取不到 git 跟踪清单，检查脚本需要同步更新");
} else {
  const trackedPaths = tracked.stdout.split("\0").filter(Boolean).map((file) => file.split("/"));
  for (const { pattern, line } of excludePatterns) {
    if (pattern.includes("/") || pattern.includes("*")) continue;
    const hit = trackedPaths.find((segments) => segments.includes(pattern));
    if (hit) report(EXCLUDES, line, `D3: 模式 ${pattern} 会命中生产代码 ${hit.join("/")}；只排除根目录下的同名路径请写成 /${pattern}`);
  }
}

const releaseScripts = [DEPLOY, ...readdirSync(path.join(root, "scripts")).filter((name) => /^release-.*\.(?:mjs|sh)$/.test(name)).map((name) => `scripts/${name}`)];
for (const file of releaseScripts) {
  const text = read(file);
  for (const match of text.matchAll(/\bgit\s+push\b/g)) report(file, lineAt(text, match.index), "D4: 发布脚本不得推送：代码发布不等于授权推送");
}

if (violations.length > 0) {
  console.error(`仓库约束检查失败 (${violations.length} 项):`);
  for (const violation of violations) console.error(`  ${violation}`);
  process.exit(1);
}
console.log(`仓库约束检查通过: B1/B2 导入 ${productionFiles.length} 个文件, R1 无退役目标, D1–D4 发布只同步代码（${releaseScripts.length} 个发布脚本）`);
