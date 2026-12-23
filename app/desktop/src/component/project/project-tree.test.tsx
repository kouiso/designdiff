import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useCompareStore } from "@/store/compare-store";
import { useProjectListStore } from "@/store/project-list-store";
import { seedWorkspace } from "@/test-fixture/workspace-fixture";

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
    expect(row("合格ページ")).toHaveAttribute("aria-current", "page");
    fireEvent.click(row("不合格ページ"));
    expect(useProjectListStore.getState().selectedPageId).toBe("fail");
    expect(onNavigate).toHaveBeenCalledWith("project_view");
  });

  it("比較画面では比較中のページを示し、そのページのクリックは留まる", () => {
    useCompareStore.setState({
      designTarget: { projectId: "p1", pageId: "warn", revision: "0:0" },
    });
    const { onNavigate } = renderTree("compare");
    expect(row("判定不能ページ")).toHaveAttribute("aria-current", "page");
    expect(row("合格ページ")).not.toHaveAttribute("aria-current");
    fireEvent.click(row("判定不能ページ"));
    expect(onNavigate).not.toHaveBeenCalled();
    fireEvent.click(row("合格ページ"));
    expect(onNavigate).toHaveBeenCalledWith("project_view");
  });

  it("帰属ページが分からん比較では、どのページも選択中にしない", () => {
    renderTree("compare");
    expect(row("合格ページ")).not.toHaveAttribute("aria-current");
  });
});
