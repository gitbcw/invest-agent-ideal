/** 路径包含关系的唯一口径：判断一个路径是否落在某个根目录之下。 */

import path from "node:path";

type PathRelation = "self" | "descendant" | "outside";

/**
 * 只做词法判断（path.relative），不解析符号链接；要防符号链接逃逸，调用方先 realpath。
 * 两个入参应当基于同一基准（都是绝对路径，或都是相对于同一目录的相对路径）。
 */
function relationOf(root: string, target: string): PathRelation {
  const relative = path.relative(root, target);
  if (relative === "") return "self";
  // 跨盘符时 relative 是绝对路径；上级目录是 ".." 或以 "../" 开头
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return "outside";
  return "descendant";
}

/** target 严格位于 root 之下（不含 root 本身）。用于“目标必须是目录里的某一项”的场合。 */
export function isStrictDescendantPath(root: string, target: string): boolean {
  return relationOf(root, target) === "descendant";
}

/** target 是 root 本身或位于 root 之下。用于“允许操作落在根目录上”的场合。 */
export function isSelfOrDescendantPath(root: string, target: string): boolean {
  return relationOf(root, target) !== "outside";
}
