import type { CSSProperties, MouseEvent } from "react";

import type { DesktopCompareResult } from "@/service/image-compare";

import {
  issueKey,
  listMatchedRegions,
  matchKey,
  resolveIssueName,
  resolveRegionName,
} from "./issue-summary";
import { formatIssueDelta } from "./issue-value-format";

type Tone = "diff" | "warn" | "match";

const TONE_STYLE: Record<Tone, { color: string; soft: string }> = {
  diff: { color: "var(--diff)", soft: "var(--diff-soft)" },
  warn: { color: "var(--warn)", soft: "var(--warn-soft)" },
  match: { color: "var(--match)", soft: "var(--match-soft)" },
};

interface RegionBox {
  key: string;
  name: string;
  value: string;
  tone: Tone;
  bbox: { x: number; y: number; w: number; h: number };
}

interface Size {
  width: number;
  height: number;
}

function listRegionBoxes(result: DesktopCompareResult): RegionBox[] {
  const report = result.diffReport;
  if (!report) return [];
  const issues: RegionBox[] = report.issues.map((issue, index) => ({
    key: issueKey(index),
    name: resolveIssueName(issue, result.diffRegions),
    value: formatIssueDelta(issue),
    tone: issue.severity === "critical" ? "diff" : "warn",
    bbox: issue.bbox,
  }));
  const matched: RegionBox[] = listMatchedRegions(report).map((region) => ({
    key: matchKey(region.regionId),
    name: resolveRegionName(region, result.diffRegions),
    value: "OK",
    tone: "match",
    bbox: region.bbox,
  }));
  return [...issues, ...matched];
}

const percent = (value: number, total: number): string => `${(value / total) * 100}%`;

const area = (box: RegionBox): number => box.bbox.w * box.bbox.h;

const contains = ({ bbox }: RegionBox, x: number, y: number): boolean =>
  x >= bbox.x && x <= bbox.x + bbox.w && y >= bbox.y && y <= bbox.y + bbox.h;

/**
 * 押した点に重なる枠を小さい順に巡る。全面の位置ずれや、同じ領域の色と位置の課題は
 * 枠が覆い合うので、前面の1つだけを返すと残りを画像の上から選べない。
 */
function pickBox(
  boxes: RegionBox[],
  clicked: RegionBox,
  point: { x: number; y: number },
  activeKey: string | null,
): string {
  const hits = boxes
    .filter((box) => contains(box, point.x, point.y))
    .sort((a, b) => area(a) - area(b));
  const current = hits.findIndex((box) => box.key === activeKey);
  const next = current === -1 ? hits[0] : hits[(current + 1) % hits.length];
  return next?.key ?? clicked.key;
}

function BoxButton({
  box,
  canvas,
  active,
  stackOrder,
  onPick,
}: {
  box: RegionBox;
  canvas: Size;
  active: boolean;
  stackOrder: number;
  onPick: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const tone = TONE_STYLE[box.tone];
  return (
    <button
      type="button"
      data-testid="region-box"
      data-tone={box.tone}
      aria-label={box.name}
      aria-pressed={active}
      onClick={onPick}
      className="pointer-events-auto absolute p-0"
      style={{
        left: percent(box.bbox.x, canvas.width),
        top: percent(box.bbox.y, canvas.height),
        width: percent(box.bbox.w, canvas.width),
        height: percent(box.bbox.h, canvas.height),
        border: `2px solid ${tone.color}`,
        borderRadius: 7,
        background: tone.soft,
        boxShadow: active ? `0 0 0 4px ${tone.soft}` : "none",
        zIndex: stackOrder,
      }}
    >
      {active && (
        <span
          aria-hidden="true"
          className="absolute -top-2 -left-0.5 -translate-y-full whitespace-nowrap px-1.5 py-0.5 font-extrabold text-[10px]"
          style={{ background: tone.color, color: "#fff", borderRadius: 5 }}
        >
          {box.value}
        </span>
      )}
    </button>
  );
}

/**
 * 比較キャンバスの座標で出た領域を、画像の上に重ねる。
 * 置き場所 (style で指定しなければ親の全面) が、比較キャンバスの全体にあたる。
 */
export function RegionBoxLayer({
  result,
  activeKey,
  onSelect,
  style,
}: {
  result: DesktopCompareResult;
  activeKey: string | null;
  onSelect: (key: string) => void;
  style?: CSSProperties;
}) {
  const canvas = {
    width: result.comparisonGeometry.canvas_width,
    height: result.comparisonGeometry.canvas_height,
  };
  // 一致した領域は画面全体を埋めることがあるので、選んだものだけ枠を出す。
  const shownBoxes = listRegionBoxes(result).filter(
    (box) => box.tone !== "match" || box.key === activeKey,
  );
  // 小さい枠ほど前面に置き、大きい枠に隠れないようにする。
  const byAreaDesc = [...shownBoxes].sort((a, b) => area(b) - area(a));

  const handlePick = (clicked: RegionBox, event: MouseEvent<HTMLButtonElement>) => {
    const bounds = event.currentTarget.parentElement?.getBoundingClientRect();
    // キーボードで押した場合は座標が無いので、焦点のある枠そのものを選ぶ。
    if (event.detail === 0 || !bounds || bounds.width === 0 || bounds.height === 0) {
      onSelect(clicked.key);
      return;
    }
    const point = {
      x: ((event.clientX - bounds.left) / bounds.width) * canvas.width,
      y: ((event.clientY - bounds.top) / bounds.height) * canvas.height,
    };
    onSelect(pickBox(shownBoxes, clicked, point, activeKey));
  };

  return (
    <div className="pointer-events-none absolute inset-0" style={style}>
      {shownBoxes.map((box) => (
        <BoxButton
          key={box.key}
          box={box}
          canvas={canvas}
          active={box.key === activeKey}
          stackOrder={byAreaDesc.indexOf(box) + 1}
          onPick={(event) => handlePick(box, event)}
        />
      ))}
    </div>
  );
}
