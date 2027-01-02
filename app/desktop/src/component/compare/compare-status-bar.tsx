import { useTranslation } from "react-i18next";

import type { DesktopCompareResult } from "@/service/image-compare";
import { useCompareStore } from "@/store/compare-store";
import { useSettingStore } from "@/store/setting-store";

import { getVerdict, TONE_COLOR, VERDICT_TONE } from "./compare-score";

/** キャンバス下端の状態バー。左に寸法としきい値、右に一致率。 */
export function CompareStatusBar({ compareResult }: { compareResult: DesktopCompareResult }) {
  const { t } = useTranslation();
  // 比較の後で設定を変えても、表示中の結果を出した時の値を見せ続ける。
  const usedThreshold = useCompareStore((s) => s.currentComparison?.conditions.threshold);
  const settingThreshold = useSettingStore((s) => s.defaultThreshold);
  const geometry = compareResult.comparisonGeometry;
  const color = TONE_COLOR[VERDICT_TONE[getVerdict(compareResult)]];
  const matchRate = Math.round(compareResult.matchRate * 10) / 10;

  return (
    <div
      className="mono flex h-7 shrink-0 items-center justify-between gap-3 px-3.5 text-[11.5px] leading-[normal]"
      style={{
        borderTop: "1px solid var(--border)",
        background: "var(--surface)",
        color: "var(--muted-fg)",
      }}
      data-testid="compare-status-bar"
    >
      <span className="flex items-center gap-3">
        {geometry ? (
          <span data-testid="status-dimensions">
            {geometry.design_original_width} × {geometry.design_original_height}
          </span>
        ) : null}
        <span data-testid="status-threshold">
          {t("inspector.statusThreshold", {
            value: `${((usedThreshold ?? settingThreshold) * 100).toFixed(1)}%`,
          })}
        </span>
      </span>
      <span
        className="inline-flex items-center gap-1.5 font-bold"
        style={{ color }}
        data-testid="status-match"
      >
        <span
          aria-hidden="true"
          className="inline-block h-1.5 w-1.5 rounded-full"
          data-testid="status-match-dot"
          style={{ background: color }}
        />
        {t("inspector.statusMatch", { value: matchRate })}
      </span>
    </div>
  );
}
