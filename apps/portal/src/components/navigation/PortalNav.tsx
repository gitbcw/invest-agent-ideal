"use client";

import { AlarmClock, BellRing, Files, FileText, History, House, LineChart, MessageCircle, Package, SearchCheck, Settings, ShieldCheck } from "lucide-react";

import { UserMenu } from "@/components/chat/UserMenu";
import { useAppNavigate } from "@/lib/app-navigation";

export type PortalSection =
  | "home"
  | "chat"
  | "screen"
  | "backtest"
  | "reports"
  | "automations"
  | "assets"
  | "strategies"
  | "patrol"
  | "review"
  | "workspace"
  | "attention"
  | "settings";

interface PortalNavProps {
  active?: PortalSection;
  username: string;
  attentionCount?: number;
  onOpenManual: () => void;
  onOpenUsage: () => void;
  onChangePassword: () => void;
  onLogout: () => void;
}

type NavItem = { id: PortalSection; label: string; href: string; icon: typeof House };

// 2026-12-04 用户裁决（方案一）：现有菜单全部保留，统一成两字名；布局为 图标导航｜二级栏｜主区。
// 同日追加选股 / 回测 / 复盘三个菜单（复盘即原先隐藏入口的 /review）。
const PRIMARY: NavItem[] = [
  { id: "home", label: "首页", href: "/", icon: House },
  { id: "chat", label: "问股", href: "/chat", icon: MessageCircle },
  { id: "screen", label: "选股", href: "/screen", icon: SearchCheck },
  { id: "backtest", label: "回测", href: "/backtest", icon: LineChart },
  { id: "review", label: "复盘", href: "/review", icon: History },
  { id: "reports", label: "报告", href: "/reports", icon: FileText },
  { id: "attention", label: "待办", href: "/attention", icon: BellRing },
];
const SECONDARY: NavItem[] = [
  { id: "automations", label: "任务", href: "/automations", icon: AlarmClock },
  { id: "assets", label: "文件", href: "/assets", icon: Files },
  { id: "strategies", label: "策略", href: "/strategies", icon: ShieldCheck },
  { id: "workspace", label: "技能", href: "/workspace", icon: Package },
];
const FOOT: NavItem[] = [
  { id: "settings", label: "设置", href: "/settings", icon: Settings },
];

/** 图标 + 文字的左侧导航。sm 以下由各页面隐藏；sm 到 lg 只显示图标，lg 起带文字。 */
export function PortalNav({ active, username, attentionCount, onOpenManual, onOpenUsage, onChangePassword, onLogout }: PortalNavProps) {
  const appNavigate = useAppNavigate();

  function renderGroup(items: NavItem[]) {
    return (
      <div className="flex flex-col gap-0.5">
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`relative flex h-9 w-full items-center justify-center gap-2 rounded-md px-2 text-sm transition hover:bg-black/5 lg:justify-start ${
              active === item.id ? "bg-white font-medium text-[#365b40] shadow-sm" : "text-[#303632]"
            }`}
            aria-label={item.label}
            aria-current={active === item.id ? "page" : undefined}
            title={item.label}
            onClick={() => appNavigate(item.href)}
          >
            <item.icon size={17} strokeWidth={1.8} aria-hidden="true" className="shrink-0" />
            <span className="hidden min-w-0 truncate lg:inline">{item.label}</span>
            {item.id === "attention" && typeof attentionCount === "number" && attentionCount > 0 ? (
              <span className="absolute right-2 top-1.5 rounded-full bg-[#e5484d] px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white lg:static lg:ml-auto">
                {attentionCount > 99 ? "99+" : attentionCount}
              </span>
            ) : null}
          </button>
        ))}
      </div>
    );
  }

  return (
    <nav className="sticky top-0 flex h-screen w-14 shrink-0 flex-col border-r border-[#dce0dc] bg-[#f1f3f1] px-2 py-3 text-[#202123] lg:w-[188px]" aria-label="主导航">
      <button type="button" className="flex h-9 w-full shrink-0 items-center justify-center rounded-md lg:justify-start" aria-label="澜策 · 首页" title="澜策" onClick={() => appNavigate("/")}>
        <img src="/brand/lance-brand-mark-v4.svg" alt="" className="h-7 w-7 shrink-0" />
        <span className="ml-2 hidden text-sm font-semibold tracking-wide lg:inline">澜策</span>
      </button>
      <div className="mt-3 flex flex-col gap-3">
        {renderGroup(PRIMARY)}
        {renderGroup(SECONDARY)}
      </div>
      <div className="mt-auto border-t border-[#dce0dc] pt-2">
        {renderGroup(FOOT)}
        <div className="mt-1 hidden lg:block">
          <UserMenu
            username={username}
            onOpenManual={onOpenManual}
            onOpenUsage={onOpenUsage}
            onChangePassword={onChangePassword}
            onLogout={onLogout}
          />
        </div>
        <div className="lg:hidden">
          <UserMenu
            compact
            username={username}
            onOpenManual={onOpenManual}
            onOpenUsage={onOpenUsage}
            onChangePassword={onChangePassword}
            onLogout={onLogout}
          />
        </div>
      </div>
    </nav>
  );
}
