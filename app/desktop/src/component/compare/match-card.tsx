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
      className="block w-full rounded-[8px] px-[11px] py-2.5 text-left leading-[normal]"
      style={{
        background: active ? "var(--match-soft)" : "var(--bg-2)",
        border: `1px solid ${active ? "var(--match)" : "var(--border)"}`,
      }}
    >
      <span className="flex items-center justify-between gap-2" style={{ color: "var(--match)" }}>
        <span className="inline-flex items-center gap-[7px] font-bold text-[11px]">
          <Check className="h-3.5 w-3.5" aria-hidden="true" />
          {t("inspector.countMatch")}
        </span>
        <span className="mono font-bold text-[11px]">OK</span>
      </span>
      <span
        className="mt-1.5 block break-words font-semibold text-[12.5px]"
        style={{ color: "var(--fg)" }}
      >
        {name}
      </span>
    </button>
  );
}
