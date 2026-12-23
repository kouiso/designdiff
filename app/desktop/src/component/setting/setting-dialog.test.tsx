import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import i18n from "@/i18n";
import { useSettingStore } from "@/store/setting-store";

import { SettingsDialog } from "./setting-dialog";

const VALID_TOKEN = "figd_setting_token_1234567890";

const renderDialog = (onOpenChange = vi.fn()) => {
  render(<SettingsDialog open onOpenChange={onOpenChange} />);
  return { onOpenChange };
};

const noop = async (): Promise<void> => undefined;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

beforeEach(async () => {
  vi.clearAllMocks();
  await i18n.changeLanguage("ja");
  useSettingStore.setState({
    figmaToken: null,
    oauthState: { mode: "none" },
    theme: "dark",
    defaultThreshold: 0.1,
    autoCompare: false,
    loadOAuthStatus: noop,
    startFigmaLogin: noop,
    logoutFigma: noop,
    setFigmaToken: noop,
    removeFigmaToken: noop,
  });
});

describe("SettingsDialog", () => {
  describe("窓", () => {
    it("設定という名前の窓として開き、× と Escape で閉じる", () => {
      const { onOpenChange } = renderDialog();
      expect(screen.getByRole("dialog", { name: "設定" })).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
      fireEvent.keyDown(document, { key: "Escape" });

      expect(onOpenChange.mock.calls).toEqual([[false], [false]]);
    });

    it("閉じている間は何も出さない", () => {
      render(<SettingsDialog open={false} onOpenChange={vi.fn()} />);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("デザインの3項目を先に並べ、既存の外観と言語も残す", () => {
      renderDialog();
      expect(screen.getAllByTestId("set-card-title").map((title) => title.textContent)).toEqual([
        "差分のしきい値",
        "Figma トークン",
        "自動再比較",
        "ダークモード",
        "言語",
      ]);
    });
  });

  describe("Figma トークンの表示", () => {
    it.each([
      ["末尾4文字だけ見せる", VALID_TOKEN, "figd_••••7890"],
      ["短い値は末尾も見せない", "figd_ab12", "figd_••••"],
    ])("%s", (_label, figmaToken, shown) => {
      useSettingStore.setState({ figmaToken, oauthState: { mode: "pat" } });
      renderDialog();
      expect(screen.getByText(shown)).toBeInTheDocument();
      expect(screen.queryByText(figmaToken)).not.toBeInTheDocument();
    });

    it("OAuth で繋いだ時はトークンを出さず、接続済みと出す", () => {
      useSettingStore.setState({ figmaToken: VALID_TOKEN, oauthState: { mode: "oauth" } });
      renderDialog();
      expect(screen.getByText("Figma 接続済み")).toBeInTheDocument();
      expect(screen.queryByText(/figd_/)).not.toBeInTheDocument();
    });
  });

  describe("Figma接続", () => {
    it("未接続ならログインボタンを出し、押すとOAuthを開始する", async () => {
      const startFigmaLogin = vi.fn().mockResolvedValue(undefined);
      useSettingStore.setState({ startFigmaLogin });
      renderDialog();

      fireEvent.click(screen.getByText("Figma でログイン"));

      await waitFor(() => {
        expect(startFigmaLogin).toHaveBeenCalled();
      });
    });

    it("Personal Access Token を保存したら、焦点を窓の中のログアウトへ移す", async () => {
      useSettingStore.setState({
        setFigmaToken: async (figmaToken) => useSettingStore.setState({ figmaToken }),
      });
      renderDialog();
      fireEvent.click(screen.getByText("代わりに Personal Access Token を使用"));
      const input = screen.getByPlaceholderText("figd_...");
      fireEvent.change(input, { target: { value: VALID_TOKEN } });
      fireEvent.keyDown(input, { key: "Enter" });

      await waitFor(() => {
        expect(screen.getByRole("button", { name: "ログアウト" })).toHaveFocus();
      });
    });

    it("ログインに失敗したら理由を画面に出す", async () => {
      const startFigmaLogin = vi.fn().mockRejectedValue(new Error("consent denied"));
      useSettingStore.setState({ startFigmaLogin });
      renderDialog();

      fireEvent.click(screen.getByText("Figma でログイン"));

      expect(await screen.findByText("consent denied")).toBeInTheDocument();
    });

    it("接続状態の読み込みに失敗したら案内を出す", async () => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      useSettingStore.setState({
        loadOAuthStatus: vi.fn().mockRejectedValue(new Error("offline")),
      });
      renderDialog();

      expect(await screen.findByText("Figma 接続状態の読み込みに失敗しました")).toBeInTheDocument();
    });

    it("接続済みならログアウトでOAuthとtokenの両方を破棄する", async () => {
      const logoutFigma = vi.fn().mockResolvedValue(undefined);
      const removeFigmaToken = vi.fn().mockResolvedValue(undefined);
      useSettingStore.setState({ oauthState: { mode: "pat" }, logoutFigma, removeFigmaToken });
      renderDialog();

      fireEvent.click(screen.getByText("ログアウト"));

      await waitFor(() => {
        expect(logoutFigma).toHaveBeenCalled();
      });
      expect(removeFigmaToken).toHaveBeenCalled();
    });

    it("ログアウトが失敗しても画面は落ちない", async () => {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
      useSettingStore.setState({
        oauthState: { mode: "pat" },
        logoutFigma: vi.fn().mockRejectedValue(new Error("logout failed")),
      });
      renderDialog();

      fireEvent.click(screen.getByText("ログアウト"));

      await waitFor(() => {
        expect(consoleError).toHaveBeenCalled();
      });
      expect(screen.getByText("ログアウト")).toBeInTheDocument();
    });
  });

  describe("PAT入力", () => {
    const openPatInput = () => {
      fireEvent.click(screen.getByText("代わりに Personal Access Token を使用"));
    };

    it("PAT欄は既定で閉じており、リンクで開閉できる", () => {
      renderDialog();

      expect(screen.queryByPlaceholderText("figd_...")).not.toBeInTheDocument();

      openPatInput();
      expect(screen.getByPlaceholderText("figd_...")).toBeInTheDocument();

      fireEvent.click(screen.getByText("PATを非表示"));
      expect(screen.queryByPlaceholderText("figd_...")).not.toBeInTheDocument();
    });

    it("保存ボタンは未入力なら押せない", () => {
      renderDialog();
      openPatInput();

      expect(screen.getByText("保存")).toBeDisabled();
    });

    it("Enter で保存すると入力欄が空になり保存済み表示になる", async () => {
      const setFigmaToken = vi.fn().mockResolvedValue(undefined);
      useSettingStore.setState({ setFigmaToken });
      renderDialog();
      openPatInput();

      const input = screen.getByPlaceholderText("figd_...");
      fireEvent.change(input, { target: { value: `  ${VALID_TOKEN}  ` } });
      fireEvent.keyDown(input, { key: "Enter" });

      await waitFor(() => {
        expect(setFigmaToken).toHaveBeenCalledWith(VALID_TOKEN);
      });
      expect(await screen.findByText("保存済み ✓")).toBeInTheDocument();
    });

    it("保存に失敗したら理由を画面に出す", async () => {
      useSettingStore.setState({
        setFigmaToken: vi.fn().mockRejectedValue(new Error("keychain locked")),
      });
      renderDialog();
      openPatInput();

      fireEvent.change(screen.getByPlaceholderText("figd_..."), {
        target: { value: VALID_TOKEN },
      });
      fireEvent.click(screen.getByText("保存"));

      expect(await screen.findByText("keychain locked")).toBeInTheDocument();
    });

    it("Enter以外のキーでは保存しない", () => {
      const setFigmaToken = vi.fn().mockResolvedValue(undefined);
      useSettingStore.setState({ setFigmaToken });
      renderDialog();
      openPatInput();

      const input = screen.getByPlaceholderText("figd_...");
      fireEvent.change(input, { target: { value: VALID_TOKEN } });
      fireEvent.keyDown(input, { key: "a" });

      expect(setFigmaToken).not.toHaveBeenCalled();
    });
  });

  describe("外観と比較設定", () => {
    it("ダークモードのトグルでテーマが切り替わる", () => {
      renderDialog();

      const darkToggle = screen.getByRole("switch", { name: "ダークモード" });
      fireEvent.click(darkToggle);

      expect(useSettingStore.getState().theme).toBe("light");
    });

    it("言語を切り替えると i18n の言語が変わる", async () => {
      renderDialog();

      fireEvent.change(screen.getByRole("combobox"), { target: { value: "en" } });

      await waitFor(() => {
        expect(i18n.language).toBe("en");
      });
    });

    it("しきい値スライダーは0〜1の割合として保存する", () => {
      renderDialog();

      const slider = screen.getByRole("slider", { name: "差分のしきい値" });
      fireEvent.change(slider, { target: { value: "35" } });

      expect(useSettingStore.getState().defaultThreshold).toBeCloseTo(0.35);
    });

    it("自動再比較のトグルは押すたびに反転する", () => {
      renderDialog();

      const autoCompareToggle = screen.getByRole("switch", { name: "自動再比較" });
      expect(autoCompareToggle).toHaveAttribute("aria-checked", "false");

      fireEvent.click(autoCompareToggle);

      expect(autoCompareToggle).toHaveAttribute("aria-checked", "true");
      expect(useSettingStore.getState().autoCompare).toBe(true);
    });
  });
});
