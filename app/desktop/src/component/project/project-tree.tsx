import { ChevronDown, ChevronRight, Folder, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { ProjectPage } from "@figdiff/shared";

import type { Page } from "@/app";
import { verdictColor, VERDICT_TONE } from "@/component/compare/compare-score";
import { STATUS_LABELS } from "@/component/ui/status-pill";
import { useActivePageId, useOpenPage } from "@/hook/use-active-page";
import {
  pageResultKey,
  summarizePage,
  summarizeProject,
  usePageResultStore,
} from "@/store/page-result-store";
import { useProjectListStore } from "@/store/project-list-store";
import { useTabStore } from "@/store/tab-store";

import { AddPageForm } from "./add-page-form";

interface ProjectTreeProps {
  query: string;
  currentPage: Page;
  onNavigate: (page: Page) => void;
}

interface PageRowProps {
  projectId: string;
  page: ProjectPage;
  active: boolean;
  onOpen: (pageId: string) => void;
}

function PageRow({ projectId, page, active, onOpen }: PageRowProps) {
  const { t } = useTranslation();
  const sourceResults = usePageResultStore((s) => s.results[pageResultKey(projectId, page.id)]);
  const { result, compared, total } = summarizePage(sourceResults, page.designSources);
  const sourceCoverage = total > 1 ? t("tree.sourceCoverage", { total, compared }) : undefined;
  const issueCount = result?.issueCount ?? null;
  const verdictLabel = STATUS_LABELS[result ? VERDICT_TONE[result.verdict] : "idle"];

  return (
    <button
      type="button"
      className="flex w-full items-center gap-[7px] px-2 py-1.5 text-left"
      onClick={() => onOpen(page.id)}
      aria-current={active ? "true" : undefined}
      title={sourceCoverage}
      style={{
        borderRadius: "var(--radius-sm-token)",
        color: active ? "var(--fg)" : "var(--muted-fg)",
        background: active ? "var(--cobalt-soft)" : "transparent",
        fontSize: 12.5,
        fontWeight: active ? 600 : 500,
      }}
    >
      <span
        aria-hidden="true"
        data-verdict-dot
        className="h-1.5 w-1.5 shrink-0 rounded-full"
        style={{ background: verdictColor(result?.verdict ?? null) }}
      />
      <span className="min-w-0 flex-1 truncate">{page.name}</span>
      <span className="sr-only">{t("tree.verdict", { value: verdictLabel })}</span>
      {issueCount !== null && issueCount > 0 && (
        <span
          aria-hidden="true"
          data-issue-count
          className="mono"
          style={{ fontSize: 10.5, color: "var(--faint-fg)" }}
        >
          {issueCount}
        </span>
      )}
      <span className="sr-only">
        {issueCount === null
          ? t("tree.issueUnmeasured", { value: t("common.notMeasured") })
          : t("tree.issueCount", { count: issueCount })}
      </span>
      {sourceCoverage && <span className="sr-only">{sourceCoverage}</span>}
    </button>
  );
}

function OpenProjectPages({ currentPage, onNavigate }: Omit<ProjectTreeProps, "query">) {
  const { t } = useTranslation();
  const project = useProjectListStore((s) => s.currentProject);
  const isAddingPage = useProjectListStore((s) => s.isAddingPage);
  const setAddingPage = useProjectListStore((s) => s.setAddingPage);
  const activePageId = useActivePageId(currentPage);
  const openPage = useOpenPage(currentPage, onNavigate);

  if (!project) return null;

  return (
    <div className="mt-0.5 ml-4 pl-1" style={{ borderLeft: "1px solid var(--border)" }}>
      {project.pages.map((page) => (
        <PageRow
          key={page.id}
          projectId={project.id}
          page={page}
          active={page.id === activePageId}
          onOpen={openPage}
        />
      ))}
      {project.pages.length === 0 && !isAddingPage && (
        <button
          type="button"
          className="w-full"
          onClick={() => setAddingPage(true)}
          style={{
            border: "1px dashed var(--border-strong)",
            borderRadius: "var(--radius-sm-token)",
            color: "var(--muted-fg)",
            fontSize: 12,
            padding: 10,
          }}
        >
          {t("projectView.noPagesAction", "Add a page to start")}
        </button>
      )}
      {isAddingPage ? (
        <AddPageForm onClose={() => setAddingPage(false)} />
      ) : (
        <button
          type="button"
          className="flex w-full items-center gap-[7px] px-2 py-1.5"
          onClick={() => setAddingPage(true)}
          style={{ color: "var(--faint-fg)", fontSize: 12 }}
        >
          <Plus size={12} aria-hidden="true" />
          {t("projectView.addPage", "Add page")}
        </button>
      )}
    </div>
  );
}

export function ProjectTree({ query, currentPage, onNavigate }: ProjectTreeProps) {
  const { t } = useTranslation();
  const projects = useProjectListStore((s) => s.projects);
  const currentProject = useProjectListStore((s) => s.currentProject);
  const openProject = useProjectListStore((s) => s.openProject);
  const isAddingPage = useProjectListStore((s) => s.isAddingPage);
  const activeProjectId = useTabStore(
    (s) => s.tabs.find((tab) => tab.id === s.activeTabId)?.projectId ?? null,
  );
  const results = usePageResultStore((s) => s.results);
  const openProjectId =
    currentProject?.id === activeProjectId ? (currentProject?.id ?? null) : null;
  const needle = query.trim().toLowerCase();
  // 追加フォームを出している間は、検索で親ごと消えんようにする。
  const visible = projects.filter(
    (project) =>
      project.name.toLowerCase().includes(needle) || (isAddingPage && project.id === openProjectId),
  );

  const handleOpenProject = async (projectId: string, name: string) => {
    useTabStore.getState().openTab(projectId, name);
    // 読み込み済みの案件は読み直さん。読み直すと選択中のページや未保存の状態が戻る。
    if (useProjectListStore.getState().currentProject?.id !== projectId) {
      await openProject(projectId);
    }
  };

  if (needle && visible.length === 0) {
    return (
      <p className="px-2 py-2" style={{ color: "var(--muted-fg)", fontSize: 12 }}>
        {t("navigator.noMatch")}
      </p>
    );
  }

  return visible.map((project) => {
    const open = project.id === openProjectId;
    const summary = summarizeProject(results, project.id);
    const total = open && currentProject ? currentProject.pages.length : project.pageCount;
    const coverage = t("tree.coverage", { total, measured: summary.measured });
    const Chevron = open ? ChevronDown : ChevronRight;
    return (
      <div key={project.id} className="mb-0.5">
        <button
          type="button"
          className="flex w-full items-center gap-[7px] px-2 py-[7px] text-left"
          onClick={() => handleOpenProject(project.id, project.name)}
          aria-expanded={open}
          style={{
            borderRadius: "var(--radius-sm-token)",
            color: open ? "var(--fg)" : "var(--fg-2)",
            background: open ? "var(--bg-2)" : "transparent",
            fontSize: 12.5,
            fontWeight: 600,
          }}
        >
          <Chevron size={13} aria-hidden="true" style={{ color: "var(--faint-fg)" }} />
          <Folder
            size={14}
            aria-hidden="true"
            style={{ color: open ? "var(--cobalt)" : "var(--faint-fg)" }}
          />
          <span className="min-w-0 flex-1 truncate">{project.name}</span>
          <span
            className="mono"
            title={coverage}
            style={{
              fontSize: 11,
              fontWeight: 700,
              color: summary.score === null ? "var(--muted-fg)" : verdictColor(summary.verdict),
            }}
          >
            {summary.score ?? "—"}
          </span>
          <span className="sr-only">{coverage}</span>
        </button>
        {open && <OpenProjectPages currentPage={currentPage} onNavigate={onNavigate} />}
      </div>
    );
  });
}
