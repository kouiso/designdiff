import type { ReactNode } from "react";

import { X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { verdictColor } from "@/component/compare/compare-score";
import { useActivePageId, useOpenPage } from "@/hook/use-active-page";
import { pageResultKey, summarizePage, usePageResultStore } from "@/store/page-result-store";
import { useProjectListStore } from "@/store/project-list-store";
import { useTabStore } from "@/store/tab-store";

import type { Page } from "../../app";

interface PageTabStripProps {
  currentPage: Page;
  onNavigate: (page: Page) => void;
  trailing?: ReactNode;
}

export function PageTabStrip({ currentPage, onNavigate, trailing }: PageTabStripProps) {
  const { t } = useTranslation();
  const project = useProjectListStore((s) => s.currentProject);
  const closePageTab = useProjectListStore((s) => s.closePageTab);
  const tab = useTabStore((s) => s.tabs.find((item) => item.id === s.activeTabId) ?? null);
  const results = usePageResultStore((s) => s.results);
  const activePageId = useActivePageId(currentPage);
  const openPage = useOpenPage(currentPage, onNavigate);

  const ownProject = project && tab?.projectId === project.id ? project : null;
  // 比較中のページは、タブを閉じた後に戻ってきても必ず見せる。
  const openIds = [...(tab?.openPageIds ?? [])];
  if (activePageId && !openIds.includes(activePageId)) openIds.push(activePageId);
  const pages = ownProject
    ? openIds.flatMap((id) => ownProject.pages.filter((page) => page.id === id))
    : [];

  const handleClose = (pageId: string) => {
    const wasShown = pageId === activePageId;
    closePageTab(pageId, activePageId);
    // 比較中のページのタブを閉じたら project_view へ。隣が無ければページ未選択になる。
    if (currentPage === "compare" && wasShown) onNavigate("project_view");
  };

  return (
    <div
      className="flex h-[38px] shrink-0 items-stretch"
      style={{ background: "var(--surface)", borderBottom: "1px solid var(--border)" }}
      data-testid="page-tab-strip"
    >
      <div className="flex min-w-0 items-stretch overflow-x-auto">
        {pages.map((page) => {
          const active = page.id === activePageId;
          const sourceResults = project ? results[pageResultKey(project.id, page.id)] : undefined;
          const { result, compared, total } = summarizePage(sourceResults, page.designSources);
          return (
            <div
              key={page.id}
              data-testid="page-tab"
              data-page-id={page.id}
              className="relative flex shrink-0 items-center gap-1 pr-[11px]"
              style={{
                borderRight: "1px solid var(--border)",
                background: active ? "var(--bg-2)" : "transparent",
              }}
            >
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute inset-x-0 top-0 h-0.5"
                  style={{ background: "var(--cobalt)" }}
                />
              )}
              <button
                type="button"
                className="flex h-full items-center gap-2 pr-1 pl-3.5"
                onClick={() => openPage(page.id)}
                aria-current={active ? "true" : undefined}
                title={total > 1 ? t("tree.sourceCoverage", { total, compared }) : undefined}
                style={{
                  color: active ? "var(--fg)" : "var(--muted-fg)",
                  fontSize: 12.5,
                  fontWeight: 600,
                }}
              >
                <span
                  aria-hidden="true"
                  className="h-[7px] w-[7px] shrink-0 rounded-full"
                  style={{ background: verdictColor(result?.verdict ?? null) }}
                />
                <span className="max-w-40 truncate">{page.name}</span>
              </button>
              <button
                type="button"
                className="flex h-[18px] w-[18px] items-center justify-center"
                onClick={() => handleClose(page.id)}
                aria-label={t("pageTab.close", { name: page.name })}
                style={{ color: "var(--faint-fg)" }}
              >
                <X size={12} />
              </button>
            </div>
          );
        })}
      </div>
      <div className="flex-1" />
      {trailing && <div className="flex shrink-0 items-center px-2">{trailing}</div>}
    </div>
  );
}
