import { Check } from "lucide-react";
import { useTranslation } from "react-i18next";

import { spaceActivatedButtonProps } from "./keep-space-for-pan";

interface MatchCardProps {
  name: string;
  active: boolean;
  onSelect: () => void;
}

export function MatchCard({ name, active, onSelect }: MatchCardProps) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      data-testid="match-card"
      aria-pressed={active}
      {...spaceActivatedButtonProps}
      onClick={onSelect}
      className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-sm-token)] px-3 py-2 text-left"
      style={{
        background: active ? "var(--match-soft)" : "var(--bg-2)",
        border: `1px solid ${active ? "var(--match)" : "var(--border)"}`,
      }}
    >
      <span
        className="inline-flex min-w-0 items-center gap-1.5 text-xs"
        style={{ color: "var(--match)" }}
      >
        <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="font-semibold">{t("inspector.countMatch")}</span>
        <span className="break-words font-bold text-sm" style={{ color: "var(--match)" }}>
          {name}
        </span>
      </span>
      <span className="mono font-semibold text-xs" style={{ color: "var(--match)" }}>
        OK
      </span>
    </button>
  );
}
