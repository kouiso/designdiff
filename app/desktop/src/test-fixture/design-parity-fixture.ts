// デザインの Workspace 案 (Aozora Bank の比較画面) と同じ中身を、製品の store へ入れる。
// 文言・件数・点数・課題の行は Drive の「DesignDiff – FigDiff Redesign.html」から写した。
import type { DiffIssue, DiffVerdict, Project, RegionScore } from "@figdiff/shared";

import { compareImages, type DesktopCompareResult } from "@/service/image-compare";
import { useCompareStore } from "@/store/compare-store";
import { pageResultKey, type SourceResults, usePageResultStore } from "@/store/page-result-store";
import { useProjectListStore } from "@/store/project-list-store";
import { useTabStore } from "@/store/tab-store";

const TIMESTAMP = "2026-01-01T00:00:00.000Z";

const FRAMES: { id: string; name: string; verdict: DiffVerdict; issues: number }[] = [
  { id: "f1", name: "残高ホーム", verdict: "inconclusive", issues: 5 },
  { id: "f2", name: "送金先を選択", verdict: "pass", issues: 1 },
  { id: "f3", name: "金額入力", verdict: "pass", issues: 2 },
  { id: "f4", name: "確認モーダル", verdict: "fail", issues: 7 },
  { id: "f5", name: "完了", verdict: "pass", issues: 0 },
];

const OTHER_PROJECTS: { id: string; name: string; score: number; verdict: DiffVerdict }[] = [
  { id: "p2", name: "Muji Pay チェックアウト", score: 78, verdict: "inconclusive" },
  { id: "p3", name: "Sakura 物流ダッシュボード", score: 91, verdict: "pass" },
  { id: "p4", name: "Yamato 配送トラッキング", score: 54, verdict: "fail" },
  { id: "p5", name: "Kyoto Travel ランディング", score: 88, verdict: "pass" },
];

const PROJECT: Project = {
  id: "p1",
  name: "Aozora Bank — モバイル送金",
  implementationUrl: "http://localhost:3000/transfer",
  pages: FRAMES.map((frame) => ({
    id: frame.id,
    name: frame.name,
    path: `/${frame.id}`,
    designSources: [],
  })),
  createdAt: TIMESTAMP,
  updatedAt: TIMESTAMP,
};

export const PARITY_PROJECT = PROJECT;

export const PARITY_SUMMARIES = [PROJECT, ...OTHER_PROJECTS].map((project) => ({
  id: project.id,
  name: project.name,
  implementationUrl: PROJECT.implementationUrl,
  pageCount: "pages" in project ? project.pages.length : 1,
  updatedAt: TIMESTAMP,
}));

// デザインは 320x660 の画面を 0.72 倍で置く。課題の枠はこのキャンバスの座標。
const SCREEN = { width: 320, height: 660 };
const CANVAS = { width: 230, height: 475 };

const inCanvas = (x: number, y: number, w: number, h: number) => ({
  x: Math.round((x / 100) * CANVAS.width),
  y: Math.round((y / 100) * CANVAS.height),
  w: Math.round((w / 100) * CANVAS.width),
  h: Math.round((h / 100) * CANVAS.height),
});

function drawScreen(build: boolean, ratio: number): string {
  const canvas = document.createElement("canvas");
  canvas.width = SCREEN.width * ratio;
  canvas.height = SCREEN.height * ratio;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("canvas 2d context is unavailable");
  context.scale(ratio, ratio);
  // 座標と字の基線は、デザインの HTML の画面を 320x660 に直して測った値。
  context.textBaseline = "alphabetic";

  const box = (x: number, y: number, w: number, h: number, r: number, fill: string) => {
    context.fillStyle = fill;
    context.beginPath();
    context.roundRect(x, y, w, h, r);
    context.fill();
  };
  const text = (
    value: string,
    x: number,
    y: number,
    size: number,
    weight: number,
    color: string,
    {
      align = "left",
      mono = false,
      spacing = 0,
    }: { align?: CanvasTextAlign; mono?: boolean; spacing?: number } = {},
  ) => {
    const family = mono
      ? "'JetBrains Mono Variable', monospace"
      : "'Hanken Grotesk Variable', 'Noto Sans JP Variable', sans-serif";
    context.font = `${weight} ${size}px ${family}`;
    context.fillStyle = color;
    context.textAlign = align;
    context.letterSpacing = `${spacing}px`;
    context.fillText(value, x, y);
  };

  box(0, 0, SCREEN.width, SCREEN.height, 26, "#0E1116");
  text("9:41", 22, 26, 12, 700, "#fff", { mono: true, spacing: -0.12 });
  text("•••", 263.5, 26, 12, 700, "#fff");
  text("▾", 281.4, 26, 12, 700, "#fff");
  text("▮", 291.4, 26, 12, 700, "#fff");
  text("おはよう、Kenji", 22, 66.5, 13, 400, "#8A93A6");
  text("残高ホーム", 22, 102, 25, build ? 600 : 700, "#fff", { spacing: -0.5 });

  const gradient = context.createLinearGradient(53.5, 95.5, 266.5, 308.5);
  gradient.addColorStop(0, "#3B5BDB");
  gradient.addColorStop(1, "#5C3BDB");
  context.fillStyle = gradient;
  context.beginPath();
  context.roundRect(22, 126, 276, 152, 20);
  context.fill();
  text("利用可能残高", 42, 158, 12, 400, "rgba(255,255,255,.8)");
  text("¥482,300", 42, 199.5, 30, 700, "#fff", { mono: true, spacing: -0.3 });
  if (!build) {
    box(191.6, 185, 43.2, 18, 8, "rgba(255,255,255,.22)");
    text("+2.4%", 213.2, 198, 11, 700, "#fff", { align: "center" });
  }
  ["送金", "請求", "チャージ"].forEach((label, index) => {
    const x = 42 + index * 82;
    box(x, 225, 72, 35, 11, "rgba(255,255,255,.16)");
    text(label, x + 36, 247.5, 12, 700, "#fff", { align: "center" });
  });

  // 実装側はカード下の余白が 8px 広い。
  const shift = build ? 8 : 0;
  text("最近の取引", 22, 317.5 + shift, 13, 700, "#B7BECC");
  const rows = [
    ["Starbucks Coffee", "−¥680", "#E8743B"],
    ["給与 振込", "+¥320,000", "#2FB67C"],
    ["Amazon.co.jp", "−¥4,280", "#E84B6B"],
  ] as const;
  rows.forEach(([name, amount, color], index) => {
    const y = 332 + shift + index * 70;
    box(22, y, 276, 60, 16, "#161A22");
    box(36, y + 12, 36, 36, 12, color);
    text(name, 84, y + 27.5, 13.5, 600, "#fff");
    text("今日", 84, y + 43.5, 11, 400, "#7C8696");
    const amountColor = amount.startsWith("+") ? "#3FD08A" : "#fff";
    text(amount, 284, y + 34.5, 13, 700, amountColor, {
      align: "right",
      mono: true,
      spacing: -0.13,
    });
  });

  box(22, 584, 276, 50, build ? 14 : 16, build ? "#4C6EF5" : "#3B5BDB");
  text("新しい送金を作成", 160, 614, 15, 700, "#fff", { align: "center" });
  return canvas.toDataURL("image/png");
}

const ISSUES: DiffIssue[] = [
  {
    regionId: "d1",
    bbox: inCanvas(6, 80.5, 88, 8.2),
    kind: "color",
    severity: "critical",
    figmaNodeId: "d1",
    evidence: {
      signal: "delta_e_2000",
      value: 6.8,
      threshold: 2,
      expected: "#3B5BDB",
      actual: "#4C6EF5",
    },
  },
  {
    regionId: "d2",
    bbox: inCanvas(6, 38.5, 88, 3.4),
    kind: "position",
    severity: "major",
    figmaNodeId: "d2",
    evidence: {
      signal: "translation_offset",
      value: 8,
      threshold: 2,
      expected: "24px",
      actual: "32px",
    },
  },
  {
    regionId: "d3",
    bbox: inCanvas(6, 9.5, 60, 5.5),
    kind: "typography",
    severity: "major",
    figmaNodeId: "d3",
    evidence: { signal: "fontWeight", value: -100, threshold: 0, expected: "700", actual: "600" },
  },
  {
    regionId: "d4",
    bbox: inCanvas(60, 23.5, 30, 7),
    kind: "missing",
    severity: "critical",
    figmaNodeId: "d4",
    evidence: {
      signal: "presence",
      value: 1,
      threshold: 0,
      expected: "badge",
      actual: "—",
    },
  },
];

const NODE_NAMES: Record<string, string> = {
  d1: "プライマリボタンの背景色",
  d2: "カード下マージン",
  d3: "見出しフォントウェイト",
  d4: "「+2.4%」増減バッジが欠落",
  d5: "取引リストの角丸",
};

const region = (regionId: string, bbox: RegionScore["bbox"], scope: RegionScore["scope"]) => ({
  regionId,
  figmaNodeId: regionId,
  scope,
  bbox,
  structure: 0.95,
  color: 1.2,
  shape: 0,
  layout: 0,
});

function buildResult(): DesktopCompareResult {
  return {
    comparisonId: "design-parity",
    matchRate: 78,
    diffPixelCount: 4200,
    totalPixelCount: CANVAS.width * CANVAS.height,
    suggestion: "compare.suggestionMinor",
    diffImageBase64: "",
    diffRegions: [
      {
        id: 0,
        bounds: { x: 0, y: 0, width: CANVAS.width, height: CANVAS.height },
        diffPixelCount: 4200,
        nearbyNodeIds: Object.keys(NODE_NAMES),
        nearbyNodeNames: Object.values(NODE_NAMES),
      },
    ],
    comparisonGeometry: {
      canvas_width: CANVAS.width,
      canvas_height: CANVAS.height,
      design_original_width: SCREEN.width,
      design_original_height: SCREEN.height,
      screenshot_original_width: SCREEN.width,
      screenshot_original_height: SCREEN.height,
    },
    ignoredRegionIds: [],
    incompatibleIgnoreRegionIds: [],
    legacyIgnoreRegionIds: [],
    diffReport: {
      alignment: {
        translation: { x: 0, y: 0 },
        scale: { x: 1, y: 1 },
        rotation: 0,
        confidence: 1,
        residual: 0,
      },
      regionScores: [
        region("root", inCanvas(0, 0, 100, 100), "root"),
        ...ISSUES.map((issue) => region(issue.regionId, issue.bbox, "section")),
        region("d5", inCanvas(6, 55, 88, 18), "section"),
      ],
      issues: ISSUES,
      aggregateVerdict: "inconclusive",
      rationale: "design parity fixture",
    },
  };
}

function buildPageResults(): Record<string, SourceResults> {
  const results: Record<string, SourceResults> = {};
  for (const frame of FRAMES) {
    results[pageResultKey("p1", frame.id)] = {
      s: { score: 96, verdict: frame.verdict, issueCount: frame.issues },
    };
  }
  for (const project of OTHER_PROJECTS) {
    results[pageResultKey(project.id, "page")] = {
      s: { score: project.score, verdict: project.verdict, issueCount: 0 },
    };
  }
  return results;
}

/** 比較画面を開いた後に呼ぶ。imageRatio は canvas の表示 (素の画素で置く) に合わせるとき指定する。 */
export async function seedDesignParity(
  imageRatio = 2 * (CANVAS.width / SCREEN.width),
): Promise<void> {
  // 画像を描く前に書体を読み込まんと、代わりの書体で描かれる。
  await Promise.all(
    [400, 600, 700].flatMap((weight) => [
      document.fonts.load(`${weight} 12px 'Hanken Grotesk Variable'`, "Aozora"),
      document.fonts.load(`${weight} 12px 'Noto Sans JP Variable'`, "残高ホーム送金請求"),
      document.fonts.load(`${weight} 12px 'JetBrains Mono Variable'`, "¥482,300"),
    ]),
  );

  useProjectListStore.setState({
    projects: PARITY_SUMMARIES,
    currentProject: PROJECT,
    selectedPageId: "f1",
  });
  const tabs = useTabStore.getState();
  tabs.openTab("p2", "Muji Pay チェックアウト");
  tabs.openTab("p1", PROJECT.name);
  useTabStore.setState((state) => ({
    tabs: state.tabs
      .map((tab) =>
        tab.projectId === "p1"
          ? { ...tab, openPageIds: ["f1", "f2", "f3"], activePageId: "f1" }
          : tab,
      )
      .sort((a, b) => (a.projectId ?? "").localeCompare(b.projectId ?? "")),
  }));

  // ツリーの案件の点は、測ったページの平均と最も悪い判定から出る。
  usePageResultStore.setState({ results: buildPageResults() });

  const designImage = drawScreen(false, imageRatio);
  const screenshotImage = drawScreen(true, imageRatio);
  useCompareStore.setState({
    designImage,
    // 実際のアプリはページのデザインを開くと比較先を持つので、ツリーとタブがそのページを指す。
    designTarget: { projectId: PROJECT.id, pageId: "f1", sourceId: "s1", revision: "parity" },
    screenshotImage,
    // ピクセル差分の表示は、実際の比較の出力を使う。
    compareResult: {
      ...buildResult(),
      diffImageBase64: (await compareImages({ designImage, screenshotImage })).diffImageBase64,
    },
    viewMode: "side_by_side",
  });
}
