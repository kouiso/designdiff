import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Project } from "@figdiff/shared";

import { App } from "./app";
import { useCompareStore } from "./store/compare-store";
import { useOverlayStore } from "./store/overlay-store";
import { useProjectListStore } from "./store/project-list-store";
import { useTabStore } from "./store/tab-store";

const projectA: Project = {
  id: "project-a",
  name: "Project A",
  implementationUrl: "http://localhost:3000/a",
  pages: [],
  createdAt: "2026-05-04T00:00:00.000Z",
  updatedAt: "2026-05-04T00:00:00.000Z",
};

const projectB: Project = {
  id: "project-b",
  name: "Project B",
  implementationUrl: "http://localhost:3000/b",
  pages: [],
  createdAt: "2026-05-04T00:00:00.000Z",
  updatedAt: "2026-05-04T00:00:00.000Z",
};

const projectsById = new Map([
  [projectA.id, projectA],
  [projectB.id, projectB],
]);

const { openSite: originalOpenSite, closeSite: originalCloseSite } = useOverlayStore.getState();

afterEach(cleanup);

beforeEach(() => {
  vi.clearAllMocks();

  Object.assign(window.electronAPI, {
    getFigmaToken: vi.fn().mockResolvedValue(null),
    project: {
      list: vi.fn().mockResolvedValue([
        {
          id: projectA.id,
          name: projectA.name,
          implementationUrl: projectA.implementationUrl,
          pageCount: projectA.pages.length,
          updatedAt: projectA.updatedAt,
        },
        {
          id: projectB.id,
          name: projectB.name,
          implementationUrl: projectB.implementationUrl,
          pageCount: projectB.pages.length,
          updatedAt: projectB.updatedAt,
        },
      ]),
      load: vi.fn().mockImplementation(async (projectId: string) => {
        const project = projectsById.get(projectId);
        if (!project) throw new Error(`Project not found: ${projectId}`);
        return project;
      }),
      save: vi.fn().mockResolvedValue(undefined),
      delete: vi.fn().mockResolvedValue(undefined),
    },
  });

  useOverlayStore.setState({
    openSite: originalOpenSite,
    closeSite: originalCloseSite,
    url: "",
    isOpen: false,
    isLoading: false,
    error: null,
  });
  useProjectListStore.setState({
    projects: [],
    isLoading: false,
    error: null,
    currentProject: projectA,
    selectedPageId: null,
    selectedSourceId: null,
  });
  useTabStore.setState({
    tabs: [
      { id: "tab-a", projectId: projectA.id, label: projectA.name, page: "project_view" },
      { id: "tab-b", projectId: projectB.id, label: projectB.name, page: "project_view" },
    ],
    activeTabId: "tab-a",
  });
});

describe("App", () => {
  it("プロジェクトタブの切り替えに currentProject が追従する", async () => {
    render(<App />);

    expect(screen.getAllByText("Project A").length).toBeGreaterThan(0);

    fireEvent.click(within(screen.getByTestId("project-tab-bar")).getByText("Project B"));

    await waitFor(() => {
      expect(useProjectListStore.getState().currentProject?.id).toBe(projectB.id);
    });
    expect(screen.getAllByText("Project B").length).toBeGreaterThan(0);
    expect(window.electronAPI.project.load).toHaveBeenCalledWith(projectB.id);
  });

  it("設定は窓で開き、開いているタブと画面をそのまま残す", async () => {
    render(<App />);

    const trigger = screen.getByRole("button", { name: "設定" });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = screen.getByRole("dialog", { name: "設定" });
    expect(useTabStore.getState().activeTabId).toBe("tab-a");
    expect(screen.getByTestId("page-tab-strip")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "閉じる" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("ライブオーバーレイから設定を開くと、窓を隠すサイトの表示を閉じる", () => {
    const closeSite = vi.fn();
    useOverlayStore.setState({ closeSite });
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "ライブオーバーレイ" }));
    expect(closeSite).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "設定" }));

    expect(closeSite).toHaveBeenCalledOnce();
    expect(screen.getByRole("dialog", { name: "設定" })).toBeInTheDocument();
  });

  it("サイトの読み込み中に設定を開いても、後からサイトが窓を隠さない", async () => {
    const pending = Promise.withResolvers<undefined>();
    vi.mocked(window.electronAPI.overlay.open).mockReturnValueOnce(pending.promise);
    useOverlayStore.setState({ url: "http://localhost:3000" });
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "ライブオーバーレイ" }));
    await waitFor(() => expect(window.electronAPI.overlay.open).toHaveBeenCalled());
    vi.mocked(window.electronAPI.overlay.close).mockClear();

    fireEvent.click(screen.getByRole("button", { name: "設定" }));
    await waitFor(() => expect(window.electronAPI.overlay.close).toHaveBeenCalled());
    await act(async () => pending.resolve(undefined));

    expect(screen.getByRole("dialog", { name: "設定" })).toBeInTheDocument();
    expect(useOverlayStore.getState()).toMatchObject({ isOpen: false, isLoading: false });
  });

  it("サイトの読み込み中にライブオーバーレイのタブを離れたら、読み込みを取り消す", async () => {
    const pending = Promise.withResolvers<undefined>();
    vi.mocked(window.electronAPI.overlay.open).mockReturnValueOnce(pending.promise);
    useOverlayStore.setState({ url: "http://localhost:3000" });
    useTabStore.getState().setTabPage("tab-a", "live_overlay");
    render(<App />);
    await waitFor(() => expect(window.electronAPI.overlay.open).toHaveBeenCalled());

    fireEvent.click(screen.getByText("Project B"));
    await waitFor(() => expect(useOverlayStore.getState().isLoading).toBe(false));
    await act(async () => pending.reject(new Error("cancelled")));
    expect(useOverlayStore.getState().error).toBeNull();
  });

  it("ライブオーバーレイへ遷移した後ホームへ戻ると開いていたサイトを閉じる", async () => {
    const closeSite = vi.fn();
    useOverlayStore.setState({ closeSite });

    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: "ライブオーバーレイ" }));
    await waitFor(() => {
      expect(useTabStore.getState().activeTabId).toBeNull();
    });

    fireEvent.click(screen.getByRole("button", { name: "ホーム" }));

    await waitFor(() => {
      expect(closeSite).toHaveBeenCalled();
    });
  });

  it("タブがある状態で比較へ遷移すると、そのタブのページが切り替わる", async () => {
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: "比較" }));

    await waitFor(() => {
      const tab = useTabStore.getState().tabs.find((t) => t.id === "tab-a");
      expect(tab?.page).toBe("compare");
    });
  });

  it("フレーム選択へ遷移すると、そのタブのページが project になる", async () => {
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: "フレーム選択" }));

    await waitFor(() => {
      const tab = useTabStore.getState().tabs.find((t) => t.id === "tab-a");
      expect(tab?.page).toBe("project");
    });
  });

  it("タブが無ければホームを選択状態にする", async () => {
    useTabStore.setState({ tabs: [], activeTabId: null });

    render(<App />);

    await waitFor(() => {
      expect(window.electronAPI.project.list).toHaveBeenCalled();
    });
    expect(screen.getByRole("button", { name: "ホーム" })).toHaveAttribute("aria-current", "page");
  });

  it("最後のタブを閉じると専用の案内を出し、ボタンでホームへ移る", async () => {
    render(<App />);

    fireEvent.click(screen.getByLabelText("Project A を閉じる"));
    expect(screen.queryByTestId("empty-window")).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Project B を閉じる"));

    expect(await screen.findByTestId("empty-window")).toBeInTheDocument();
    expect(screen.queryByTestId("navigator")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "プロジェクトを開く" }));
    expect(screen.queryByTestId("empty-window")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "ホーム" })).toHaveAttribute("aria-current", "page");
  });

  it("ホームを見ている時に最後のタブを閉じても、ホームのまま変わらない", () => {
    useTabStore.setState({
      tabs: [{ id: "tab-a", projectId: projectA.id, label: projectA.name, page: "project_view" }],
    });
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "ホーム" }));
    fireEvent.click(screen.getByLabelText("Project A を閉じる"));

    expect(useTabStore.getState().tabs).toEqual([]);
    expect(screen.queryByTestId("empty-window")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "ホーム" })).toHaveAttribute("aria-current", "page");
  });
});

describe("ワークスペースの枠", () => {
  const withPages: Project = {
    ...projectA,
    pages: [
      { id: "top", name: "トップ", path: "/top", designSources: [] },
      { id: "pricing", name: "料金", path: "/pricing", designSources: [] },
    ],
  };

  beforeEach(() => {
    useCompareStore.getState().reset();
    useProjectListStore.setState({ currentProject: withPages, selectedPageId: "top" });
    useTabStore.setState({
      tabs: [{ id: "tab-a", projectId: projectA.id, label: "案件", page: "compare" }],
      activeTabId: "tab-a",
    });
  });

  it.each(["ホーム", "収束", "設定"])("%s でもナビゲーターが残る", (label) => {
    render(<App />);
    const nav = () => screen.getByRole("navigation", { name: "Main navigation" });
    fireEvent.click(within(nav()).getByRole("button", { name: label }));
    expect(nav()).toBeInTheDocument();
    expect(screen.getByTestId("navigator")).toBeInTheDocument();
  });

  it("ライブオーバーレイは左の欄を出さず、上の帯から移れる", () => {
    render(<App />);
    const nav = () => screen.getByRole("navigation", { name: "Main navigation" });
    fireEvent.click(within(nav()).getByRole("button", { name: "ライブオーバーレイ" }));
    expect(screen.queryByTestId("navigator")).not.toBeInTheDocument();
    const bar = within(screen.getByTestId("overlay-top-bar"));
    expect(bar.getByRole("button", { name: "設定" })).toBeInTheDocument();
    expect(bar.getByRole("button", { name: "テーマ切替" })).toBeInTheDocument();
    expect(bar.getByRole("button", { name: "新規比較" })).toBeInTheDocument();
    fireEvent.click(bar.getByRole("button", { name: "収束" }));
    expect(screen.getByTestId("navigator")).toBeInTheDocument();
  });

  it("ライブオーバーレイ表示中の ＋ はホームへ移る", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "ライブオーバーレイ" }));
    useOverlayStore.setState({ isOpen: true });
    fireEvent.click(screen.getByRole("button", { name: "新しいタブ" }));
    expect(screen.queryByTestId("overlay-top-bar")).not.toBeInTheDocument();
    expect(screen.getByTestId("navigator")).toBeInTheDocument();
  });

  it("比較画面のページクリックは project_view へ移る", async () => {
    render(<App />);
    fireEvent.click(await within(screen.getByTestId("navigator")).findByText("料金"));
    await waitFor(() => {
      expect(useTabStore.getState().tabs[0]?.page).toBe("project_view");
    });
    expect(useProjectListStore.getState().selectedPageId).toBe("pricing");
  });

  it("ナビゲーターの + はホームの新規プロジェクトフォームを開く", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "プロジェクトを追加" }));
    expect(
      await screen.findByPlaceholderText("プロジェクト名（例: コーポレートサイト）"),
    ).toBeInTheDocument();
  });
});
