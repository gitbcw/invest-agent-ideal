/**
 * skills 命令族的模拟数据。处理函数共用一份内存状态，禁用、启用、删除、升级之后的结果在刷新后仍然成立。
 *
 * 夹具约定（只为验证页面，不代表运行时口径）：
 * - 预置技能（release）删除后可从目录找回；私有技能删除后从目录里彻底消失（与 DELETE 路由的注释一致）。
 * - 故障样本：skillId 为 sk_upgrade 的私有技能，升级一律回 INTERNAL_ERROR，用来看出错提示。
 */
import type { MockCommandTable } from "./types";

type SkillSource = "release" | "private";

interface UpgradeOption {
  kind: SkillSource;
  releaseId: string | null;
  releaseVersion: string | null;
  versionId: string;
  versionNumber: number;
  publishedAt: string | null;
}

interface SkillRecord {
  skillId: string;
  slug: string;
  name: string;
  description: string | null;
  source: SkillSource;
  status: "installed" | "disabled";
  /** null：已删除（未安装），不在助手当前技能里。 */
  installedAt: string | null;
  versionId: string;
  versionNumber: number;
  releaseId: string | null;
  releaseVersion: string | null;
  availableUpgrade: UpgradeOption | null;
  taskBindingCount: number;
  assetId: string | null;
}

const T0 = "2026-10-12T02:00:00.000Z";
const T1 = "2026-11-03T08:20:00.000Z";

function skill(input: Omit<SkillRecord, "availableUpgrade" | "taskBindingCount" | "assetId"> & Partial<Pick<SkillRecord, "availableUpgrade" | "taskBindingCount" | "assetId">>): SkillRecord {
  return { availableUpgrade: null, taskBindingCount: 0, assetId: null, ...input };
}

const skills = new Map<string, SkillRecord>([
  ["sk_technical", skill({ skillId: "sk_technical", slug: "technical-analysis", name: "技术面分析", description: "帮助你分析趋势、均线、突破和量价变化：围绕价格与成交量组织判断，并标出数据时点。", source: "release", status: "installed", installedAt: T0, versionId: "sv_ta_3", versionNumber: 3, releaseId: "rel_ta", releaseVersion: "3.0.0" })],
  ["sk_fundamental", skill({ skillId: "sk_fundamental", slug: "fundamental-analysis", name: "基本面分析", description: "帮助你分析公司的经营质量、估值和长期价值：从商业模式、现金流和竞争优势出发。", source: "release", status: "disabled", installedAt: T0, versionId: "sv_fa_2", versionNumber: 2, releaseId: "rel_fa", releaseVersion: "2.1.0" })],
  ["sk_macro", skill({ skillId: "sk_macro", slug: "macro-analysis", name: "宏观分析", description: "帮助你理解政策、利率和流动性对投资的影响。", source: "release", status: "installed", installedAt: T1, versionId: "sv_ma_1", versionNumber: 1, releaseId: "rel_ma", releaseVersion: "1.4.0" })],
  ["sk_upgrade", skill({ skillId: "sk_upgrade", slug: "earnings-checklist", name: "财报检查清单", description: "读财报时逐项核对收入确认、应收账款与经营现金流是否匹配，并输出需要追问的问题。", source: "private", status: "installed", installedAt: T1, versionId: "sv_ec_2", versionNumber: 2, releaseId: null, releaseVersion: null, availableUpgrade: { kind: "private", releaseId: null, releaseVersion: null, versionId: "sv_ec_3", versionNumber: 3, publishedAt: null }, assetId: "mock_asset_note" })],
  ["sk_bound", skill({ skillId: "sk_bound", slug: "weekly-position-review", name: "周度持仓复盘", description: "每周收盘后按既定口径复盘持仓变化、加减仓理由和下周观察点。", source: "private", status: "disabled", installedAt: T1, versionId: "sv_pr_1", versionNumber: 1, releaseId: null, releaseVersion: null, taskBindingCount: 1 })],
  ["sk_pending", skill({ skillId: "sk_pending", slug: "dragon-tiger-list", name: "龙虎榜跟踪", description: "整理龙虎榜席位的买卖方向，并标注需要核实的部分。", source: "private", status: "disabled", installedAt: null, versionId: "sv_dt_1", versionNumber: 1, releaseId: null, releaseVersion: null })],
  ["sk_screening", skill({ skillId: "sk_screening", slug: "candidate-screening", name: "候选筛选", description: "帮助你发现候选标的并整理后续观察条件。", source: "release", status: "disabled", installedAt: null, versionId: "sv_cs_1", versionNumber: 1, releaseId: "rel_cs", releaseVersion: "1.0.0" })],
]);

const AGENT = { agentId: "invest-agent-primary", name: "投资助手", status: "active" };
const installedRecords = () => [...skills.values()].filter((item) => item.installedAt !== null);

function installation(record: SkillRecord) {
  return {
    installationId: `inst_${record.skillId}`, agentId: AGENT.agentId, agentName: AGENT.name, source: record.source,
    releaseId: record.releaseId, releaseVersion: record.releaseVersion, versionId: record.versionId, versionNumber: record.versionNumber, installedAt: record.installedAt ?? "",
  };
}

function installedView(record: SkillRecord) {
  return {
    installationId: `inst_${record.skillId}`,
    skillId: record.skillId,
    slug: record.slug,
    name: record.name,
    description: record.description,
    status: record.status,
    source: record.source,
    releaseId: record.releaseId,
    releaseVersion: record.releaseVersion,
    versionId: record.versionId,
    versionNumber: record.versionNumber,
    installedAt: record.installedAt,
    availableUpgrade: record.availableUpgrade,
    isPrivateSkill: record.source === "private",
    taskBindingCount: record.taskBindingCount,
  };
}

function catalogView(record: SkillRecord) {
  return {
    skillId: record.skillId, slug: record.slug, name: record.name, description: record.description,
    releaseId: record.releaseId, releaseVersion: record.releaseVersion, versionId: record.versionId, source: record.source,
  };
}

/** 技能目录 = 未安装的技能。私有技能删了就是删了，不进目录；预置技能删除后可找回。 */
const catalogRecords = () => [...skills.values()].filter((item) => item.installedAt === null && (item.source === "release" || item.skillId === "sk_pending"));

function idOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export const skillsCommands: MockCommandTable = {
  "skill.list_installed": () => ({ ok: true, data: { agent: AGENT, items: installedRecords().map(installedView) } }),

  "skill.list_catalog": () => ({ ok: true, data: { items: catalogRecords().map(catalogView) } }),

  "skill.list_private": () => ({
    ok: true,
    data: {
      items: [...skills.values()].filter((item) => item.source === "private").map((item) => ({
        skillId: item.skillId, slug: item.slug, name: item.name, description: item.description,
        status: item.installedAt === null ? "none" : item.status,
        currentVersionId: item.versionId, currentVersionNumber: item.versionNumber,
        currentVersionApprovedAt: item.installedAt, pendingDraft: null, versionCount: 1, derivedFromReleaseId: null,
        installation: item.installedAt === null ? null : installation(item),
        availableUpgrade: item.availableUpgrade, taskBindingCount: item.taskBindingCount, assetId: item.assetId,
        createdAt: item.installedAt ?? T1, updatedAt: item.installedAt ?? T1,
      })),
    },
  }),

  "skill.list_project_files": () => ({ ok: true, data: { items: [] } }),

  "skill.get": (payload) => {
    const record = skills.get(idOf((payload as { skillId?: unknown })?.skillId));
    if (!record) return { ok: false, code: "INVALID_REQUEST", message: "Skill 不存在" };
    const view = installedView(record);
    return {
      ok: true,
      data: {
        skill: {
          skillId: view.skillId, slug: view.slug, name: view.name, description: view.description, status: view.status,
          currentVersionId: view.versionId, currentVersionNumber: view.versionNumber, currentVersionApprovedAt: view.installedAt,
          pendingDraft: null, versionCount: 1, derivedFromReleaseId: null,
          installation: record.installedAt === null ? null : installation(record),
          availableUpgrade: view.availableUpgrade, taskBindingCount: view.taskBindingCount, assetId: record.assetId,
          createdAt: record.installedAt ?? T1, updatedAt: record.installedAt ?? T1,
        },
        versions: [{
          versionId: record.versionId, versionNumber: record.versionNumber, status: "approved", origin: record.source,
          approvedBy: record.source === "private" ? "primary" : null, approvedAt: record.installedAt,
          supersedesVersionNumber: null, derivedFromVersionNumber: null, createdAt: record.installedAt ?? T1,
        }],
        installations: record.installedAt === null ? [] : [installation(record)],
        taskUsage: [],
        relatedMethodIds: [],
        content: { versionId: record.versionId, versionNumber: record.versionNumber, text: `# ${record.name}\n\n${record.description ?? ""}` },
      },
    };
  },

  /** 禁用/启用：只改安装状态，安装历史保留。 */
  "skill.installation_status": (payload) => {
    const { skillId, enabled } = (payload ?? {}) as { skillId?: string; enabled?: boolean };
    const record = skills.get(String(skillId ?? ""));
    if (!record || record.installedAt === null) return { ok: false, code: "INVALID_REQUEST", message: "Skill 未安装" };
    record.status = enabled ? "installed" : "disabled";
    return { ok: true, data: { skillId: record.skillId, enabled: Boolean(enabled) } };
  },

  /** 安装或升级：带 versionId 就装到那个版本；否则落到当前版本。 */
  "skill.install": (payload) => {
    const { skillId, versionId } = (payload ?? {}) as { skillId?: string; versionId?: string };
    const record = skills.get(String(skillId ?? ""));
    if (!record) return { ok: false, code: "INVALID_REQUEST", message: "Skill 不存在" };
    if (record.skillId === "sk_upgrade" && record.availableUpgrade) {
      return { ok: false, code: "INTERNAL_ERROR", message: "新版本内容读取失败，请稍后重试", retryable: true };
    }
    const upgrade = record.availableUpgrade?.versionId === versionId ? record.availableUpgrade : null;
    if (upgrade) {
      record.versionId = upgrade.versionId;
      record.versionNumber = upgrade.versionNumber;
      record.releaseId = upgrade.releaseId;
      record.releaseVersion = upgrade.releaseVersion;
      record.availableUpgrade = null;
    }
    record.installedAt = record.installedAt ?? new Date().toISOString();
    record.status = "installed";
    return { ok: true, data: { skillId: record.skillId, versionId: record.versionId, versionNumber: record.versionNumber, status: "installed" } };
  },

  /** 启用指定版本（approve → current）。 */
  "skill.set_enabled": (payload) => {
    const { skillId, versionId } = (payload ?? {}) as { skillId?: string; versionId?: string };
    const record = skills.get(String(skillId ?? ""));
    if (!record || record.versionId !== versionId) return { ok: false, code: "INVALID_REQUEST", message: "版本不存在" };
    record.installedAt = record.installedAt ?? new Date().toISOString();
    record.status = "installed";
    return { ok: true, data: { skillId: record.skillId, versionId, enabled: true } };
  },

  /** 卸载（页面语义=删除）。 */
  "skill.uninstall": (payload) => {
    const { skillId } = (payload ?? {}) as { skillId?: string };
    const record = skills.get(String(skillId ?? ""));
    if (!record || record.installedAt === null) return { ok: false, code: "INVALID_REQUEST", message: "Skill 未安装" };
    if (record.taskBindingCount > 0) return { ok: false, code: "INVALID_REQUEST", message: `有 ${record.taskBindingCount} 个任务引用此技能；请先调整任务依赖` };
    record.installedAt = null;
    record.status = "disabled";
    record.availableUpgrade = null;
    return { ok: true, data: { skillId: record.skillId, removed: true } };
  },
};
