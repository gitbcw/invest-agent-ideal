"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { FilePlus2, Plus, Search, Settings2, X } from "lucide-react";
import { type View, replaceAutomationQuery } from "./query";

export function AutomationHeader({
  view,
  batchMode,
  onToggleBatch,
}: {
  view: View;
  batchMode: boolean;
  onToggleBatch: () => void;
}) {
  const showSearch = view === "tasks" || view === "runs";
  const pathname = usePathname() || "/automations";
  const router = useRouter();
  const searchParams = useSearchParams();
  const search = searchParams.get("query") || "";
  return (
    <header className="border-b border-[#e2e6e2] bg-white">
      <div className="mx-auto flex min-h-[64px] w-full max-w-[1440px] flex-wrap items-center gap-3 px-4 py-3 sm:px-6 lg:flex-nowrap">
        {view === "templates" || view === "new" ? (
          <nav className="order-1 flex items-center gap-2 text-sm" aria-label="自动化面包屑">
            <Link href="/automations?view=tasks" className="font-medium text-[#304936] hover:text-[#527a5d]">自动化</Link>
            <span className="text-[#a0aaa2]">/</span>
            <span className="text-[#718078]">{view === "templates" ? "从模板添加" : "添加定时任务"}</span>
          </nav>
        ) : (
          <nav
            className="order-1 flex shrink-0 items-center rounded-lg bg-[#f4f6f4] p-1 text-sm"
            aria-label="定时任务导航"
          >
          <Link
            href="/automations?view=tasks"
            aria-current={
              view === "tasks" || view === "task" ? "page" : undefined
            }
            className={`rounded-md px-3 py-2 ${view === "tasks" || view === "task" ? "bg-white font-medium text-[#304936] shadow-sm" : "text-[#718078] hover:text-[#304936]"}`}
          >
            定时任务
          </Link>
          <Link
            href="/automations?view=runs"
            aria-current={
              view === "runs" || view === "run" ? "page" : undefined
            }
            className={`rounded-md px-3 py-2 ${view === "runs" || view === "run" ? "bg-white font-medium text-[#304936] shadow-sm" : "text-[#718078] hover:text-[#304936]"}`}
          >
            运行记录
          </Link>
          <Link
            href="/automations?view=patrol"
            aria-current={view === "patrol" ? "page" : undefined}
            className={`rounded-md px-3 py-2 ${view === "patrol" ? "bg-white font-medium text-[#304936] shadow-sm" : "text-[#718078] hover:text-[#304936]"}`}
          >
            规则巡检
          </Link>
          </nav>
        )}
        {showSearch ? (
          <div className="order-2 flex w-full items-center gap-2 lg:ml-auto lg:w-[250px]">
            <label className="relative block w-full">
              <span className="sr-only">
                {view === "runs" ? "搜索运行记录" : "搜索定时任务"}
              </span>
              <Search
                className="pointer-events-none absolute left-3 top-2.5 text-[#9aa49c]"
                size={16}
              />
              <input
                className="input-base h-10 !pl-9"
                value={search}
                placeholder={
                  view === "runs" ? "搜索运行记录" : "搜索定时任务"
                }
                onChange={(event) =>
                  replaceAutomationQuery(router, pathname, searchParams, {
                    query: event.target.value || null,
                  })
                }
              />
            </label>
          </div>
        ) : null}
        {view === "tasks" ? (
          <div className="order-3 flex w-full gap-2 lg:w-auto">
            <div className="hidden sm:block">
              <button
                type="button"
                className={`btn-secondary h-10 px-3 ${batchMode ? "border-[#71947a] bg-[#edf5ee] text-[#385d40]" : ""}`}
                onClick={onToggleBatch}
              >
                {batchMode ? <X size={16} /> : <Settings2 size={16} />}
                {batchMode ? "退出管理" : "批量管理"}
              </button>
            </div>
            <div className="hidden sm:block">
              <Link
                href="/automations?view=templates"
                className="btn-secondary h-10 px-3"
              >
                <FilePlus2 size={16} />
                模板示例
              </Link>
            </div>
            <Link
              href="/automations/new"
              className="btn-primary h-10 px-3 sm:px-4"
            >
              <Plus size={16} />
              添加自动化
            </Link>
          </div>
        ) : null}
        {view === "new" ? (
          <div className="order-3 ml-auto flex gap-2">
            <Link
              href="/automations?view=tasks"
              className="btn-secondary h-10 px-4"
            >
              取消
            </Link>
            <button
              type="button"
              className="btn-primary h-10 px-4"
              onClick={() =>
                document
                  .querySelector<HTMLFormElement>("main.max-w-3xl form")
                  ?.requestSubmit()
              }
            >
              保存
            </button>
          </div>
        ) : null}
      </div>
    </header>
  );
}
