"use client";

import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import {
  Activity,
  BellRing,
  CircleDot,
  Gauge,
  LayoutGrid,
  ListFilter,
  RotateCcw,
  Settings2,
  SlidersHorizontal,
  X
} from "lucide-react";

import {
  DEFAULT_DASHBOARD_PREFERENCES,
  dashboardPreferenceStorageKey,
  isDashboardSectionVisible,
  parseDashboardPreferences
} from "@/lib/personal-dashboard/preferences";
import {
  DASHBOARD_SECTION_IDS,
  type DashboardPreferences,
  type DashboardProfile,
  type DashboardSectionId,
  type StrategySummary
} from "@/lib/personal-dashboard/types";
import { PwaRegistration } from "./PwaRegistration";
import styles from "./personal-dashboard.module.css";

const SECTION_LABELS: Record<DashboardSectionId, string> = {
  strategies: "六个策略",
  pipeline: "策略流水",
  focus: "当前标的",
  performance: "今日战绩",
  logs: "运行日志",
  signals: "信号记录"
};

const number = new Intl.NumberFormat("zh-CN");

function Panel({ id, title, aside, children, className = "" }: {
  id?: DashboardSectionId;
  title: string;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section id={id} className={`${styles.panel} ${styles.densityCard} scroll-mt-24 p-3.5 ${className}`}>
      <header className="mb-3 flex items-center justify-between gap-3">
        <h2 className={styles.panelTitle}>{title}</h2>
        {aside ? <div className="shrink-0 text-[10px] text-[#70869e]">{aside}</div> : null}
      </header>
      {children}
    </section>
  );
}

function Metric({ label, value, color = "#dce7f5" }: { label: string; value: number; color?: string }) {
  return (
    <div>
      <div className={`${styles.numeric} text-xl font-semibold leading-none`} style={{ color }}>{number.format(value)}</div>
      <div className="mt-1.5 text-[10px] tracking-wide text-[#72879e]">{label}</div>
    </div>
  );
}

function StrategyCard({ strategy, selected, onSelect }: {
  strategy: StrategySummary;
  selected: boolean;
  onSelect: () => void;
}) {
  const style: CSSProperties = selected ? {
    borderColor: strategy.color,
    boxShadow: `0 0 0 1px ${strategy.color}33, 0 0 24px ${strategy.color}18, inset 0 0 24px ${strategy.color}08`
  } : {};
  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-label={`查看${strategy.name}样例信号`}
      onClick={onSelect}
      style={style}
      className={`${styles.densityCard} group relative overflow-hidden rounded-xl border border-[#263447] bg-[#0d1521]/90 p-3 text-left transition hover:border-[#4e698a]`}
    >
      <span className="absolute inset-x-0 bottom-0 h-0.5 opacity-80" style={{ background: strategy.color }} />
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-xs font-bold" style={{ color: strategy.color, background: `${strategy.color}20` }}>{strategy.badge}</span>
          <span className="truncate text-sm font-semibold text-[#e2ebf7]">{strategy.name}</span>
        </div>
        <span className="shrink-0 rounded px-1.5 py-0.5 text-[9px]" style={{ color: strategy.color, background: `${strategy.color}16` }}>{strategy.status === "scanning" ? "扫描中" : "待命"}</span>
      </div>
      <p className="mt-2 text-[11px] text-[#a7b8cc]">{strategy.tagline}</p>
      <p className="mt-1 text-[10px] leading-5" style={{ color: strategy.color }}>{strategy.rule}</p>
      <p className="truncate text-[10px] text-[#70859c]">门槛 · {strategy.condition}</p>
      <div className="mt-2 flex items-center justify-between text-[10px] text-[#8196ac]">
        <span>本轮 <b className={`${styles.numeric} font-medium text-[#c8d7e8]`}>{strategy.signalCount}</b> 条</span>
        <span className={styles.numeric}>已处理 {number.format(strategy.processed)}</span>
      </div>
    </button>
  );
}

export function PersonalDashboard({ profile }: { profile: DashboardProfile }) {
  const [selectedStrategyId, setSelectedStrategyId] = useState(profile.activeStrategyId);
  const [preferences, setPreferences] = useState<DashboardPreferences>({ ...DEFAULT_DASHBOARD_PREFERENCES });
  const [preferencesReady, setPreferencesReady] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    try {
      setPreferences(parseDashboardPreferences(window.localStorage.getItem(dashboardPreferenceStorageKey(profile.id))));
    } catch {
      setPreferences({ ...DEFAULT_DASHBOARD_PREFERENCES });
    }
    setPreferencesReady(true);
  }, [profile.id]);

  useEffect(() => {
    if (!preferencesReady) return;
    try {
      window.localStorage.setItem(dashboardPreferenceStorageKey(profile.id), JSON.stringify(preferences));
    } catch {
      // The dashboard remains usable when storage is disabled.
    }
  }, [preferences, preferencesReady, profile.id]);

  useEffect(() => {
    if (!settingsOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSettingsOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [settingsOpen]);

  const visible = (id: DashboardSectionId) => isDashboardSectionVisible(profile, preferences, id);
  const selectedStrategy = profile.strategies.find((strategy) => strategy.id === selectedStrategyId) ?? profile.strategies[0];
  const filteredSignals = useMemo(
    () => profile.signals.filter((signal) => signal.strategyId === selectedStrategyId),
    [profile.signals, selectedStrategyId]
  );
  const maxSignalCount = Math.max(...profile.strategies.map((strategy) => strategy.signalCount));
  const showCenter = visible("pipeline") || visible("focus") || visible("performance");

  const toggleSection = (id: DashboardSectionId) => {
    setPreferences((current) => ({
      ...current,
      hiddenSections: current.hiddenSections.includes(id)
        ? current.hiddenSections.filter((item) => item !== id)
        : [...current.hiddenSections, id]
    }));
  };

  return (
    <div className={styles.root} data-density={preferences.density}>
      <header className="sticky top-0 z-40 border-b border-[#253448]/80 bg-[#080e17]/90 pt-[env(safe-area-inset-top)] backdrop-blur-xl">
        <div className="mx-auto flex h-16 max-w-[1600px] items-center gap-3 px-3 sm:px-5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#4b78a8] bg-gradient-to-br from-[#1d4974] to-[#14273e] text-sm font-bold text-[#a9d5ff] shadow-[0_0_20px_rgba(74,143,211,0.18)]">{profile.avatarText}</div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h1 className="truncate text-sm font-semibold text-[#ecf4ff]">{profile.displayName} · 策略工作台</h1>
              <span className="hidden rounded-full border border-[#725f2d] bg-[#342c16] px-2 py-0.5 text-[9px] text-[#e5c56e] sm:inline">实验</span>
            </div>
            <p className="mt-0.5 truncate text-[10px] text-[#738ba5]">样例数据 · 非实时行情 · {profile.snapshotDate}</p>
          </div>
          <nav className="hidden items-center gap-1 lg:flex" aria-label="主页导航">
            {visible("strategies") ? <a href="#strategies" className="rounded-full px-3 py-2 text-xs text-[#8da4bd] hover:bg-white/5 hover:text-white">策略</a> : null}
            {visible("pipeline") ? <a href="#pipeline" className="rounded-full px-3 py-2 text-xs text-[#8da4bd] hover:bg-white/5 hover:text-white">流水</a> : null}
            {visible("signals") ? <a href="#signals" className="rounded-full px-3 py-2 text-xs text-[#8da4bd] hover:bg-white/5 hover:text-white">信号</a> : null}
          </nav>
          <PwaRegistration profileId={profile.id} />
          <button type="button" aria-label="打开主页设置" onClick={() => setSettingsOpen(true)} className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[#334861] bg-[#111d2b] px-3 text-xs font-medium text-[#bfd7f1] transition hover:border-[#659bd2] hover:text-white">
            <SlidersHorizontal size={14} aria-hidden="true" />
            <span className="hidden sm:inline">定制</span>
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-[1600px] px-3 pb-24 pt-3 sm:px-5 sm:pt-4 lg:pb-8">
        <div className="mb-3 flex items-center gap-2 overflow-x-auto whitespace-nowrap text-[10px] text-[#8b9db1]">
          <span className="rounded-full border border-[#725f2d] bg-[#342c16] px-2 py-1 text-[#e5c56e]">实验界面</span>
          <span className="rounded-full border border-[#31465e] bg-[#111c2a] px-2 py-1">{profile.sourceLabel}</span>
          <span>所有状态与数字仅用于验证布局和交互，不对应真实账户或实时信号</span>
        </div>

        <section id="overview" className={`${styles.panel} scroll-mt-24 p-4 sm:p-5`}>
          <div className="flex flex-col gap-5 md:flex-row md:items-center">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-3">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-[#8d7446] bg-gradient-to-br from-[#4a3e2b] to-[#201d19] text-lg font-semibold text-[#f3d9a2]">{profile.avatarText}</div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-xl font-semibold text-[#f0f5fb]">{profile.displayName}</h2>
                    <span className="rounded border border-[#4b5361] bg-[#252a32] px-1.5 py-0.5 text-[10px] text-[#c4cbd5]">{profile.market}</span>
                  </div>
                  <p className="mt-1 flex items-center gap-1.5 text-[11px] text-[#88a0b9]"><span className="h-1.5 w-1.5 rounded-full bg-[#57c99d]" />{profile.marketStatus} · <span className={styles.numeric}>{profile.statusTime}</span></p>
                </div>
              </div>
              <div className="mt-3 inline-flex max-w-full items-center gap-2 rounded-md border border-[#67532b] bg-[#2c2618] px-2.5 py-1.5 text-[11px] text-[#e2c476]">
                <Activity size={13} aria-hidden="true" /><span className="truncate">{profile.activeStrategyLabel}</span>
              </div>
              <p className="mt-2 text-[10px] text-[#687e95]">{profile.workspaceLabel}</p>
            </div>
            <div className="flex items-center gap-6 md:gap-8">
              <div className="text-center md:text-right">
                <div className={`${styles.numeric} text-5xl font-light leading-none text-[#f0f6ff]`}>{profile.summary.matchedCount}</div>
                <div className="mt-2 text-[10px] text-[#748ba4]">候选 {number.format(profile.summary.candidateCount)}</div>
              </div>
              <div className="grid grid-cols-3 gap-5 border-l border-[#253348] pl-6 md:grid-cols-1 md:gap-1.5">
                <Metric label="信号" value={profile.summary.signalCount} color="#e7d9ff" />
                <Metric label="共振" value={profile.summary.resonanceCount} color="#f0cd79" />
                <Metric label="剔除" value={profile.summary.removedCount} color="#c0ccda" />
              </div>
            </div>
          </div>
          <div className="mt-4 flex items-center justify-between border-t border-[#213044] pt-3 text-[10px] text-[#647b94]">
            <span>标准池 {number.format(profile.summary.standardPoolCount)} · {profile.strategies.length} 策略</span>
            <span className={styles.numeric}>{profile.snapshotDate}</span>
          </div>
        </section>

        <div className="mt-3 flex flex-col gap-3 xl:flex-row">
          {visible("strategies") ? (
            <div className="min-w-0 xl:w-[292px] xl:shrink-0">
              <Panel id="strategies" title="六个策略" aside={<span>点选过滤信号</span>} className="h-full">
                <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-1">
                  {profile.strategies.map((strategy) => (
                    <StrategyCard key={strategy.id} strategy={strategy} selected={selectedStrategyId === strategy.id} onSelect={() => setSelectedStrategyId(strategy.id)} />
                  ))}
                </div>
              </Panel>
            </div>
          ) : null}

          {showCenter ? (
            <div className="min-w-0 flex-1 space-y-3">
              {visible("pipeline") ? (
                <Panel id="pipeline" title="策略流水" aside={<span>六策略样例</span>}>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {profile.candidates.map((candidate) => (
                      <div key={candidate.id} className="rounded-lg border border-[#2d4a6a] bg-gradient-to-br from-[#14253a] to-[#0e1928] p-2.5">
                        <div className="flex items-center gap-1.5 text-xs font-medium text-[#cdddef]"><span className="h-1.5 w-1.5 rounded-full bg-[#69aaff]" />{candidate.name}</div>
                        <div className="mt-1.5 flex items-baseline gap-2 text-[10px] text-[#718eae]"><span>{candidate.strategyLabel}</span><span className={`${styles.numeric} ml-auto text-sm text-[#a7c7e9]`}>{candidate.score.toFixed(1)}</span></div>
                      </div>
                    ))}
                  </div>
                  <div className="mt-4 grid grid-cols-6 gap-1">
                    {profile.strategies.map((strategy) => (
                      <button key={strategy.id} type="button" onClick={() => setSelectedStrategyId(strategy.id)} className="min-w-0 text-center" aria-label={`流水选择${strategy.name}`}>
                        <span className="mx-auto flex h-8 w-8 items-center justify-center rounded-full border text-xs font-semibold transition" style={{ color: strategy.color, borderColor: `${strategy.color}55`, background: `${strategy.color}15` }}>{strategy.badge}</span>
                        <span className="mt-1.5 block truncate text-[10px] text-[#9cb0c6]">{strategy.shortName}</span>
                        <span className={`${styles.numeric} mt-1 block text-[9px] text-[#627b96]`}>信号 {strategy.signalCount}</span>
                      </button>
                    ))}
                  </div>
                  <div className="mt-4 grid grid-cols-2 gap-3 border-t border-[#223146] pt-3 sm:grid-cols-4">
                    <Metric label="全市场" value={profile.summary.poolCount} />
                    <Metric label="过筛后打分" value={profile.summary.candidateCount} />
                    <Metric label="只次 · 不入档" value={profile.summary.removedCount} />
                    <div><div className={`${styles.numeric} text-xl font-semibold text-[#dce7f5]`}>{profile.logs.length} 行</div><div className="mt-1.5 text-[10px] text-[#72879e]">样例日志</div></div>
                  </div>
                  <div className="mt-3 space-y-1.5">
                    {profile.strategies.map((strategy) => (
                      <div key={strategy.id} className="flex items-center gap-2 text-[9px] text-[#627a94]">
                        <span className="w-8">{strategy.shortName}</span>
                        <span className="h-1 flex-1 overflow-hidden rounded-full bg-[#172335]"><span className="block h-full rounded-full" style={{ width: `${(strategy.signalCount / maxSignalCount) * 100}%`, background: strategy.color }} /></span>
                        <span className={`${styles.numeric} w-6 text-right`}>{strategy.signalCount}</span>
                      </div>
                    ))}
                  </div>
                </Panel>
              ) : null}

              {visible("focus") ? (
                <Panel id="focus" title="当前标的 · 因子拆分" aside={<span className="rounded bg-[#5d4b18] px-1.5 py-0.5 text-[#f0cc68]">样例</span>}>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-xl font-semibold text-[#ecf3fb]">{profile.focus.name}</h3>
                    <span className="rounded border border-[#355274] bg-[#16273c] px-1.5 py-0.5 text-[10px] text-[#7fb5ee]">{profile.focus.strategyLabel}</span>
                  </div>
                  <span className="mt-2 inline-block rounded border border-[#65552f] bg-[#2a2519] px-2 py-1 text-[10px] text-[#e2c67e]">{profile.focus.theme}</span>
                  <div className="mt-4 space-y-2.5">
                    {profile.focus.factors.map((factor) => (
                      <div key={factor.name} className="grid grid-cols-[42px_minmax(0,1fr)_48px] items-center gap-3 text-[10px]">
                        <span className="text-[#8ba1b9]">{factor.name}</span>
                        <span className="h-1.5 overflow-hidden rounded-full bg-[#1a2738]"><span className="block h-full rounded-full" style={{ width: `${factor.max ? (factor.score / factor.max) * 100 : 0}%`, background: factor.color }} /></span>
                        <span className={`${styles.numeric} text-right text-[#8196ad]`}>{factor.score.toFixed(1)}/{factor.max}</span>
                      </div>
                    ))}
                  </div>
                  <div className="mt-4 flex items-end justify-between border-t border-[#223146] pt-3">
                    <span className="text-[10px] text-[#71879e]">样例总分 <b className={`${styles.numeric} ml-2 text-2xl font-semibold text-[#f0f5fc]`}>{profile.focus.totalScore.toFixed(1)}</b></span>
                    <span className="text-[10px] text-[#8298b0]">{profile.focus.matchedRules} 条命中</span>
                  </div>
                </Panel>
              ) : null}

              {visible("performance") ? (
                <Panel id="performance" title="今日战绩" aside={<span>{profile.performance.curveLabel}</span>}>
                  <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                    <div><div className="text-[10px] text-[#72879e]">开工</div><div className={`${styles.numeric} mt-1 text-xl text-[#dce7f5]`}>{profile.performance.startedAt}</div></div>
                    <Metric label="现有信号" value={profile.summary.signalCount} />
                    <Metric label="已过滤" value={profile.performance.filteredCount} />
                    <Metric label="共振" value={profile.summary.resonanceCount} color="#efcd78" />
                  </div>
                  <svg viewBox="0 0 600 54" role="img" aria-label="样例信号曲线" className="mt-3 h-12 w-full text-[#668fc0]">
                    <path d="M0 42H600M0 21H600" stroke="currentColor" strokeOpacity=".12" strokeWidth="1" />
                    <path d="M0 44 C80 43 96 38 150 39 S230 29 278 33 S340 18 388 26 S470 15 600 8" fill="none" stroke="#70a9e8" strokeWidth="2" />
                    <circle cx="600" cy="8" r="4" fill="#e7c66e" />
                  </svg>
                </Panel>
              ) : null}
            </div>
          ) : null}

          {visible("logs") ? (
            <div className="min-w-0 xl:w-[310px] xl:shrink-0">
              <Panel id="logs" title="运行日志" aside={<span>{profile.logs.length} 行样例</span>} className="h-full">
                <ol className={`${styles.scrollArea} max-h-[420px] space-y-0 overflow-auto pr-1 font-mono text-[10px] leading-6 text-[#8099b5] xl:max-h-[calc(100dvh-250px)]`}>
                  {profile.logs.map((log) => (
                    <li key={log.id} className={`${styles.densityRow} grid grid-cols-[42px_minmax(0,1fr)] gap-2 border-b border-[#1c2a3b] py-1.5 last:border-0`}>
                      <time className="text-[#587693]">{log.time}</time><span className="break-words">{log.message}</span>
                    </li>
                  ))}
                </ol>
                <div className="mt-3 rounded-lg border border-[#263a50] bg-[#0b1420] p-3 text-[10px] leading-5 text-[#69839d]">
                  真实日志接入后，这里只展示当前用户自己的只读运行记录；本实验页没有请求任何运行数据。
                </div>
              </Panel>
            </div>
          ) : null}
        </div>

        {visible("signals") && selectedStrategy ? (
          <Panel id="signals" title="信号记录" aside={<span>{filteredSignals.length} 条样例 · 全量 {profile.summary.signalCount}</span>} className="mt-3">
            <div className="mb-3 flex items-center gap-2 overflow-x-auto pb-1 text-[10px]">
              <ListFilter size={13} className="shrink-0 text-[#7696b8]" aria-hidden="true" />
              <span className="shrink-0 text-[#738ba4]">当前策略</span>
              <span className="shrink-0 rounded-full px-2 py-1" style={{ color: selectedStrategy.color, background: `${selectedStrategy.color}15` }}>{selectedStrategy.name}</span>
              <span className="shrink-0 text-[#627a93]">仅过滤下方样例记录</span>
            </div>
            {filteredSignals.length ? (
              <div className="grid gap-2 md:grid-cols-2">
                {filteredSignals.map((signal) => (
                  <article key={signal.id} className={`${styles.densityRow} flex items-center gap-3 rounded-lg border border-[#27374b] bg-[#0d1622] px-3 py-3`}>
                    <time className={`${styles.numeric} hidden text-[10px] text-[#5f7893] sm:block`}>{signal.time}</time>
                    <span className="rounded border border-[#74612f] bg-[#332b18] px-1.5 py-0.5 text-[9px] text-[#e2c36c]">命中</span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2"><h3 className="text-sm font-medium text-[#dbe7f4]">{signal.name}</h3><span className="text-[9px] text-[#6f89a4]">{signal.strategyLabel}</span></div>
                      <p className="mt-1 truncate text-[10px] text-[#748ca5]">依据 · {signal.basis.join(" · ")}</p>
                    </div>
                    <span className={`${styles.numeric} text-lg font-medium text-[#e6c774]`}>{signal.score.toFixed(1)}</span>
                  </article>
                ))}
              </div>
            ) : (
              <div className="rounded-lg border border-dashed border-[#304158] py-8 text-center text-xs text-[#728aa3]">参考图中没有可辨认的「{selectedStrategy.name}」信号明细，切换其他策略可查看样例。</div>
            )}
          </Panel>
        ) : null}

        <footer className="mt-5 flex flex-col gap-2 border-t border-[#1d2b3c] pt-4 text-[10px] leading-5 text-[#5f758d] sm:flex-row sm:items-center sm:justify-between">
          <span>{profile.sourceLabel} · 仅供界面实验，不构成投资建议</span>
          <span>公开实验页 · 无账户数据 · 无真实扫描</span>
        </footer>
      </main>

      <nav className={`${styles.safeBottom} fixed inset-x-0 bottom-0 z-40 border-t border-[#2a3a4e] bg-[#0a111b]/95 px-3 pt-2 backdrop-blur-xl lg:hidden`} aria-label="移动导航">
        <div className="mx-auto flex max-w-md">
          <a href="#overview" className="flex flex-1 flex-col items-center gap-1 py-1 text-[10px] text-[#8ba6c2]"><Gauge size={18} aria-hidden="true" />总览</a>
          {visible("strategies") ? <a href="#strategies" className="flex flex-1 flex-col items-center gap-1 py-1 text-[10px] text-[#8ba6c2]"><LayoutGrid size={18} aria-hidden="true" />策略</a> : null}
          {visible("signals") ? <a href="#signals" className="flex flex-1 flex-col items-center gap-1 py-1 text-[10px] text-[#8ba6c2]"><BellRing size={18} aria-hidden="true" />信号</a> : null}
          <button type="button" onClick={() => setSettingsOpen(true)} className="flex flex-1 flex-col items-center gap-1 py-1 text-[10px] text-[#8ba6c2]"><Settings2 size={18} aria-hidden="true" />定制</button>
        </div>
      </nav>

      {settingsOpen ? (
        <div className="fixed inset-0 z-[60] flex justify-end" role="presentation" onClick={() => setSettingsOpen(false)}>
          <div className={`absolute inset-0 ${styles.backdrop}`} />
          <aside role="dialog" aria-modal="true" aria-labelledby="dashboard-settings-title" className="relative ml-auto flex h-full w-full max-w-sm flex-col border-l border-[#2c3d52] bg-[#0d1622] shadow-2xl" onClick={(event) => event.stopPropagation()}>
            <header className="flex items-center justify-between border-b border-[#243448] px-5 py-4 pt-[max(1rem,env(safe-area-inset-top))]">
              <div><h2 id="dashboard-settings-title" className="text-base font-semibold text-[#e5eef8]">我的主页样式</h2><p className="mt-1 text-[10px] text-[#728aa3]">偏好只保存在当前浏览器 · {profile.id}</p></div>
              <button type="button" aria-label="关闭主页设置" onClick={() => setSettingsOpen(false)} className="rounded-full p-2 text-[#8299b1] hover:bg-white/5 hover:text-white"><X size={19} aria-hidden="true" /></button>
            </header>
            <div className="flex-1 overflow-y-auto p-5">
              <section>
                <h3 className="flex items-center gap-2 text-xs font-medium text-[#a9bed4]"><LayoutGrid size={14} aria-hidden="true" />显示哪些模块</h3>
                <div className="mt-3 space-y-2">
                  {DASHBOARD_SECTION_IDS.map((id) => (
                    <label key={id} className="flex cursor-pointer items-center justify-between rounded-lg border border-[#293b50] bg-[#111d2b] px-3 py-3 text-sm text-[#b7c8da]">
                      <span>{SECTION_LABELS[id]}</span>
                      <input type="checkbox" checked={visible(id)} onChange={() => toggleSection(id)} className="h-4 w-4 accent-[#6ba9e8]" />
                    </label>
                  ))}
                </div>
              </section>
              <section className="mt-6">
                <h3 className="flex items-center gap-2 text-xs font-medium text-[#a9bed4]"><SlidersHorizontal size={14} aria-hidden="true" />信息密度</h3>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  {(["compact", "comfortable"] as const).map((density) => (
                    <button key={density} type="button" aria-pressed={preferences.density === density} onClick={() => setPreferences((current) => ({ ...current, density }))} className={`rounded-lg border px-3 py-2.5 text-xs ${preferences.density === density ? "border-[#679bd0] bg-[#1b324b] text-[#d8eaff]" : "border-[#2b3d52] bg-[#111c29] text-[#829ab3]"}`}>{density === "compact" ? "紧凑监控" : "舒适阅读"}</button>
                  ))}
                </div>
              </section>
              <section className="mt-6 rounded-xl border border-[#2a3e54] bg-[#101c2a] p-4 text-[11px] leading-5 text-[#7891aa]">
                <div className="flex items-center gap-2 text-[#adc4dc]"><CircleDot size={14} aria-hidden="true" />每用户可扩展</div>
                <p className="mt-2">策略、候选、因子、日志和默认模块来自 {profile.id} profile。这里的显隐与密度是你在此设备上的个人覆盖，不会修改共享配置。</p>
              </section>
            </div>
            <div className="border-t border-[#26374b] p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
              <button type="button" onClick={() => setPreferences({ ...DEFAULT_DASHBOARD_PREFERENCES })} className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-[#354a62] py-2.5 text-xs text-[#9db5cd] hover:bg-white/5"><RotateCcw size={14} aria-hidden="true" />恢复默认布局</button>
            </div>
          </aside>
        </div>
      ) : null}
    </div>
  );
}
