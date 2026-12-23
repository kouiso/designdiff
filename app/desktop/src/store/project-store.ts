import { create } from "zustand";

import type { Frame } from "@figdiff/shared";
import { isTokenError, parseDesignInput } from "@figdiff/shared";

import { getPlatform } from "@/lib/platform";
import {
  type PageTarget,
  type RevisionedPageTarget,
  revisionedTarget,
} from "@/store/page-result-store";
import { useSettingStore } from "@/store/setting-store";

interface ProjectState {
  frames: Frame[];
  selectedFrame: Frame | null;
  frameImage: string | null;
  isLoading: boolean;
  error: string | null;
  currentFileKey: string | null;
  comparisonTarget: RevisionedPageTarget | null;

  /** 後の読み込みや初期化に追い越されて結果を捨てたら false。 */
  loadDesign: (input: string, target?: PageTarget | null) => Promise<boolean>;
  selectFrame: (frame: Frame) => Promise<void>;
  clearError: () => void;
  reset: () => void;
}

// 読み込み・フレーム選択・初期化のたびに進める。古い応答は画像もエラーも採用せん。
let loadGeneration = 0;

export const useProjectStore = create<ProjectState>((set, get) => {
  const fail = (error: unknown): void => {
    const errorMsg = String(error);
    if (isTokenError(errorMsg)) {
      set({ error: null, isLoading: false });
      useSettingStore.getState().requireToken();
    } else {
      set({ error: errorMsg, isLoading: false });
    }
  };

  return {
    frames: [],
    selectedFrame: null,
    frameImage: null,
    isLoading: false,
    error: null,
    currentFileKey: null,
    comparisonTarget: null,

    loadDesign: async (input, target = null) => {
      const generation = ++loadGeneration;
      const isStale = () => generation !== loadGeneration;
      // 読み込み中に外されたソースへは記録せんように、版は開始時点で固定する。
      const comparisonTarget = target ? revisionedTarget(target) : null;
      set({
        isLoading: true,
        error: null,
        frames: [],
        selectedFrame: null,
        frameImage: null,
        comparisonTarget: null,
      });
      try {
        const parsed = parseDesignInput(input);

        const platform = await getPlatform();
        if (isStale()) return false;

        if (parsed.type === "local_path") {
          const base64 = await platform.file.readLocalImage(parsed.filePath);
          if (isStale()) return false;
          // 帰属先は画像と同じ set で書く。先に書くと画像と食い違う瞬間ができる。
          set({
            frameImage: `data:image/png;base64,${base64}`,
            isLoading: false,
            comparisonTarget,
          });
          return true;
        }

        set({ currentFileKey: parsed.fileKey });

        if (parsed.nodeId) {
          const base64 = await platform.figma.getFrameImage(parsed.fileKey, parsed.nodeId);
          if (isStale()) return false;
          set({
            frameImage: `data:image/png;base64,${base64}`,
            isLoading: false,
            comparisonTarget,
          });
          return true;
        }

        const frames = await platform.figma.getFrames(parsed.fileKey);
        if (isStale()) return false;
        set({ frames, frameImage: null, isLoading: false, comparisonTarget });
      } catch (e) {
        if (isStale()) return false;
        fail(e);
      }
      return true;
    },

    selectFrame: async (frame: Frame) => {
      const { currentFileKey } = get();
      if (!currentFileKey) return;

      const generation = ++loadGeneration;
      set({ selectedFrame: frame, isLoading: true, error: null });
      try {
        const platform = await getPlatform();
        const base64 = await platform.figma.getFrameImage(currentFileKey, frame.id);
        if (generation !== loadGeneration) return;
        set({ frameImage: `data:image/png;base64,${base64}`, isLoading: false });
      } catch (e) {
        if (generation !== loadGeneration) return;
        fail(e);
      }
    },

    clearError: () => set({ error: null }),

    reset: () => {
      loadGeneration += 1;
      set({
        frames: [],
        selectedFrame: null,
        frameImage: null,
        isLoading: false,
        error: null,
        currentFileKey: null,
        comparisonTarget: null,
      });
    },
  };
});
