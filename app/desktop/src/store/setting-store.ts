import { create } from "zustand";

import type { FigmaAuthState } from "@figdiff/shared";

import { getPlatform } from "@/lib/platform";

const AUTO_COMPARE_KEY = "figdiff-auto-compare";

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
  defaultThreshold: 0.1,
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
    set({ isLoading: true });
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

  setDefaultThreshold: (threshold) => set({ defaultThreshold: threshold }),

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
