import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useCompareStore } from "@/store/compare-store";
import { useSettingStore } from "@/store/setting-store";

import { useAutoCompare } from "./use-auto-compare";

const DESIGN = "data:image/png;base64,design";
const SCREENSHOT = "data:image/png;base64,screenshot";
const originalRunComparison = useCompareStore.getState().runComparison;
const runComparison = vi.fn(async (): Promise<void> => undefined);

beforeEach(() => {
  runComparison.mockClear();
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
  it("スクリーンショットが変わるたびに比較する", () => {
    renderHook(() => useAutoCompare());
    act(() => useCompareStore.getState().setDesignImage(DESIGN));
    expect(runComparison).not.toHaveBeenCalled();

    act(() => useCompareStore.getState().setScreenshotImage(SCREENSHOT));
    expect(runComparison).toHaveBeenCalledTimes(1);

    act(() => useCompareStore.getState().setScreenshotImage(`${SCREENSHOT}-2`));
    expect(runComparison).toHaveBeenCalledTimes(2);
  });

  it("範囲指定と除外領域の変更でも比較し直す", () => {
    useCompareStore.setState({ designImage: DESIGN, screenshotImage: SCREENSHOT });
    renderHook(() => useAutoCompare());
    runComparison.mockClear();

    act(() => useCompareStore.getState().setCropRegion({ x: 0, y: 0, width: 20, height: 20 }));
    expect(runComparison).toHaveBeenCalledTimes(1);

    act(() =>
      useCompareStore
        .getState()
        .setIgnoreRegionEntries([{ x: 1, y: 1, width: 5, height: 5, reason: "広告" }]),
    );
    expect(runComparison).toHaveBeenCalledTimes(2);
  });

  it("両方の画像が揃っていて結果が無ければ、画面を開いた時点で比較する", () => {
    useCompareStore.setState({ designImage: DESIGN, screenshotImage: SCREENSHOT });
    renderHook(() => useAutoCompare());
    expect(runComparison).toHaveBeenCalledTimes(1);
  });

  it("設定が切なら比較しない。入れた時点で比較する", () => {
    useSettingStore.setState({ autoCompare: false });
    useCompareStore.setState({ designImage: DESIGN, screenshotImage: SCREENSHOT });
    renderHook(() => useAutoCompare());
    act(() => useCompareStore.getState().setScreenshotImage(`${SCREENSHOT}-2`));
    expect(runComparison).not.toHaveBeenCalled();

    act(() => useSettingStore.setState({ autoCompare: true }));
    expect(runComparison).toHaveBeenCalledTimes(1);
  });

  it("比較の失敗や表示の切り替えでは繰り返さない", () => {
    useCompareStore.setState({ designImage: DESIGN, screenshotImage: SCREENSHOT });
    renderHook(() => useAutoCompare());
    act(() => useCompareStore.setState({ isComparing: true }));
    act(() => useCompareStore.setState({ isComparing: false, error: "failed" }));
    act(() => useCompareStore.getState().setViewMode("pixel_diff"));
    expect(runComparison).toHaveBeenCalledTimes(1);
  });

  it("修正の確かめの対象を読み込んでいる間は待ち、終わってから比較する", () => {
    useCompareStore.setState({
      designImage: DESIGN,
      screenshotImage: SCREENSHOT,
      isLoadingFixTarget: true,
    });
    renderHook(() => useAutoCompare());
    expect(runComparison).not.toHaveBeenCalled();

    act(() => useCompareStore.setState({ isLoadingFixTarget: false }));
    expect(runComparison).toHaveBeenCalledTimes(1);
  });

  it("修正の確かめの対象の読み込みが失敗したら、比較せずに理由を残す", () => {
    useCompareStore.setState({
      runComparison: originalRunComparison,
      designImage: DESIGN,
      screenshotImage: SCREENSHOT,
      isLoadingFixTarget: true,
    });
    renderHook(() => useAutoCompare());

    act(() =>
      useCompareStore.setState({ fixError: "Error: load failed", isLoadingFixTarget: false }),
    );
    expect(useCompareStore.getState().fixError).toBe("Error: load failed");
    expect(useCompareStore.getState().isComparing).toBe(false);
  });

  it("読み込みの失敗が残っている画面を開いても比較せず、画像を替えたら比較する", () => {
    useCompareStore.setState({
      designImage: DESIGN,
      screenshotImage: SCREENSHOT,
      fixError: "Error: load failed",
    });
    renderHook(() => useAutoCompare());
    expect(runComparison).not.toHaveBeenCalled();

    act(() => useCompareStore.getState().setScreenshotImage(`${SCREENSHOT}-2`));
    expect(runComparison).toHaveBeenCalledTimes(1);
  });

  it("画面を離れたら比較しない", () => {
    useCompareStore.setState({ designImage: DESIGN });
    const { unmount } = renderHook(() => useAutoCompare());
    unmount();
    act(() => useCompareStore.getState().setScreenshotImage(SCREENSHOT));
    expect(runComparison).not.toHaveBeenCalled();
  });
});
