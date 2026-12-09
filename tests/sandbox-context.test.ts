import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import path from "node:path";
import test from "node:test";
import { createSandboxToken, sandboxContextFromUserContext, verifySandboxToken, type SandboxContext } from "../src/lib/sandbox-context.js";

const context: SandboxContext = {
  userId: "sandbox-test-user",
  projectId: "invest-agent",
  instanceId: "invest-agent-sandbox-test-user",
  role: "user",
  channel: "weixin-mobile",
  // RuntimeBackend 类型现在只有 "mastra" 一个合法值。
  backend: "mastra",
  conversationId: "sandbox-test-conversation",
  permissions: ["read:self", "write:self"],
};

test("sandbox tokens preserve scope and reject tampering or expiry", () => {
  const token = createSandboxToken(context, 60_000);
  const verified = verifySandboxToken(token);

  assert.equal(verified.userId, context.userId);
  assert.equal(verified.projectId, context.projectId);
  assert.equal(verified.instanceId, context.instanceId);
  assert.equal(verified.conversationId, context.conversationId);
  assert.deepEqual(verified.permissions, context.permissions);
  assert.ok(verified.tokenId);
  assert.ok(verified.expiresAt);

  assert.throws(() => verifySandboxToken(`${token.slice(0, -1)}x`), /SANDBOX_TOKEN_INVALID/);
  const expired = createSandboxToken(context, -1);
  assert.throws(() => verifySandboxToken(expired), /SANDBOX_TOKEN_EXPIRED/);
});

test("scheduled automation receives read-only sandbox permissions by default", () => {
  const scheduled = sandboxContextFromUserContext({
    userId: "automation-sandbox-user",
    projectId: "invest-agent",
    instanceId: "automation-sandbox-instance",
    channel: "web",
    taskType: "scheduled-automation",
  });
  assert.deepEqual(scheduled.permissions, ["read:self"]);

  const generic = sandboxContextFromUserContext({
    userId: "generic-automation-user",
    projectId: "invest-agent",
    instanceId: "generic-automation-instance",
    channel: "web",
    taskType: "automation-execution",
    mcpAllowedTools: ["assets.version.read"],
  });
  assert.deepEqual(generic.permissions, ["read:self"]);

  const interactive = sandboxContextFromUserContext({
    userId: "interactive-sandbox-user",
    projectId: "invest-agent",
    instanceId: "interactive-sandbox-instance",
    channel: "web",
  });
  assert.ok(interactive.permissions.includes("write:self"));
});

test("the sandbox runtime module graph stays free of Node builtins", () => {
  const seen = new Set<string>();
  const offenders: string[] = [];
  const visit = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    const specifiers = [
      ...source.matchAll(/(?:import|export)\s+(?:type\s+)?[^;]*?\sfrom\s*["']([^"']+)["']/g),
      ...source.matchAll(/import\s*\(\s*["']([^"']+)["']\s*\)/g),
      ...source.matchAll(/import\s+["']([^"']+)["']/g),
    ].map((match) => match[1]).filter((specifier): specifier is string => specifier !== undefined);
    for (const specifier of specifiers) {
      if (specifier.startsWith(".")) {
        // Source imports use the emitted ".js" extension; the source file is the matching ".ts".
        const target = path.resolve(path.dirname(file), specifier.replace(/\.js$/, ".ts"));
        visit(target);
      } else if (specifier.startsWith("node:") || isBuiltin(specifier)) {
        offenders.push(`${path.relative(process.cwd(), file)} -> ${specifier}`);
      }
    }
  };
  visit(path.resolve("src/services/sandbox-runtime.ts"));
  assert.deepEqual(offenders, []);
  // The walk really reached the operators bundled into user scripts.
  assert.ok([...seen].some((file) => file.endsWith("src/services/indicators.ts")));
  assert.ok([...seen].some((file) => file.endsWith("src/capabilities/indicators/capability.ts")));
});
