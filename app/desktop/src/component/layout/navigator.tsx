import { useState } from "react";

import { Plus, Search } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Logo } from "@/component/layout/logo";
import {
  NavButton,
  NewCompareButton,
  ThemeToggle,
  useNavItems,
} from "@/component/layout/nav-control";
import { ProjectTree } from "@/component/project/project-tree";

import type { NavTarget, Page } from "../../app";

interface NavigatorProps {
  currentPage: Page;
  onNavigate: (page: NavTarget) => void;
  onCreateProject: () => void;
}

export function Navigator({ currentPage, onNavigate, onCreateProject }: NavigatorProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const { navItems, settingsItem, activeId } = useNavItems(currentPage);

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
            className="w-full py-1.5 pr-2 pl-7 leading-[normal]"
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
          <NewCompareButton onNavigate={onNavigate} className="min-w-0 flex-1" />
          <ThemeToggle />
        </div>
        <nav aria-label="Main navigation">
          {navItems.map((item) => (
            <NavButton
              key={item.id}
              item={item}
              active={activeId === item.id}
              onNavigate={onNavigate}
              className="w-full"
            />
          ))}
          <div className="mt-1 pt-1" style={{ borderTop: "1px solid var(--border)" }}>
            <NavButton
              item={settingsItem}
              active={false}
              onNavigate={onNavigate}
              className="w-full"
            />
          </div>
        </nav>
      </div>
    </aside>
  );
}
