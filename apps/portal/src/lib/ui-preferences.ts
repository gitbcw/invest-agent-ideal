import type { Database } from "better-sqlite3";

import { openDatabase } from "./db";

/**
 * 按用户的界面偏好（T-836）：只存展示层默认值（如选股表单上次保存的取值），
 * 不参与任何服务端判断。每个键由调用方自己定义形状，这里只负责存取、合并与删除。
 */
export type UiPreferences = Record<string, unknown>;

/** 单用户整份偏好的上限，防止页面把大对象写进来。 */
const MAX_PREFERENCES_CHARS = 16_000;

export class UiPreferenceRepository {
  constructor(private readonly db: Database) {}

  read(userId: string): UiPreferences {
    const row = this.db.prepare("SELECT preferences_json FROM portal_user_ui_preferences WHERE user_id = ?").get(userId) as { preferences_json: string } | undefined;
    if (!row) return {};
    try {
      const parsed = JSON.parse(row.preferences_json) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as UiPreferences) : {};
    } catch {
      return {};
    }
  }

  /** 顶层键合并；值为 null 表示删除该键。 */
  update(userId: string, patch: UiPreferences): UiPreferences {
    const next = { ...this.read(userId) };
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) delete next[key];
      else next[key] = value;
    }
    const serialized = JSON.stringify(next);
    if (serialized.length > MAX_PREFERENCES_CHARS) throw new Error("偏好内容过大");
    this.db.prepare(`
      INSERT INTO portal_user_ui_preferences (user_id, preferences_json, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET preferences_json = excluded.preferences_json, updated_at = excluded.updated_at
    `).run(userId, serialized, new Date().toISOString());
    return next;
  }
}

export function getUiPreferenceRepository(): UiPreferenceRepository {
  return new UiPreferenceRepository(openDatabase());
}
