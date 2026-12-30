import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getPlatform } from "@/lib/platform";
import { useCompareStore } from "@/store/compare-store";
import { useProjectStore } from "@/store/project-store";
import { buildInspectorFixture } from "@/test-fixture/compare-inspector-fixture";

import { ComparePage } from "./compare-page";

vi.mock("@/lib/platform", () => ({
  getPlatform: vi.fn().mockReturnValue({
    file: { readLocalImage: vi.fn(), captureUrlScreenshot: vi.fn() },
  }),
  getReportExport: vi.fn().mockResolvedValue(null),
}));

vi.mock("./compare-canvas", () => ({
  CompareCanvas: () => <div data-testid="compare-canvas" />,
}));

vi.mock("./view-mode-toggle", () => ({
  ViewModeToggle: () => <div data-testid="view-mode-toggle" />,
}));

afterEach(cleanup);

beforeEach(() => {
  useCompareStore.setState({
    designImage: null,
    screenshotImage: null,
    compareResult: null,
    currentComparison: null,
    fixBaseline: null,
    fixVerification: null,
    fixTarget: null,
    isLoadingFixTarget: false,
    selectedFixTargetId: null,
    fixError: null,
    isComparing: false,
    error: null,
    viewMode: "transparent_overlay",
    overlayOpacity: 0.5,
  });
  useProjectStore.setState({ frameImage: null });
});

describe("ComparePage", () => {
  it("比較前は未計測を表示してゼロ点や判定を表示しない", () => {
    render(<ComparePage />);
    expect(screen.getByRole("img", { name: "未実行" })).toBeInTheDocument();
    expect(screen.getByTestId("inspector-score-value")).toHaveTextContent("—");
    expect(screen.queryByText("0%")).not.toBeInTheDocument();
    expect(screen.queryByTestId("compare-score-verdict-badge")).not.toBeInTheDocument();
  });

  it("タイトルが表示される", () => {
    render(<ComparePage />);
    expect(screen.getByText("デザインと実装を比較")).toBeInTheDocument();
  });

  it("比較前でも上部ボタンから問題報告を開ける", () => {
    render(<ComparePage />);
    fireEvent.click(screen.getByRole("button", { name: "問題を報告" }));

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByLabelText("タイトル")).toBeInTheDocument();
    expect(screen.getByLabelText("内容")).toBeInTheDocument();
  });

  it("designImage なし → デザイン未読み込み状態", () => {
    render(<ComparePage />);
    expect(screen.getByText("デザイン画像（Figma）")).toBeInTheDocument();
  });

  it("designImage あり → 読み込み済みバッジ表示", () => {
    useCompareStore.setState({ designImage: "base64data" });
    render(<ComparePage />);
    expect(screen.getByText("読み込み済み")).toBeInTheDocument();
  });

  it("screenshotImage 未入力 → 入力フィールド表示", () => {
    useCompareStore.setState({ designImage: "base64data" });
    render(<ComparePage />);
    expect(screen.getByText("実装スクリーンショット")).toBeInTheDocument();
  });

  it("designImage + screenshotImage あり → 差分を検出ボタン", () => {
    useCompareStore.setState({
      designImage: "base64design",
      screenshotImage: "base64screenshot",
    });
    render(<ComparePage />);
    expect(screen.getByText("差分を検出")).toBeInTheDocument();
  });

  it("isComparing=true → 検出中表示", () => {
    useCompareStore.setState({
      designImage: "base64design",
      screenshotImage: "base64screenshot",
      isComparing: true,
    });
    render(<ComparePage />);
    expect(screen.getByText("画像を比較中...")).toBeInTheDocument();
  });

  it("version-bound node読込中は差分検出を無効にする", () => {
    useCompareStore.setState({
      designImage: "base64design",
      screenshotImage: "base64screenshot",
      isLoadingFixTarget: true,
    });
    render(<ComparePage />);

    expect(screen.getByRole("button", { name: "差分を検出" })).toBeDisabled();
  });

  it("compareResult あり → matchRate バッジ表示", () => {
    useCompareStore.setState({
      designImage: "d",
      screenshotImage: "s",
      compareResult: {
        comparisonId: "cmp-1",
        matchRate: 95.5,
        diffPixelCount: 100,
        totalPixelCount: 1000,
        suggestion: "compare.suggestionMinor",
        diffImageBase64: "diffbase64",
        diffRegions: [],
        diffReport: {
          alignment: {
            translation: { x: 0, y: 0 },
            scale: { x: 1, y: 1 },
            rotation: 0,
            confidence: 1,
            residual: 0,
          },
          regionScores: [
            {
              regionId: "whole-frame",
              bbox: { x: 0, y: 0, w: 1440, h: 900 },
              structure: 0.96,
              color: 2.4,
              shape: 0,
              layout: 0,
            },
          ],
          issues: [],
          aggregateVerdict: "pass",
          rationale: "no critical issues",
        },
      },
    });
    render(<ComparePage />);
    expect(screen.getByTestId("compare-verdict-badge")).toHaveTextContent("PASS");
    expect(screen.getByText("RegionScore Summary")).toBeInTheDocument();
    expect(screen.getByTestId("issue-list-empty")).toHaveTextContent("No typed issues (P1 scope)");
    expect(screen.getByText("matchRate: 95.5%")).toBeInTheDocument();
  });

  // 一致率だけで pass を出すと、共有の computeVerdict (構造と色で見る) と
  // 別の物差しが画面上にもう1つ生まれる。判定を作らず保留にする。
  it("diffReport が無い比較には合否を付けず INCONCLUSIVE のままにする", () => {
    useCompareStore.setState({
      designImage: "d",
      screenshotImage: "s",
      compareResult: {
        comparisonId: "cmp-2",
        matchRate: 99.9,
        diffPixelCount: 1,
        totalPixelCount: 1000,
        suggestion: "compare.suggestionMinor",
        diffRegions: [],
      },
    });
    render(<ComparePage />);
    expect(screen.getByTestId("compare-score-verdict-badge")).toHaveTextContent("INCONCLUSIVE");
  });

  // 判定が保留やのにスコア数字だけ緑にすると、判定バッジより先に緑の数字が目へ入る。
  it("判定が保留の比較はスコア数字も合格色にせん", () => {
    useCompareStore.setState({
      designImage: "d",
      screenshotImage: "s",
      compareResult: {
        comparisonId: "cmp-3",
        matchRate: 99.9,
        diffPixelCount: 1,
        totalPixelCount: 1000,
        suggestion: "compare.suggestionMinor",
        diffRegions: [],
      },
    });
    render(<ComparePage />);
    expect(screen.getByTestId("inspector-score-value").style.color.replaceAll(" ", "")).toBe(
      "var(--warn)",
    );
  });

  it("error あり → エラーメッセージ表示", () => {
    useCompareStore.setState({ error: "比較エラー" });
    render(<ComparePage />);
    expect(screen.getByText("比較エラー")).toBeInTheDocument();
  });

  it("差分を検出ボタンクリック → runComparison 呼ばれる", () => {
    const mockRunComparison = vi.fn();
    useCompareStore.setState({
      designImage: "base64design",
      screenshotImage: "base64screenshot",
      runComparison: mockRunComparison,
    });

    render(<ComparePage />);
    fireEvent.click(screen.getByText("差分を検出"));
    expect(mockRunComparison).toHaveBeenCalled();
  });

  it("修正確認タブから一時baseline導線へ到達できる", () => {
    render(<ComparePage />);
    expect(screen.getByTestId("result-tabs")).toBeInTheDocument();
    // 課題リストは常時表示に変わったので、補助ツールのタブには課題タブを置かない。
    expect(screen.queryByRole("button", { name: "課題" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "修正確認" }));

    expect(screen.getByText("修正前後を確認")).toBeInTheDocument();
    expect(screen.getByText(/この画面を閉じるまでの一時的な修正前データ/)).toBeInTheDocument();
  });

  it("アニメーション比較タブから時系列入力へ到達できる", () => {
    render(<ComparePage />);
    fireEvent.click(screen.getByRole("button", { name: "動き" }));

    expect(screen.getByText("アニメーション比較")).toBeInTheDocument();
    expect(screen.getByLabelText("設計フレームを追加")).toBeInTheDocument();
    expect(screen.getByLabelText("実装フレームを追加")).toBeInTheDocument();
  });

  it("frameImage あり → designImage に自動セット", () => {
    useProjectStore.setState({ frameImage: "data:image/png;base64,frame" });
    render(<ComparePage />);

    expect(useCompareStore.getState().designImage).toBe("data:image/png;base64,frame");
  });

  it("ノードタブは現在のFigmaファイルで選択したフレームを検査候補にする", () => {
    const nodeId = crypto.randomUUID();
    useProjectStore.setState({
      currentFileKey: crypto.randomUUID(),
      selectedFrame: { id: nodeId, name: "Selected frame", width: 320, height: 180 },
    });
    render(<ComparePage />);

    fireEvent.click(screen.getByRole("button", { name: "ノード" }));

    expect(screen.getByLabelText("ノードID")).toHaveValue(nodeId);
    expect(screen.getByRole("option", { name: /Selected frame/ })).toBeInTheDocument();
  });

  it("ローカル画像を読み込むとスクリーンショット状態になる", async () => {
    const platform = await getPlatform();
    vi.mocked(platform.file.readLocalImage).mockResolvedValueOnce("local-image");
    useCompareStore.setState({ designImage: "base64design" });
    render(<ComparePage />);

    fireEvent.change(
      screen.getByPlaceholderText("URL またはファイルパス（例: http://localhost:3000）"),
      {
        target: { value: "/tmp/screenshot.png" },
      },
    );
    fireEvent.click(screen.getByRole("button", { name: "実装スクリーンショット" }));

    expect(await screen.findByText("読み込み済み")).toBeInTheDocument();
    expect(useCompareStore.getState().screenshotImage).toBe("data:image/png;base64,local-image");
  });

  it("URL画像は選択フレーム寸法でキャプチャする", async () => {
    const platform = await getPlatform();
    vi.mocked(platform.file.captureUrlScreenshot).mockResolvedValueOnce("remote-image");
    useProjectStore.setState({
      selectedFrame: { id: "frame", name: "Desktop", x: 0, y: 0, width: 375.6, height: 812.4 },
    });
    useCompareStore.setState({ designImage: "base64design" });
    render(<ComparePage />);

    fireEvent.change(
      screen.getByPlaceholderText("URL またはファイルパス（例: http://localhost:3000）"),
      {
        target: { value: "https://example.com" },
      },
    );
    fireEvent.click(screen.getByRole("button", { name: "実装スクリーンショット" }));

    await screen.findByText("読み込み済み");
    expect(platform.file.captureUrlScreenshot).toHaveBeenCalledWith(
      "https://example.com",
      376,
      812,
    );
  });

  it("画像読み込み失敗時はエラーを表示する", async () => {
    const platform = await getPlatform();
    vi.mocked(platform.file.readLocalImage).mockRejectedValueOnce(new Error("read failed"));
    useCompareStore.setState({ designImage: "base64design" });
    render(<ComparePage />);

    fireEvent.change(
      screen.getByPlaceholderText("URL またはファイルパス（例: http://localhost:3000）"),
      {
        target: { value: "/missing.png" },
      },
    );
    fireEvent.click(screen.getByRole("button", { name: "実装スクリーンショット" }));

    expect(
      await screen.findByText("画像の読み込みに失敗しました: Error: read failed"),
    ).toBeInTheDocument();
  });

  it("読み込み済み画像を変更するとスクリーンショットをクリアする", async () => {
    const platform = await getPlatform();
    vi.mocked(platform.file.readLocalImage).mockResolvedValueOnce("image");
    useCompareStore.setState({ designImage: "base64design" });
    render(<ComparePage />);
    fireEvent.change(
      screen.getByPlaceholderText("URL またはファイルパス（例: http://localhost:3000）"),
      {
        target: { value: "/screenshot.png" },
      },
    );
    fireEvent.click(screen.getByRole("button", { name: "実装スクリーンショット" }));
    await screen.findByText("読み込み済み");

    fireEvent.click(screen.getByText("変更"));

    expect(useCompareStore.getState().screenshotImage).toBeNull();
    expect(
      screen.getByPlaceholderText("URL またはファイルパス（例: http://localhost:3000）"),
    ).toBeInTheDocument();
  });

  it("並べる表示で結果があると、読み込みの状態を畳んで操作だけを残す", () => {
    useCompareStore.setState({
      designImage: "data:image/png;base64,abc",
      screenshotImage: "data:image/png;base64,def",
      compareResult: buildInspectorFixture(),
      viewMode: "side_by_side",
    });
    render(<ComparePage />);

    const actions = within(screen.getByTestId("compare-actions"));
    expect(actions.queryByText("読み込み済み")).not.toBeInTheDocument();
    for (const name of ["変更", "範囲指定の欄を開閉", "問題を報告", "差分を検出"]) {
      expect(actions.getByRole("button", { name })).toBeInTheDocument();
    }
  });

  it("キャンバスの枠を押すと、同じ課題のカードが選ばれる", () => {
    useCompareStore.setState({
      designImage: "data:image/png;base64,abc",
      screenshotImage: "data:image/png;base64,def",
      compareResult: buildInspectorFixture(),
      viewMode: "side_by_side",
    });
    render(<ComparePage />);

    fireEvent.click(screen.getAllByTestId("region-box")[1]);

    expect(screen.getAllByTestId("issue-card")[1]).toHaveAttribute("aria-pressed", "true");
  });

  it("絞り込みで隠れた課題を画像の枠で選ぶと、すべての表示に戻してカードを出す", () => {
    useCompareStore.setState({
      designImage: "data:image/png;base64,abc",
      screenshotImage: "data:image/png;base64,def",
      compareResult: buildInspectorFixture(),
      viewMode: "side_by_side",
    });
    render(<ComparePage />);
    const filter = within(screen.getByTestId("inspector-filter"));
    const reviewBox = screen.getAllByTestId("region-box")[1];
    if (!reviewBox) throw new Error("review box is missing");

    // 同じ枠をもう一度押しても、隠れていれば戻す。
    for (let round = 0; round < 2; round += 1) {
      fireEvent.click(filter.getByRole("button", { name: "差分" }));
      expect(screen.getAllByTestId("issue-card")).toHaveLength(1);

      fireEvent.click(reviewBox);

      expect(filter.getByRole("button", { name: "すべて" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      expect(screen.getAllByTestId("issue-card")[1]).toHaveAttribute("aria-pressed", "true");
    }
  });

  it("一覧のカードは、キーボードの Space をパンに取られず、マウスでは焦点を持たない", () => {
    useCompareStore.setState({
      designImage: "data:image/png;base64,abc",
      screenshotImage: "data:image/png;base64,def",
      compareResult: buildInspectorFixture(),
      viewMode: "side_by_side",
    });
    render(<ComparePage />);

    for (const card of [
      screen.getAllByTestId("issue-card")[1],
      screen.getAllByTestId("match-card")[0],
    ]) {
      if (!card) throw new Error("card is missing");
      card.focus();
      // true は preventDefault されていないこと。ブラウザが Space でボタンを押せる。
      expect(fireEvent.keyDown(card, { code: "Space" })).toBe(true);

      // マウスで押しても焦点が残らないので、次の Space はパンになる。
      expect(fireEvent.mouseDown(card, { button: 0 })).toBe(false);
      expect(document.activeElement).not.toBe(card);
    }
  });

  it("範囲指定の欄は畳んであり、ボタンで開く", () => {
    useCompareStore.setState({ designImage: "data:image/png;base64,abc" });
    render(<ComparePage />);

    expect(screen.queryByRole("img", { name: "範囲選択キャンバス" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "範囲指定の欄を開閉" }));

    expect(screen.getByRole("img", { name: "範囲選択キャンバス" })).toBeInTheDocument();
  });

  it("表示モードと透明度を操作できる", () => {
    useCompareStore.setState({ designImage: "d", screenshotImage: "s" });
    render(<ComparePage />);

    fireEvent.click(screen.getByRole("button", { name: "ピクセル差分" }));
    expect(useCompareStore.getState().viewMode).toBe("pixel_diff");
    fireEvent.click(screen.getByRole("button", { name: "分割画面" }));
    expect(useCompareStore.getState().viewMode).toBe("split_screen");
    fireEvent.click(screen.getByRole("button", { name: "透過オーバーレイ" }));
    const slider = screen.getByRole("slider");
    fireEvent.change(slider, { target: { value: "0.8" } });
    expect(useCompareStore.getState().overlayOpacity).toBe(0.8);
  });

  it("課題リストは比較結果がない場合の案内を常時表示する", () => {
    useCompareStore.setState({ designImage: "d", screenshotImage: "s" });
    render(<ComparePage />);

    expect(
      screen.getByText("「差分を検出」ボタンをクリックして比較を実行します。"),
    ).toBeInTheDocument();
  });
});

describe("ComparePage Workspace chrome", () => {
  it("表示モードボタンはアイコンだけで、aria-label と title を保つ", () => {
    render(<ComparePage />);

    const group = screen.getByTestId("view-mode-group");
    const buttons = within(group).getAllByRole("button");
    expect(buttons).toHaveLength(5);
    for (const button of buttons) {
      const label = button.getAttribute("aria-label");
      expect(label).toBeTruthy();
      expect(button.querySelector("svg")).not.toBeNull();
      expect(button.getAttribute("title")).toContain(label);
      // 長い説明は title ではなく aria-describedby で読み上げる。
      const describedBy = button.getAttribute("aria-describedby");
      expect(describedBy).toBeTruthy();
      expect(document.getElementById(describedBy ?? "")?.textContent).not.toBe("");
    }
  });

  it("比較結果が無いときは状態バーを出さない", () => {
    render(<ComparePage />);

    expect(screen.queryByTestId("compare-status-bar")).not.toBeInTheDocument();
  });

  it("比較結果があるときは状態バーに寸法・しきい値・一致率を出す", () => {
    useCompareStore.setState({ designImage: "d", screenshotImage: "s" });
    useCompareStore.setState({ compareResult: buildInspectorFixture() });
    render(<ComparePage />);

    expect(screen.getByTestId("status-dimensions")).toHaveTextContent("320 × 660");
    expect(screen.getByTestId("status-threshold")).toHaveTextContent("しきい値 10.0%");
    expect(screen.getByTestId("status-match")).toHaveTextContent("78% 一致");
  });

  it("再比較ボタンは両画像が揃っていれば runComparison を呼ぶ", () => {
    const mockRunComparison = vi.fn();
    useCompareStore.setState({
      designImage: "d",
      screenshotImage: "s",
      runComparison: mockRunComparison,
    });
    render(<ComparePage />);

    fireEvent.click(screen.getByRole("button", { name: "再比較" }));

    expect(mockRunComparison).toHaveBeenCalledTimes(1);
  });

  it("再比較ボタンは画像が足りなければ無効", () => {
    render(<ComparePage />);

    expect(screen.getByRole("button", { name: "再比較" })).toBeDisabled();
  });
});

describe("遅れて終わったスクリーンショット取得", () => {
  const page = (pageId: string) => ({
    projectId: "p1",
    pageId,
    sourceId: "s1",
    revision: "0:0:0",
  });
  const show = (pageId: string | null) =>
    useCompareStore.setState({
      designImage: `data:image/png;base64,${pageId}`,
      designTarget: pageId ? page(pageId) : null,
    });
  const captures: { resolve: (v: string) => void; reject: (e: Error) => void }[] = [];

  beforeEach(async () => {
    captures.length = 0;
    useCompareStore.setState({ designTarget: null, screenshotOwner: null });
    const platform = await getPlatform();
    vi.mocked(platform.file.captureUrlScreenshot).mockImplementation(
      () => new Promise((resolve, reject) => captures.push({ resolve, reject })),
    );
  });

  const startCapture = async () => {
    const view = render(<ComparePage />);
    const input = screen.getByPlaceholderText(/localhost/);
    fireEvent.change(input, { target: { value: "https://example.com" } });
    const count = captures.length;
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(captures).toHaveLength(count + 1));
    return view;
  };
  const finish = (index: number, value: string) => act(async () => captures[index]?.resolve(value));

  it.each([
    ["ページA から B", "a", "b"],
    ["ページから簡易比較", "a", null],
    ["簡易比較からページ", null, "b"],
  ])("%s へ移った後に届いた画像は捨てる", async (_, from, to) => {
    show(from);
    await startCapture();
    act(() => show(to));
    await finish(0, "late");

    expect(useCompareStore.getState().screenshotImage).toBeNull();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText(/localhost/)).toBeEnabled();
  });

  it("移った後に届いた失敗は表示せず、読み込み中も解く", async () => {
    show("a");
    await startCapture();
    act(() => show("b"));
    await act(async () => captures[0]?.reject(new Error("boom")));

    expect(useCompareStore.getState().error).toBeNull();
    expect(screen.getByPlaceholderText(/localhost/)).toBeEnabled();
  });

  it("同じページでも、古い取得は新しい取得を上書きしない", async () => {
    show("a");
    (await startCapture()).unmount();
    await startCapture();
    await finish(1, "new");
    await finish(0, "old");

    expect(useCompareStore.getState().screenshotImage).toBe("data:image/png;base64,new");
  });

  it("同じページに留まっていれば反映する", async () => {
    show("a");
    await startCapture();
    await finish(0, "shot");

    expect(useCompareStore.getState().screenshotImage).toBe("data:image/png;base64,shot");
  });
});
