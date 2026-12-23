import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Project } from "@figdiff/shared";

import { getPlatform } from "@/lib/platform";
import { compareImages, type DesktopCompareResult } from "@/service/image-compare";
import { buildInspectorFixture } from "@/test-fixture/compare-inspector-fixture";

import { useCompareStore } from "./compare-store";
import { pageResultKey, usePageResultStore } from "./page-result-store";
import { useProjectListStore } from "./project-list-store";
import { useProjectStore } from "./project-store";
import { useTabStore } from "./tab-store";

vi.mock("@/service/image-compare", () => ({ compareImages: vi.fn() }));
vi.mock("@/lib/platform", () => ({ getPlatform: vi.fn(), getFigmaNodeVerifier: vi.fn() }));

const PAGE_A = { projectId: "p1", pageId: "a" };
const PAGE_B = { projectId: "p1", pageId: "b" };

const source = {
  type: "local_image" as const,
  id: "s1",
  label: "design",
  filePath: "/a.png",
};

const project: Project = {
  id: "p1",
  name: "サンプル案件",
  implementationUrl: "https://example.com",
  pages: [
    { id: "a", name: "A", path: "/a", designSources: [source] },
    { id: "b", name: "B", path: "/b", designSources: [] },
  ],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const resultOf = (page: { projectId: string; pageId: string }) =>
  usePageResultStore.getState().results[pageResultKey(page.projectId, page.pageId)];

const fixture = (): DesktopCompareResult => buildInspectorFixture();

const loadAndShow = async (path: string, target: typeof PAGE_A | null) => {
  await useProjectStore.getState().loadDesign(path, target);
  const image = useProjectStore.getState().frameImage;
  if (!image) throw new Error("design image was not loaded");
  useCompareStore.getState().setDesignImage(image);
  useCompareStore.getState().setScreenshotImage("data:image/png;base64,shot");
};

const run = () => useCompareStore.getState().runComparison();

beforeEach(() => {
  vi.mocked(getPlatform).mockResolvedValue({
    figma: { getFrames: vi.fn(), getFrameImage: vi.fn(), getNodeDetail: vi.fn() },
    token: { get: vi.fn(), has: vi.fn(), save: vi.fn(), delete: vi.fn() },
    file: {
      readLocalImage: vi.fn().mockImplementation(async (path: string) => path),
      captureUrlScreenshot: vi.fn(),
    },
    project: {
      list: vi.fn().mockResolvedValue([]),
      load: vi.fn(),
      save: vi.fn(),
      delete: vi.fn().mockResolvedValue(undefined),
    },
    oauth: {
      start: vi.fn(),
      logout: vi.fn(),
      status: vi.fn(),
      saveClient: vi.fn(),
      getClientId: vi.fn(),
    },
    ignoreRegion: null,
  });
  vi.mocked(compareImages).mockReset().mockResolvedValue(fixture());
  useTabStore.setState({ tabs: [], activeTabId: null });
  useProjectStore.getState().reset();
  useCompareStore.getState().reset();
  usePageResultStore.setState({ results: {} });
  useProjectListStore.setState({ currentProject: project, selectedPageId: "a" });
});

describe("ページごとの比較結果", () => {
  it("成功した比較は、比較したデザインのページへ inspector と同じ定義で記録する", async () => {
    await loadAndShow("/a.png", PAGE_A);
    await run();

    const expected = fixture();
    expect(resultOf(PAGE_A)).toEqual({
      score: Math.round(expected.matchRate),
      verdict: "fail",
      issueCount: expected.diffReport?.issues.length,
    });
    expect(resultOf(PAGE_B)).toBeUndefined();
  });

  it("比較画面がページAの画像のままページBを読み込んでも、結果はAに付く", async () => {
    await loadAndShow("/a.png", PAGE_A);
    await useProjectStore.getState().loadDesign("/b.png", PAGE_B);
    await run();

    expect(resultOf(PAGE_A)).toBeDefined();
    expect(resultOf(PAGE_B)).toBeUndefined();
  });

  it("遅れて終わった読み込みがあっても、画像と帰属先ページは一致する", async () => {
    let finishA: (value: string) => void = () => undefined;
    const platform = await getPlatform();
    vi.mocked(platform.file.readLocalImage).mockImplementation((path) =>
      path === "/a.png"
        ? new Promise((resolve) => {
            finishA = resolve;
          })
        : Promise.resolve("imageB"),
    );
    const slow = useProjectStore.getState().loadDesign("/a.png", PAGE_A);
    await useProjectStore.getState().loadDesign("/b.png", PAGE_B);
    finishA("imageA");
    await slow;

    expect(useProjectStore.getState().frameImage).toBe("data:image/png;base64,imageA");
    expect(useProjectStore.getState().comparisonTarget).toEqual(PAGE_A);
  });

  it("切り抜き比較は記録せず、既存の結果も変えない", async () => {
    await loadAndShow("/a.png", PAGE_A);
    useCompareStore.getState().setCropRegion({ x: 0, y: 0, width: 10, height: 10 });
    await run();
    expect(resultOf(PAGE_A)).toBeUndefined();

    useCompareStore.getState().setCropRegion(null);
    await run();
    const recorded = resultOf(PAGE_A);
    useCompareStore.getState().setCropRegion({ x: 0, y: 0, width: 10, height: 10 });
    vi.mocked(compareImages).mockRejectedValue(new Error("boom"));
    await run();
    expect(resultOf(PAGE_A)).toBe(recorded);
  });

  it("全体比較が失敗したら、古いスコアを残さない", async () => {
    await loadAndShow("/a.png", PAGE_A);
    await run();
    vi.mocked(compareImages).mockRejectedValue(new Error("boom"));
    await run();

    expect(resultOf(PAGE_A)).toBeUndefined();
  });

  it("diffReport の無い比較は課題数を 0 ではなく未計測にする", async () => {
    vi.mocked(compareImages).mockResolvedValue({ ...fixture(), diffReport: undefined });
    await loadAndShow("/a.png", PAGE_A);
    await run();

    expect(resultOf(PAGE_A)).toMatchObject({ verdict: "inconclusive", issueCount: null });
  });

  it("帰属先の無い比較は記録しない", async () => {
    await loadAndShow("/a.png", null);
    await run();

    expect(usePageResultStore.getState().results).toEqual({});
  });

  it.each([
    ["ページ削除", () => useProjectListStore.getState().removePage("a")],
    ["デザイン追加", () => useProjectListStore.getState().addDesignSource("a", source)],
    ["デザイン削除", () => useProjectListStore.getState().removeDesignSource("a", "s1")],
    ["プロジェクト削除", () => useProjectListStore.getState().deleteProject("p1")],
  ])("%sで結果を捨て、古いデザインでの再比較や実行中の比較も復活させない", async (_, mutate) => {
    await loadAndShow("/a.png", PAGE_A);
    await run();
    const pending = run();
    await mutate();
    await pending;
    expect(resultOf(PAGE_A)).toBeUndefined();

    await run();
    expect(resultOf(PAGE_A)).toBeUndefined();
  });

  it("タブ切替で比較画面が初期化されても、記録した結果は残る", async () => {
    useTabStore.setState({
      tabs: [{ id: "t1", projectId: "p1", label: "1", page: "compare" }],
      activeTabId: "t1",
    });
    await loadAndShow("/a.png", PAGE_A);
    await run();
    useTabStore.setState({
      tabs: [{ id: "t2", projectId: "p2", label: "2", page: "compare" }],
      activeTabId: "t2",
    });

    expect(useCompareStore.getState().designImage).toBeNull();
    expect(useCompareStore.getState().designTarget).toBeNull();
    expect(useProjectStore.getState().comparisonTarget).toBeNull();
    expect(resultOf(PAGE_A)).toBeDefined();
  });
});
