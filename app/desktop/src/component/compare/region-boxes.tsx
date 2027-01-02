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

/** 比較キャンバスの座標で表した、枠が見える範囲。 */
export interface VisibleArea {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const overlaps = ({ bbox }: RegionBox, { left, top, right, bottom }: VisibleArea): boolean =>
  bbox.x < right && bbox.x + bbox.w > left && bbox.y < bottom && bbox.y + bbox.h > top;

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

/** 選んだ枠の値の札。枠の左上の角の上に出す。 */
function ValueTag({ box }: { box: RegionBox }) {
  return (
    <span
      aria-hidden="true"
      data-testid="region-label"
      className="absolute -top-2 -left-0.5 -translate-y-full whitespace-nowrap px-1.5 py-0.5 font-extrabold text-[10px] leading-[normal]"
      style={{
        background: TONE_STYLE[box.tone].color,
        color: "#fff",
        borderRadius: "var(--radius-sm-token)",
      }}
    >
      {box.value}
    </span>
  );
}

function BoxButton({
  box,
  canvas,
  active,
  showTag,
  stackOrder,
  dimmed,
  onPick,
}: {
  box: RegionBox;
  canvas: Size;
  active: boolean;
  showTag: boolean;
  stackOrder: number;
  dimmed: boolean;
  onPick: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const tone = TONE_STYLE[box.tone];
  return (
    <button
      type="button"
      data-testid="region-box"
      data-pan-into-view=""
      data-tone={box.tone}
      aria-label={box.name}
      aria-pressed={active}
      onClick={onPick}
      // 画像の端で切る表示でも焦点の位置が分かるように、焦点の線は内側に引く。
      className="pointer-events-auto absolute p-0 focus-visible:outline-2 focus-visible:outline-[var(--cobalt)] focus-visible:-outline-offset-4"
      style={{
        left: percent(box.bbox.x, canvas.width),
        top: percent(box.bbox.y, canvas.height),
        width: percent(box.bbox.w, canvas.width),
        height: percent(box.bbox.h, canvas.height),
        border: `2px solid ${tone.color}`,
        borderRadius: 7,
        background: dimmed ? "transparent" : tone.soft,
        opacity: dimmed ? 0.34 : 1,
        boxShadow: active ? `0 0 0 4px ${tone.soft}` : "none",
        zIndex: stackOrder,
      }}
    >
      {active && showTag && <ValueTag box={box} />}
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
  visibleArea,
  showTag = true,
  dimInactive = false,
}: {
  result: DesktopCompareResult;
  activeKey: string | null;
  onSelect: (key: string) => void;
  style?: CSSProperties;
  /** 渡すと、範囲の外に隠れる枠は作らない。見えないボタンがキーボードの移動先に残るため。 */
  visibleArea?: VisibleArea;
  /** 枠を切り取って出す側は false にして、札を ActiveRegionTag で外に出す。 */
  showTag?: boolean;
  /** 差分表示は下地が暗いので、選んでいない枠を薄くして選んだ枠を目立たせる。 */
  dimInactive?: boolean;
}) {
  const canvas = {
    width: result.comparisonGeometry.canvas_width,
    height: result.comparisonGeometry.canvas_height,
  };
  // 一致した領域は画面全体を埋めることがあるので、選んだものだけ枠を出す。
  const shownBoxes = listRegionBoxes(result).filter(
    (box) =>
      (box.tone !== "match" || box.key === activeKey) &&
      (!visibleArea || overlaps(box, visibleArea)),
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
          showTag={showTag}
          stackOrder={byAreaDesc.indexOf(box) + 1}
          dimmed={dimInactive && box.key !== activeKey}
          onPick={(event) => handlePick(box, event)}
        />
      ))}
    </div>
  );
}

/**
 * 選んだ枠の札だけの層。枠を切り取る範囲の外へ置き、札が欠けないようにする。
 * 枠が一部だけ見える時は、見えている部分の角に出す。
 */
export function ActiveRegionTag({
  result,
  activeKey,
  visibleArea,
  style,
}: {
  result: DesktopCompareResult;
  activeKey: string | null;
  visibleArea: VisibleArea;
  style?: CSSProperties;
}) {
  const box = listRegionBoxes(result).find(
    (candidate) => candidate.key === activeKey && overlaps(candidate, visibleArea),
  );
  if (!box) return null;
  const { canvas_width: width, canvas_height: height } = result.comparisonGeometry;

  return (
    <div className="pointer-events-none absolute inset-0" style={style}>
      <span
        className="absolute"
        style={{
          left: percent(Math.max(box.bbox.x, visibleArea.left), width),
          top: percent(Math.max(box.bbox.y, visibleArea.top), height),
        }}
      >
        <ValueTag box={box} />
      </span>
    </div>
  );
}
