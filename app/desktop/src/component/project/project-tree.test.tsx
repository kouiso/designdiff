import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useCompareStore } from "@/store/compare-store";
import { pageResultKey, usePageResultStore } from "@/store/page-result-store";
import { useProjectListStore } from "@/store/project-list-store";
import { seedWorkspace, workspaceProject } from "@/test-fixture/workspace-fixture";

import { ProjectTree } from "./project-tree";

import type { Page } from "../../app";

afterEach(cleanup);

beforeEach(() => {
  seedWorkspace();
  useCompareStore.setState({ designTarget: null });
});

const renderTree = (currentPage: Page = "project_view") => {
  const onNavigate = vi.fn();
  render(<ProjectTree query="" currentPage={currentPage} onNavigate={onNavigate} />);
  return { onNavigate };
};

const row = (name: string) => {
  const button = screen.getByText(name).closest("button");
  if (!button) throw new Error(`row not found: ${name}`);
  return button;
};

describe("ProjectTree のページ行", () => {
  it.each([
    ["合格ページ", "判定 PASS", "課題 0件", "var(--match)"],
    ["不合格ページ", "判定 FAIL", "課題 3件", "var(--diff)"],
    ["判定不能ページ", "判定 WARN", "課題 未実行", "var(--warn)"],
    ["未比較ページ", "判定 未実行", "課題 未実行", "var(--faint-fg)"],
  ])("%s は判定の色の点と、読み上げ用の判定と課題数を持つ", (name, verdict, issues, color) => {
    renderTree();
    const target = row(name);
    expect(target).toHaveTextContent(verdict);
    expect(target).toHaveTextContent(issues);
    expect(target.querySelector("[data-verdict-dot]")).toHaveStyle({ background: color });
  });

  it("画面に出す課題数は 1 件以上のときだけ", () => {
    renderTree();
    expect(row("不合格ページ").querySelector("[data-issue-count]")).toHaveTextContent("3");
    expect(row("合格ページ").querySelector("[data-issue-count]")).toBeNull();
    expect(row("判定不能ページ").querySelector("[data-issue-count]")).toBeNull();
  });

  it("選択中ページを示し、別の画面からのクリックは project_view へ移る", () => {
    const { onNavigate } = renderTree("convergence");
    expect(row("合格ページ")).toHaveAttribute("aria-current", "true");
    fireEvent.click(row("不合格ページ"));
    expect(useProjectListStore.getState().selectedPageId).toBe("fail");
    expect(onNavigate).toHaveBeenCalledWith("project_view");
  });

  it("比較画面では比較中のページを示し、そのページのクリックも project_view へ移る", () => {
    useCompareStore.setState({
      designTarget: { projectId: "p1", pageId: "warn", sourceId: "s1", revision: "0:0:0" },
    });
    const { onNavigate } = renderTree("compare");
    expect(row("判定不能ページ")).toHaveAttribute("aria-current", "true");
    expect(row("合格ページ")).not.toHaveAttribute("aria-current");
    fireEvent.click(row("判定不能ページ"));
    expect(useProjectListStore.getState().selectedPageId).toBe("warn");
    expect(onNavigate).toHaveBeenCalledWith("project_view");
  });

  it("帰属ページが分からん比較では、どのページも選択中にしない", () => {
    renderTree("compare");
    expect(row("合格ページ")).not.toHaveAttribute("aria-current");
  });
});

describe("ソースが複数あるページ", () => {
  it("最も悪いソースの結果と、何件中何件を比較したかを示す", () => {
    const source = (id: string) => ({
      type: "local_image" as const,
      id,
      label: id,
      filePath: "/a.png",
    });
    useProjectListStore.setState({
      currentProject: {
        ...workspaceProject,
        pages: workspaceProject.pages.map((page) =>
          page.id === "fail"
            ? { ...page, designSources: [source("s1"), source("s2"), source("s3")] }
            : page,
        ),
      },
    });
    usePageResultStore.setState({
      results: {
        [pageResultKey("p1", "fail")]: {
          s1: { score: 100, verdict: "pass", issueCount: 0 },
          s2: { score: 40, verdict: "fail", issueCount: 5 },
        },
      },
    });
    renderTree();

    const target = row("不合格ページ");
    expect(target).toHaveTextContent("判定 FAIL");
    expect(target).toHaveTextContent("課題 5件");
    expect(target).toHaveTextContent("デザインソース 3件中2件を比較");
    expect(target).toHaveAttribute("title", "デザインソース 3件中2件を比較");
  });
});
