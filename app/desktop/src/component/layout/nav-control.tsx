import {
  Activity,
  BarChart2,
  Home,
  Layers,
  Moon,
  Plus,
  Settings,
  SlidersHorizontal,
  Sun,
} from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/lib/util";
import { useSettingStore } from "@/store/setting-store";

import type { NavTarget, Page } from "../../app";
import type { LucideIcon } from "lucide-react";

export interface NavItem {
  id: NavTarget;
  icon: LucideIcon;
  label: string;
}

// 左の欄と上の帯で、同じ移動先を同じ並びで出す。
export function useNavItems(currentPage: Page) {
  const { t } = useTranslation();
  const navItems: NavItem[] = [
    { id: "home", icon: Home, label: t("nav.home") },
    { id: "project", icon: SlidersHorizontal, label: t("nav.project") },
    { id: "compare", icon: BarChart2, label: t("nav.compare") },
    { id: "live_overlay", icon: Layers, label: t("nav.liveOverlay") },
    { id: "convergence", icon: Activity, label: t("nav.convergence") },
  ];
  const settingsItem: NavItem = { id: "settings", icon: Settings, label: t("nav.settings") };
  const activeId: Page = currentPage === "project_view" ? "project" : currentPage;
  return { navItems, settingsItem, activeId };
}

export function NavButton({
  item,
  active,
  onNavigate,
  className,
}: {
  item: NavItem;
  active: boolean;
  onNavigate: (page: NavTarget) => void;
  className?: string;
}) {
  const Icon = item.icon;
  return (
    <button
      type="button"
      onClick={() => onNavigate(item.id)}
      aria-current={active ? "page" : undefined}
      className={cn("flex items-center gap-[9px] px-2 py-1 text-left", className)}
      style={{
        borderRadius: "var(--radius-sm-token)",
        background: active ? "var(--surface-2)" : "transparent",
        color: active ? "var(--fg)" : "var(--muted-fg)",
        fontSize: 12.5,
        fontWeight: 600,
      }}
      onMouseEnter={(e) => {
        if (!active) {
          e.currentTarget.style.color = "var(--fg-2)";
          e.currentTarget.style.background = "var(--surface-2)";
        }
      }}
      onMouseLeave={(e) => {
        if (!active) {
          e.currentTarget.style.color = "var(--muted-fg)";
          e.currentTarget.style.background = "transparent";
        }
      }}
    >
      <Icon size={14} aria-hidden="true" />
      {item.label}
    </button>
  );
}

export function NewCompareButton({
  onNavigate,
  className,
}: {
  onNavigate: (page: Page) => void;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={() => onNavigate("compare")}
      className={cn("fd-btn primary justify-center", className)}
      style={{ padding: "4px 10px", fontSize: 12.5 }}
    >
      <Plus size={13} aria-hidden="true" />
      {t("header.newCompare", "新規比較")}
    </button>
  );
}

export function ThemeToggle() {
  const { t } = useTranslation();
  const theme = useSettingStore((s) => s.theme);
  const setTheme = useSettingStore((s) => s.setTheme);
  const ThemeIcon = theme === "dark" ? Sun : Moon;
  return (
    <button
      type="button"
      onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
      aria-label={t("settings.toggleTheme")}
      className="fd-icon-btn shrink-0"
      title={theme === "dark" ? "ライトモード" : "ダークモード"}
      style={{ width: 28, height: 28 }}
    >
      <ThemeIcon size={15} />
    </button>
  );
}
