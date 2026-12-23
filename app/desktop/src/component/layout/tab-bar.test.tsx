import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useOverlayStore } from "@/store/overlay-store";
import { usePageResultStore } from "@/store/page-result-store";
import { useProjectListStore } from "@/store/project-list-store";
import { useTabStore } from "@/store/tab-store";
import { seedWorkspace } from "@/test-fixture/workspace-fixture";

import { TabBar } from "./tab-bar";

afterEach(cleanup);

const onNavigate = vi.fn();

beforeEach(() => {
  onNavigate.mockReset();
  useTabStore.setState({ tabs: [], activeTabId: null });
  useOverlayStore.setState({ isOpen: false });
});

describe("TabBar", () => {
  it("タブがない場合は＋ボタンのみ表示される", () => {
    render(<TabBar onNavigate={onNavigate} />);
    expect(screen.getByLabelText("新しいタブ")).toBeInTheDocument();
  });

  it("タブが表示される", () => {
    useTabStore.setState({
      tabs: [
        { id: "t1", projectId: "p1", label: "Project A", page: "project_view" },
        { id: "t2", projectId: "p2", label: "Project B", page: "project_view" },
      ],
      activeTabId: "t1",
    });
    render(<TabBar onNavigate={onNavigate} />);
    expect(screen.getByText("Project A")).toBeInTheDocument();
    expect(screen.getByText("Project B")).toBeInTheDocument();
  });

  it("タブをクリックするとアクティブになる", () => {
    useTabStore.setState({
      tabs: [
        { id: "t1", projectId: "p1", label: "Project A", page: "project_view" },
        { id: "t2", projectId: "p2", label: "Project B", page: "project_view" },
      ],
      activeTabId: "t1",
    });
    render(<TabBar onNavigate={onNavigate} />);
    fireEvent.click(screen.getByText("Project B"));
    expect(useTabStore.getState().activeTabId).toBe("t2");
  });

  it("×ボタンでタブを閉じられる", () => {
    useTabStore.setState({
      tabs: [{ id: "t1", projectId: "p1", label: "Project A", page: "project_view" }],
      activeTabId: "t1",
    });
    render(<TabBar onNavigate={onNavigate} />);
    fireEvent.click(screen.getByLabelText("Project A を閉じる"));
    expect(useTabStore.getState().tabs).toHaveLength(0);
  });

  // ×は span なので、キーボードだけで操作する人には Enter/Space が唯一の手段になる。
  it("×はキーボードでも閉じられる", () => {
    useTabStore.setState({
      tabs: [{ id: "t1", projectId: "p1", label: "Project A", page: "project_view" }],
      activeTabId: "t1",
    });
    render(<TabBar onNavigate={onNavigate} />);

    fireEvent.keyDown(screen.getByLabelText("Project A を閉じる"), { key: "Enter" });

    expect(useTabStore.getState().tabs).toHaveLength(0);
  });

  it("×は関係ないキーでは閉じない", () => {
    useTabStore.setState({
      tabs: [{ id: "t1", projectId: "p1", label: "Project A", page: "project_view" }],
      activeTabId: "t1",
    });
    render(<TabBar onNavigate={onNavigate} />);

    fireEvent.keyDown(screen.getByLabelText("Project A を閉じる"), { key: "a" });

    expect(useTabStore.getState().tabs).toHaveLength(1);
  });

  const oneTab = () => {
    useTabStore.setState({
      tabs: [{ id: "t1", projectId: "p1", label: "サンプル案件", page: "project_view" }],
      activeTabId: "t1",
    });
  };
  const openMenu = () => fireEvent.click(screen.getByLabelText("新しいタブ"));

  it("＋のメニューからホーム表示へ移れる", () => {
    oneTab();
    render(<TabBar onNavigate={onNavigate} />);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "ホームへ" }));
    expect(onNavigate).toHaveBeenCalledWith("home");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("＋のメニューは未オープンの案件だけを並べ、選ぶとタブが開く", () => {
    seedWorkspace();
    render(<TabBar onNavigate={onNavigate} />);
    openMenu();
    expect(screen.queryByRole("menuitem", { name: /サンプル案件/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: /別の案件/ }));
    expect(useTabStore.getState().tabs.map((tab) => tab.projectId)).toEqual(["p1", "p2"]);
  });

  it("全案件が開いているときはそう伝える", () => {
    useProjectListStore.setState({ projects: [] });
    render(<TabBar onNavigate={onNavigate} />);
    openMenu();
    expect(screen.getByText("すべて開いています")).toBeInTheDocument();
  });

  it("Escape と外側クリックでメニューが閉じる", () => {
    oneTab();
    render(<TabBar onNavigate={onNavigate} />);
    openMenu();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(screen.getByLabelText("新しいタブ")).toHaveFocus();
    openMenu();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("ライブオーバーレイ表示中はメニューがネイティブビューに隠れるので、直接ホームへ移る", () => {
    oneTab();
    useOverlayStore.setState({ isOpen: true });
    render(<TabBar onNavigate={onNavigate} />);
    openMenu();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(onNavigate).toHaveBeenCalledWith("home");
  });

  it("矢印キーで項目を巡り、見出しはメニューの項目にしない", () => {
    seedWorkspace();
    render(<TabBar onNavigate={onNavigate} />);
    openMenu();
    const menu = screen.getByRole("menu");
    const items = screen.getAllByRole("menuitem");
    expect(menu.children).toHaveLength(items.length);
    expect(items[0]).toHaveFocus();
    fireEvent.keyDown(document, { key: "ArrowDown" });
    expect(items[1]).toHaveFocus();
    fireEvent.keyDown(document, { key: "ArrowDown" });
    expect(items[0]).toHaveFocus();
    fireEvent.keyDown(document, { key: "ArrowUp" });
    expect(items[1]).toHaveFocus();
    fireEvent.keyDown(document, { key: "Home" });
    expect(items[0]).toHaveFocus();
    fireEvent.keyDown(document, { key: "End" });
    expect(items[1]).toHaveFocus();
  });

  it("タブの点は案件の最悪の判定の色、計測が無ければ薄い色", () => {
    seedWorkspace();
    render(<TabBar onNavigate={onNavigate} />);
    expect(screen.getByTestId("project-tab-dot")).toHaveStyle({ background: "var(--diff)" });
    cleanup();
    usePageResultStore.setState({ results: {} });
    render(<TabBar onNavigate={onNavigate} />);
    expect(screen.getByTestId("project-tab-dot")).toHaveStyle({ background: "var(--faint-fg)" });
  });
});
