import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useCompareStore } from "@/store/compare-store";
import { useSettingStore } from "@/store/setting-store";

import { useAutoCompare } from "./use-auto-compare";

const listIgnoreRegions = vi.hoisted(() => vi.fn());
vi.mock("@/lib/platform", () => ({
  getPlatform: async () => ({ ignoreRegion: { list: listIgnoreRegions } }),
}));

const DESIGN = "data:image/png;base64,design";
const SCREENSHOT = "data:image/png;base64,screenshot";
const originalRunComparison = useCompareStore.getState().runComparison;
const runComparison = vi.fn(async (): Promise<void> => undefined);
const REGION = { id: "ad", x: 1, y: 1, width: 5, height: 5, reason: "広告" };

const mountHook = () => renderHook(() => useAutoCompare("project", "トップ"));
const settle = (change: () => void = () => undefined) => act(async () => change());

beforeEach(() => {
  runComparison.mockClear();
  listIgnoreRegions.mockReset().mockResolvedValue([]);
  useCompareStore.getState().reset();
  useCompareStore.setState({ runComparison });
  useSettingStore.setState({ autoCompare: true });
});

afterEach(() => {
  cleanup();
  useCompareStore.setState({ runComparison: originalRunComparison });
  useCompareStore.getState().reset();
  useSettingStore.setState({ autoCompare: false });
});

describe("useAutoCompare", () => {
  it("スクリーンショットが変わるたびに比較する", async () => {
    mountHook();
    await settle();
    await settle(() => useCompareStore.getState().setDesignImage(DESIGN));
    expect(runComparison).not.toHaveBeenCalled();

    await settle(() => useCompareStore.getState().setScreenshotImage(SCREENSHOT));
    expect(runComparison).toHaveBeenCalledTimes(1);

    await settle(() => useCompareStore.getState().setScreenshotImage(`${SCREENSHOT}-2`));
    expect(runComparison).toHaveBeenCalledTimes(2);
  });

  it("範囲指定と除外領域の変更でも比較し直す", async () => {
    useCompareStore.setState({ designImage: DESIGN, screenshotImage: SCREENSHOT });
    mountHook();
    await settle();
    runComparison.mockClear();

    await settle(() =>
      useCompareStore.getState().setCropRegion({ x: 0, y: 0, width: 20, height: 20 }),
    );
    expect(runComparison).toHaveBeenCalledTimes(1);

    listIgnoreRegions.mockResolvedValue([REGION]);
    await settle(() => useCompareStore.getState().setIgnoreRegionEntries([REGION]));
    expect(runComparison).toHaveBeenCalledTimes(2);
  });

  it("両方の画像が揃っていて結果が無ければ、画面を開いた時点で比較する", async () => {
    useCompareStore.setState({ designImage: DESIGN, screenshotImage: SCREENSHOT });
    mountHook();
    await settle();
    expect(runComparison).toHaveBeenCalledTimes(1);
  });

  it("設定が切なら比較しない。入れた時点で比較する", async () => {
    useSettingStore.setState({ autoCompare: false });
    useCompareStore.setState({ designImage: DESIGN, screenshotImage: SCREENSHOT });
    mountHook();
    await settle();
    await settle(() => useCompareStore.getState().setScreenshotImage(`${SCREENSHOT}-2`));
    expect(runComparison).not.toHaveBeenCalled();

    await settle(() => useSettingStore.setState({ autoCompare: true }));
    expect(runComparison).toHaveBeenCalledTimes(1);
  });

  it("比較の失敗や表示の切り替えでは繰り返さない", async () => {
    useCompareStore.setState({ designImage: DESIGN, screenshotImage: SCREENSHOT });
    mountHook();
    await settle();
    await settle(() => useCompareStore.setState({ isComparing: true }));
    await settle(() => useCompareStore.setState({ isComparing: false, error: "failed" }));
    await settle(() => useCompareStore.getState().setViewMode("pixel_diff"));
    expect(runComparison).toHaveBeenCalledTimes(1);
  });

  it("修正の確かめの対象を読み込んでいる間は待ち、終わってから比較する", async () => {
    useCompareStore.setState({
      designImage: DESIGN,
      screenshotImage: SCREENSHOT,
      isLoadingFixTarget: true,
    });
    mountHook();
    await settle();
    expect(runComparison).not.toHaveBeenCalled();

    await settle(() => useCompareStore.setState({ isLoadingFixTarget: false }));
    expect(runComparison).toHaveBeenCalledTimes(1);
  });

  it("修正の確かめの対象の読み込みが失敗したら、比較せずに理由を残す", async () => {
    useCompareStore.setState({
      runComparison: originalRunComparison,
      designImage: DESIGN,
      screenshotImage: SCREENSHOT,
      isLoadingFixTarget: true,
    });
    mountHook();
    await settle();

    await settle(() =>
      useCompareStore.setState({ fixError: "Error: load failed", isLoadingFixTarget: false }),
    );
    expect(useCompareStore.getState().fixError).toBe("Error: load failed");
    expect(useCompareStore.getState().isComparing).toBe(false);
  });

  it("読み込みの失敗が残っている画面を開いても比較せず、画像を替えたら比較する", async () => {
    useCompareStore.setState({
      designImage: DESIGN,
      screenshotImage: SCREENSHOT,
      fixError: "Error: load failed",
    });
    mountHook();
    await settle();
    expect(runComparison).not.toHaveBeenCalled();

    await settle(() => useCompareStore.getState().setScreenshotImage(`${SCREENSHOT}-2`));
    expect(runComparison).toHaveBeenCalledTimes(1);
  });

  it("画面を離れたら比較しない", async () => {
    useCompareStore.setState({ designImage: DESIGN });
    const { unmount } = mountHook();
    unmount();
    await settle(() => useCompareStore.getState().setScreenshotImage(SCREENSHOT));
    expect(runComparison).not.toHaveBeenCalled();
  });

  it("保存済みの除外領域を読んでから、1回だけ比較する", async () => {
    listIgnoreRegions.mockResolvedValue([REGION]);
    runComparison.mockImplementationOnce(async () => {
      expect(useCompareStore.getState().ignoreRegionEntries).toEqual([REGION]);
    });
    useCompareStore.setState({ designImage: DESIGN, screenshotImage: SCREENSHOT });
    mountHook();
    await settle();
    expect(listIgnoreRegions).toHaveBeenCalledWith("project", "トップ");
    expect(runComparison).toHaveBeenCalledTimes(1);
  });

  it("除外領域を読めない時は比較せず、理由を出す", async () => {
    listIgnoreRegions.mockRejectedValue(new Error("broken config"));
    useCompareStore.setState({ designImage: DESIGN, screenshotImage: SCREENSHOT });
    mountHook();
    await settle();
    expect(runComparison).not.toHaveBeenCalled();
    expect(useCompareStore.getState().error).toContain("broken config");
  });

  it("除外領域の保存に続けて画面側が比較した時は、重ねて比較しない", async () => {
    useCompareStore.setState({ designImage: DESIGN, screenshotImage: SCREENSHOT });
    mountHook();
    await settle();
    runComparison.mockClear();

    listIgnoreRegions.mockResolvedValue([REGION]);
    await settle(() => {
      useCompareStore.getState().setIgnoreRegionEntries([REGION]);
      useCompareStore.setState({ isComparing: true });
    });
    expect(runComparison).not.toHaveBeenCalled();
  });

  it("除外領域を読んでいる間に画面を離れたら比較しない", async () => {
    let finish: (entries: unknown[]) => void = () => undefined;
    listIgnoreRegions.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    useCompareStore.setState({ designImage: DESIGN, screenshotImage: SCREENSHOT });
    const { unmount } = mountHook();
    await settle();
    unmount();
    await settle(() => finish([]));
    expect(runComparison).not.toHaveBeenCalled();
  });
});
