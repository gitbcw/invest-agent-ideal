/**
 * automation 命令族的模拟数据。处理函数共用一份内存状态，新建、暂停、启用、删除后的结果在刷新后仍然成立。
 *
 * 夹具约定（只为验证页面，不代表运行时口径）：
 * - 故障样本：taskId 为 task-busy 的任务，暂停/启用/删除一律回 AUTOMATION_TASK_BUSY（可重试），用来看出错提示。
 * - 测试运行：run_now 补一条“成功”的运行记录；选股任务另外绑定固定八列、两只候选的 XLSX 资产。
 */
import type {
  AutomationBatchActionResult,
  AutomationCreateRequest,
  AutomationListQuery,
  AutomationListResult,
  AutomationRunNowResult,
  AutomationRunsListRequest,
  AutomationRunsListResult,
  AutomationSchedule,
  AutomationTask,
  AutomationTaskRun,
  AutomationTaskRunStatus,
  AutomationUpdateRequest,
  PortalErrorCode,
  UserAssetVersion,
} from "@/lib/protocol";
import type { MockCommandResult, MockCommandTable } from "./types";
import { MOCK_SCREEN_ASSET_ID, MOCK_SCREEN_VERSION_ID } from "../chat-artifacts";

type TaskRecord = AutomationTask & Record<string, unknown>;
type RunRecord = AutomationTaskRun & Record<string, unknown>;

const BUSY_TASK_ID = "task-busy";
const SHANGHAI = "Asia/Shanghai";

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

function buildRun(input: {
  runId: string;
  task: AutomationTask;
  origin: "manual" | "scheduled";
  status: AutomationTaskRunStatus;
  finishedAt: string;
  startedMinutes: number;
  summary?: string;
  error?: string;
  attempt?: number;
  output?: { assetId: string; versionId: string };
  inputs?: UserAssetVersion[];
  delivery?: AutomationTaskRun["deliveryStatus"];
}): RunRecord {
  const { task, startedMinutes, output, inputs } = input;
  return {
    runId: input.runId,
    taskId: task.taskId,
    revisionId: task.revision.revisionId,
    revision: task.currentRevision,
    origin: input.origin,
    idempotencyKey: `mock:${input.runId}`,
    attempt: input.attempt ?? 1,
    scheduledFor: input.origin === "scheduled" ? input.finishedAt : undefined,
    status: input.status,
    claimedAt: minutesAgo(startedMinutes),
    startedAt: minutesAgo(startedMinutes),
    finishedAt: input.status === "running" ? null : input.finishedAt,
    inputAssetId: inputs?.[0]?.assetId ?? null,
    inputVersions: inputs?.length ? inputs : undefined,
    outputAssetId: output?.assetId ?? null,
    outputVersionId: output?.versionId ?? null,
    deliveryStatus: input.delivery ?? "not_requested",
    resultSummary: input.summary ?? undefined,
    errorMessage: input.error ?? undefined,
    traceId: `trace-${input.runId}`,
    conversationId: `conv-automation-${task.taskId}`,
    taskName: task.revision.name,
    createdAt: minutesAgo(startedMinutes),
    updatedAt: input.finishedAt,
    // 连接器作用域列：Portal 返回给页面前会剥掉，这里放着是为了和真实记录同形。
    userId: "mock-user",
    instanceId: "mock-instance",
    projectId: "mock-project",
    leaseToken: "mock-lease",
    leaseExpiresAt: minutesAgo(-30),
  };
}

function buildTask(input: {
  taskId: string;
  name: string;
  description?: string;
  instruction?: string;
  schedule: AutomationSchedule;
  status?: AutomationTask["status"];
  delivery?: AutomationTask["revision"]["delivery"];
  output?: AutomationTask["revision"]["output"];
  inputs?: AutomationTask["revision"]["inputs"];
  nextRunAt?: string | null;
  consecutiveFailures?: number;
  createdDaysAgo: number;
  updatedMinutesAgo: number;
}): TaskRecord {
  const revisionId = `rev-${input.taskId}-1`;
  const createdAt = daysAgo(input.createdDaysAgo);
  const updatedAt = minutesAgo(input.updatedMinutesAgo);
  return {
    taskId: input.taskId,
    status: input.status ?? "active",
    currentRevision: 1,
    currentRevisionId: revisionId,
    nextRunAt: input.nextRunAt ?? null,
    consecutiveFailures: input.consecutiveFailures ?? 0,
    createdAt,
    updatedAt,
    revision: {
      revisionId,
      taskId: input.taskId,
      revision: 1,
      name: input.name,
      description: input.description ?? undefined,
      schedule: { ...input.schedule, timezone: SHANGHAI },
      instruction: input.instruction ?? input.description ?? undefined,
      inputs: input.inputs ?? [],
      output: input.output ?? { mode: "agent" },
      delivery: input.delivery ?? { mode: "none" },
      createdAt,
    } as AutomationTask["revision"],
    userId: "mock-user",
    instanceId: "mock-instance",
    projectId: "mock-project",
  };
}

const trackerVersion: UserAssetVersion = {
  versionId: "mock_version_mock_asset_note",
  assetId: "mock_asset_note",
  versionNumber: 3,
  fileName: "投资观察笔记.md",
  format: "markdown",
  mimeType: "text/markdown",
  sizeBytes: 18_420,
  checksum: "mock-checksum-tracker",
  source: "upload",
  createdAt: daysAgo(12),
};

function seed(): { tasks: TaskRecord[]; runs: RunRecord[] } {
  const tasks: TaskRecord[] = [
    buildTask({
      taskId: "task-market-news",
      name: "每日市场重要信息",
      description: "每天整理市场上值得关注的重要信息，并说明它可能影响哪些投资判断。",
      schedule: { frequency: "trading_days", time: "08:30", timezone: SHANGHAI },
      delivery: { mode: "wechat_on_condition", conditionVersion: 1 },
      nextRunAt: minutesAgo(-600),
      createdDaysAgo: 20,
      updatedMinutesAgo: 65,
    }),
    buildTask({
      taskId: "task-weekly-review",
      name: "每周观察池复盘",
      description: "每周复盘观察池公司，告诉我哪些公司发生了变化、下一步看什么。",
      schedule: { frequency: "weekly", time: "17:30", timezone: SHANGHAI, weekdays: [5] },
      status: "paused",
      delivery: { mode: "wechat_summary" },
      createdDaysAgo: 14,
      updatedMinutesAgo: 1_500,
    }),
    buildTask({
      taskId: "task-announcements",
      name: "持仓公司公告摘要",
      description: "每天检查持仓公司的公告，出现需要关注的内容时告诉我重点。",
      schedule: { frequency: "daily", time: "18:30", timezone: SHANGHAI },
      status: "needs_attention",
      consecutiveFailures: 3,
      delivery: { mode: "wechat_summary" },
      createdDaysAgo: 9,
      updatedMinutesAgo: 200,
    }),
    buildTask({
      taskId: "task-intraday-watch",
      name: "盘中数据盯盘",
      description: "盘中两次检查自选股异动，只记录不推送。",
      schedule: { frequency: "trading_days", time: "10:00", timezone: SHANGHAI, windows: ["10:30", "14:00"] },
      nextRunAt: minutesAgo(-90),
      createdDaysAgo: 6,
      updatedMinutesAgo: 2,
    }),
    buildTask({
      taskId: "task-tracker",
      name: "定期更新投资跟踪表",
      description: "根据附件里的投资跟踪表，按我的说明定期补充和整理内容。",
      schedule: { frequency: "daily", time: "20:00", timezone: SHANGHAI },
      // 用连接器自带的样例文件，运行详情里的“输入文件”按钮才能真正打开预览。
      inputs: [{ assetId: "mock_asset_note", role: "input", versionPolicy: "fixed", versionId: "mock_version_mock_asset_note" }],
      nextRunAt: minutesAgo(-300),
      createdDaysAgo: 4,
      updatedMinutesAgo: 1_440,
    }),
    buildTask({
      taskId: BUSY_TASK_ID,
      name: "故障样本（操作会失败）",
      description: "模拟连接器夹具：对这个任务暂停、启用、删除都会返回“任务忙”。",
      schedule: { frequency: "daily", time: "09:00", timezone: SHANGHAI },
      nextRunAt: minutesAgo(-200),
      createdDaysAgo: 3,
      updatedMinutesAgo: 30,
    }),
    buildTask({
      taskId: "task-archived",
      name: "旧版复盘任务",
      description: "已归档的历史任务，只保留运行记录。",
      schedule: { frequency: "weekly", time: "16:00", timezone: SHANGHAI, weekdays: [1] },
      status: "archived",
      createdDaysAgo: 60,
      updatedMinutesAgo: 40_000,
    }),
    buildTask({
      taskId: "task-deleted",
      name: "已删除的测试任务",
      description: "已删除的任务，只在勾选“显示已归档和已删除”后出现。",
      schedule: { frequency: "daily", time: "12:00", timezone: SHANGHAI },
      status: "deleted",
      createdDaysAgo: 30,
      updatedMinutesAgo: 20_000,
    }),
  ];
  const byId = (taskId: string) => tasks.find((task) => task.taskId === taskId)!;
  const runs: RunRecord[] = [
    buildRun({ runId: "run-news-1", task: byId("task-market-news"), origin: "scheduled", status: "succeeded", finishedAt: minutesAgo(65), startedMinutes: 63, summary: "整理了 5 条重要信息：政策面 2 条、行业 2 条、公司 1 条；按条件未推送。", delivery: "suppressed" }),
    buildRun({ runId: "run-news-2", task: byId("task-market-news"), origin: "manual", status: "succeeded", finishedAt: daysAgo(1), startedMinutes: 1_445, summary: "整理了 3 条重要信息，已推送摘要。", delivery: "sent" }),
    buildRun({ runId: "run-review-1", task: byId("task-weekly-review"), origin: "scheduled", status: "failed", finishedAt: minutesAgo(1_500), startedMinutes: 1_505, error: "读取观察池资料超时，本次未生成复盘。", delivery: "failed" }),
    buildRun({ runId: "run-ann-1", task: byId("task-announcements"), origin: "scheduled", status: "failed", finishedAt: minutesAgo(200), startedMinutes: 203, error: "模型服务暂时不可用。", delivery: "not_requested" }),
    buildRun({ runId: "run-ann-2", task: byId("task-announcements"), origin: "scheduled", status: "failed", finishedAt: daysAgo(1), startedMinutes: 1_470, error: "模型服务暂时不可用。", delivery: "not_requested" }),
    buildRun({ runId: "run-watch-1", task: byId("task-intraday-watch"), origin: "scheduled", status: "running", finishedAt: minutesAgo(0), startedMinutes: 2 }),
    buildRun({ runId: "run-watch-2", task: byId("task-intraday-watch"), origin: "scheduled", status: "skipped", finishedAt: minutesAgo(240), startedMinutes: 240, summary: "非交易时段，本次跳过。" }),
    buildRun({ runId: "run-tracker-1", task: byId("task-tracker"), origin: "scheduled", status: "succeeded", finishedAt: minutesAgo(1_440), startedMinutes: 1_436, summary: "补充了 2 行持仓记录，更新了净值列。", output: { assetId: "mock_asset_note", versionId: "mock_version_mock_asset_note" }, inputs: [trackerVersion] }),
    buildRun({ runId: "run-tracker-2", task: byId("task-tracker"), origin: "scheduled", status: "succeeded", finishedAt: daysAgo(2), startedMinutes: 2_900, summary: "首次执行失败后自动重试成功，表格结构保持不变。", attempt: 2, output: { assetId: "mock_asset_note", versionId: "mock_version_mock_asset_note" }, inputs: [trackerVersion] }),
    buildRun({ runId: "run-tracker-3", task: byId("task-tracker"), origin: "manual", status: "cancelled", finishedAt: daysAgo(3), startedMinutes: 4_330, error: "用户取消了本次运行。" }),
    buildRun({ runId: "run-archived-1", task: byId("task-archived"), origin: "scheduled", status: "succeeded", finishedAt: daysAgo(28), startedMinutes: 40_330, summary: "生成了当周复盘摘要。" }),
    buildRun({ runId: "run-deleted-1", task: byId("task-deleted"), origin: "scheduled", status: "succeeded", finishedAt: daysAgo(29), startedMinutes: 41_770, summary: "执行完成，无异常。" }),
  ];
  for (const task of tasks) {
    const latest = runs
      .filter((run) => run.taskId === task.taskId)
      .sort((a, b) => (a.finishedAt || a.startedAt || a.createdAt).localeCompare(b.finishedAt || b.startedAt || b.createdAt))
      .at(-1);
    if (latest) {
      task.latestRun = {
        runId: latest.runId,
        status: latest.status,
        origin: latest.origin,
        finishedAt: latest.finishedAt ?? null,
        resultSummary: latest.resultSummary ?? null,
        errorMessage: latest.errorMessage ?? null,
        attempt: latest.attempt,
      };
    }
  }
  return { tasks, runs };
}

const state = seed();
const tasks = state.tasks;
const runs = state.runs;

let sequence = 0;
const nextId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${++sequence}`;

const err = (code: PortalErrorCode, message: string, retryable = false): MockCommandResult => ({ ok: false, code, message, retryable });

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const listValue = (value: unknown): string[] | undefined =>
  value === undefined || value === null
    ? undefined
    : Array.isArray(value)
      ? value.map((item) => String(item))
      : typeof value === "string"
        ? value.split(",").map((item) => item.trim()).filter(Boolean)
        : undefined;

function publicTask(task: TaskRecord): AutomationTask {
  const { userId: _userId, instanceId: _instanceId, projectId: _projectId, ...rest } = task;
  return rest as AutomationTask;
}

function findTask(payload: unknown) {
  const taskId = text((payload as { taskId?: unknown } | null)?.taskId);
  const task = tasks.find((item) => item.taskId === taskId);
  return task ?? undefined;
}

function notFound(taskId: string): MockCommandResult {
  return err("AUTOMATION_TASK_NOT_FOUND", `任务不存在：${taskId}`);
}

function isBusy(payload: unknown) {
  return (payload as { taskId?: unknown } | null)?.taskId === BUSY_TASK_ID;
}

function checkRevision(task: TaskRecord, payload: unknown) {
  const expected = (payload as { expectedRevision?: unknown } | null)?.expectedRevision;
  if (typeof expected === "number" && expected !== task.currentRevision) {
    return err("AUTOMATION_REVISION_CONFLICT", "任务已被修改，请刷新后重试", true);
  }
  return null;
}

function touch(task: TaskRecord, minutesFromNow = 0) {
  task.updatedAt = minutesAgo(-minutesFromNow);
}

function setStatus(task: TaskRecord, status: AutomationTask["status"]) {
  task.status = status;
  task.nextRunAt = status === "active" ? minutesAgo(-24 * 60) : null;
  if (status === "active") task.consecutiveFailures = 0;
  touch(task);
}

function appendRun(run: RunRecord) {
  runs.unshift(run);
  const task = tasks.find((item) => item.taskId === run.taskId);
  if (task) {
    task.latestRun = { runId: run.runId, status: run.status, origin: run.origin, finishedAt: run.finishedAt ?? null, resultSummary: run.resultSummary ?? null, errorMessage: run.errorMessage ?? null, attempt: run.attempt };
    touch(task);
  }
}

const matchesQuery = (task: AutomationTask, query: string) =>
  !query || [task.revision.name, task.revision.description, task.revision.instruction].some((value) => value?.includes(query));

function listTasks(payload: unknown): MockCommandResult {
  const query = payload as AutomationListQuery;
  const statuses = listValue(query.statuses);
  const frequencies = listValue(query.frequencies);
  const deliveryModes = listValue(query.deliveryModes);
  // 页面不传 statuses 表示“默认视图”：归档与删除的任务默认不出现。
  let items = tasks.filter((task) =>
    (statuses ? statuses.includes(task.status) : task.status !== "archived" && task.status !== "deleted") &&
    matchesQuery(task, text(query.query)) &&
    (!frequencies || frequencies.includes(task.revision.schedule.frequency)) &&
    (!deliveryModes || deliveryModes.includes(task.revision.delivery?.mode ?? "none")),
  );
  items = [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const offset = Number(text(query.cursor) || 0);
  const limit = typeof query.limit === "number" ? query.limit : 50;
  const data: AutomationListResult = { items: items.slice(offset, offset + limit).map(publicTask) };
  if (offset + limit < items.length) data.nextCursor = String(offset + limit);
  return { ok: true, data };
}

function createTask(payload: unknown): MockCommandResult {
  const body = payload as AutomationCreateRequest;
  const taskId = nextId("task");
  const task = buildTask({
    taskId,
    name: text(body.name),
    description: text(body.description) || undefined,
    instruction: text(body.instruction) || undefined,
    schedule: body.schedule,
    // 新建的任务先保持暂停，等用户确认结果后再启用。
    status: "paused",
    inputs: body.inputs ?? [],
    output: body.output ?? { mode: "agent" },
    delivery: body.delivery ?? { mode: "none" },
    createdDaysAgo: 0,
    updatedMinutesAgo: 0,
  });
  tasks.unshift(task);
  return { ok: true, data: publicTask(task) };
}

function updateTask(payload: unknown): MockCommandResult {
  const task = findTask(payload);
  if (!task) return notFound(text((payload as { taskId?: string }).taskId));
  const conflict = checkRevision(task, payload);
  if (conflict) return conflict;
  if (task.status === "archived" || task.status === "deleted") return err("AUTOMATION_TASK_ARCHIVED", "任务已归档或删除，不能修改");
  const body = payload as AutomationUpdateRequest;
  const next = task.currentRevision + 1;
  task.currentRevision = next;
  task.currentRevisionId = `rev-${task.taskId}-${next}`;
  task.revision = {
    ...task.revision,
    revisionId: task.currentRevisionId,
    revision: next,
    name: text(body.name) || task.revision.name,
    description: body.description === undefined ? task.revision.description : text(body.description) || null,
    instruction: text(body.instruction) || task.revision.instruction,
    schedule: body.schedule ?? task.revision.schedule,
    inputs: body.inputs ?? task.revision.inputs,
    output: body.output ?? task.revision.output,
    delivery: body.delivery ?? task.revision.delivery,
    createdAt: new Date().toISOString(),
  };
  touch(task);
  return { ok: true, data: publicTask(task) };
}

function changeStatus(status: "active" | "paused") {
  return (payload: unknown): MockCommandResult => {
    const task = findTask(payload);
    if (!task) return notFound(text((payload as { taskId?: string }).taskId));
    if (isBusy(payload)) return err("AUTOMATION_TASK_BUSY", "任务正在执行，请稍后再试", true);
    const conflict = checkRevision(task, payload);
    if (conflict) return conflict;
    if (task.status === "archived" || task.status === "deleted") return err(status === "active" ? "AUTOMATION_TASK_DELETED" : "AUTOMATION_TASK_ARCHIVED", "任务已归档或删除，不能变更状态");
    setStatus(task, status);
    return { ok: true, data: publicTask(task) };
  };
}

function batchAction(payload: unknown): MockCommandResult {
  const body = payload as { action: "pause" | "activate" | "delete"; items: Array<{ taskId: string; expectedRevision: number }>; idempotencyKey: string };
  if (!body || !Array.isArray(body.items) || !body.items.length) return err("INVALID_REQUEST", "缺少要操作的任务");
  const results: AutomationBatchActionResult["results"] = body.items.map((item) => {
    const task = tasks.find((candidate) => candidate.taskId === item.taskId);
    if (!task) return { taskId: item.taskId, ok: false, error: { code: "AUTOMATION_TASK_NOT_FOUND", message: `任务不存在：${item.taskId}`, retryable: false } };
    if (item.taskId === BUSY_TASK_ID) return { taskId: item.taskId, ok: false, error: { code: "AUTOMATION_TASK_BUSY", message: "任务正在执行，请稍后再试", retryable: true } };
    if (task.status === "archived" || task.status === "deleted") return { taskId: item.taskId, ok: false, error: { code: body.action === "activate" ? "AUTOMATION_TASK_DELETED" : "AUTOMATION_TASK_ARCHIVED", message: "任务已归档或删除，不能变更状态", retryable: false } };
    if (item.expectedRevision !== task.currentRevision) return { taskId: item.taskId, ok: false, error: { code: "AUTOMATION_REVISION_CONFLICT", message: "任务已被修改，请刷新后重试", retryable: true } };
    setStatus(task, body.action === "delete" ? "deleted" : body.action === "pause" ? "paused" : "active");
    return { taskId: item.taskId, ok: true, task: publicTask(task) };
  });
  const data: AutomationBatchActionResult = { results, correlationId: nextId("batch") };
  return { ok: true, data };
}

function runNow(payload: unknown): MockCommandResult {
  const task = findTask(payload);
  if (!task) return notFound(text((payload as { taskId?: string }).taskId));
  if (task.status === "archived" || task.status === "deleted") return err("AUTOMATION_TASK_DELETED", "任务已归档或删除，不能运行");
  const isScreen = task.revision.name.trim().startsWith("选股");
  const run = buildRun({
    runId: nextId("run"),
    task,
    origin: "manual",
    status: "succeeded",
    finishedAt: new Date().toISOString(),
    startedMinutes: 0,
    summary: isScreen ? "已产出 2 只候选，逐只列出命中规则、当前判断和下一步条件。" : "模拟连接器占位结果：没有真正执行任务，只用于验证运行记录的展示。",
    output: isScreen ? { assetId: MOCK_SCREEN_ASSET_ID, versionId: MOCK_SCREEN_VERSION_ID } : undefined,
    delivery: task.revision.delivery?.mode && task.revision.delivery.mode !== "none" ? "sent" : "not_requested",
    inputs: task.revision.inputs?.length ? [trackerVersion] : undefined,
  });
  appendRun(run);
  const data: AutomationRunNowResult = { run, conversationId: run.conversationId ?? undefined, task: publicTask(task) };
  return { ok: true, data };
}

function listRuns(payload: unknown): MockCommandResult {
  const query = payload as AutomationRunsListRequest;
  const statuses = listValue(query.statuses);
  const origins = listValue(query.origins);
  const deliveryStatuses = listValue(query.deliveryStatuses);
  const hasOutput = query.hasOutput === true ? true : query.hasOutput === false ? false : undefined;
  let items = runs.filter((run) => {
    const at = new Date(run.finishedAt || run.createdAt).getTime();
    return (
      (!text(query.taskId) || run.taskId === text(query.taskId)) &&
      (!text(query.query) || (run.taskName || "").includes(text(query.query)) || (run.resultSummary || "").includes(text(query.query)) || (run.errorMessage || "").includes(text(query.query))) &&
      (!statuses || statuses.includes(run.status)) &&
      (!origins || origins.includes(run.origin)) &&
      (!deliveryStatuses || deliveryStatuses.includes(run.deliveryStatus || "not_requested")) &&
      (hasOutput === undefined || Boolean(run.outputAssetId) === hasOutput) &&
      (!query.from || at >= new Date(query.from).getTime()) &&
      (!query.to || at < new Date(query.to).getTime())
    );
  });
  items = [...items].sort((a, b) => (b.finishedAt || b.createdAt).localeCompare(a.finishedAt || a.createdAt));
  const offset = Number(text(query.cursor) || 0);
  const limit = typeof query.limit === "number" ? query.limit : 50;
  const data: AutomationRunsListResult = { items: items.slice(offset, offset + limit) };
  if (offset + limit < items.length) data.nextCursor = String(offset + limit);
  return { ok: true, data };
}

function getRun(payload: unknown): MockCommandResult {
  const runId = text((payload as { runId?: unknown } | null)?.runId);
  const run = runs.find((item) => item.runId === runId);
  return run ? { ok: true, data: run } : err("AUTOMATION_RUN_NOT_FOUND", `运行记录不存在：${runId}`);
}

function continueInChat(payload: unknown): MockCommandResult {
  const found = getRun(payload);
  if (!found.ok) return found;
  const run = found.data as RunRecord;
  const task = tasks.find((item) => item.taskId === run.taskId);
  if (!task) return notFound(run.taskId);
  return { ok: true, data: { conversationId: run.conversationId ?? `conv-automation-${run.taskId}`, run, task: publicTask(task) } };
}

/** 任务详情页顶部四块面板的读模型，由任务与运行记录现算。 */
function taskDetail(payload: unknown): MockCommandResult {
  const task = findTask(payload);
  if (!task) return notFound(text((payload as { taskId?: string }).taskId));
  const recent = runs.filter((run) => run.taskId === task.taskId).slice(0, 5).reverse();
  return {
    ok: true,
    data: {
      goal: {
        name: task.revision.name,
        description: task.revision.description ?? task.revision.instruction ?? null,
        frequency: task.revision.schedule.frequency,
        deliveryMode: task.revision.delivery?.mode === "none" || !task.revision.delivery ? "none" : "wechat",
      },
      dependencies: [
        ...(task.revision.inputs ?? []).map((input) => ({ kind: "asset", refId: input.assetId, versionPolicy: input.versionPolicy === "fixed" ? "pinned" : "latest", pinnedVersionId: input.versionId ?? null, displayName: trackerVersion.fileName })),
        { kind: "skill", refId: "skill-market-brief", versionPolicy: "latest", pinnedVersionId: null, displayName: "市场信息摘要" },
      ],
      recentRuns: recent.map((run) => ({
        runId: run.runId,
        status: run.status,
        origin: run.origin,
        startedAt: run.startedAt ?? null,
        finishedAt: run.finishedAt ?? null,
        errorCategory: run.status === "failed" ? "timeout" : null,
        artifacts: run.outputAssetId ? ["本次变更文件"] : [],
        deliveries: run.deliveryStatus && run.deliveryStatus !== "not_requested" ? [{ kind: "wechat", status: run.deliveryStatus, at: run.finishedAt ?? null }] : [],
      })),
      attention: task.status === "needs_attention"
        ? [{ itemId: `attention-${task.taskId}`, title: task.revision.name, impactSummary: `连续 ${task.consecutiveFailures} 次执行失败，结果可能未按预期产出。`, systemStatus: "failed", lastFailedAt: task.latestRun?.finishedAt ?? task.updatedAt }]
        : [],
    },
  };
}

export const automationCommands: MockCommandTable = {
  "automation.list": listTasks,
  "automation.get": (payload) => {
    const task = findTask(payload);
    return task ? { ok: true, data: publicTask(task) } : notFound(text((payload as { taskId?: string }).taskId));
  },
  "automation.create": createTask,
  "automation.update": updateTask,
  "automation.activate": changeStatus("active"),
  "automation.pause": changeStatus("paused"),
  "automation.batch_action": batchAction,
  "automation.run_now": runNow,
  "automation.runs.list": listRuns,
  "automation.run.get": getRun,
  "automation.continue_in_chat": continueInChat,
  "automation.detail": taskDetail,
};
