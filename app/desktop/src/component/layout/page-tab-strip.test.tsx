import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getPlatform } from "@/lib/platform";
import { useCompareStore } from "@/store/compare-store";
import { useProjectListStore } from "@/store/project-list-store";
import { useTabStore } from "@/store/tab-store";
import { seedWorkspace, workspaceProject } from "@/test-fixture/workspace-fixture";

import { PageTabStrip } from "./page-tab-strip";

import type { Page } from "../../app";

vi.mock("@/lib/platform", () => ({
  getPlatform: vi.fn().mockResolvedValue({
    project: { save: vi.fn(), list: vi.fn(), load: vi.fn() },
  }),
}));

afterEach(cleanup);

beforeEach(() => {
  seedWorkspace();
  useCompareStore.setState({ designTarget: null });
});

const renderStrip = (currentPage: Page = "project_view") => {
  const onNavigate = vi.fn();
  render(<PageTabStrip currentPage={currentPage} onNavigate={onNavigate} />);
  return { onNavigate };
};

const tabNames = () =>
  screen.queryAllByTestId("page-tab").map((tab) => tab.getAttribute("data-page-id"));

const openPages = (...ids: string[]) => {
  for (const id of ids) useProjectListStore.getState().selectPage(id);
};

const close = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name: `${name} ページを閉じる` }));

describe("PageTabStrip", () => {
  it("どこで選んでもページのタブが開く", () => {
    openPages("fail", "warn");
    renderStrip();
    expect(tabNames()).toEqual(["pass", "fail", "warn"]);
    expect(screen.getByRole("button", { name: "判定不能ページ" })).toHaveAttribute(
      "aria-current",
      "true",
    );
  });

  it("閉じてもページは残り、左隣を選ぶ", () => {
    openPages("fail", "warn", "fail");
    renderStrip();
    close("不合格ページ");
    expect(tabNames()).toEqual(["pass", "warn"]);
    expect(useProjectListStore.getState().selectedPageId).toBe("pass");
    expect(useProjectListStore.getState().currentProject?.pages).toHaveLength(4);
  });

  it("左端を閉じると右隣を選び、選択中でないタブを閉じても選択は動かない", () => {
    openPages("fail", "warn", "pass");
    renderStrip();
    close("判定不能ページ");
    expect(useProjectListStore.getState().selectedPageId).toBe("pass");
    close("合格ページ");
    expect(useProjectListStore.getState().selectedPageId).toBe("fail");
    close("不合格ページ");
    expect(tabNames()).toEqual([]);
    expect(useProjectListStore.getState().selectedPageId).toBeNull();
  });

  it("削除されたページはタブを失う", () => {
    openPages("fail", "warn");
    useProjectListStore.getState().removePage("fail");
    renderStrip();
    expect(tabNames()).toEqual(["pass", "warn"]);
    expect(useTabStore.getState().tabs[0]?.openPageIds).not.toContain("fail");
  });

  it("比較画面では比較中のページがアクティブで、他のタブは project_view へ", () => {
    openPages("fail", "warn");
    useCompareStore.setState({
      designTarget: { projectId: "p1", pageId: "fail", sourceId: "s1", revision: "0:0:0" },
    });
    const { onNavigate } = renderStrip("compare");
    const active = screen.getByRole("button", { name: "不合格ページ" });
    expect(active).toHaveAttribute("aria-current", "true");
    fireEvent.click(active);
    expect(useProjectListStore.getState().selectedPageId).toBe("fail");
    expect(onNavigate).toHaveBeenCalledWith("project_view");
    fireEvent.click(screen.getByRole("button", { name: "合格ページ" }));
    expect(useProjectListStore.getState().selectedPageId).toBe("pass");
    expect(onNavigate).toHaveBeenCalledWith("project_view");
  });

  it("比較中のタブを閉じると隣のページの project_view へ移る", () => {
    openPages("fail");
    useCompareStore.setState({
      designTarget: { projectId: "p1", pageId: "fail", sourceId: "s1", revision: "0:0:0" },
    });
    const { onNavigate } = renderStrip("compare");
    close("不合格ページ");
    expect(useProjectListStore.getState().selectedPageId).toBe("pass");
    expect(onNavigate).toHaveBeenCalledWith("project_view");
  });

  it("比較中の最後のタブを閉じたら、ページ未選択の project_view へ移る", () => {
    useCompareStore.setState({
      designTarget: { projectId: "p1", pageId: "pass", sourceId: "s1", revision: "0:0:0" },
    });
    const { onNavigate } = renderStrip("compare");
    close("合格ページ");
    expect(useProjectListStore.getState().selectedPageId).toBeNull();
    expect(useTabStore.getState().tabs[0]?.openPageIds).toEqual([]);
    expect(onNavigate).toHaveBeenCalledWith("project_view");
  });

  it("開き直したプロジェクトでは、タブが覚えているページを選ぶ", async () => {
    const platform = await getPlatform();
    vi.mocked(platform.project.load).mockResolvedValueOnce(workspaceProject);
    openPages("warn");
    useProjectListStore.setState({ currentProject: null, selectedPageId: null });
    await useProjectListStore.getState().openProject("p1");
    expect(useProjectListStore.getState().selectedPageId).toBe("warn");
  });
});
