"use client";

import { useEffect, useState } from "react";

import {
  AlarmClock,
  BellRing,
  Files,
  FileText,
  History,
  House,
  LineChart,
  MessageCircle,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  SearchCheck,
  Settings,
  ShieldCheck,
} from "lucide-react";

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

type NavItem = {
  id: PortalSection;
  label: string;
  href: string;
  icon: typeof MessageCircle;
};

// 2026-12-04 用户裁决（方案一）：现有菜单全部保留，统一成两字名；布局为 图标导航｜二级栏｜主区。
// 同日追加选股 / 回测 / 复盘三个菜单（复盘即原先隐藏入口的 /review）。
// 2026-12-05：十二项平铺显得又多又空，改为三个带标题的分组卡片并沿整列等距铺开。
// 2026-12-05 用户裁决：首页与报告先从菜单里隐藏（页面保留，仍可按地址访问）；菜单栏可以收起成只留图标，
// 收起状态记在本机。同日追加：菜单基本是两个字，展开宽度收窄；选股与问股同属「决策」，并入一组。
type NavGroup = { title: string; items: NavItem[] };
const GROUPS: NavGroup[] = [
  {
    title: "决策",
    items: [
      { id: "chat", label: "问股", href: "/chat", icon: MessageCircle },
      { id: "screen", label: "选股", href: "/screen", icon: SearchCheck },
    ],
  },
  {
    title: "研究",
    items: [
      { id: "backtest", label: "回测", href: "/backtest", icon: LineChart },
      { id: "review", label: "复盘", href: "/review", icon: History },
    ],
  },
  {
    title: "管理",
    items: [
      { id: "attention", label: "待办", href: "/attention", icon: BellRing },
      {
        id: "automations",
        label: "任务",
        href: "/automations",
        icon: AlarmClock,
      },
      { id: "assets", label: "文件", href: "/assets", icon: Files },
      {
        id: "strategies",
        label: "策略",
        href: "/strategies",
        icon: ShieldCheck,
      },
      { id: "workspace", label: "技能", href: "/workspace", icon: Package },
    ],
  },
];
const FOOT: NavGroup[] = [
  {
    title: "",
    items: [
      { id: "settings", label: "设置", href: "/settings", icon: Settings },
    ],
  },
];

const COLLAPSED_KEY = "nav.collapsed.v1";

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

/** 图标 + 文字的左侧导航，分组卡片沿整列等距铺开。sm 以下由各页面隐藏；sm 到 lg 只显示图标（分组标题一并隐藏），lg 起带文字，也可以手动收起成只留图标。 */
export function PortalNav({
  active,
  username,
  attentionCount,
  onOpenManual,
  onOpenUsage,
  onChangePassword,
  onLogout,
}: PortalNavProps) {
  const appNavigate = useAppNavigate();
  // 收起状态从本机读：首屏先按展开渲染，读完再切换，避免服务端与浏览器不一致。
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => { setCollapsed(readCollapsed()); }, []);
  const wide = !collapsed;
  const labelClass = wide ? "hidden min-w-0 truncate lg:inline" : "hidden";

  function toggleCollapsed() {
    setCollapsed((current) => {
      const next = !current;
      try { window.localStorage.setItem(COLLAPSED_KEY, next ? "1" : "0"); } catch { /* 存储不可用时本次会话内仍生效 */ }
      return next;
    });
  }

  function renderGroup({ title, items }: NavGroup) {
    const buttons = items.map((item) => (
      <button
        key={item.id}
        type="button"
        className={`relative flex h-10 w-full items-center justify-center gap-2.5 rounded-lg px-2 text-[15px] transition [@media(max-height:720px)]:h-8 hover:bg-black/5 lg:justify-start ${
          active === item.id
            ? "bg-white font-medium text-[#365b40] shadow-sm"
            : "text-[#303632]"
        }`}
        aria-label={item.label}
        aria-current={active === item.id ? "page" : undefined}
        title={item.label}
        onClick={() => appNavigate(item.href)}
      >
        <item.icon
          size={18}
          strokeWidth={1.8}
          aria-hidden="true"
          className="shrink-0"
        />
        <span className={labelClass}>{item.label}</span>
        {item.id === "attention" &&
        typeof attentionCount === "number" &&
        attentionCount > 0 ? (
          <span className="absolute right-2 top-1.5 rounded-full bg-[#e5484d] px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white lg:static lg:ml-auto">
            {attentionCount > 99 ? "99+" : attentionCount}
          </span>
        ) : null}
      </button>
    ));
    if (!title) return <div className="flex flex-col gap-1">{buttons}</div>;
    return (
      <div className="rounded-xl bg-black/[.045] p-0 lg:p-1.5 [@media(max-height:720px)]:lg:p-1">
        {wide ? (
          <div className="hidden px-2 pb-1 pt-0.5 text-[11px] font-medium tracking-[.14em] text-[#8a938c] [@media(max-height:720px)]:hidden lg:block">
            {title}
          </div>
        ) : null}
        <div className="flex flex-col gap-1">{buttons}</div>
      </div>
    );
  }

  return (
    <nav
      className={`sticky top-0 flex h-screen shrink-0 flex-col border-r border-[#dce0dc] bg-[#f1f3f1] px-2 py-3 text-[#202123] transition-[width] duration-200 ${wide ? "w-14 lg:w-[124px]" : "w-14"}`}
      aria-label="主导航"
    >
      <div className={`flex h-9 w-full shrink-0 items-center ${wide ? "justify-center lg:justify-between" : "justify-center"}`}>
        <button
          type="button"
          className="flex h-9 items-center justify-center rounded-md lg:justify-start"
          aria-label="澜策"
          title="澜策"
          // 首页已从菜单隐藏，品牌标进入问股。
          onClick={() => appNavigate("/chat")}
        >
          <img
            src="/brand/lance-brand-mark-v4.svg"
            alt=""
            className="h-7 w-7 shrink-0"
          />
          <span className={`ml-2 text-sm font-semibold tracking-wide ${wide ? "hidden lg:inline" : "hidden"}`}>
            澜策
          </span>
        </button>
        <button
          type="button"
          className="hidden h-8 w-8 items-center justify-center rounded-md text-[#5f6a63] transition hover:bg-black/5 lg:flex"
          aria-label={wide ? "收起菜单栏" : "展开菜单栏"}
          aria-expanded={wide}
          title={wide ? "收起菜单栏" : "展开菜单栏"}
          onClick={toggleCollapsed}
        >
          {wide ? <PanelLeftClose size={16} strokeWidth={1.8} aria-hidden="true" /> : <PanelLeftOpen size={16} strokeWidth={1.8} aria-hidden="true" />}
        </button>
      </div>
      <div className="mt-4 flex min-h-0 flex-1 flex-col justify-evenly gap-4 overflow-y-auto [@media(max-height:720px)]:gap-2">
        {GROUPS.map((group) => renderGroup(group))}
      </div>
      <div className="mt-4 border-t border-[#dce0dc] pt-3">
        {FOOT.map((group) => renderGroup(group))}
        <div className={`${wide ? "hidden lg:block" : "hidden"}`}>
          <UserMenu
            username={username}
            onOpenManual={onOpenManual}
            onOpenUsage={onOpenUsage}
            onChangePassword={onChangePassword}
            onLogout={onLogout}
          />
        </div>
        <div className={wide ? "lg:hidden" : ""}>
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
