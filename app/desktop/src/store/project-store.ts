import { create } from "zustand";

import type { Frame } from "@figdiff/shared";
import { isTokenError, parseDesignInput } from "@figdiff/shared";

import { getPlatform } from "@/lib/platform";
import type { PageTarget } from "@/store/page-result-store";
import { useSettingStore } from "@/store/setting-store";

interface ProjectState {
  frames: Frame[];
  selectedFrame: Frame | null;
  frameImage: string | null;
  isLoading: boolean;
  error: string | null;
  currentFileKey: string | null;
  comparisonTarget: PageTarget | null;

  loadDesign: (input: string, target?: PageTarget | null) => Promise<void>;
  selectFrame: (frame: Frame) => Promise<void>;
  clearError: () => void;
  reset: () => void;
}

export const useProjectStore = create<ProjectState>((set, get) => ({
  frames: [],
  selectedFrame: null,
  frameImage: null,
  isLoading: false,
  error: null,
  currentFileKey: null,
  comparisonTarget: null,

  loadDesign: async (input, target = null) => {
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

      if (parsed.type === "local_path") {
        const base64 = await platform.file.readLocalImage(parsed.filePath);
        // 帰属先は画像と同じ set で書く。先に書くと、後から終わった別の読み込みの画像と食い違う。
        set({
          frameImage: `data:image/png;base64,${base64}`,
          isLoading: false,
          comparisonTarget: target,
        });
        return;
      }

      set({ currentFileKey: parsed.fileKey });

      if (parsed.nodeId) {
        const base64 = await platform.figma.getFrameImage(parsed.fileKey, parsed.nodeId);
        set({
          frameImage: `data:image/png;base64,${base64}`,
          isLoading: false,
          comparisonTarget: target,
        });
        return;
      }

      const frames = await platform.figma.getFrames(parsed.fileKey);
      set({ frames, frameImage: null, isLoading: false, comparisonTarget: target });
    } catch (e) {
      const errorMsg = String(e);
      if (isTokenError(errorMsg)) {
        set({ error: null, isLoading: false });
        useSettingStore.getState().requireToken();
      } else {
        set({ error: errorMsg, isLoading: false });
      }
    }
  },

  selectFrame: async (frame: Frame) => {
    const { currentFileKey } = get();
    if (!currentFileKey) return;

    set({ selectedFrame: frame, isLoading: true, error: null });
    try {
      const platform = await getPlatform();
      const base64 = await platform.figma.getFrameImage(currentFileKey, frame.id);
      set({ frameImage: `data:image/png;base64,${base64}`, isLoading: false });
    } catch (e) {
      const errorMsg = String(e);
      if (isTokenError(errorMsg)) {
        set({ error: null, isLoading: false });
        useSettingStore.getState().requireToken();
      } else {
        set({ error: errorMsg, isLoading: false });
      }
    }
  },

  clearError: () => set({ error: null }),

  reset: () =>
    set({
      frames: [],
      selectedFrame: null,
      frameImage: null,
      isLoading: false,
      error: null,
      currentFileKey: null,
      comparisonTarget: null,
    }),
}));
