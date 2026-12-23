import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { usePageResultStore } from "@/store/page-result-store";
import { useSettingStore } from "@/store/setting-store";
import { useTabStore } from "@/store/tab-store";
import { seedWorkspace } from "@/test-fixture/workspace-fixture";

import { Navigator } from "./navigator";

import type { Page } from "../../app";

afterEach(cleanup);

beforeEach(() => {
  seedWorkspace();
  useSettingStore.setState({ theme: "dark" });
});

const renderNavigator = (currentPage: Page = "project_view") => {
  const onNavigate = vi.fn();
  const onCreateProject = vi.fn();
  render(
    <Navigator
      currentPage={currentPage}
      onNavigate={onNavigate}
      onCreateProject={onCreateProject}
    />,
  );
  return { onNavigate, onCreateProject };
};

const nav = () => screen.getByRole("navigation", { name: "Main navigation" });

const projectRow = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}`) });

describe("Navigator の機能一覧", () => {
  it.each([
    ["ホーム", "home"],
    ["フレーム選択", "project"],
    ["比較", "compare"],
    ["ライブオーバーレイ", "live_overlay"],
    ["収束", "convergence"],
    ["設定", "settings"],
  ])("%s へ移れる", (label, page) => {
    const { onNavigate } = renderNavigator("home");
    fireEvent.click(within(nav()).getByRole("button", { name: label }));
    expect(onNavigate).toHaveBeenCalledWith(page);
  });

  it("ロゴでホームへ、新規比較で比較画面へ移れる", () => {
    const { onNavigate } = renderNavigator("compare");
    fireEvent.click(screen.getByRole("button", { name: "FigDiff" }));
    expect(onNavigate).toHaveBeenCalledWith("home");
    fireEvent.click(screen.getByRole("button", { name: "新規比較" }));
    expect(onNavigate).toHaveBeenCalledWith("compare");
  });

  it.each([
    ["dark", "light"],
    ["light", "dark"],
  ] as const)("テーマを %s から %s へ切り替えられる", (from, to) => {
    useSettingStore.setState({ theme: from });
    renderNavigator();
    fireEvent.click(screen.getByLabelText("テーマ切替"));
    expect(useSettingStore.getState().theme).toBe(to);
  });

  it("現在の画面を aria-current で示し、project_view はフレーム選択に含める", () => {
    renderNavigator("project_view");
    expect(within(nav()).getByRole("button", { name: "フレーム選択" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  // 選択中の項目までホバーで色が変わると、どこにおるか分からんようになる。
  it("選択中でない項目だけホバーで見た目が変わる", () => {
    renderNavigator("home");
    const inactive = within(nav()).getByRole("button", { name: "比較" });
    const before = inactive.style.background;
    fireEvent.mouseEnter(inactive);
    expect(inactive.style.background).not.toBe(before);
    fireEvent.mouseLeave(inactive);
    expect(inactive.style.background).toBe("transparent");

    const active = within(nav()).getByRole("button", { name: "ホーム" });
    const activeBackground = active.style.background;
    fireEvent.mouseEnter(active);
    expect(active.style.background).toBe(activeBackground);
  });

  it("狭い画面では幅を縮める", () => {
    renderNavigator();
    expect(screen.getByTestId("navigator")).toHaveClass("w-[200px]", "lg:w-[250px]");
  });

  it("+ で新規プロジェクト作成を始める", () => {
    const { onCreateProject } = renderNavigator();
    fireEvent.click(screen.getByRole("button", { name: "プロジェクトを追加" }));
    expect(onCreateProject).toHaveBeenCalledOnce();
  });
});

describe("Navigator のプロジェクトツリー", () => {
  it("検索は名前で絞り込み、該当なしを伝える", () => {
    renderNavigator();
    const search = screen.getByPlaceholderText("プロジェクトを検索");
    fireEvent.change(search, { target: { value: "別の" } });
    expect(screen.queryByText("サンプル案件")).not.toBeInTheDocument();
    expect(screen.getByText("別の案件")).toBeInTheDocument();
    fireEvent.change(search, { target: { value: "zzz" } });
    expect(screen.getByText("該当するプロジェクトはありません")).toBeInTheDocument();
  });

  it("開いているプロジェクトだけページへ展開する", () => {
    renderNavigator();
    expect(projectRow("サンプル案件")).toHaveAttribute("aria-expanded", "true");
    expect(projectRow("別の案件")).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("不合格ページ")).toBeInTheDocument();
  });

  it("プロジェクトをクリックするとタブが開き、元のタブの画面は変えない", () => {
    const { onNavigate } = renderNavigator();
    fireEvent.click(projectRow("別の案件"));
    const { tabs, activeTabId } = useTabStore.getState();
    expect(tabs.map((tab) => tab.projectId)).toEqual(["p1", "p2"]);
    expect(activeTabId).toBe(tabs[1]?.id);
    expect(tabs[0]?.page).toBe("project_view");
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("点数は計測済みページの平均、色は最悪の判定で、何ページ測ったかを示す", () => {
    renderNavigator();
    const score = within(projectRow("サンプル案件")).getByText("95");
    expect(score).toHaveStyle({ color: "var(--diff)" });
    expect(score).toHaveAttribute("title", "4ページ中3ページを計測");
  });

  it("計測が無いプロジェクトは — を出す", () => {
    usePageResultStore.setState({ results: {} });
    renderNavigator();
    const score = within(projectRow("別の案件")).getByText("—");
    expect(score).toHaveAttribute("title", "2ページ中0ページを計測");
  });
});
