"use client";

import Link from "next/link";
import { Bell, Building2, ChartNoAxesCombined, ClipboardCheck, FileSpreadsheet, Search } from "lucide-react";
import { AUTOMATION_TEMPLATES, type AutomationTemplate } from "@/lib/automation-templates";

export function TemplatesView() {
  return (
    <main className="mx-auto w-full max-w-[1200px] px-4 py-5 sm:px-6 lg:py-8">
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {AUTOMATION_TEMPLATES.map((template) => (
          <TemplateCard key={template.templateId} template={template} />
        ))}
      </div>
    </main>
  );
}

function TemplateCard({ template }: { template: AutomationTemplate }) {
  const category =
    template.category === "information"
      ? "信息跟踪"
      : template.category === "review"
        ? "复盘整理"
        : template.category === "screen"
          ? "选股"
          : "文件处理";
  const Icon =
    template.templateId === "daily-market-information"
      ? Bell
      : template.templateId === "industry-major-dynamics"
        ? Search
        : template.templateId === "portfolio-company-announcements"
          ? Building2
          : template.templateId === "weekly-watchlist-review"
            ? ClipboardCheck
            : template.templateId === "update-investment-tracker"
              ? ChartNoAxesCombined
              : FileSpreadsheet;
  return (
    <Link
      href={`/automations/new?template=${encodeURIComponent(template.templateId)}`}
      className="group flex min-h-[180px] flex-col rounded-2xl border border-[#e1e7e2] bg-white p-5 transition hover:-translate-y-0.5 hover:border-[#b7ceb9] hover:shadow-[0_8px_24px_rgba(44,70,49,0.08)]"
    >
      <div className="flex items-start justify-between">
        <span
          className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#f3f7f3] text-[#527a5d]"
          aria-hidden="true"
        >
          <Icon size={20} strokeWidth={1.7} />
        </span>
        <span className="rounded-full bg-[#eff5ef] px-2.5 py-1 text-xs text-[#5a745f]">
          {category}
        </span>
      </div>
      <h3 className="mt-4 text-base font-semibold text-[#304138]">
        {template.name}
      </h3>
      <p className="mt-2 text-sm leading-6 text-[#78857b]">
        {template.summary}
      </p>
    </Link>
  );
}
