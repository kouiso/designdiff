import type { Project } from "@figdiff/shared";

import { pageResultKey, usePageResultStore } from "@/store/page-result-store";
import { useProjectListStore } from "@/store/project-list-store";
import { useTabStore } from "@/store/tab-store";

export const workspaceProject: Project = {
  id: "p1",
  name: "サンプル案件",
  implementationUrl: "https://example.com",
  pages: [
    { id: "pass", name: "合格ページ", path: "/pass", designSources: [] },
    { id: "fail", name: "不合格ページ", path: "/fail", designSources: [] },
    { id: "warn", name: "判定不能ページ", path: "/warn", designSources: [] },
    { id: "none", name: "未比較ページ", path: "/none", designSources: [] },
  ],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const summary = (id: string, name: string, pageCount: number) => ({
  id,
  name,
  implementationUrl: "https://example.com",
  pageCount,
  updatedAt: "2026-01-01T00:00:00.000Z",
});

/** 1件目を開いた状態。合格100・不合格96・判定不能88・未比較の4ページを持つ。 */
export function seedWorkspace(): void {
  useProjectListStore.setState({
    projects: [summary("p1", "サンプル案件", 4), summary("p2", "別の案件", 2)],
    currentProject: workspaceProject,
    selectedPageId: "pass",
    isAddingPage: false,
  });
  useTabStore.setState({
    tabs: [
      {
        id: "t1",
        projectId: "p1",
        label: "サンプル案件",
        page: "project_view",
        openPageIds: ["pass"],
        activePageId: "pass",
      },
    ],
    activeTabId: "t1",
  });
  usePageResultStore.setState({
    results: {
      [pageResultKey("p1", "pass")]: { s1: { score: 100, verdict: "pass", issueCount: 0 } },
      [pageResultKey("p1", "fail")]: { s1: { score: 96, verdict: "fail", issueCount: 3 } },
      [pageResultKey("p1", "warn")]: {
        s1: { score: 88, verdict: "inconclusive", issueCount: null },
      },
    },
  });
}
