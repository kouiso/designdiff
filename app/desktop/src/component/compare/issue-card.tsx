import { AlertTriangle, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { DiffIssue } from "@figdiff/shared";

import { formatIssueDelta, formatIssueValue } from "./issue-value-format";
import { spaceActivatedButtonProps } from "./keep-space-for-pan";

interface IssueCardProps {
  issue: DiffIssue;
  name: string;
  active: boolean;
  onSelect: () => void;
}

export function IssueCard({ issue, name, active, onSelect }: IssueCardProps) {
  const { t } = useTranslation();
  const critical = issue.severity === "critical";
  const accent = critical ? "var(--diff)" : "var(--warn)";
  const soft = critical ? "var(--diff-soft)" : "var(--warn-soft)";
  const Icon = critical ? X : AlertTriangle;

  return (
    <button
      type="button"
      data-testid="issue-card"
      data-severity={issue.severity}
      aria-pressed={active}
      {...spaceActivatedButtonProps}
      onClick={onSelect}
      className="block w-full rounded-[8px] px-[11px] py-2.5 text-left leading-[normal]"
      style={{
        background: active ? soft : "var(--bg-2)",
        border: `1px solid ${active ? accent : "var(--border)"}`,
      }}
    >
      <span className="flex items-center justify-between gap-2">
        <span
          className="inline-flex items-center gap-[7px] font-bold text-[11px]"
          style={{ color: accent }}
        >
          <Icon className="h-3.5 w-3.5" aria-hidden="true" />
          {t(`inspector.kind.${issue.kind}`)}
        </span>
        <span
          className="mono font-bold text-[11px]"
          style={{ color: accent }}
          data-testid="issue-card-value"
        >
          {formatIssueDelta(issue)}
        </span>
      </span>
      <span
        className="mt-1.5 block break-words font-semibold text-[12.5px]"
        style={{ color: "var(--fg)" }}
      >
        {name}
      </span>
      <span
        className="mono mt-[5px] flex flex-wrap items-center gap-1.5 text-[11px]"
        style={{ color: "var(--faint-fg)" }}
        data-testid="issue-card-values"
      >
        <span>{formatIssueValue(issue.evidence.expected)}</span>
        <span aria-hidden="true">→</span>
        <span style={{ color: accent }}>{formatIssueValue(issue.evidence.actual)}</span>
      </span>
    </button>
  );
}

/** 選んだ課題の位置と測定値。カードの高さを揃えるため、一覧の下に分けて出す。 */
export function IssueDetail({ issue }: { issue: DiffIssue }) {
  return (
    <p
      className="mono break-words px-1 text-[11px]"
      style={{ color: "var(--muted-fg)" }}
      data-testid="issue-card-meta"
    >
      x:{issue.bbox.x} y:{issue.bbox.y} w:{issue.bbox.w} h:{issue.bbox.h}
      {" · "}
      {issue.evidence.signal}: {formatIssueValue(issue.evidence.value)} /{" "}
      {formatIssueValue(issue.evidence.threshold)}
    </p>
  );
}
