import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const root = mkdtempSync(path.join(os.tmpdir(), "invest-agent-context-refs-"));
process.env.NODE_ENV = "test";
process.env.DB_PATH = path.join(root, "context-refs.db");
process.env.WORKSPACE_ROOT = path.join(root, "workspaces");
process.env.RUNTIME_DATA_ROOT = path.join(root, "runtime");
process.env.MASTRA_PROJECTS_ROOT = path.join(root, "projects");
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const scopeA = { userId: "context-user-a", projectId: "invest-agent", instanceId: "context-instance-a" };
const scopeB = { userId: "context-user-b", projectId: "invest-agent", instanceId: "context-instance-b" };

const fixture = (async () => {
  const db = await import("../src/db/index.js");
  db.initDb();
  const { registerTestProject } = await import("./helpers/mastra-project.js");
  await registerTestProject(scopeA);
  await registerTestProject(scopeB);
  const assets = await import("../src/services/user-assets.js");
  const contexts = await import("../src/services/conversation-context-refs.js");
  return { assets, contexts };
})();

test("asset context refs use canonical metadata and reject cross-scope access", async () => {
  const { assets, contexts } = await fixture;
  const asset = await assets.createUserAsset({
    ...scopeA,
    name: "真实文件名",
    fileName: "context.md",
    mimeType: "text/markdown",
    bytes: Buffer.from("# context\n"),
  });

  const [resolved] = await contexts.resolveConversationContextRefs(scopeA, [{
    kind: "asset",
    id: asset.assetId,
    versionId: asset.currentVersionId,
    label: "伪造名称",
  }]);
  assert.deepEqual(resolved, {
    kind: "asset",
    id: asset.assetId,
    versionId: asset.currentVersionId,
    label: "真实文件名",
  });

  await assert.rejects(
    () => contexts.resolveConversationContextRefs(scopeA, [{
      kind: "asset",
      id: asset.assetId,
      versionId: "version_missing",
      label: "真实文件名",
    }]),
    (error: unknown) => error instanceof contexts.ConversationContextRefError
      && error.code === "CONTEXT_REF_VERSION_MISMATCH",
  );

  await assert.rejects(
    () => contexts.resolveConversationContextRefs(scopeB, [{
      kind: "asset",
      id: asset.assetId,
      versionId: asset.currentVersionId,
      label: "真实文件名",
    }]),
    (error: unknown) => error instanceof contexts.ConversationContextRefError
      && error.code === "CONTEXT_REF_NOT_FOUND",
  );
});
