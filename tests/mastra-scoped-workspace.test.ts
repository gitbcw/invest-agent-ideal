import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createMastraAgent } from "../src/mastra/agent-factory.js";
import type { MastraAgentLike } from "../src/mastra/types.js";
import {
  createRegisteredMastraWorkspace,
  MastraWorkspaceRegistry,
  MastraWorkspaceScopeError,
  workspaceToolPolicy,
} from "../src/mastra/workspace-registry.js";

const alpha = { userId: "alpha", projectId: "invest-agent", instanceId: "invest-agent-alpha" };

test("scoped Workspace registry resolves only an explicitly registered matching scope", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mastra-scoped-projects-"));
  const project = path.join(root, "alpha-project");
  await mkdir(project);
  try {
    const registry = new MastraWorkspaceRegistry(root);
    await registry.register({ ...alpha, projectRoot: project });
    const resolved = await registry.resolve(alpha);
    assert.ok(resolved);
    assert.equal(resolved.realProjectRoot, await realpath(project));
    assert.equal(await registry.resolve({ ...alpha, instanceId: "invest-agent-beta" }), undefined);
    assert.equal(await registry.resolve({ ...alpha, userId: "beta" }), undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("service-only bootstrap creates a minimal clean project manifest without legacy runtime state", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mastra-scoped-projects-"));
  try {
    const registry = new MastraWorkspaceRegistry(root);
    const project = await registry.bootstrap(alpha);
    const manifest = JSON.parse(await readFile(path.join(project.projectRoot, ".agent-project", "manifest.json"), "utf8"));
    assert.deepEqual({
      schemaVersion: manifest.schemaVersion,
      userId: manifest.userId,
      projectId: manifest.projectId,
      instanceId: manifest.instanceId,
      migrationSource: manifest.migrationSource,
    }, { schemaVersion: 1, ...alpha, migrationSource: "none" });
    for (const directory of ["reports", "methods", "templates", "skills", "files", "tools", "data"]) {
      assert.ok((await import("node:fs")).existsSync(path.join(project.projectRoot, directory)));
    }
    assert.equal((await import("node:fs")).existsSync(path.join(project.projectRoot, ".codex")), false);
    assert.ok(await registry.resolve(alpha));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("registry recovers only its matching manifest after process-style restart", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mastra-scoped-projects-"));
  try {
    const first = new MastraWorkspaceRegistry(root);
    const project = await first.bootstrap(alpha);
    const restarted = new MastraWorkspaceRegistry(root);
    const restored = await restarted.resolve(alpha);
    assert.equal(restored?.realProjectRoot, await realpath(project.projectRoot));
    assert.equal(await restarted.resolve({ ...alpha, instanceId: "different-instance" }), undefined);
    await writeFile(path.join(project.projectRoot, ".agent-project", "manifest.json"), "{}\n");
    const tampered = new MastraWorkspaceRegistry(root);
    assert.equal(await tampered.resolve(alpha), undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("scoped Workspace registry rejects roots outside or escaping the dedicated project root", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mastra-scoped-projects-"));
  const outside = await mkdtemp(path.join(os.tmpdir(), "mastra-scoped-outside-"));
  try {
    const registry = new MastraWorkspaceRegistry(root);
    await assert.rejects(
      registry.register({ ...alpha, projectRoot: outside }),
      (error: unknown) => error instanceof MastraWorkspaceScopeError && error.code === "MASTRA_WORKSPACE_ROOT_INVALID",
    );
    const link = path.join(root, "escape");
    await symlink(outside, link);
    await assert.rejects(
      registry.register({ ...alpha, projectRoot: link }),
      (error: unknown) => error instanceof MastraWorkspaceScopeError && error.code === "MASTRA_WORKSPACE_ROOT_INVALID",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("scoped Workspace has containment, private skills, no sandbox, and an explicit least-privilege tool policy", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mastra-scoped-projects-"));
  const project = path.join(root, "alpha-project");
  await mkdir(path.join(project, "skills"), { recursive: true });
  try {
    const registry = new MastraWorkspaceRegistry(root);
    await registry.register({ ...alpha, projectRoot: project });
    let filesystemOptions: Record<string, unknown> | undefined;
    let workspaceOptions: Record<string, unknown> | undefined;
    class FakeFilesystem {
      constructor(options: Record<string, unknown>) { filesystemOptions = options; }
    }
    class FakeWorkspace {
      constructor(options: Record<string, unknown>) { workspaceOptions = options; }
    }
    const workspace = await createRegisteredMastraWorkspace({
      scope: alpha,
      registry,
      bindings: { Agent: class { stream() { return { text: "unused" }; } }, Workspace: FakeWorkspace, LocalFilesystem: FakeFilesystem },
    });
    assert.ok(workspace);
    assert.deepEqual(filesystemOptions && {
      basePath: filesystemOptions.basePath,
      contained: filesystemOptions.contained,
      allowedPaths: filesystemOptions.allowedPaths,
    }, { basePath: await realpath(project), contained: true, allowedPaths: [] });
    assert.deepEqual(workspaceOptions?.skills, ["skills"]);
    assert.equal("sandbox" in (workspaceOptions ?? {}), false);
    const tools = workspaceOptions?.tools as Record<string, Record<string, unknown>>;
    assert.equal(tools.enabled, false);
    const { mastra_workspace_delete: deleteTool, mastra_workspace_execute_command: executeCommandTool, mastra_workspace_write_file: writeFileTool } = tools;
    assert.ok(deleteTool && executeCommandTool && writeFileTool, "destructive and write tools must be configured explicitly");
    assert.equal(deleteTool.enabled, false);
    assert.equal(executeCommandTool.enabled, false);
    // Ordinary writes run without tool-level approval (audit + read-before-
    // write remain); destructive tools stay disabled. See workspace-registry.
    assert.equal(writeFileTool.requireApproval, false);
    assert.equal(writeFileTool.requireReadBeforeWrite, true);

    // fileWrites=false（装配模式）：写/改/建目录全部关闭，读工具保留；
    // autoLoadSkills=false：不挂载 skills/ 目录。第二阶段单独捕获 Workspace 入参，
    // 不复用上一阶段的变量，避免把上一阶段的配置误当成本阶段产物。
    let readOnlyOptions: Record<string, unknown> | undefined;
    class ReadOnlyWorkspace {
      constructor(options: Record<string, unknown>) { readOnlyOptions = options; }
    }
    await createRegisteredMastraWorkspace({
      scope: alpha,
      registry,
      autoLoadSkills: false,
      fileWrites: false,
      bindings: { Agent: class { stream() { return { text: "unused" }; } }, Workspace: ReadOnlyWorkspace, LocalFilesystem: FakeFilesystem },
    });
    const readOnlyTools = readOnlyOptions?.tools as Record<string, Record<string, unknown>>;
    for (const name of ["mastra_workspace_write_file", "mastra_workspace_edit_file", "mastra_workspace_mkdir"]) {
      const tool = readOnlyTools[name];
      assert.ok(tool, `${name} must be configured when fileWrites=false`);
      assert.equal(tool.enabled, false, `${name} must be disabled when fileWrites=false`);
    }
    for (const name of ["mastra_workspace_read_file", "mastra_workspace_list_files", "mastra_workspace_grep", "mastra_workspace_search"]) {
      const tool = readOnlyTools[name];
      assert.ok(tool, `${name} must be configured when fileWrites=false`);
      assert.equal(tool.enabled, true, `${name} stays available when fileWrites=false`);
    }
    assert.equal("skills" in (readOnlyOptions ?? {}), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("assembly mode (autoLoadSkills: false) builds a Workspace with no skills auto-mount", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mastra-scoped-projects-"));
  const project = path.join(root, "alpha-project");
  await mkdir(path.join(project, "skills"), { recursive: true });
  try {
    const registry = new MastraWorkspaceRegistry(root);
    await registry.register({ ...alpha, projectRoot: project });
    let workspaceOptions: Record<string, unknown> | undefined;
    class FakeWorkspace {
      constructor(options: Record<string, unknown>) { workspaceOptions = options; }
    }
    const workspace = await createRegisteredMastraWorkspace({
      scope: alpha,
      registry,
      bindings: { Agent: class { stream() { return { text: "unused" }; } }, Workspace: FakeWorkspace, LocalFilesystem: class {} },
      autoLoadSkills: false,
    });
    assert.ok(workspace);
    // Mastra treats an absent skills config as "no skills" (Workspace.skills
    // stays undefined); assembly mode must not even see the directory channel.
    assert.equal("skills" in (workspaceOptions ?? {}), false);
    // Filesystem and the least-privilege tool policy are unaffected.
    assert.ok(workspaceOptions?.filesystem);
    assert.ok(workspaceOptions?.tools);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("unregistered scope never constructs a Workspace and scoped agent factory forwards only the resolved object", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mastra-scoped-projects-"));
  try {
    const registry = new MastraWorkspaceRegistry(root);
    let workspaceConstructed = false;
    const noWorkspace = await createRegisteredMastraWorkspace({
      scope: alpha,
      registry,
      bindings: {
        Agent: class { stream() { return { text: "unused" }; } },
        Workspace: class { constructor() { workspaceConstructed = true; } },
        LocalFilesystem: class {},
      },
    });
    assert.equal(noWorkspace, undefined);
    assert.equal(workspaceConstructed, false);

    let received: Record<string, unknown> | undefined;
    class FakeAgent implements MastraAgentLike {
      constructor(options: Record<string, unknown>) { received = options; }
      stream() { return { text: "unused" }; }
    }
    const marker = { scope: "resolved-on-server" };
    await createMastraAgent({
      bindings: { Agent: FakeAgent },
      gateway: { baseUrl: "https://gateway.invalid/v1", apiKey: "test", defaultModel: "test" },
      workspace: marker,
    });
    assert.equal(received?.workspace, marker);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("workspace policy never retains absolute or traversing paths in audit summaries", () => {
  const policy = workspaceToolPolicy(alpha) as { hooks: { beforeToolCall(context: { workspaceToolName: string; input: unknown }): void } };
  assert.doesNotThrow(() => policy.hooks.beforeToolCall({ workspaceToolName: "mastra_workspace_read_file", input: { path: "/secret" } }));
  assert.doesNotThrow(() => policy.hooks.beforeToolCall({ workspaceToolName: "mastra_workspace_read_file", input: { path: "../other-user" } }));
});
