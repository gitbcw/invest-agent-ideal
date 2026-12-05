"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ArrowUp, ChevronDown, Loader2, Plus } from "lucide-react";

import type { AutomationTask } from "@/lib/protocol";
import { createAutomation, deleteAutomation, updateAutomation, activateAutomation, runAutomationNow } from "@/components/automation/api";
import {
  buildScreenInstruction, buildScreenPrecheckInstruction, DEFAULT_SCREEN_PARAMS, parseScreenPrecheck, readScreenDefaults, readScreenParams,
  SCREEN_EXAMPLES, SCREEN_OUTPUT, SCREEN_SCOPE_LABEL, screenPrecheckTaskName, screenTaskName,
  type ScreenPrecheckResult, type ScreenSchemeDefaults, type ScreenSchemeParams,
} from "@/lib/screen-scheme";
import { SCREEN_TASK_NAME_PREFIX } from "@/lib/screen-scheme";

interface StrategyCard {
  strategyId: string;
  name: string;
  kind: "framework" | "strategy";
  isPrimary: boolean;
  currentVersionId: string | null;
}

const CUSTOM_STRATEGY = "__custom__";
const SUPPLEMENT_EXAMPLES = ["排除 ST 和停牌", "只看 20 日均线上方", "主力净流入为正", "换手率高于 5 日均值"];

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  const payload = await response.json().catch(() => null);
  const body = payload?.data ?? payload;
  if (!response.ok || payload?.ok === false) throw new Error(body?.error?.message ?? body?.error ?? "请求失败");
  return (body ?? {}) as T;
}

/** 可用作选股条件的策略：已采用、有当前版本的正式策略（投资框架整体常驻，不在这里选）。 */
function selectableStrategies(items: StrategyCard[]): StrategyCard[] {
  return items.filter((item) => item.kind === "strategy" && item.currentVersionId);
}

function initialParams(task: AutomationTask | null, defaults: Partial<ScreenSchemeDefaults> | null): ScreenSchemeParams {
  const stored = readScreenParams(task?.revision.instruction);
  if (stored) return stored;
  // 不是在选股页建的方案：从任务名与指令里尽量还原，其余用默认值。
  if (task) {
    return {
      ...DEFAULT_SCREEN_PARAMS,
      title: task.revision.name.replace(new RegExp(`^${SCREEN_TASK_NAME_PREFIX}\\s*·\\s*`), "").trim(),
      basis: task.revision.instruction?.replace(/\s+/g, " ").trim().slice(0, 500) || DEFAULT_SCREEN_PARAMS.basis,
      time: task.revision.schedule.time,
      schedule: task.status === "active" ? "daily" : "manual",
    };
  }
  return { ...DEFAULT_SCREEN_PARAMS, title: "", ...(defaults ?? {}) };
}

export function ScreenSchemeForm({ task, mode, onSaved, onCancel }: { task: AutomationTask | null; mode: "create" | "edit"; onSaved: (taskId: string) => void; onCancel: () => void }) {
  const creating = mode === "create";
  const [params, setParams] = useState<ScreenSchemeParams>(() => initialParams(creating ? null : task, null));
  const [strategyPick, setStrategyPick] = useState<string>(() => (creating ? CUSTOM_STRATEGY : params.strategyId || CUSTOM_STRATEGY));
  const [strategies, setStrategies] = useState<StrategyCard[] | null>(null);
  // 新建：等默认值到位；编辑：等方案到位（方案可能晚于表单加载，之前就初始化会把方案名重置、补充条件丢掉）。
  const [defaultsApplied, setDefaultsApplied] = useState(!creating);
  const [hydratedTask, setHydratedTask] = useState(creating || !!task);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [precheck, setPrecheck] = useState<{ status: "running" } | { status: "done"; result: ScreenPrecheckResult; params: ScreenSchemeParams } | null>(null);
  const patch = (next: Partial<ScreenSchemeParams>) => setParams((current) => ({ ...current, ...next }));
  const options = selectableStrategies(strategies ?? []);
  const pickedStrategy = options.find((item) => item.strategyId === strategyPick) ?? null;

  useEffect(() => {
    let cancelled = false;
    void fetchJson<{ items: StrategyCard[] }>("/api/strategies")
      .then((value) => { if (!cancelled) setStrategies(selectableStrategies(value.items ?? [])); })
      .catch(() => { if (!cancelled) setStrategies([]); });
    return () => { cancelled = true; };
  }, []);

  // 新建的默认值：用户上次保存的取值；没存过的走出厂值，策略默认选主策略。
  useEffect(() => {
    if (!creating || defaultsApplied || strategies === null) return;
    let cancelled = false;
    void fetchJson<{ preferences: { screenDefaults?: unknown } }>("/api/ui-preferences")
      .then((value) => {
        if (cancelled) return;
        const defaults = readScreenDefaults(value.preferences.screenDefaults);
        const remembered = defaults?.strategyId && strategies.some((item) => item.strategyId === defaults?.strategyId) ? defaults.strategyId : "";
        const pick = remembered || strategies.find((item) => item.isPrimary)?.strategyId || CUSTOM_STRATEGY;
        const picked = strategies.find((item) => item.strategyId === pick);
        setStrategyPick(pick);
        // 默认选中策略时，条件依据跟着显示这条策略的名字，而不是「主策略」四个字。
        setParams(picked ? { ...initialParams(null, defaults), strategyId: picked.strategyId, basis: `策略：${picked.name}` } : initialParams(null, defaults));
        setDefaultsApplied(true);
      })
      .catch(() => { if (!cancelled) setDefaultsApplied(true); });
    return () => { cancelled = true; };
  }, [creating, defaultsApplied, strategies]);

  useEffect(() => {
    if (creating || !task || hydratedTask) return;
    const stored = initialParams(task, null);
    setParams(stored);
    setStrategyPick(stored.strategyId || CUSTOM_STRATEGY);
    setHydratedTask(true);
  }, [creating, task, hydratedTask]);

  function applyExample(example: (typeof SCREEN_EXAMPLES)[number]) {
    const next = example.build(strategies?.find((item) => item.isPrimary) ?? null);
    setParams(next);
    setStrategyPick(next.strategyId || CUSTOM_STRATEGY);
  }

  function pickStrategy(value: string) {
    setStrategyPick(value);
    const picked = options.find((item) => item.strategyId === value);
    patch(picked
      ? { strategyId: picked.strategyId, basis: `策略：${picked.name}` }
      : { strategyId: "", basis: params.strategyId ? "" : params.basis });
  }

  // Enter 发送，Shift+Enter 换行；中文输入法组字中的 Enter 不触发。
  function supplementKeydown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.currentTarget.form?.requestSubmit();
  }

  // 提交先预检：建一个临时任务跑一次，让助手整理条件并判断能否运行；结果给用户确认后才建真正的方案。
  async function submit(event: FormEvent) {
    event.preventDefault();
    // 方案名可以不填：默认用所选策略的名字。
    const finalParams = { ...params, title: params.title.trim() || pickedStrategy?.name || DEFAULT_SCREEN_PARAMS.title };
    if (!creating) {
      await saveScheme(finalParams);
      return;
    }
    setSaving(true);
    setError(null);
    setPrecheck({ status: "running" });
    let precheckTaskId: string | null = null;
    try {
      const created = await createAutomation({
        name: screenPrecheckTaskName(finalParams.title), description: "选股方案提交前的预检", instruction: buildScreenPrecheckInstruction(finalParams),
        schedule: { frequency: "daily", time: "15:30", timezone: "Asia/Shanghai" }, output: { mode: "agent" }, delivery: { mode: "none" },
      });
      precheckTaskId = created.taskId;
      const run = await runAutomationNow(created.taskId);
      setPrecheck({ status: "done", result: parseScreenPrecheck(run.run?.resultSummary), params: finalParams });
    } catch (cause) {
      setPrecheck(null);
      setError(cause instanceof Error ? cause.message : "预检失败");
    } finally {
      // 临时任务不留痕：成功失败都删掉，删不掉也不影响方案。
      if (precheckTaskId) void deleteAutomation(precheckTaskId).catch(() => undefined);
      setSaving(false);
    }
  }

  async function saveScheme(finalParams: ScreenSchemeParams) {
    const params = finalParams;
    setSaving(true);
    setError(null);
    const instruction = buildScreenInstruction(finalParams);
    const schedule = { frequency: params.schedule === "daily" ? "trading_days" as const : "daily" as const, time: params.time, timezone: "Asia/Shanghai" as const };
    try {
      let taskId: string;
      if (task) {
        const updated = await updateAutomation(task.taskId, {
          expectedRevision: task.currentRevision, name: screenTaskName(finalParams.title), instruction, schedule, output: SCREEN_OUTPUT, delivery: { mode: "none" },
        });
        taskId = updated.taskId;
        // 自动运行的方案要保持启用；手动方案不动启停状态。
        if (params.schedule === "daily" && updated.status === "paused") await activateAutomation(updated.taskId, updated.currentRevision);
      } else {
        const created = await createAutomation({
          name: screenTaskName(finalParams.title), description: params.basis, instruction, schedule, output: SCREEN_OUTPUT, delivery: { mode: "none" },
        });
        taskId = created.taskId;
      }
      // 用户的修改成为下次新建的默认值；失败不影响方案本身。
      const { title: _title, supplement: _supplement, v: _v, ...defaults } = finalParams;
      void fetchJson("/api/ui-preferences", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ screenDefaults: defaults }) }).catch(() => undefined);
      // 先回到方案页再启用自动运行：启用失败时方案已存在，详情页会如实显示「手动运行」，编辑保存可重试。
      setPrecheck(null);
      onSaved(taskId);
      if (!task && params.schedule === "daily") {
        void activateAutomation(taskId, 1).catch(() => undefined);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  const ready = strategies !== null && defaultsApplied && hydratedTask && (strategyPick !== CUSTOM_STRATEGY || params.basis.trim().length > 0) && ((params.scope !== "industry" && params.scope !== "custom") || params.scopeText.trim().length > 0);

  return (
    <form onSubmit={submit} className="flex-1 overflow-auto px-4 py-5 sm:px-6">
      <div className="mx-auto flex max-w-[680px] flex-col gap-4">
      <fieldset disabled={saving || precheck !== null} className="flex flex-col gap-4">
        <header>
          <h1 className="text-base font-semibold">{task ? "编辑选股方案" : "新建选股方案"}</h1>
          <p className="mt-1 text-sm text-[#6f7c73]">选三步，再补一句话。策略是长期纪律，方案是这次按哪条策略、在哪个范围里筛一次；同一条策略可以建多个方案。</p>
        </header>
        {!task && defaultsApplied ? (
          <div className="rounded-xl border border-dashed border-[#cfd6d0] bg-[#f7f8f7] p-3">
            <p className="text-xs font-medium text-[#343b36]">第一次配？点一个示例填入，再按自己的情况改</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {SCREEN_EXAMPLES.map((example) => (
                <button key={example.exampleId} type="button" title={example.detail} className="rounded-full border border-[#dce0dc] bg-white px-3 py-1 text-xs text-[#343b36] transition hover:border-[#365b40] hover:text-[#202123]" onClick={() => applyExample(example)}>
                  {example.label}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        <Step index={1} title="在哪里选">
          <div role="radiogroup" aria-label="范围" className="grid grid-cols-2 gap-2">
            {(Object.keys(SCREEN_SCOPE_LABEL) as ScreenSchemeParams["scope"][]).map((scope) => (
              <button
                key={scope}
                type="button"
                role="radio"
                aria-checked={params.scope === scope}
                className={`rounded-xl border px-3 py-2.5 text-left transition ${params.scope === scope ? "border-[#365b40] bg-[#f1f6f2] text-[#202123]" : "border-[#dce0dc] bg-white text-[#343b36] hover:bg-[#f6f8f6]"}`}
                onClick={() => patch({ scope })}
              >
                <span className="block text-sm font-medium">{SCREEN_SCOPE_LABEL[scope]}</span>
                <span className="block text-xs text-[#8a918d]">{SCOPE_HINT[scope]}</span>
              </button>
            ))}
          </div>
          {params.scope === "industry" || params.scope === "custom" ? (
            <input
              className="input-base mt-2 h-10 text-sm"
              aria-label="范围说明"
              value={params.scopeText}
              maxLength={200}
              placeholder={params.scope === "industry" ? "例如：半导体、新能源" : "例如：沪深 300 里放量突破的"}
              onChange={(event) => patch({ scopeText: event.target.value })}
            />
          ) : null}
        </Step>

        <Step index={2} title="按什么选">
          <div className="relative">
            <select
              className="input-base h-10 appearance-none pr-9 text-sm"
              aria-label="按什么策略或条件"
              value={strategyPick}
              disabled={defaultsApplied && strategies === null}
              onChange={(event) => pickStrategy(event.target.value)}
            >
              {options.length === 0 ? <option value="">正在加载策略…</option> : null}
              {options.map((item) => <option key={item.strategyId} value={item.strategyId}>{item.name}{item.isPrimary ? "（主策略）" : ""}</option>)}
              <option value={CUSTOM_STRATEGY}>自己写条件</option>
            </select>
            <ChevronDown size={16} aria-hidden="true" className="pointer-events-none absolute right-3 top-3 text-[#8a918d]" />
          </div>
          {strategyPick === CUSTOM_STRATEGY ? (
            <textarea
              className="input-base mt-2 min-h-[72px] text-sm"
              aria-label="选股条件"
              value={params.basis}
              maxLength={500}
              placeholder="例如：放量突破 20 日高点后缩量回调；排除 ST"
              onChange={(event) => patch({ basis: event.target.value })}
            />
          ) : null}
          <p className="mt-2 text-xs leading-relaxed text-[#8a938c]">
            {strategyPick === CUSTOM_STRATEGY
              ? "写你的条件就行，助手会整理成可执行的形式，口径由你决定。"
              : "助手按这条策略的条件筛；价格、成交量、资金流、筹码类条件用量化工具粗筛，其余逐只核对。"}
          </p>
        </Step>

        <Step index={3} title="要几只、看多深">
          <div className="flex flex-wrap gap-x-6 gap-y-3">
            <Field label="候选数量上限">
              <Segmented
                ariaLabel="候选数量上限"
                value={String(params.limit)}
                options={[{ value: "3", label: "3 只" }, { value: "5", label: "5 只" }, { value: "10", label: "10 只" }, { value: "0", label: "不限" }]}
                onChange={(value) => patch({ limit: Number(value) as ScreenSchemeParams["limit"] })}
              />
            </Field>
            <Field label="复核方式">
              <Segmented
                ariaLabel="复核方式"
                value={params.depth}
                options={[{ value: "facts", label: "快速初筛" }, { value: "verdict", label: "详细复核" }]}
                onChange={(value) => patch({ depth: value as ScreenSchemeParams["depth"] })}
              />
            </Field>
            <Field label="运行时间">
              <Segmented
                ariaLabel="运行时间"
                value={params.schedule}
                options={[{ value: "manual", label: "手动运行" }, { value: "daily", label: "每交易日" }]}
                onChange={(value) => patch({ schedule: value as ScreenSchemeParams["schedule"] })}
              />
            </Field>
            {params.schedule === "daily" ? (
              <Field label="时间">
                <input type="time" aria-label="时间" className="input-base h-9 w-[112px] px-2 text-sm" value={params.time} onChange={(event) => patch({ time: event.target.value })} />
              </Field>
            ) : null}
          </div>
          <p className="mt-3 text-xs leading-relaxed text-[#8a938c]">快速初筛只列事实和命中的规则；详细复核会逐只给结论和下一步条件，耗时更长。候选仅供研究参考，不是交易指令。</p>
        </Step>

        <label className="block">
          <span className="text-xs font-medium text-[#59635c]">方案名</span>
          <input
            className="input-base mt-1 h-10 text-sm"
            value={params.title}
            maxLength={40}
            placeholder={pickedStrategy ? `不填就用「${pickedStrategy.name}」` : "例如：突破回调"}
            onChange={(event) => patch({ title: event.target.value })}
          />
        </label>

        {precheck?.status === "running" ? (
          <div className="flex items-center gap-3 rounded-2xl border border-[#dce0dc] bg-white px-4 py-5 text-sm text-[#59635c] shadow-sm">
            <Loader2 size={18} className="animate-spin text-[#365b40]" aria-hidden="true" />
            助手正在整理条件、确认能不能运行，通常需要一两分钟。
          </div>
        ) : null}
        {!precheck ? (
        <div className="rounded-2xl border border-[#dce0dc] bg-white p-3 shadow-sm">
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-xs text-[#8a938c]">还要加条件？点一个试试</span>
            {SUPPLEMENT_EXAMPLES.map((example) => (
              <button
                key={example}
                type="button"
                className="rounded-full border border-[#dce0dc] px-2.5 py-1 text-xs text-[#365b40] transition hover:bg-[#f1f6f2]"
                onClick={() => patch({ supplement: [params.supplement, example].filter(Boolean).join("；") })}
              >
                <Plus size={12} className="mr-0.5 inline" aria-hidden="true" />{example}
              </button>
            ))}
          </div>
          <div className="flex items-end gap-2">
            <textarea
              className="min-h-[44px] flex-1 resize-y rounded-xl border border-transparent bg-[#f6f8f6] px-3 py-2.5 text-sm text-[#202123] outline-none transition placeholder:text-[#9aa39c] focus:border-[#365b40] focus:bg-white"
              aria-label="补充条件"
              value={params.supplement ?? ""}
              maxLength={500}
              rows={1}
              placeholder="补充条件，和上面一起交给助手，例如：排除 ST、只看 20 日均线上方"
              onChange={(event) => patch({ supplement: event.target.value })}
              onKeyDown={supplementKeydown}
            />
            <button type="submit" aria-label="创建方案" title={task ? "保存" : "提交给助手整理"} className="btn-primary h-11 w-11 shrink-0 rounded-xl p-0" disabled={!ready || saving}>
              {saving ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : <ArrowUp size={18} aria-hidden="true" />}
            </button>
          </div>
        </div>
        ) : null}

        {error ? <p className="rounded-md bg-red-50 px-3 py-2 text-xs text-red-700">{error}</p> : null}
        <button type="button" className="self-start text-xs text-[#8a938c] underline-offset-2 hover:underline" onClick={onCancel} disabled={saving}>取消</button>
      </fieldset>
      {/* 确认按钮放在 fieldset 外：fieldset 在预检期间整体禁用，按钮要能点 */}
      {precheck?.status === "done" ? (
          <PrecheckCard
            result={precheck.result}
            onBack={() => setPrecheck(null)}
            onConfirm={(adopt) => {
              const suggestions = precheck.result["建议修正"].trim();
              void saveScheme(adopt && suggestions && suggestions !== "无"
                ? { ...precheck.params, supplement: [precheck.params.supplement, `按助手的建议修正：`, suggestions].filter(Boolean).join("\n") }
                : precheck.params);
            }}
          />
        ) : null}
      </div>
    </form>
  );
}

const SCOPE_HINT: Record<ScreenSchemeParams["scope"], string> = {
  watchlist: "在自选股里筛",
  holding: "在持仓里筛",
  industry: "写明行业或概念",
  custom: "用一句话描述范围",
};

function Step({ index, title, children }: { index: number; title: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-[#dce0dc] bg-white p-4 shadow-sm">
      <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-[#303632]">
        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[#365b40] text-[11px] font-semibold text-white">{index}</span>{title}
      </h2>
      {children}
    </section>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 text-xs font-medium text-[#59635c]">{label}</div>
      {children}
    </div>
  );
}

function Segmented<T extends string>({ ariaLabel, value, options, onChange }: { ariaLabel: string; value: T; options: Array<{ value: T; label: string }>; onChange: (value: T) => void }) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className="inline-flex rounded-lg bg-[#eef1ee] p-1">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          className={`h-8 rounded-md px-3 text-sm transition ${value === option.value ? "bg-white font-medium text-[#365b40] shadow-sm" : "text-[#59635c] hover:bg-black/5"}`}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

const VERDICT_TONE: Record<ScreenPrecheckResult["verdict"], string> = {
  "可以": "bg-[#eef3ee] text-[#365b40]",
  "有条件可以": "bg-[#fff6e6] text-[#a86f18]",
  "不能": "bg-[#fdeeee] text-[#a2343a]",
  unknown: "bg-[#eef1ee] text-[#59635c]",
};
const VERDICT_LABEL: Record<ScreenPrecheckResult["verdict"], string> = { "可以": "可以运行", "有条件可以": "有条件可以运行", "不能": "不能运行", unknown: "未能判断" };
const SECTIONS: Array<Exclude<keyof ScreenPrecheckResult, "verdict">> = ["整理后的条件", "判断依据", "量筛表达式", "建议修正"];

function PrecheckCard({ result, onBack, onConfirm }: { result: ScreenPrecheckResult; onBack: () => void; onConfirm: (adoptSuggestions: boolean) => void }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => { ref.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }); }, []);
  const suggestions = result["建议修正"].trim();
  const adoptable = suggestions.length > 0 && suggestions !== "无";
  return (
    <section ref={ref} className="rounded-2xl border border-[#dce0dc] bg-white p-4 shadow-sm" aria-label="助手整理结果">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold text-[#303632]">助手整理结果</h2>
        <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${VERDICT_TONE[result.verdict]}`}>{VERDICT_LABEL[result.verdict]}</span>
      </div>
      {SECTIONS.map((name) => (
        <div key={name} className="mt-3">
          <div className="text-xs font-medium text-[#7a827c]">{name}</div>
          <p className={`mt-1 whitespace-pre-wrap text-sm leading-6 ${result[name] ? "text-[#303632]" : "text-[#9aa39c]"}`}>{result[name] || "—"}</p>
        </div>
      ))}
      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[#edf0ed] pt-3">
        <button type="button" className="btn-primary px-3 py-1.5 text-xs" onClick={() => onConfirm(false)}>确认，按这个方案创建</button>
        {adoptable ? <button type="button" className="btn-secondary px-3 py-1.5 text-xs" onClick={() => onConfirm(true)}>采纳建议后创建</button> : null}
        <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={onBack}>返回修改</button>
      </div>
    </section>
  );
}
