import type { Page } from "@/app";
import { useCompareStore } from "@/store/compare-store";
import { useProjectListStore } from "@/store/project-list-store";

/**
 * 画面がいま指しているページ。比較画面では選択中ではなく、比較中のデザインのページを指す。
 * 帰属が分からんときに選択中ページを光らせると、別ページの比較に見えてしまう。
 */
export function useActivePageId(currentPage: Page): string | null {
  const projectId = useProjectListStore((s) => s.currentProject?.id ?? null);
  const selectedPageId = useProjectListStore((s) => s.selectedPageId);
  const designTarget = useCompareStore((s) => s.designTarget);
  if (currentPage !== "compare") return selectedPageId;
  return designTarget?.projectId === projectId ? (designTarget?.pageId ?? null) : null;
}

export function useOpenPage(
  currentPage: Page,
  onNavigate: (page: Page) => void,
): (pageId: string) => void {
  const activePageId = useActivePageId(currentPage);
  const selectPage = useProjectListStore((s) => s.selectPage);
  return (pageId) => {
    if (currentPage === "compare" && pageId === activePageId) return;
    selectPage(pageId);
    if (currentPage !== "project_view") onNavigate("project_view");
  };
}
