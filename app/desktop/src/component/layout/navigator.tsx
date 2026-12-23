import { useState } from "react";

import {
  Activity,
  BarChart2,
  Home,
  Layers,
  Moon,
  Plus,
  Search,
  Settings,
  SlidersHorizontal,
  Sun,
} from "lucide-react";
import { useTranslation } from "react-i18next";

import { Logo } from "@/component/layout/logo";
import { ProjectTree } from "@/component/project/project-tree";
import { useSettingStore } from "@/store/setting-store";

import type { Page } from "../../app";
import type { LucideIcon } from "lucide-react";

interface NavigatorProps {
  currentPage: Page;
  onNavigate: (page: Page) => void;
  onCreateProject: () => void;
}

interface NavItem {
  id: Page;
  icon: LucideIcon;
  label: string;
}

function NavButton({
  item,
  active,
  onNavigate,
}: {
  item: NavItem;
  active: boolean;
  onNavigate: (page: Page) => void;
}) {
  const Icon = item.icon;
  return (
    <button
      type="button"
      onClick={() => onNavigate(item.id)}
      aria-current={active ? "page" : undefined}
      className="flex w-full items-center gap-[9px] px-2 py-1 text-left"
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

export function Navigator({ currentPage, onNavigate, onCreateProject }: NavigatorProps) {
  const { t } = useTranslation();
  const theme = useSettingStore((s) => s.theme);
  const setTheme = useSettingStore((s) => s.setTheme);
  const [query, setQuery] = useState("");

  const navItems: NavItem[] = [
    { id: "home", icon: Home, label: t("nav.home") },
    { id: "project", icon: SlidersHorizontal, label: t("nav.project") },
    { id: "compare", icon: BarChart2, label: t("nav.compare") },
    { id: "live_overlay", icon: Layers, label: t("nav.liveOverlay") },
    { id: "convergence", icon: Activity, label: t("nav.convergence") },
  ];
  const settingsItem: NavItem = { id: "settings", icon: Settings, label: t("nav.settings") };
  const activeId: Page = currentPage === "project_view" ? "project" : currentPage;
  const ThemeIcon = theme === "dark" ? Sun : Moon;

  return (
    <aside
      data-testid="navigator"
      className="flex w-[200px] shrink-0 flex-col lg:w-[250px]"
      style={{ borderRight: "1px solid var(--border)", background: "var(--surface)" }}
    >
      <div
        className="flex h-[46px] shrink-0 items-center px-3.5"
        style={{ borderBottom: "1px solid var(--border)" }}
      >
        <button type="button" onClick={() => onNavigate("home")} className="flex items-center">
          <Logo size={22} variant="full" />
        </button>
      </div>

      <div className="flex shrink-0 items-center gap-1.5 px-2.5 pt-2.5 pb-1.5">
        <div className="relative min-w-0 flex-1">
          <Search
            size={13}
            aria-hidden="true"
            className="absolute top-1/2 left-[9px] -translate-y-1/2"
            style={{ color: "var(--faint-fg)" }}
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("navigator.search")}
            aria-label={t("navigator.search")}
            className="w-full py-1.5 pr-2 pl-7"
            style={{
              background: "var(--bg-2)",
              border: "1px solid var(--border)",
              borderRadius: 6,
              color: "var(--fg)",
              fontSize: 12.5,
            }}
          />
        </div>
        <button
          type="button"
          className="fd-icon-btn shrink-0"
          onClick={onCreateProject}
          aria-label={t("navigator.newProject")}
          title={t("navigator.newProject")}
          style={{ width: 28, height: 28, border: "1px solid var(--border)" }}
        >
          <Plus size={14} />
        </button>
      </div>

      <div className="scroll min-h-0 flex-1 overflow-auto px-2 py-1">
        <ProjectTree query={query} currentPage={currentPage} onNavigate={onNavigate} />
      </div>

      <div className="shrink-0 px-2 py-1.5" style={{ borderTop: "1px solid var(--border)" }}>
        <div className="mb-1 flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onNavigate("compare")}
            className="fd-btn primary min-w-0 flex-1 justify-center"
            style={{ padding: "4px 10px", fontSize: 12.5 }}
          >
            <Plus size={13} aria-hidden="true" />
            {t("header.newCompare", "新規比較")}
          </button>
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
        </div>
        <nav aria-label="Main navigation">
          {navItems.map((item) => (
            <NavButton
              key={item.id}
              item={item}
              active={activeId === item.id}
              onNavigate={onNavigate}
            />
          ))}
          <div className="mt-1 pt-1" style={{ borderTop: "1px solid var(--border)" }}>
            <NavButton
              item={settingsItem}
              active={activeId === "settings"}
              onNavigate={onNavigate}
            />
          </div>
        </nav>
      </div>
    </aside>
  );
}
