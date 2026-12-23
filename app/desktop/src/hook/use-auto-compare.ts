import { useEffect } from "react";

import { getPlatform } from "@/lib/platform";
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

const canAutoCompare = (): boolean => {
  const state = useCompareStore.getState();
  if (!state.designImage || !state.screenshotImage) return false;
  return !state.compareResult && !state.isComparing && !state.isLoadingFixTarget;
};

const loadIgnoreRegions = async (projectId: string | null, frameName: string | null) => {
  if (!projectId) return [];
  const { ignoreRegion } = await getPlatform();
  return ignoreRegion ? ignoreRegion.list(projectId, frameName ?? undefined) : [];
};

/** NOTE: 設定の「自動再比較」。比べる物が変わって結果が古くなった時だけ比較を実行する。 */
export const useAutoCompare = (projectId: string | null, frameName: string | null): void => {
  const autoCompare = useSettingStore((s) => s.autoCompare);

  useEffect(() => {
    if (!autoCompare) return;
    let generation = 0;

    const compareIfStale = async (): Promise<void> => {
      const current = ++generation;
      if (!canAutoCompare()) return;
      try {
        // WHY: 除外領域は「除外」タブを開くまで読まれない。読まずに比べると違う点数が記録に残る。
        const entries = await loadIgnoreRegions(projectId, frameName);
        if (current !== generation) return;
        useCompareStore.getState().setIgnoreRegionEntries(entries);
      } catch (reason) {
        if (current === generation) useCompareStore.getState().setError(String(reason));
        return;
      }
      if (current !== generation || !canAutoCompare()) return;
      await useCompareStore.getState().runComparison();
    };

    // WHY: 比較を始めると fixError が消える。読み込みの失敗は、比べる物が変わるまで残して見せる。
    if (!useCompareStore.getState().fixError) compareIfStale();
    // WHY: 入力の変化だけを見る。比較の終わりにも反応すると、失敗のたびに実行し続ける。
    const unsubscribe = useCompareStore.subscribe((state, previous) => {
      const fixTargetLoadFailed =
        previous.isLoadingFixTarget && !state.isLoadingFixTarget && state.fixError !== null;
      if (fixTargetLoadFailed) {
        generation += 1;
        return;
      }
      if (COMPARE_INPUT_KEYS.some((key) => state[key] !== previous[key])) compareIfStale();
    });
    return () => {
      generation += 1;
      unsubscribe();
    };
  }, [autoCompare, projectId, frameName]);
};
