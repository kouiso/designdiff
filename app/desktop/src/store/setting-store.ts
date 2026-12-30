import { create } from "zustand";

import type { FigmaAuthState } from "@figdiff/shared";

import { COMPARE_THRESHOLD } from "@/lib/compare-threshold";
import { getPlatform } from "@/lib/platform";

const AUTO_COMPARE_KEY = "figdiff-auto-compare";
const THRESHOLD_KEY = "figdiff-threshold";

// 範囲外の値を compareImages へ渡すと比較が丸ごと失敗するため、読み戻しで弾く。
const readSavedThreshold = (): number => {
  const raw = localStorage.getItem(THRESHOLD_KEY);
  // Number("") は 0 になり、全画素を差分扱いにしてしまう。
  const parsed = raw === null || raw.trim() === "" ? Number.NaN : Number(raw);
  return parsed >= 0 && parsed <= 1 ? parsed : COMPARE_THRESHOLD;
};

interface SettingState {
  figmaToken: string | null;
  oauthState: FigmaAuthState;
  theme: "light" | "dark";
  defaultThreshold: number;
  autoCompare: boolean;
  isLoading: boolean;
  showTokenDialog: boolean;

  setFigmaToken: (token: string) => Promise<void>;
  removeFigmaToken: () => Promise<void>;
  loadSettings: () => Promise<void>;
  setTheme: (theme: "light" | "dark") => void;
  setDefaultThreshold: (threshold: number) => void;
  setAutoCompare: (autoCompare: boolean) => void;
  requireToken: () => void;
  closeTokenDialog: () => void;

  startFigmaLogin: () => Promise<void>;
  logoutFigma: () => Promise<void>;
  saveOAuthClient: (clientId: string, clientSecret: string) => Promise<void>;
  loadOAuthStatus: () => Promise<void>;
}

export const useSettingStore = create<SettingState>((set) => ({
  figmaToken: null,
  oauthState: { mode: "none" },
  theme: "dark",
  defaultThreshold: COMPARE_THRESHOLD,
  autoCompare: false,
  isLoading: false,
  showTokenDialog: false,

  setFigmaToken: async (token: string) => {
    const platform = await getPlatform();
    await platform.token.save(token);
    set({ figmaToken: token, showTokenDialog: false });
  },

  removeFigmaToken: async () => {
    const platform = await getPlatform();
    await platform.token.delete();
    set({ figmaToken: null });
  },

  loadSettings: async () => {
    // 認証の問い合わせを待つ間や失敗した時にも比較はできるので、先に反映する。
    set({ isLoading: true, defaultThreshold: readSavedThreshold() });
    try {
      const platform = await getPlatform();
      const [token, oauthState] = await Promise.all([
        platform.token.get(),
        platform.oauth.status(),
      ]);
      const saved = localStorage.getItem("figdiff-theme");
      const theme = saved === "light" ? "light" : "dark";
      document.documentElement.classList.toggle("dark", theme === "dark");
      const autoCompare = localStorage.getItem(AUTO_COMPARE_KEY) === "true";
      set({ figmaToken: token, oauthState, theme, autoCompare });
    } finally {
      set({ isLoading: false });
    }
  },

  setTheme: (theme) => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    localStorage.setItem("figdiff-theme", theme);
    set({ theme });
  },

  setDefaultThreshold: (threshold) => {
    localStorage.setItem(THRESHOLD_KEY, String(threshold));
    set({ defaultThreshold: threshold });
  },

  setAutoCompare: (autoCompare) => {
    localStorage.setItem(AUTO_COMPARE_KEY, String(autoCompare));
    set({ autoCompare });
  },

  requireToken: () => set({ showTokenDialog: true }),

  closeTokenDialog: () => set({ showTokenDialog: false }),

  startFigmaLogin: async () => {
    const platform = await getPlatform();
    await platform.oauth.start();
    const oauthState = await platform.oauth.status();
    set({ oauthState, showTokenDialog: false });
  },

  logoutFigma: async () => {
    const platform = await getPlatform();
    await platform.oauth.logout();
    set({ oauthState: { mode: "none" } });
  },

  saveOAuthClient: async (clientId: string, clientSecret: string) => {
    const platform = await getPlatform();
    await platform.oauth.saveClient(clientId, clientSecret);
  },

  loadOAuthStatus: async () => {
    const platform = await getPlatform();
    const oauthState = await platform.oauth.status();
    set({ oauthState });
  },
}));
