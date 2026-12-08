import fs from "node:fs";
import path from "node:path";
import { config } from "../lib/config.js";

/** 设置页扫码绑定落盘的专属机器人凭据；AppSecret 是长期密钥，文件权限保持 600。 */
export interface QqBindingRecord {
  userId: string;
  appId: string;
  appSecret: string;
  userOpenid: string;
  boundAt: string;
}

export interface QqBindingScope {
  userId: string;
  projectId?: string;
  instanceId?: string;
}

// 绑定按实例隔离，与微信的 project-weixin 状态目录同一约定；QQ_BOT_BINDING_DIR 可改根目录。
export function resolveQqBindingDir(dir: string = process.env.QQ_BOT_BINDING_DIR || path.join(config.weixin.stateDir, "project-qq")): string {
  return dir;
}

function resolveQqBindingPath(scope: QqBindingScope, dir?: string): string | null {
  const instanceId = scope.instanceId?.trim();
  if (!instanceId) return null;
  return path.join(resolveQqBindingDir(dir), `${instanceId.replace(/[^a-zA-Z0-9_-]/g, "-")}.json`);
}

export function loadQqBinding(scope: QqBindingScope, dir?: string): QqBindingRecord | null {
  const filePath = resolveQqBindingPath(scope, dir);
  if (!filePath) return null;
  try {
    const record = JSON.parse(fs.readFileSync(filePath, "utf-8")) as Partial<QqBindingRecord>;
    if (
      typeof record.appId !== "string" || !record.appId ||
      typeof record.appSecret !== "string" || !record.appSecret ||
      typeof record.userOpenid !== "string" || !record.userOpenid
    ) {
      return null;
    }
    return {
      userId: String(record.userId ?? ""),
      appId: record.appId,
      appSecret: record.appSecret,
      userOpenid: record.userOpenid,
      boundAt: typeof record.boundAt === "string" ? record.boundAt : "",
    };
  } catch {
    return null;
  }
}

/** 列出全部已落盘绑定（Gateway 接收器据此为每个实例维护一条连接）。 */
export function listQqBindings(dir?: string): Array<QqBindingRecord & { instanceId: string }> {
  const root = resolveQqBindingDir(dir);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const bindings: Array<QqBindingRecord & { instanceId: string }> = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const instanceId = entry.name.slice(0, -".json".length);
    const binding = loadQqBinding({ userId: "", instanceId }, dir);
    if (binding && binding.userId) bindings.push({ ...binding, instanceId });
  }
  return bindings;
}

export function saveQqBinding(
  scope: QqBindingScope,
  credentials: { appId: string; appSecret: string; userOpenid: string },
  dir?: string,
): QqBindingRecord {
  const filePath = resolveQqBindingPath(scope, dir);
  if (!filePath) throw new Error("QQ binding requires an instance scope");
  const record: QqBindingRecord = {
    userId: scope.userId,
    appId: credentials.appId,
    appSecret: credentials.appSecret,
    userOpenid: credentials.userOpenid,
    boundAt: new Date().toISOString(),
  };
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  // 先写临时文件再改名，避免崩溃时留下半截密钥文件。
  const tempPath = `${filePath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tempPath, JSON.stringify(record, null, 2), { encoding: "utf-8", mode: 0o600 });
    fs.renameSync(tempPath, filePath);
  } catch (error) {
    fs.rmSync(tempPath, { force: true });
    throw error;
  }
  return record;
}

/** 删除绑定记录；返回此前是否存在绑定。 */
export function clearQqBinding(scope: QqBindingScope, dir?: string): boolean {
  const filePath = resolveQqBindingPath(scope, dir);
  if (!filePath || !fs.existsSync(filePath)) return false;
  fs.rmSync(filePath, { force: true });
  return true;
}
