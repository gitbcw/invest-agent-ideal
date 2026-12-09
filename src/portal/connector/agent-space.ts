import { AgentSpaceError } from "../../services/agent-space/core.js";
import { listProjectSkillPreviews } from "../../services/agent-space/project-skills.js";
import { createStrategy, editStrategy, listStrategies, setPrimaryStrategy } from "../../services/agent-space/strategy-actions.js";
import { comparePortalSkillVersions, diffPortalMethodVersions, getPortalMethodCard, getPortalMethodDetail, getPortalSkillDetail, listPortalAgents, listPortalInstalledSkills, listPortalSkillCatalog, listPortalMethodAssets, listPortalPrivateSkills, portalAdoptMethodVersion, portalApproveSkillVersion, portalCreateSkill, portalEditSkill, portalInstallSkill, portalReadoptMethodVersion, portalRemoveInstalledSkill, portalSetInstalledSkillEnabled, portalRetireMethod, resolvePortalAgent, resolveSkillInstallTarget, assertPortalManageableSkill } from "../../services/agent-space/portal-actions.js";
import type { PortalEnvelope, PortalPayload, PortalResponse } from "./protocol.js";
import { TYPES, fail } from "./protocol.js";
import type { ConnectorScope } from "./scope.js";
import { localPayloadScope, automationScope } from "./scope.js";
import { workspaceString, workspaceText, workspaceConstraints, workspaceActionKey, portalActor, agentSpaceCall } from "./payload.js";

export async function handleAgentSpaceCommand(scope: ConnectorScope,  _commandScope: ReturnType<typeof localPayloadScope>,  message: PortalEnvelope<PortalPayload>,  finish: (response: PortalResponse) => PortalResponse): Promise<PortalResponse> {
  switch (message.type) {
    case TYPES.METHOD_LIST: {
      const s = automationScope(scope);
      // 2026-10-08「我的策略」裁决：列表改带主策略标记（isPrimary），形状来自
      // strategy-actions 的 StrategyCard；agents 一并返回供切换主策略。
      return finish(await agentSpaceCall(message, () => ({ items: listStrategies(s), agents: listPortalAgents(s) })));
    }
    case TYPES.STRATEGY_SET_PRIMARY: {
      const s = automationScope(scope);
      const strategyId = workspaceString(message.payload, "strategyId", { required: true, max: 100 })!;
      return finish(await agentSpaceCall(message, () => {
        const strategy = setPrimaryStrategy({ scope: s, strategyId, actor: portalActor(scope) });
        return { strategy };
      }));
    }
    case TYPES.METHOD_ASSET_LIST: {
      const s = automationScope(scope);
      return finish(await agentSpaceCall(message, async () => ({ items: await listPortalMethodAssets(s) })));
    }
    case TYPES.METHOD_GET: {
      const s = automationScope(scope);
      const methodId = workspaceString(message.payload, "methodId", { required: true, max: 100 })!;
      return finish(await agentSpaceCall(message, () => getPortalMethodDetail(s, methodId)));
    }
    case TYPES.METHOD_VERSIONS: {
      const s = automationScope(scope);
      const methodId = workspaceString(message.payload, "methodId", { required: true, max: 100 })!;
      return finish(await agentSpaceCall(message, async () => {
        const detail = await getPortalMethodDetail(s, methodId);
        return { method: detail.method, versions: detail.versions };
      }));
    }
    case TYPES.METHOD_DIFF: {
      const s = automationScope(scope);
      const fromVersionId = workspaceString(message.payload, "fromVersionId", { required: true, max: 100 })!;
      const toVersionId = workspaceString(message.payload, "toVersionId", { required: true, max: 100 })!;
      return finish(await agentSpaceCall(message, () => diffPortalMethodVersions(s, fromVersionId, toVersionId)));
    }
    case TYPES.METHOD_CREATE: {
      const s = automationScope(scope);
      const input = {
        scope: s,
        name: workspaceString(message.payload, "name", { required: true })!,
        description: workspaceString(message.payload, "description"),
        text: workspaceText(message.payload),
        adoptionNote: workspaceString(message.payload, "adoptionNote", { max: 2000 }),
        adoptionConstraints: workspaceConstraints(message.payload),
        actor: portalActor(scope),
        idempotencyKey: workspaceActionKey(message, message.payload),
      };
      // 2026-10-08「我的策略」：创建即采用（内容来自用户在页面确认的输入）；
      // 无主策略时自动绑定为主策略。
      return finish(await agentSpaceCall(message, async () => {
        const created = await createStrategy({ scope: s, name: input.name, text: input.text, actor: portalActor(scope), idempotencyKey: input.idempotencyKey });
        return { method: getPortalMethodCard(s, created.strategy.strategyId), becamePrimary: created.becamePrimary };
      }));
    }
    case TYPES.METHOD_ADD_VERSION: {
      const s = automationScope(scope);
      const input = {
        scope: s,
        methodId: workspaceString(message.payload, "methodId", { required: true, max: 100 })!,
        text: workspaceText(message.payload),
        fileName: workspaceString(message.payload, "fileName"),
        adoptionNote: workspaceString(message.payload, "adoptionNote", { max: 2000 }),
        adoptionConstraints: workspaceConstraints(message.payload),
        actor: portalActor(scope),
        idempotencyKey: workspaceActionKey(message, message.payload),
      };
      // 2026-10-08「我的策略」：编辑保存即采用（editStrategy 内含 approve+adopt）；
      // 主策略内容随下轮装配更新。
      return finish(await agentSpaceCall(message, async () => {
        const strategy = await editStrategy({ scope: s, strategyId: input.methodId, text: input.text, actor: portalActor(scope), idempotencyKey: input.idempotencyKey });
        return {
          method: getPortalMethodCard(s, input.methodId),
          version: { versionId: strategy.currentVersionId ?? "", versionNumber: 0, status: "approved", createdAt: strategy.updated_at },
          strategy,
        };
      }));
    }
    case TYPES.METHOD_ADOPT: {
      const s = automationScope(scope);
      const methodId = workspaceString(message.payload, "methodId", { required: true, max: 100 })!;
      const versionId = workspaceString(message.payload, "versionId", { required: true, max: 100 })!;
      const mode = workspaceString(message.payload, "mode", { max: 20 }) ?? "adopt";
      const ctx = { scope: s, actor: portalActor(scope), idempotencyKey: workspaceActionKey(message, message.payload) };
      return finish(await agentSpaceCall(message, () => {
        if (mode === "readopt") return portalReadoptMethodVersion(ctx, methodId, versionId);
        if (mode !== "adopt") throw new AgentSpaceError("AGENT_SPACE_ARGUMENT_INVALID", "mode must be adopt or readopt");
        return portalAdoptMethodVersion(ctx, methodId, versionId);
      }));
    }
    case TYPES.METHOD_REVOKE: {
      const s = automationScope(scope);
      const methodId = workspaceString(message.payload, "methodId", { required: true, max: 100 })!;
      const ctx = { scope: s, actor: portalActor(scope), idempotencyKey: workspaceActionKey(message, message.payload) };
      return finish(await agentSpaceCall(message, () => ({ method: portalRetireMethod(ctx, methodId) })));
    }
    case TYPES.SKILL_LIST_PRIVATE: {
      const s = automationScope(scope);
      return finish(await agentSpaceCall(message, () => ({ items: listPortalPrivateSkills(s) })));
    }
    case TYPES.SKILL_LIST_INSTALLED: {
      const s = automationScope(scope);
      const agentId = workspaceString(message.payload, "agentId", { max: 100 });
      return finish(await agentSpaceCall(message, () => listPortalInstalledSkills(s, agentId)));
    }
    case TYPES.SKILL_LIST_CATALOG: {
      const s = automationScope(scope);
      return finish(await agentSpaceCall(message, () => listPortalSkillCatalog(s)));
    }
    case TYPES.SKILL_LIST_PROJECT_FILES: {
      const s = automationScope(scope);
      return finish(await agentSpaceCall(message, async () => ({ items: await listProjectSkillPreviews(s) })));
    }
    case TYPES.SKILL_GET: {
      const s = automationScope(scope);
      const skillId = workspaceString(message.payload, "skillId", { required: true, max: 100 })!;
      return finish(await agentSpaceCall(message, () => getPortalSkillDetail(s, skillId)));
    }
    case TYPES.SKILL_CREATE: {
      const s = automationScope(scope);
      const input = {
        scope: s,
        slug: workspaceString(message.payload, "slug", { required: true })!,
        name: workspaceString(message.payload, "name", { required: true })!,
        description: workspaceString(message.payload, "description"),
        text: workspaceText(message.payload),
        actor: portalActor(scope),
        idempotencyKey: workspaceActionKey(message, message.payload),
      };
      return finish(await agentSpaceCall(message, () => portalCreateSkill(input)));
    }
    case TYPES.SKILL_EDIT: {
      const s = automationScope(scope);
      const input = {
        scope: s,
        skillId: workspaceString(message.payload, "skillId", { required: true, max: 100 })!,
        text: workspaceText(message.payload),
        fileName: workspaceString(message.payload, "fileName"),
        actor: portalActor(scope),
        idempotencyKey: workspaceActionKey(message, message.payload),
      };
      return finish(await agentSpaceCall(message, () => portalEditSkill(input)));
    }
    case TYPES.SKILL_COMPARE_VERSIONS: {
      const s = automationScope(scope);
      const fromVersionId = workspaceString(message.payload, "fromVersionId", { required: true, max: 100 })!;
      const toVersionId = workspaceString(message.payload, "toVersionId", { required: true, max: 100 })!;
      return finish(await agentSpaceCall(message, () => comparePortalSkillVersions(s, fromVersionId, toVersionId)));
    }
    case TYPES.SKILL_SET_ENABLED: {
      const s = automationScope(scope);
      const skillId = workspaceString(message.payload, "skillId", { required: true, max: 100 })!;
      const versionId = workspaceString(message.payload, "versionId", { required: true, max: 100 })!;
      if (message.payload?.enabled !== true) {
        return finish(fail(message.type, message.requestId, "AGENT_SPACE_UNSUPPORTED", "first version disables via uninstall; enabled must be true to approve a version"));
      }
      const ctx = { scope: s, actor: portalActor(scope), idempotencyKey: workspaceActionKey(message, message.payload) };
      return finish(await agentSpaceCall(message, () => portalApproveSkillVersion(ctx, skillId, versionId)));
    }
    case TYPES.SKILL_INSTALL:
    case TYPES.SKILL_UPGRADE: {
      const s = automationScope(scope);
      const skillId = workspaceString(message.payload, "skillId", { required: true, max: 100 })!;
      const releaseId = workspaceString(message.payload, "releaseId", { max: 100 });
      const versionId = workspaceString(message.payload, "versionId", { max: 100 });
      const agentId = workspaceString(message.payload, "agentId", { max: 100 });
      const ctx = { scope: s, actor: portalActor(scope), idempotencyKey: workspaceActionKey(message, message.payload) };
      return finish(await agentSpaceCall(message, () => {
        assertPortalManageableSkill(skillId);
        const agent = resolvePortalAgent(s, agentId);
        const target = resolveSkillInstallTarget(s, skillId, releaseId, versionId);
        const installation = portalInstallSkill({
          ctx, agentId: agent.agentId, skillId,
          source: target.source, releaseId: target.releaseId, versionId: target.versionId,
          installedBy: portalActor(scope),
        });
        return { agent, installation: { installationId: installation.installation_id, skillId: installation.skill_id, versionId: installation.version_id, status: installation.status } };
      }));
    }
    case TYPES.SKILL_UNINSTALL: {
      const s = automationScope(scope);
      const skillId = workspaceString(message.payload, "skillId", { required: true, max: 100 })!;
      const agentId = workspaceString(message.payload, "agentId", { max: 100 });
      const ctx = { scope: s, actor: portalActor(scope), idempotencyKey: workspaceActionKey(message, message.payload) };
      return finish(await agentSpaceCall(message, () => {
        const agent = resolvePortalAgent(s, agentId);
        return { agent, result: portalRemoveInstalledSkill(ctx, agent.agentId, skillId) };
      }));
    }
    case TYPES.SKILL_INSTALLATION_STATUS: {
      const s = automationScope(scope);
      const skillId = workspaceString(message.payload, "skillId", { required: true, max: 100 })!;
      if (typeof message.payload?.enabled !== "boolean") {
        return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "enabled must be boolean"));
      }
      // 属性收窄进不了下面的闭包，先落到局部常量。
      const enabled = message.payload.enabled;
      const agentId = workspaceString(message.payload, "agentId", { max: 100 });
      const ctx = { scope: s, actor: portalActor(scope), idempotencyKey: workspaceActionKey(message, message.payload) };
      return finish(await agentSpaceCall(message, () => {
        const agent = resolvePortalAgent(s, agentId);
        return { agent, result: portalSetInstalledSkillEnabled(ctx, agent.agentId, skillId, enabled) };
      }));
    }
    default:
    return finish(fail(message.type, message.requestId, "INVALID_REQUEST", `unsupported command: ${message.type}`));
  }
}
