import { Logo } from "@/component/layout/logo";
import {
  NavButton,
  NewCompareButton,
  ThemeToggle,
  useNavItems,
} from "@/component/layout/nav-control";

import type { NavTarget } from "../../app";

// ネイティブビューの幅は実装ページの表示幅そのもの。左の欄を置くと
// ブレークポイントと実測の差分が変わるので、ライブオーバーレイでは上に出す。
export function OverlayTopBar({ onNavigate }: { onNavigate: (page: NavTarget) => void }) {
  const { navItems, settingsItem, activeId } = useNavItems("live_overlay");

  return (
    <header
      data-testid="overlay-top-bar"
      className="flex shrink-0 flex-wrap items-center gap-2 px-3 py-1"
      style={{ borderBottom: "1px solid var(--border)", background: "var(--surface)" }}
    >
      <button type="button" onClick={() => onNavigate("home")} className="flex items-center">
        <Logo size={20} />
      </button>
      <nav aria-label="Main navigation" className="flex min-w-0 flex-1 flex-wrap items-center">
        {[...navItems, settingsItem].map((item) => (
          <NavButton
            key={item.id}
            item={item}
            active={activeId === item.id}
            onNavigate={onNavigate}
            className="whitespace-nowrap"
          />
        ))}
      </nav>
      <ThemeToggle />
      <NewCompareButton onNavigate={onNavigate} />
    </header>
  );
}
