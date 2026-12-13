import "node:process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { attachEnv, writeSection, type Scenario } from "./harness.mts";
import { mirrorScenario } from "./runtime-scenarios/mirror.mts";
import { onboardingScenario } from "./runtime-scenarios/onboarding.mts";

const mode = process.argv[2];
if (mode !== "onboarding" && mode !== "mirror") {
  console.error("用法：PORTAL_ACCEPTANCE_BASE=http://127.0.0.1:<port> PORTAL_ACCEPTANCE_USER=<user> PORTAL_ACCEPTANCE_PASS=<pass> npx tsx scripts/verify/runtime.mts <onboarding|mirror>");
  process.exit(2);
}
const base = process.env.PORTAL_ACCEPTANCE_BASE?.trim();
const user = process.env.PORTAL_ACCEPTANCE_USER?.trim();
const password = process.env.PORTAL_ACCEPTANCE_PASS;
if (!base || !user || !password) {
  console.error("PORTAL_ACCEPTANCE_BASE、PORTAL_ACCEPTANCE_USER、PORTAL_ACCEPTANCE_PASS 均为必填");
  process.exit(2);
}
const configuredTimeout = Number(process.env.PORTAL_ACCEPTANCE_MODEL_TIMEOUT_MS);
const modelTimeoutMs = Number.isFinite(configuredTimeout) && configuredTimeout >= 1000 ? configuredTimeout : 15 * 60_000;
const scenario: Scenario = mode === "onboarding"
  ? onboardingScenario(process.env.PORTAL_ACCEPTANCE_DB)
  : mirrorScenario(modelTimeoutMs);
const outRoot = path.resolve(import.meta.dirname, "../../../../.tmp/verify-portal/runtime");
const outDir = path.join(outRoot, mode);
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

let env: Awaited<ReturnType<typeof attachEnv>> | undefined;
let interrupted: string | undefined;
try {
  env = await attachEnv({ base, user, password, outDir });
  await scenario.run(env.ctx);
} catch (error) {
  interrupted = String((error as Error).message).split("\n")[0];
  console.error(`真实场景中断：${interrupted}`);
} finally {
  if (env) {
    const problems = env.ctx.takeProblems();
    const result = writeSection(outDir, {
      scenario,
      steps: env.ctx.takeSteps(),
      failedRequests: problems.failedRequests,
      scriptErrors: problems.scriptErrors,
      environment: {
        summary: `真实本地 ${mode} 实例 ${base}`,
        detail: mode === "onboarding"
          ? "完全隔离的本地 runtime 与 Portal；浏览器走真实登录和向导，另用只读 SQLite 回读验证持久结果。attach 不启动或停止服务。"
          : "本地生产镜像；scheduler、push 和微信恢复关闭，模型真实执行。只清理验收前缀任务，不处理真实待办。attach 不启动或停止服务。",
      },
    });
    writeFileSync(path.join(outRoot, `${mode}.json`), JSON.stringify({ mode, base, ...result, interrupted }, null, 2));
    console.log(`真实场景 ${mode}：${result.passed}/${result.total} 通过；报告 ${path.join(outDir, "report.html")}`);
    await env.stop();
    if (interrupted || result.passed !== result.total || result.total === 0) process.exit(1);
  } else {
    writeFileSync(path.join(outRoot, `${mode}.json`), JSON.stringify({ mode, base, passed: 0, total: 0, interrupted: interrupted ?? "attach 未建立" }, null, 2));
    process.exit(1);
  }
}
