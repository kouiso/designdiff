import { useEffect } from "react";

import { useCompareStore } from "@/store/compare-store";
import { useSettingStore } from "@/store/setting-store";

const COMPARE_INPUT_KEYS = [
  "designImage",
  "screenshotImage",
  "cropRegion",
  "ignoreRegionEntries",
  "fixTarget",
  "isLoadingFixTarget",
] as const;

const compareIfStale = (): void => {
  const state = useCompareStore.getState();
  if (!state.designImage || !state.screenshotImage) return;
  if (state.compareResult || state.isComparing || state.isLoadingFixTarget) return;
  state.runComparison();
};

/** NOTE: 設定の「自動再比較」。比べる物が変わって結果が古くなった時だけ比較を実行する。 */
export const useAutoCompare = (): void => {
  const autoCompare = useSettingStore((s) => s.autoCompare);

  useEffect(() => {
    if (!autoCompare) return;
    // WHY: 比較を始めると fixError が消える。読み込みの失敗は、比べる物が変わるまで残して見せる。
    if (!useCompareStore.getState().fixError) compareIfStale();
    // WHY: 入力の変化だけを見る。比較の終わりにも反応すると、失敗のたびに実行し続ける。
    return useCompareStore.subscribe((state, previous) => {
      const fixTargetLoadFailed =
        previous.isLoadingFixTarget && !state.isLoadingFixTarget && state.fixError !== null;
      if (fixTargetLoadFailed) return;
      if (COMPARE_INPUT_KEYS.some((key) => state[key] !== previous[key])) compareIfStale();
    });
  }, [autoCompare]);
};
