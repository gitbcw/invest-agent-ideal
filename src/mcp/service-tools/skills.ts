import { sqlite } from "../../db/index.js";
import { AgentSpaceError } from "../../services/agent-space/core.js";
import { listPortalPrivateSkills, portalApproveSkillVersion, portalCreateSkill, portalEditSkill, portalInstallSkill, portalRemoveInstalledSkill, portalSetInstalledSkillEnabled, resolvePortalAgent, resolveSkillInstallTarget } from "../../services/agent-space/portal-actions.js";
import { getVersionRow as getSkillVersionRow } from "../../services/agent-space/skills.js";
import { DEFAULT_PROJECT_ID } from "../../lib/user-context.js";
import type { ServiceToolContext } from "./context.js";
import { skillToolScope, userDomainSkillRow, isAgentManageableSkill } from "./context.js";
import { prepareBoundConfirmation } from "./confirmation.js";
import { audit, stringInput } from "./common.js";

/** 每次 Portal 动作必须独立 ctx：同一 sourceRef（userId:idempotencyKey）只能命名
 * 一个操作，approve 与 install 复用同一把钥匙会被拒绝。 */
function skillToolCtx(context: ServiceToolContext, operation: string) {
  return {
    scope: skillToolScope(context),
    actor: `agent:${context.userId}`,
    idempotencyKey: `agent:skill:${operation}:${context.userId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
  };
}

/** 系统域（预置）技能的结构化拒绝：与技能管理页权限一致，对话 Agent 只能
 * 操作当前 scope 的用户私有技能（publishArtifact catch 范式，执行代理依赖
 * 错误文本自纠，裸异常会被误判为工具不可用）。 */
function skillGuardRejection(
  skillId: string,
  context: ServiceToolContext,
  action: string,
  reason?: string,
) {
  return {
    ok: false,
    error: "SKILL_NOT_USER_MANAGEABLE",
    userId: context.userId,
    instanceId: context.instanceId,
    skillId,
    message: reason
      ? `技能 ${skillId} ${reason}：对话 Agent 只能${action}当前 scope 的用户私有技能，系统域/预置技能不可操作（与技能管理页权限一致）。`
      : `技能 ${skillId} 不存在、不属于当前 scope 或是系统域（预置）技能：对话 Agent 只能${action}当前 scope 的用户私有技能，与技能管理页权限一致。`,
    hint: "先用 skill.list 查看当前 scope 的私有技能与安装状态，确认 skillId 无误；系统提供的技能请用户在技能管理页处理。",
  };
}

function latestDraftSkillVersionId(scope: ReturnType<typeof skillToolScope>, skillId: string): string | null {
  const row = sqlite
    .prepare(
      `SELECT version_id FROM agent_space_skill_versions
       WHERE skill_id=? AND user_id=? AND project_id=? AND instance_id=? AND status='draft'
       ORDER BY version_number DESC LIMIT 1`,
    )
    .get(skillId, scope.userId, scope.projectId, scope.instanceId) as { version_id: string } | undefined;
  return row?.version_id ?? null;
}

async function listSkillTool(_input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const items = listPortalPrivateSkills(skillToolScope(context));
  return { ok: true, userId: context.userId, instanceId: context.instanceId, items };
}

async function installSkillTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const skillId = stringInput(input?.skillId);
  if (!skillId) throw new Error("skillId is required");
  const scope = skillToolScope(context);
  const row = userDomainSkillRow(skillId);
  if (!isAgentManageableSkill(row)) return skillGuardRejection(skillId, context, "安装/启用");
  const releaseId = stringInput(input?.releaseId);
  if (releaseId) {
    return skillGuardRejection(skillId, context, "安装/启用", "是系统发布（releaseId 仅用于系统域发布，对话 Agent 只能安装私有技能版本）");
  }
  let versionId = stringInput(input?.versionId) || undefined;
  if (!versionId) {
    const skill = sqlite
      .prepare(
        `SELECT current_private_version_id FROM agent_space_skills
         WHERE skill_id=? AND domain='user' AND user_id=? AND project_id=? AND instance_id=?`,
      )
      .get(skillId, scope.userId, scope.projectId, scope.instanceId) as { current_private_version_id: string | null } | undefined;
    if (!skill) return skillGuardRejection(skillId, context, "安装/启用", "不属于当前 scope");
    versionId = latestDraftSkillVersionId(scope, skillId) ?? skill.current_private_version_id ?? undefined;
    if (!versionId) throw new Error(`skill ${skillId} has no versions to install`);
  }
  const target = resolveSkillInstallTarget(scope, skillId, undefined, versionId);
  if (target.source === "private") {
    const version = getSkillVersionRow(target.versionId);
    if (version.status === "draft") {
      portalApproveSkillVersion(skillToolCtx(context, "approve-version"), skillId, version.version_id);
    }
  }
  const agent = resolvePortalAgent(scope, stringInput(input?.agentId) || undefined);
  const ctx = skillToolCtx(context, "install");
  const installation = portalInstallSkill({
    ctx,
    agentId: agent.agentId,
    skillId,
    source: target.source,
    releaseId: target.releaseId,
    versionId: target.versionId,
    installedBy: ctx.actor,
  });
  await audit(context, {
    operation: "skill.install",
    resourceType: "agent_space_agent_skill_installation",
    resourceId: installation.installation_id,
    requestBody: { skillId, versionId: target.versionId, agentId: agent.agentId },
    resultSummary: `installed skill ${skillId}@${target.versionId} on agent ${agent.agentId}`,
  });
  return {
    ok: true,
    userId: context.userId,
    instanceId: context.instanceId,
    agent,
    installation: { installationId: installation.installation_id, skillId: installation.skill_id, versionId: installation.version_id, status: installation.status },
    note: "技能已安装并启用，立即生效（无需确认）。",
  };
}

async function setSkillEnabledTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const skillId = stringInput(input?.skillId);
  if (!skillId) throw new Error("skillId is required");
  if (typeof input?.enabled !== "boolean") throw new Error("enabled must be boolean");
  const scope = skillToolScope(context);
  const ctx = skillToolCtx(context, "set-enabled");
  if (input.enabled) {
    const row = userDomainSkillRow(skillId);
    if (!isAgentManageableSkill(row)) return skillGuardRejection(skillId, context, "启用");
    const agent = resolvePortalAgent(scope, stringInput(input?.agentId) || undefined);
    const result = portalSetInstalledSkillEnabled(ctx, agent.agentId, skillId, true);
    await audit(context, {
      operation: "skill.set_enabled",
      resourceType: "agent_space_agent_skill_installation",
      resourceId: result.installationId,
      requestBody: { skillId, enabled: true, agentId: agent.agentId },
      resultSummary: `enabled skill ${skillId}`,
    });
    return { ok: true, userId: context.userId, instanceId: context.instanceId, agent, result, note: "技能已启用，立即生效（无需确认）。" };
  }
  const confirmation = await prepareBoundConfirmation(input, context, "skill.set_enabled");
  const boundSkillId = stringInput(confirmation.payload.skillId) || skillId;
  const row = userDomainSkillRow(boundSkillId);
  if (!isAgentManageableSkill(row)) return skillGuardRejection(boundSkillId, context, "停用");
  const agent = resolvePortalAgent(scope, stringInput(confirmation.payload.agentId) || stringInput(input?.agentId) || undefined);
  const result = portalSetInstalledSkillEnabled(ctx, agent.agentId, boundSkillId, false);
  await confirmation.consume();
  await audit(context, {
    operation: "skill.set_enabled",
    resourceType: "agent_space_agent_skill_installation",
    resourceId: result.installationId,
    requestBody: { skillId: boundSkillId, enabled: false, agentId: agent.agentId },
    resultSummary: `disabled skill ${boundSkillId}`,
  });
  return { ok: true, userId: context.userId, instanceId: context.instanceId, agent, result, note: "技能已停用。" };
}

async function uninstallSkillTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  // 卸载即墓碑：技能本体从列表与目录消失；removeInstalledSkill 对 taskBindingCount>0 拒绝。
  const confirmation = await prepareBoundConfirmation(input, context, "skill.uninstall");
  const skillId = stringInput(confirmation.payload.skillId) || stringInput(input?.skillId);
  if (!skillId) throw new Error("skillId is required");
  const scope = skillToolScope(context);
  const ctx = skillToolCtx(context, "uninstall");
  const row = userDomainSkillRow(skillId);
  if (!isAgentManageableSkill(row)) return skillGuardRejection(skillId, context, "卸载");
  const agent = resolvePortalAgent(scope, stringInput(confirmation.payload.agentId) || stringInput(input?.agentId) || undefined);
  const result = portalRemoveInstalledSkill(ctx, agent.agentId, skillId);
  await confirmation.consume();
  await audit(context, {
    operation: "skill.uninstall",
    resourceType: "agent_space_agent_skill_installation",
    resourceId: result.installationId,
    requestBody: { skillId, agentId: agent.agentId },
    resultSummary: `uninstalled skill ${skillId}`,
  });
  return { ok: true, userId: context.userId, instanceId: context.instanceId, agent, result, note: "技能已删除：该技能已从列表与目录彻底移除，不可找回；如需类似能力请重新创建。" };
}

async function editSkillTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const skillId = stringInput(input?.skillId);
  if (!skillId) throw new Error("skillId is required");
  const text = typeof input?.text === "string" ? input.text : "";
  if (!text.trim()) throw new Error("text is required");
  const name = stringInput(input?.name) || undefined;
  const description = stringInput(input?.description) || undefined;
  try {
    const result = await portalEditSkill({
      scope: skillToolScope(context),
      skillId,
      text,
      name,
      description,
      actor: `agent:${context.userId}`,
      idempotencyKey: `agent:skill-edit:${context.userId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
    });
    await audit(context, {
      operation: "skill.edit",
      resourceType: "agent_space_skill",
      resourceId: skillId,
      requestBody: { skillId, name: name ?? null },
      resultSummary: `edited private skill ${skillId}; new draft version ${result.version.version_number}`,
    });
    return {
      ok: true,
      userId: context.userId,
      instanceId: context.instanceId,
      skillId,
      version: { versionId: result.version.version_id, versionNumber: result.version.version_number, status: result.version.status },
      note: "已保存为新版本草案；可立即用 skill.install 启用生效（启用不需要确认）。",
    };
  } catch (error) {
    if (error instanceof AgentSpaceError && (error.code === "AGENT_SPACE_NOT_FOUND" || error.code === "AGENT_SPACE_SCOPE_MISMATCH")) {
      return skillGuardRejection(skillId, context, "编辑");
    }
    throw error;
  }
}

export async function dispatchSkills(name: string, input: Record<string, unknown> | undefined, context: ServiceToolContext): Promise<unknown> {
  switch (name) {
    case "skill.create": {
      // 创建结果是私有 Skill 草案；用户在对话中明确要求「做成技能」时，
      // 由 agent 同轮编排 skill.install 启用。
      if (!context.conversationId) {
        return {
          ok: false,
          error: "SKILL_CREATE_REQUIRES_CONVERSATION",
          message: "创建 Skill 只能发生在用户对话中（内容须为用户已确认的）；定时/任务上下文无此工具。",
        };
      }
      const scope = {
        userId: context.userId,
        projectId: context.projectId || DEFAULT_PROJECT_ID,
        instanceId: context.instanceId,
      };
      const slug = typeof input?.slug === "string" ? input.slug.trim() : "";
      const name = typeof input?.name === "string" ? input.name.trim() : "";
      const description = typeof input?.description === "string" && input.description.trim() ? input.description.trim() : undefined;
      const text = typeof input?.text === "string" ? input.text : "";
      if (!slug || !name || !text.trim()) {
        return { ok: false, error: "invalid_tool_input", tool: name, message: "slug, name and non-empty text are required" };
      }
      const created = await portalCreateSkill({
        scope,
        slug,
        name,
        description,
        text,
        actor: `agent:${context.userId}`,
        idempotencyKey: `agent:skill-create:${context.userId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
      });
      await audit(context, {
        operation: name,
        resourceType: "agent_space_skill",
        resourceId: created.skill.skill_id,
        requestBody: { slug, name },
        resultSummary: `created private skill draft "${name}" (draft; enable via skill.install in-conversation)`,
      });
      return {
        ok: true,
        userId: context.userId,
        instanceId: context.instanceId,
        skill: { skillId: created.skill.skill_id, slug: created.skill.slug, name: created.skill.name, status: "draft_pending_approval" },
        note: "Skill 已保存为私有草案；用户在对话中明确要求「做成技能/创建技能」时，创建后应立即用 skill.install 启用，并告知用户「已创建并启用」。",
      };
    }
    case "skill.list":
      return listSkillTool(input, context);
    case "skill.install":
      return installSkillTool(input, context);
    case "skill.set_enabled":
      return setSkillEnabledTool(input, context);
    case "skill.uninstall":
      return uninstallSkillTool(input, context);
    case "skill.edit":
      return editSkillTool(input, context);
    default:
      throw new Error(`Unknown service tool: ${name}`);
  }
}
