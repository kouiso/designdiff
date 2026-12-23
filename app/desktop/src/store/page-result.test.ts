import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Project } from "@figdiff/shared";

import { getFigmaNodeVerifier, getPlatform } from "@/lib/platform";
import { compareImages, type DesktopCompareResult } from "@/service/image-compare";
import { buildInspectorFixture } from "@/test-fixture/compare-inspector-fixture";

import { useCompareStore } from "./compare-store";
import {
  pageResultKey,
  summarizePage,
  summarizeProject,
  usePageResultStore,
} from "./page-result-store";
import { useProjectListStore } from "./project-list-store";
import { useProjectStore } from "./project-store";
import { useTabStore } from "./tab-store";

vi.mock("@/service/image-compare", () => ({ compareImages: vi.fn() }));
vi.mock("@/lib/platform", () => ({ getPlatform: vi.fn(), getFigmaNodeVerifier: vi.fn() }));

const PAGE_A = { projectId: "p1", pageId: "a", sourceId: "s1" };
const PAGE_B = { projectId: "p1", pageId: "b", sourceId: "s1" };
const PAGE_A2 = { ...PAGE_A, sourceId: "s2" };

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

const resultOf = (page: typeof PAGE_A) =>
  usePageResultStore.getState().results[pageResultKey(page.projectId, page.pageId)]?.[
    page.sourceId
  ];

const pageSummary = () =>
  summarizePage(usePageResultStore.getState().results[pageResultKey("p1", "a")], [
    source,
    { ...source, id: "s2" },
  ]);

const failing = (): DesktopCompareResult => ({ ...fixture(), matchRate: 60 });
const passing = (): DesktopCompareResult => {
  const result = fixture();
  if (!result.diffReport) throw new Error("fixture has no diffReport");
  return {
    ...result,
    matchRate: 100,
    diffPixels: 0,
    diffReport: { ...result.diffReport, issues: [], totalDiffPixels: 0, aggregateVerdict: "pass" },
  };
};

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

    expect(useProjectStore.getState().frameImage).toBe("data:image/png;base64,imageB");
    expect(useProjectStore.getState().comparisonTarget).toMatchObject(PAGE_B);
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

const deferredImage = () => {
  let finish: (value: string) => void = () => undefined;
  const promise = new Promise<string>((resolve) => {
    finish = resolve;
  });
  return { promise, finish };
};

const framesOnly = async () => {
  const platform = await getPlatform();
  vi.mocked(platform.figma.getFrames).mockResolvedValue([
    { id: "1:1", name: "f", width: 1, height: 1, type: "FRAME" },
  ]);
  return platform;
};

const FRAME = { id: "1:1", name: "f", width: 1, height: 1, type: "FRAME" as const };

describe("古い読み込みは捨てる", () => {
  it("遅れて届いたフレーム画像は、後から読み込んだページに載らない", async () => {
    const platform = await framesOnly();
    const slow = deferredImage();
    vi.mocked(platform.figma.getFrameImage).mockReturnValue(slow.promise);
    await useProjectStore.getState().loadDesign("https://www.figma.com/design/KEY/x", PAGE_A);
    const pending = useProjectStore.getState().selectFrame(FRAME);
    await useProjectStore.getState().loadDesign("/b.png", PAGE_B);
    slow.finish("frameA");
    await pending;

    expect(useProjectStore.getState().frameImage).toBe("data:image/png;base64,/b.png");
    expect(useProjectStore.getState().comparisonTarget).toMatchObject(PAGE_B);
  });

  it("古い読み込みの失敗は、エラーも読み込み中の表示も残さない", async () => {
    const platform = await getPlatform();
    let fail: (reason: Error) => void = () => undefined;
    const second = deferredImage();
    vi.mocked(platform.file.readLocalImage).mockImplementation((path) =>
      path === "/a.png"
        ? new Promise((_, reject) => {
            fail = reject;
          })
        : second.promise,
    );
    const slow = useProjectStore.getState().loadDesign("/a.png", PAGE_A);
    const fresh = useProjectStore.getState().loadDesign("/b.png", PAGE_B);
    await Promise.resolve();
    fail(new Error("boom"));
    await slow;

    expect(useProjectStore.getState()).toMatchObject({ error: null, isLoading: true });
    second.finish("b");
    await fresh;
  });

  it("読み込み中にプロジェクトタブを切り替えたら、前の画像は載らない", async () => {
    const platform = await getPlatform();
    const slow = deferredImage();
    vi.mocked(platform.file.readLocalImage).mockReturnValue(slow.promise);
    useTabStore.setState({
      tabs: [{ id: "t1", projectId: "p1", label: "1", page: "compare" }],
      activeTabId: "t1",
    });
    const pending = useProjectStore.getState().loadDesign("/a.png", PAGE_A);
    await Promise.resolve();
    useTabStore.setState({
      tabs: [{ id: "t2", projectId: "p2", label: "2", page: "compare" }],
      activeTabId: "t2",
    });
    slow.finish("a");

    expect(await pending).toBe(false);
    expect(useProjectStore.getState().frameImage).toBeNull();
    expect(useProjectStore.getState().isLoading).toBe(false);
  });
});

describe("修復対象の画像と帰属先", () => {
  it("修復対象の画像は、読み込みを始めたときのデザインのページに付く", async () => {
    await loadAndShow("/a.png", PAGE_A);
    const platform = await framesOnly();
    vi.mocked(platform.figma.getFrameImage).mockResolvedValue("frameB");
    await useProjectStore.getState().loadDesign("https://www.figma.com/design/KEYB/x", PAGE_B);
    await useProjectStore.getState().selectFrame(FRAME);
    const box = { x: 0, y: 0, width: 1, height: 1 };
    vi.mocked(getFigmaNodeVerifier).mockResolvedValue({
      load: async () => ({
        imageBase64: "fixB",
        targetNodeId: "2:2",
        targetNodeName: "n",
        frameNodeId: "1:1",
        sourceVersion: "v",
        rootBox: box,
        targetBox: box,
      }),
    });
    await useCompareStore.getState().loadFixTarget("2:2");
    useCompareStore.getState().setScreenshotImage("data:image/png;base64,shotB");
    await run();

    expect(useCompareStore.getState().designTarget).toMatchObject(PAGE_B);
    expect(resultOf(PAGE_B)).toBeDefined();
    expect(resultOf(PAGE_A)).toBeUndefined();
  });
});

describe("スクリーンショットの帰属ページ", () => {
  const show = () => {
    const image = useProjectStore.getState().frameImage;
    if (image) useCompareStore.getState().setDesignImage(image);
  };
  const load = async (path: string, target: typeof PAGE_A | null) => {
    await useProjectStore.getState().loadDesign(path, target);
    show();
  };

  it("別のページのデザインを載せたら、前のページのスクリーンショットは残さない", async () => {
    await loadAndShow("/a.png", PAGE_A);
    await load("/b.png", PAGE_B);
    await run();

    expect(useCompareStore.getState().screenshotImage).toBeNull();
    expect(resultOf(PAGE_B)).toBeUndefined();
  });

  it("project view で先に置いたスクリーンショットは、そのページの比較で使う", async () => {
    await loadAndShow("/a.png", PAGE_A);
    useCompareStore.getState().setScreenshotImage("shotB", PAGE_B);
    expect(useCompareStore.getState().designImage).toBeNull();
    expect(useProjectStore.getState().frameImage).toBeNull();
    await load("/b.png", PAGE_B);
    await run();

    expect(useCompareStore.getState().screenshotImage).toBe("shotB");
    expect(resultOf(PAGE_B)).toBeDefined();
  });

  it("同じページの別デザインへ切り替えても残す", async () => {
    await loadAndShow("/a.png", PAGE_A);
    await load("/a2.png", PAGE_A2);

    expect(useCompareStore.getState().screenshotImage).not.toBeNull();
  });

  it("帰属の無い簡易比較では残し、ページの比較へ持ち越さない", async () => {
    await load("/q.png", null);
    useCompareStore.getState().setScreenshotImage("quick");
    await load("/q2.png", null);
    expect(useCompareStore.getState().screenshotImage).toBe("quick");

    await load("/b.png", PAGE_B);
    expect(useCompareStore.getState().screenshotImage).toBeNull();
  });
});

describe("デザインソースごとの結果", () => {
  const compareAs = async (target: typeof PAGE_A, result: DesktopCompareResult) => {
    vi.mocked(compareImages).mockResolvedValue(result);
    await loadAndShow(`/${target.sourceId}.png`, target);
    await run();
  };

  it("source 1 の FAIL は source 2 の PASS で隠れず、source 1 を測り直せば晴れる", async () => {
    await compareAs(PAGE_A, failing());
    await compareAs(PAGE_A2, passing());
    expect(pageSummary()).toMatchObject({
      result: { score: 60, verdict: "fail" },
      compared: 2,
      total: 2,
    });
    expect(summarizeProject(usePageResultStore.getState().results, "p1")).toMatchObject({
      score: 60,
      verdict: "fail",
    });

    await compareAs(PAGE_A, passing());
    expect(pageSummary().result).toMatchObject({ score: 100, verdict: "pass" });
  });

  it("source 1 を外すと source 2 の結果が現れる", async () => {
    await compareAs(PAGE_A2, passing());
    await compareAs(PAGE_A, failing());
    useProjectListStore.getState().removeDesignSource("a", "s1");

    expect(pageSummary().result).toMatchObject({ verdict: "pass" });
  });

  it.each([
    ["fail は inconclusive より悪い", ["inconclusive", 10], ["fail", 99], "fail", 99],
    ["inconclusive は pass より悪い", ["pass", 10], ["inconclusive", 99], "inconclusive", 99],
    ["同じ判定なら低い点", ["fail", 80], ["fail", 40], "fail", 40],
    [
      "同じ判定で点が無ければそちら",
      ["inconclusive", 40],
      ["inconclusive", null],
      "inconclusive",
      null,
    ],
  ] as const)("%s", (_, first, second, verdict, score) => {
    const of = ([v, s]: readonly ["pass" | "fail" | "inconclusive", number | null], n: number) => ({
      verdict: v,
      score: s,
      issueCount: n,
    });
    const picked = summarizePage({ s1: of(first, 1), s2: of(second, 2) }, []).result;
    expect(picked).toEqual({ verdict, score, issueCount: 2 });
  });

  it("失敗した比較は比較中の source の結果だけを消す", async () => {
    await compareAs(PAGE_A, failing());
    await compareAs(PAGE_A2, passing());
    vi.mocked(compareImages).mockRejectedValue(new Error("boom"));
    await run();

    expect(resultOf(PAGE_A2)).toBeUndefined();
    expect(resultOf(PAGE_A)).toBeDefined();
  });

  it("比較中でない source の追加と削除では、結果も比較画面も残る", async () => {
    await compareAs(PAGE_A, failing());
    useProjectListStore.getState().addDesignSource("a", { ...source, id: "s2" });
    useProjectListStore.getState().removeDesignSource("a", "s2");

    expect(useCompareStore.getState().compareResult).not.toBeNull();
    await run();
    expect(resultOf(PAGE_A)).toBeDefined();
  });

  it("比較中の source を外すと比較画面は初期化される", async () => {
    await compareAs(PAGE_A, failing());
    useProjectListStore.getState().removeDesignSource("a", "s1");

    expect(useCompareStore.getState().designImage).toBeNull();
    expect(useCompareStore.getState().compareResult).toBeNull();
    expect(useProjectStore.getState().frameImage).toBeNull();
  });
});

describe("保存後の一覧", () => {
  it("閉じた案件に戻っても、ページ数は保存した内容になる", async () => {
    useProjectListStore.setState({
      currentProject: project,
      projects: [
        { id: "p1", name: project.name, implementationUrl: "", pageCount: 2, updatedAt: "" },
      ],
    });
    useProjectListStore.getState().addPage("C", "/c");
    await useProjectListStore.getState().saveCurrentProject();

    expect(useProjectListStore.getState().projects[0]?.pageCount).toBe(3);
  });
});
