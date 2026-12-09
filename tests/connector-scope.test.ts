import assert from "node:assert/strict";
import test from "node:test";
import { config } from "../src/lib/config.js";
import type { AiProjectRuntimeContext } from "../src/platform/project-registry.js";
import { connectorScopeAllowed, scopeFromEnv, scopeFromProject } from "../src/portal/connector/scope.js";

const INCLUDE = "PORTAL_CONNECTOR_INCLUDE_ASSISTANTS";
const EXCLUDE = "PORTAL_CONNECTOR_EXCLUDE_ASSISTANTS";
const SCOPE_ENV = [
  INCLUDE,
  EXCLUDE,
  "PORTAL_USER_ID",
  "PORTAL_INSTANCE_ID",
  "PORTAL_ASSISTANT_ID",
  "PORTAL_PROJECT_ID",
  "PORTAL_CONNECTOR_ID",
  "PORTAL_CONNECTOR_ID_PREFIX",
  "PORTAL_CONNECTOR_RUNTIME_LABEL",
  "PORTAL_CONNECTOR_DISPLAY_NAME",
];

function project(overrides: Partial<AiProjectRuntimeContext> = {}): AiProjectRuntimeContext {
  return {
    projectId: "proj-alice",
    instanceId: "invest-agent-alice",
    legacyProjectId: "invest-agent",
    projectType: "personal",
    ownerUserId: "alice",
    name: "Alice",
    status: "active",
    backend: "mastra",
    skillBundleId: "default",
    permissions: [],
    dashboardType: "personal",
    allowedTools: [],
    resourceTypes: [],
    config: {},
    createdAt: "2026-12-09T00:00:00.000Z",
    updatedAt: "2026-12-09T00:00:00.000Z",
    ...overrides,
  };
}

/** 设定这批环境变量后执行；没列出的清空，跑完恢复原值。 */
async function withEnv<T>(vars: Record<string, string>, run: () => Promise<T> | T): Promise<T> {
  const before = new Map(SCOPE_ENV.map((name) => [name, process.env[name]] as const));
  const localOnly = config.portal.localOnly;
  for (const name of SCOPE_ENV) {
    if (name in vars) process.env[name] = vars[name]!;
    else delete process.env[name];
  }
  config.portal.localOnly = false;
  try {
    return await run();
  } finally {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    config.portal.localOnly = localOnly;
  }
}

// 连接器只为自己名下的助手服务。名单由部署脚本写进环境变量；这些用例逐条对应名单判断的分支，
// 每一条都验证过：把对应的判断改反，这里会变红。
test("没有名单时不限制", async () => {
  await withEnv({}, () => {
    assert.equal(connectorScopeAllowed(project()), true);
    assert.equal(connectorScopeAllowed(project({ instanceId: "invest-agent-bob", ownerUserId: "bob" })), true);
  });
});

test("只看空白项的名单等同于没有名单", async () => {
  await withEnv({ [INCLUDE]: " ,  ", [EXCLUDE]: " ,," }, () => {
    assert.equal(connectorScopeAllowed(project()), true);
  });
});

test("有包含名单时，只服务实例 ID 或归属用户在名单里的助手（项两端空白忽略）", async () => {
  await withEnv({ [INCLUDE]: "invest-agent-alice, bob-owner" }, () => {
    assert.equal(connectorScopeAllowed(project()), true, "按实例 ID 命中");
    assert.equal(connectorScopeAllowed(project({ instanceId: "invest-agent-bob", ownerUserId: "bob-owner" })), true, "按归属用户命中");
    assert.equal(connectorScopeAllowed(project({ instanceId: "invest-agent-carol", ownerUserId: "carol" })), false, "不在名单里");
  });
});

test("有排除名单时，排除优先于包含", async () => {
  await withEnv({ [INCLUDE]: "invest-agent-alice,invest-agent-bob", [EXCLUDE]: "bob-owner" }, () => {
    assert.equal(connectorScopeAllowed(project()), true);
    assert.equal(connectorScopeAllowed(project({ instanceId: "invest-agent-bob", ownerUserId: "bob-owner" })), false, "同时在两份名单里：排除");
  });
  await withEnv({ [EXCLUDE]: "alice" }, () => {
    assert.equal(connectorScopeAllowed(project()), false);
    assert.equal(connectorScopeAllowed(project({ instanceId: "invest-agent-alice", ownerUserId: "someone-else" })), true, "排除名单按归属用户匹配，不按实例 ID");
  });
});

test("本机开发模式下始终服务，名单不生效", async () => {
  await withEnv({ [EXCLUDE]: "alice" }, () => {
    config.portal.localOnly = true;
    assert.equal(connectorScopeAllowed(project()), true);
  });
});

test("连接器范围：环境变量没设时用默认值", async () => {
  assert.deepEqual(await withEnv({}, () => scopeFromEnv()), {
    userId: "primary",
    instanceId: "invest-agent-primary",
    assistantId: "invest-agent-primary",
    projectId: "invest-agent",
    connectorId: "local-invest-agent-primary",
    displayName: "local 投资助手",
  });
});

test("连接器范围：环境变量设了就以它为准", async () => {
  assert.deepEqual(
    await withEnv(
      {
        PORTAL_USER_ID: "alice",
        PORTAL_INSTANCE_ID: "invest-agent-alice",
        PORTAL_PROJECT_ID: "proj-x",
        PORTAL_CONNECTOR_ID_PREFIX: "prod",
        PORTAL_CONNECTOR_RUNTIME_LABEL: "生产",
      },
      () => scopeFromEnv(),
    ),
    {
      userId: "alice",
      instanceId: "invest-agent-alice",
      assistantId: "invest-agent-alice",
      projectId: "proj-x",
      connectorId: "prod-invest-agent-alice",
      displayName: "生产 投资助手",
    },
  );
  const explicit = await withEnv(
    {
      PORTAL_ASSISTANT_ID: "custom-assistant",
      PORTAL_CONNECTOR_ID: "fixed-connector-id",
      PORTAL_CONNECTOR_DISPLAY_NAME: "指定名称",
    },
    () => scopeFromEnv(),
  );
  assert.deepEqual(
    { assistantId: explicit.assistantId, connectorId: explicit.connectorId, displayName: explicit.displayName },
    { assistantId: "custom-assistant", connectorId: "fixed-connector-id", displayName: "指定名称" },
    "显式指定的连接器 ID、显示名称优先于拼出来的",
  );
});

test("从项目推导连接器范围：归属用户与实例来自项目，没有旧项目 ID 时用默认项目", async () => {
  await withEnv({ PORTAL_CONNECTOR_RUNTIME_LABEL: "生产" }, () => {
    assert.deepEqual(scopeFromProject(project()), {
      userId: "alice",
      assistantId: "invest-agent-alice",
      instanceId: "invest-agent-alice",
      projectId: "invest-agent",
      connectorId: "local-invest-agent-alice",
      displayName: "生产 Alice",
    });
    assert.equal(scopeFromProject(project({ legacyProjectId: "" })).projectId, "invest-agent", "旧项目 ID 为空时回退到默认项目");
    assert.equal(scopeFromProject(project({ name: "" })).displayName, "生产 alice 投资助手", "项目没有名称时用归属用户");
    assert.equal(scopeFromProject(project({ legacyProjectId: "proj-legacy" })).projectId, "proj-legacy");
  });
});
