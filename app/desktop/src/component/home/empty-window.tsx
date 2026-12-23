import { Plus } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import { Logo } from "@/component/layout/logo";

export function EmptyWindow({ onOpenProject }: { onOpenProject: () => void }) {
  const { t } = useTranslation();
  return (
    <section
      data-testid="empty-window"
      className="flex h-full flex-col items-center justify-center gap-[18px] tracking-normal"
      style={{ lineHeight: "normal", background: "var(--bg)", color: "var(--muted-fg)" }}
    >
      <div className="flex opacity-50">
        <Logo size={34} variant="mark" />
      </div>
      <div className="text-center">
        <h1 style={{ fontWeight: 700, fontSize: 16, color: "var(--fg)" }}>
          {t("emptyWindow.title")}
        </h1>
        <p className="mt-1" style={{ fontSize: 13.5 }}>
          <Trans i18nKey="emptyWindow.hint" components={{ b: <b /> }} />
        </p>
      </div>
      <button type="button" className="fd-btn primary" onClick={onOpenProject}>
        <Plus size={16} aria-hidden="true" />
        {t("emptyWindow.open")}
      </button>
    </section>
  );
}
