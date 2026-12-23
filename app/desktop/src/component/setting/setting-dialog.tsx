import { useEffect, useRef, useState } from "react";

import { LogIn, LogOut } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/component/ui/button";
import { Dialog, DialogDescription, DialogTitle } from "@/component/ui/dialog";
import { Input } from "@/component/ui/input";
import { SetCard } from "@/component/ui/set-card";
import { SetToggle } from "@/component/ui/set-toggle";
import { SliderRow } from "@/component/ui/slider-row";
import { useSettingStore } from "@/store/setting-store";

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const TOKEN_TAIL_LENGTH = 4;
const TOKEN_MIN_LENGTH_FOR_TAIL = 20;

// WHY: 短い値の末尾を見せると、伏せたことにならん。
const maskToken = (token: string): string =>
  `figd_••••${token.length < TOKEN_MIN_LENGTH_FOR_TAIL ? "" : token.slice(-TOKEN_TAIL_LENGTH)}`;

export function SettingsDialog({ open, onOpenChange }: SettingsDialogProps) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      classNames={{
        backdrop: "bg-[rgba(8,10,16,.5)] backdrop-blur-none",
        panel:
          "mx-4 flex max-h-[calc(100vh-32px)] max-w-[460px] flex-col overflow-hidden rounded-[var(--radius-lg-token)] border-[var(--border-strong)] bg-[var(--surface)] p-0 shadow-[0_30px_70px_-20px_rgba(0,0,0,.6)]",
        close:
          "right-5 h-[34px] w-[34px] text-[var(--muted-fg)] opacity-100 [&_svg]:h-[18px] [&_svg]:w-[18px]",
      }}
    >
      <div
        className="flex h-[67px] shrink-0 items-center px-5"
        style={{ borderBottom: "1px solid var(--border)" }}
      >
        <DialogTitle className="font-bold text-[15px] leading-[normal] tracking-normal">
          {t("settings.title")}
        </DialogTitle>
        <DialogDescription className="sr-only">{t("settings.pageDescription")}</DialogDescription>
      </div>
      <div className="scroll min-h-0 overflow-y-auto px-5 pt-1.5 pb-[18px]">
        <SettingsForm />
      </div>
    </Dialog>
  );
}

function SettingsForm() {
  const { t, i18n } = useTranslation();
  const {
    figmaToken,
    oauthState,
    setFigmaToken,
    removeFigmaToken,
    theme,
    setTheme,
    defaultThreshold,
    setDefaultThreshold,
    autoCompare,
    setAutoCompare,
    startFigmaLogin,
    logoutFigma,
    loadOAuthStatus,
  } = useSettingStore();

  const [tokenInput, setTokenInput] = useState("");
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [loginStatus, setLoginStatus] = useState<"idle" | "pending" | "error">("idle");
  const [loginError, setLoginError] = useState<string | null>(null);
  const [showPatInput, setShowPatInput] = useState(false);
  const statusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const logoutButtonRef = useRef<HTMLButtonElement>(null);
  const focusLogoutRef = useRef(false);

  useEffect(() => {
    loadOAuthStatus().catch((err: unknown) => {
      console.error("OAuth status load failed:", err);
      setLoginStatus("error");
      setLoginError(t("settings.oauthStatusLoadFailed"));
    });
    return () => {
      if (statusTimerRef.current) clearTimeout(statusTimerRef.current);
    };
  }, [loadOAuthStatus, t]);

  const resetStatusAfter = (ms: number) => {
    if (statusTimerRef.current) clearTimeout(statusTimerRef.current);
    statusTimerRef.current = setTimeout(() => setSaveStatus("idle"), ms);
  };

  const handleSaveToken = async () => {
    if (!tokenInput.trim()) return;
    setSaveStatus("saving");
    setErrorMessage(null);
    focusLogoutRef.current = true;
    try {
      await setFigmaToken(tokenInput.trim());
      setTokenInput("");
      setSaveStatus("saved");
      resetStatusAfter(2000);
    } catch (e) {
      focusLogoutRef.current = false;
      setSaveStatus("error");
      setErrorMessage(e instanceof Error ? e.message : String(e));
      resetStatusAfter(5000);
    }
  };

  const handleLogin = async () => {
    setLoginStatus("pending");
    setLoginError(null);
    try {
      await startFigmaLogin();
      setLoginStatus("idle");
    } catch (e) {
      setLoginStatus("error");
      setLoginError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleLogout = async () => {
    try {
      await logoutFigma();
      await removeFigmaToken();
    } catch (e) {
      console.error("Failed to logout:", e);
    }
  };

  const isConnected = oauthState.mode === "oauth" || oauthState.mode === "pat" || !!figmaToken;

  useEffect(() => {
    if (!isConnected || !focusLogoutRef.current) return;
    // WHY: 保存で入力欄が消えると焦点が窓の外へ落ち、Tab で後ろの画面へ移ってしまう。
    focusLogoutRef.current = false;
    logoutButtonRef.current?.focus();
  }, [isConnected]);

  // NOTE: OAuth で繋いだ時の値は人が入れた Personal Access Token ではないので見せない。
  const shownToken = oauthState.mode !== "oauth" && figmaToken ? maskToken(figmaToken) : null;

  return (
    <>
      <SetCard title={t("settings.threshold")} description={t("settings.thresholdDesc")}>
        <SliderRow
          label={t("settings.threshold")}
          hideLabel
          trackWidth={144}
          value={Math.round(defaultThreshold * 100)}
          min={0}
          max={100}
          step={1}
          displayValue={`${Math.round(defaultThreshold * 100)}%`}
          onChange={(v) => setDefaultThreshold(v / 100)}
        />
      </SetCard>

      <SetCard
        title={t("settings.figmaToken")}
        description={t("settings.figmaTokenDesc")}
        footer={
          <div className="flex flex-col items-start gap-2.5">
            {loginError && (
              <span className="mt-2.5" style={{ fontSize: 12, color: "var(--diff)" }}>
                {loginError}
              </span>
            )}
            {!isConnected && (
              <button
                type="button"
                className="mt-2.5 cursor-pointer underline"
                onClick={() => setShowPatInput((v) => !v)}
                style={{ fontSize: 12, color: "var(--muted-fg)" }}
              >
                {showPatInput ? t("settings.hidePat") : t("settings.usePat")}
              </button>
            )}
            {!isConnected && showPatInput && (
              <div className="flex w-full flex-wrap items-center gap-2">
                <Input
                  type="password"
                  placeholder="figd_..."
                  aria-label={t("settings.token")}
                  className="min-w-0 flex-1"
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleSaveToken();
                  }}
                />
                <Button
                  size="sm"
                  onClick={handleSaveToken}
                  disabled={!tokenInput.trim() || saveStatus === "saving"}
                >
                  {saveStatus === "saving"
                    ? t("settings.saving")
                    : saveStatus === "saved"
                      ? t("settings.savedInline")
                      : t("settings.save")}
                </Button>
                {saveStatus === "error" && errorMessage && (
                  <span className="w-full" style={{ fontSize: 12, color: "var(--diff)" }}>
                    {errorMessage}
                  </span>
                )}
              </div>
            )}
          </div>
        }
      >
        {isConnected ? (
          <div className="flex items-center gap-2.5">
            {shownToken ? (
              <span className="mono" style={{ fontSize: 12.5, color: "var(--fg-2)" }}>
                {shownToken}
              </span>
            ) : (
              <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--match)" }}>
                {t("settings.figmaConnected")}
              </span>
            )}
            <button
              ref={logoutButtonRef}
              type="button"
              className="fd-btn ghost"
              onClick={handleLogout}
              style={{ padding: "5px 10px", fontSize: 12.5 }}
            >
              <LogOut size={13} />
              {t("settings.logout")}
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="fd-btn primary"
            onClick={handleLogin}
            disabled={loginStatus === "pending"}
          >
            <LogIn size={15} />
            {loginStatus === "pending" ? t("settings.loggingIn") : t("settings.loginWithFigma")}
          </button>
        )}
      </SetCard>

      <SetCard title={t("settings.autoCompare")} description={t("settings.autoCompareDesc")}>
        <SetToggle
          label={t("settings.autoCompare")}
          checked={autoCompare}
          onChange={setAutoCompare}
        />
      </SetCard>

      <SetCard title={t("settings.darkMode")} description={t("settings.darkModeDesc")}>
        <SetToggle
          label={t("settings.darkMode")}
          checked={theme === "dark"}
          onChange={(v) => setTheme(v ? "dark" : "light")}
        />
      </SetCard>

      <SetCard title={t("settings.language")} description={t("settings.languageDesc")}>
        <select
          aria-label={t("settings.language")}
          value={i18n.language}
          onChange={(e) => {
            i18n.changeLanguage(e.target.value).catch((err: unknown) => {
              console.error("Language change failed:", err);
            });
          }}
          className="cursor-pointer px-2.5 py-1.5"
          style={{
            borderRadius: "var(--radius-sm-token)",
            border: "1px solid var(--border-strong)",
            background: "var(--bg-2)",
            color: "var(--fg)",
            fontSize: 13,
          }}
        >
          <option value="ja">{t("settings.languageJapanese")}</option>
          <option value="en">{t("settings.languageEnglish")}</option>
        </select>
      </SetCard>
    </>
  );
}
