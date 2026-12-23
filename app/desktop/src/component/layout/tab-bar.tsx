import { useEffect, useRef, useState } from "react";

import { Folder, Home, Plus, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { verdictColor } from "@/component/compare/compare-score";
import { cn } from "@/lib/util";
import { useOverlayStore } from "@/store/overlay-store";
import { summarizeProject, usePageResultStore } from "@/store/page-result-store";
import { useProjectListStore } from "@/store/project-list-store";
import { useTabStore } from "@/store/tab-store";

function OpenProjectMenu() {
  const { t } = useTranslation();
  const projects = useProjectListStore((s) => s.projects);
  const tabs = useTabStore((s) => s.tabs);
  const results = usePageResultStore((s) => s.results);
  const [isOpen, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closed = projects.filter((project) => !tabs.some((tab) => tab.projectId === project.id));

  useEffect(() => {
    if (!isOpen) return;
    containerRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      triggerRef.current?.focus();
    };
    const handleMouseDown = (event: MouseEvent) => {
      if (event.target instanceof Node && containerRef.current?.contains(event.target)) return;
      setOpen(false);
    };
    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("mousedown", handleMouseDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("mousedown", handleMouseDown);
    };
  }, [isOpen]);

  const goHome = () => {
    setOpen(false);
    useTabStore.getState().setActiveTab(null);
  };

  const handleTrigger = () => {
    // ライブオーバーレイのネイティブビューは DOM より前に描かれ、メニューが隠れる。
    if (useOverlayStore.getState().isOpen) {
      goHome();
      return;
    }
    setOpen((current) => !current);
  };

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        className="fd-icon-btn"
        onClick={handleTrigger}
        aria-label={t("tab.new")}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        style={{ width: 28, height: 28 }}
      >
        <Plus size={14} />
      </button>
      {isOpen && (
        <div
          role="menu"
          aria-label={t("tabMenu.title")}
          className="scroll fixed z-50 mt-1 max-h-80 w-64 overflow-auto p-1"
          style={{
            background: "var(--surface)",
            border: "1px solid var(--border-strong)",
            borderRadius: "var(--radius-lg-token)",
            boxShadow: "0 16px 40px -12px hsl(var(--shadow-color) / 0.45)",
          }}
        >
          <div
            className="px-2.5 py-1.5 font-bold"
            style={{ fontSize: 11, color: "var(--faint-fg)" }}
          >
            {t("tabMenu.title")}
          </div>
          {closed.length === 0 && (
            <div className="px-2.5 py-1.5" style={{ fontSize: 13, color: "var(--muted-fg)" }}>
              {t("tabMenu.allOpen")}
            </div>
          )}
          {closed.map((project) => {
            const summary = summarizeProject(results, project.id);
            return (
              <button
                key={project.id}
                type="button"
                role="menuitem"
                className="fd-btn ghost w-full"
                onClick={() => {
                  setOpen(false);
                  useTabStore.getState().openTab(project.id, project.name);
                }}
              >
                <Folder size={15} aria-hidden="true" style={{ color: "var(--cobalt)" }} />
                <span className="min-w-0 flex-1 truncate text-left">{project.name}</span>
                <span
                  className="mono"
                  style={{
                    fontSize: 11,
                    color:
                      summary.score === null ? "var(--muted-fg)" : verdictColor(summary.verdict),
                  }}
                >
                  {summary.score ?? "—"}
                </span>
              </button>
            );
          })}
          <button type="button" role="menuitem" className="fd-btn ghost w-full" onClick={goHome}>
            <Home size={15} aria-hidden="true" />
            {t("tabMenu.home")}
          </button>
        </div>
      )}
    </div>
  );
}

export const TabBar = () => {
  const { t } = useTranslation();
  const tabs = useTabStore((s) => s.tabs);
  const activeTabId = useTabStore((s) => s.activeTabId);
  const setActiveTab = useTabStore((s) => s.setActiveTab);
  const closeTab = useTabStore((s) => s.closeTab);
  const results = usePageResultStore((s) => s.results);

  return (
    <div
      style={{
        height: 40,
        flexShrink: 0,
        display: "flex",
        alignItems: "center",
        gap: 4,
        padding: "0 8px",
        borderBottom: "1px solid var(--border)",
        background: "var(--bg)",
        overflowX: "auto",
      }}
      className="scroll"
      data-testid="project-tab-bar"
    >
      {tabs.map((tab) => {
        const active = tab.id === activeTabId;
        return (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={cn("group")}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              minWidth: 0,
              maxWidth: 220,
              padding: "0 8px 0 11px",
              height: 30,
              borderRadius: 9,
              border: active ? "1px solid var(--border)" : "1px solid transparent",
              color: active ? "var(--fg)" : "var(--muted-fg)",
              background: active ? "var(--bg-2)" : "transparent",
              fontSize: 12.5,
              fontWeight: 600,
              cursor: "pointer",
              transition: "background 0.14s, color 0.14s, border-color 0.14s",
              flexShrink: 0,
              fontFamily: "inherit",
            }}
          >
            {/* 案件の中で最も悪い判定の色 */}
            <span
              aria-hidden="true"
              data-testid="project-tab-dot"
              style={{
                width: 7,
                height: 7,
                borderRadius: 99,
                background: verdictColor(summarizeProject(results, tab.projectId).verdict),
                flexShrink: 0,
              }}
            />
            <span
              style={{
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                flex: 1,
                textAlign: "left",
              }}
            >
              {tab.label}
            </span>
            <span
              role="button"
              tabIndex={0}
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                width: 18,
                height: 18,
                borderRadius: 6,
                color: "var(--faint-fg)",
                flexShrink: 0,
              }}
              onClick={(e) => {
                e.stopPropagation();
                closeTab(tab.id);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.stopPropagation();
                  closeTab(tab.id);
                }
              }}
              aria-label={t("tab.close", { name: tab.label })}
            >
              <X size={12} />
            </span>
          </button>
        );
      })}
      <OpenProjectMenu />
    </div>
  );
};
