import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, type Locator, type Page, test } from "@playwright/test";

import {
  installFakeElectronApi,
  openFixtureProject,
  runFixtureComparison,
} from "./project-tree-fixture";

// 証跡の更新は ISSUE_445_EVIDENCE=1 のときだけ docs/ に書く。通常実行では追跡ファイルを汚さない。
const EVIDENCE_DIR = process.env.ISSUE_445_EVIDENCE
  ? resolve(dirname(fileURLToPath(import.meta.url)), "../../../docs/evidence/issue-445")
  : resolve(dirname(fileURLToPath(import.meta.url)), "../test-results/issue-445");

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: "ja-JP" });

const shot = (page: Page, name: string) =>
  page.screenshot({ path: resolve(EVIDENCE_DIR, `${name}.png`), animations: "disabled" });

test.beforeEach(async ({ page }) => {
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  await installFakeElectronApi(page);
  await openFixtureProject(page);
});

test("実際の比較結果がツリー・ページタブ・ページ画面に同じ値で出る", async ({ page }) => {
  await runFixtureComparison(page);

  const inspector = page.getByTestId("compare-inspector");
  const score = await inspector.getByTestId("inspector-score-value").innerText();
  const issueCount = await inspector.getByTestId("issue-card").count();
  expect(issueCount).toBeGreaterThan(0);

  const navigator = page.getByTestId("navigator");
  const projectRow = navigator.getByRole("button", { name: /^サンプル案件/ });
  const topRow = navigator.getByRole("button", { name: /^トップ/ });
  await expect(projectRow).toContainText(score);
  await expect(projectRow).toContainText("3ページ中1ページを計測");
  await expect(topRow).toContainText(`課題 ${issueCount}件`);
  await expect(topRow).toHaveAttribute("aria-current", "true");
  const tabs = page.getByTestId("page-tab-strip");
  await expect(tabs.getByRole("button", { name: "トップ", exact: true })).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(tabs.getByTestId("view-mode-group")).toBeVisible();

  // 広い窓では、キャンバスに浮く操作が1行に並ぶ。
  const change = await page.getByRole("button", { name: "変更", exact: true }).boundingBox();
  const run = await page.getByRole("button", { name: "差分を検出", exact: true }).boundingBox();
  expect(Math.abs((change?.y ?? 0) - (run?.y ?? 0))).toBeLessThan(20);

  await shot(page, "tree-compare-after");
  await page.getByLabel("テーマ切替").click();
  await shot(page, "tree-compare-after-light");
  await page.getByLabel("テーマ切替").click();

  const header = page.getByTestId("page-header");
  await navigator.getByRole("button", { name: /^料金/ }).click();
  await expect(header.getByRole("img", { name: "未実行" })).toBeVisible();
  await tabs.getByRole("button", { name: "トップ", exact: true }).click();
  await expect(header.getByRole("img", { name: score, exact: true })).toBeVisible();
  await expect(projectRow).toContainText(score);
  await shot(page, "tree-project-after");
});

for (const width of [860, 1280]) {
  test(`幅 ${width}px でもナビゲーターの右に内容が収まる`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await runFixtureComparison(page);

    const nav = await page.getByTestId("navigator").boundingBox();
    expect(nav?.width).toBe(width < 1024 ? 200 : 250);
    for (const target of [
      page.getByTestId("compare-inspector"),
      page.getByTestId("view-mode-group"),
      page.getByRole("button", { name: "差分を検出", exact: true }),
    ]) {
      await expect(target).toBeInViewport();
      const box = await target.boundingBox();
      expect(box?.x).toBeGreaterThanOrEqual(nav?.width ?? width);
      expect((box?.x ?? width) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
    }
    // 目視確認用。証跡ではないので docs/ には書かない。
    await page.screenshot({ path: test.info().outputPath(`narrow-compare-${width}.png`) });
  });
}

test("最小の窓 800x600 でも比較画面は横に切れず、タブと表示切替が見える", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await runFixtureComparison(page);

  // 比較ボタンを押すと中身が縦に流れるので、見え方は先頭へ戻して確かめる。
  await page.getByTestId("view-mode-group").scrollIntoViewIfNeeded();
  const column = page.getByTestId("compare-column");
  // キャンバスは拡大・移動して見る面なので、中身が大きいのは切れとは数えん。
  const overflowing = await column.evaluate((root) =>
    [root, ...root.querySelectorAll<HTMLElement>("div")]
      .filter((element) => !element.closest('[data-testid="compare-canvas-container"]'))
      .filter((element) => element.scrollWidth > element.clientWidth)
      .map((element) => `${element.className} ${element.scrollWidth}>${element.clientWidth}`),
  );
  expect(overflowing).toEqual([]);
  const widths = await page.evaluate(() => [
    document.documentElement.scrollWidth,
    document.documentElement.clientWidth,
  ]);
  expect(widths[0]).toBeLessThanOrEqual(widths[1] ?? 0);
  for (const target of [
    page.getByTestId("page-tab").first(),
    page.getByTestId("view-mode-group"),
    page.getByRole("button", { name: "差分を検出", exact: true }),
  ]) {
    await expect(target).toBeInViewport({ ratio: 1 });
  }
  await page.screenshot({ path: test.info().outputPath("minimum-compare.png") });
});

for (const size of [
  { width: 800, height: 600 },
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
]) {
  test(`${size.width}x${size.height} でも、結果の後の操作とキャンバスのリセットが押せる`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await runFixtureComparison(page);

    // 範囲を指定すると操作の列が座標の分だけ長くなる。
    await page.getByRole("button", { name: "範囲指定の欄を開閉" }).click();
    const crop = page.getByRole("img", { name: "範囲選択キャンバス" });
    await crop.scrollIntoViewIfNeeded();
    const area = await crop.boundingBox();
    if (!area) throw new Error("crop canvas is not visible");
    await page.mouse.move(area.x + 10, area.y + 10);
    await page.mouse.down();
    await page.mouse.move(area.x + 90, area.y + 60, { steps: 5 });
    await page.mouse.up();
    await page.getByRole("button", { name: "範囲指定の欄を開閉" }).click();
    // 範囲を変えると前の結果は消えるので、操作が浮く状態へ比べ直す。
    await page.getByRole("button", { name: "差分を検出", exact: true }).click();
    await page.getByTestId("compare-score-verdict-badge").waitFor();

    for (const mode of ["並べる表示", "透過オーバーレイ"]) {
      await page.getByRole("button", { name: mode, exact: true }).click();
      const view = page.getByTestId(
        mode === "並べる表示" ? "side-by-side-view" : "compare-canvas-container",
      );
      await view.scrollIntoViewIfNeeded();
      const box = await view.boundingBox();
      if (!box) throw new Error("canvas is not visible");
      // 並べる表示は、動かすまでリセットを出さないことがある。
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.keyboard.down("Control");
      await page.mouse.wheel(0, -200);
      await page.keyboard.up("Control");

      // ボタンの中心で一番手前にある要素が、そのボタン自身かを見る。
      for (const name of ["リセット", "変更", "問題を報告", "差分を検出"]) {
        const onTop = await page.getByRole("button", { name, exact: true }).evaluate((button) => {
          button.scrollIntoView({ block: "nearest" });
          const rect = button.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
          return button.contains(hit);
        });
        expect(onTop, `${mode} の「${name}」が覆われている`).toBe(true);
      }
    }
  });
}

const CANVAS_MODES = ["透過オーバーレイ", "分割画面", "ピクセル差分", "デザインのみ", "並べる表示"];

const stageOf = (page: Page, mode: string) =>
  page.getByTestId(mode === "並べる表示" ? "side-by-side-view" : "compare-canvas-container");

const rectOf = async (target: Locator) => {
  const box = await target.boundingBox();
  if (!box) throw new Error("element is not visible");
  return { ...box, bottom: box.y + box.height };
};

// 窓より大きい画像。比較の面が画像の高さに引き伸ばされないかを見る。
async function openWithLargeImages(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.electronAPI.readLocalImage = async (path: string) => {
      const canvas = document.createElement("canvas");
      canvas.width = 1600;
      canvas.height = 3300;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("canvas 2d context is unavailable");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, 1600, 3300);
      context.fillStyle = path.includes("/screen-") ? "#dc2626" : "#2563eb";
      context.fillRect(100, 200, 600, 200);
      return canvas.toDataURL("image/png").replace("data:image/png;base64,", "");
    };
  });
  await openFixtureProject(page);
  await runFixtureComparison(page);
}

for (const size of [
  { width: 800, height: 600 },
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
]) {
  test(`${size.width}x${size.height} で大きい画像を比べても、比較の面は窓に収まる`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await openWithLargeImages(page);

    for (const mode of CANVAS_MODES) {
      await page.getByRole("button", { name: mode, exact: true }).click();
      const stage = await rectOf(stageOf(page, mode));
      expect(stage.height, `${mode} の面の高さ`).toBeLessThanOrEqual(size.height);
      // 右下の倍率の表示が窓の中に残る。
      expect(stage.bottom, `${mode} の面の下端`).toBeLessThanOrEqual(size.height);
    }
  });
}

for (const size of [
  { width: 800, height: 600 },
  { width: 1280, height: 600 },
]) {
  test(`${size.width}x${size.height} で範囲指定の欄を開いても、比較の面はつぶれない`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await openWithLargeImages(page);
    await page.getByRole("button", { name: "範囲指定の欄を開閉" }).click();
    const crop = page.getByRole("img", { name: "範囲選択キャンバス" });
    await expect(crop).toBeVisible();

    for (const mode of CANVAS_MODES) {
      await page.getByRole("button", { name: mode, exact: true }).click();
      const stage = await rectOf(stageOf(page, mode));
      const actions = await rectOf(page.getByTestId("compare-actions"));
      // 操作が面の上に浮く広い窓では、列の下にも画像が見える高さが要る。
      const floating = size.width >= 1280;
      expect(stage.height, `${mode} の面の高さ`).toBeGreaterThanOrEqual(floating ? 240 : 120);
      expect(stage.height, `${mode} の面の高さ`).toBeLessThanOrEqual(size.height);
      if (floating) expect(actions.bottom).toBeLessThanOrEqual(stage.bottom);
      else expect(actions.bottom).toBeLessThanOrEqual(stage.y);
      // 範囲指定の欄は面の下に続き、重ならない。
      expect((await rectOf(crop)).y).toBeGreaterThanOrEqual(stage.bottom);
    }
  });
}

test("範囲指定の欄を開き直しても、大きい画像の同じ場所が同じ範囲になる", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openWithLargeImages(page);
  const toggle = page.getByRole("button", { name: "範囲指定の欄を開閉" });
  const crop = page.getByRole("img", { name: "範囲選択キャンバス" });

  // 画面上の同じ 100x50 を引き、保存された範囲を画像の画素で確かめる。
  const select = async () => {
    await crop.scrollIntoViewIfNeeded();
    await expect.poll(() => crop.evaluate((canvas: HTMLCanvasElement) => canvas.width)).toBe(1600);
    const area = await rectOf(crop);
    await page.mouse.move(area.x + 10, area.y + 10);
    await page.mouse.down();
    await page.mouse.move(area.x + 110, area.y + 60, { steps: 5 });
    await page.mouse.up();
    const text = (await toggle.innerText()).trim();
    const found = /w:(\d+) h:(\d+)/.exec(text);
    const scale = 1600 / area.width;
    expect(Math.abs(Number(found?.[1]) - 100 * scale), text).toBeLessThanOrEqual(2 * scale);
    expect(Math.abs(Number(found?.[2]) - 50 * scale), text).toBeLessThanOrEqual(2 * scale);
  };

  await toggle.click();
  await select();
  await toggle.click();
  await toggle.click();
  await select();
});

test("一覧のカードはキーボードの Space で選べて、マウスで押した後はパンになる", async ({
  page,
}) => {
  await runFixtureComparison(page);
  const cards = page.getByTestId("issue-card");
  const second = cards.nth(1);
  await second.focus();
  await page.keyboard.press("Space");
  await expect(second).toHaveAttribute("aria-pressed", "true");

  await cards.nth(0).click();
  const box = page.getByTestId("region-box").first();
  const before = await rectOf(box);
  const view = await rectOf(page.getByTestId("side-by-side-view"));
  await page.mouse.move(view.x + 20, view.bottom - 20);
  await page.keyboard.down("Space");
  await page.mouse.down();
  await page.mouse.move(view.x + 80, view.bottom - 20, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up("Space");
  expect(Math.round((await rectOf(box)).x - before.x)).toBe(60);
  await expect(cards.nth(0)).toHaveAttribute("aria-pressed", "true");
});

test("長いタブが並んでも、＋のメニューは 800px の窓に収まる", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.addInitScript(() => {
    const api = window.electronAPI;
    const original = api.project.list;
    api.project.list = async () => {
      const list = await original();
      const [first] = list;
      if (!first) return list;
      const names = Array.from({ length: 4 }, (_, i) => `とても長い名前の案件その${i + 1}番目`);
      return [...list, ...names.map((name, i) => ({ ...first, id: `long-${i}`, name }))];
    };
  });
  await page.reload();
  await page.getByRole("button", { name: "ホーム", exact: true }).click();
  await page.getByTestId("navigator").waitFor();
  const trigger = page.getByRole("button", { name: "新しいタブ" });
  for (let i = 1; i <= 4; i++) {
    await trigger.click();
    await page.getByRole("menuitem", { name: new RegExp(`その${i}番目`) }).click();
  }
  await trigger.click();

  const box = await page.getByTestId("open-project-menu").boundingBox();
  expect(box?.x).toBeGreaterThanOrEqual(0);
  expect((box?.x ?? 800) + (box?.width ?? 800)).toBeLessThanOrEqual(800);
});

for (const width of [800, 1440]) {
  test(`ライブオーバーレイは幅 ${width}px の全幅を使い、左の欄を出さない`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 800 ? 600 : 900 });
    await page.getByRole("button", { name: "ライブオーバーレイ", exact: true }).click();

    await expect(page.getByTestId("navigator")).toHaveCount(0);
    const main = await page.locator("main").boundingBox();
    expect(main?.x).toBe(0);
    expect(main?.width).toBe(width);
    const bar = page.getByTestId("overlay-top-bar");
    for (const name of ["ホーム", "収束", "設定", "テーマ切替", "新規比較"]) {
      await expect(bar.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
    }
    if (width === 1440) await shot(page, "tree-overlay-after");
    else await page.screenshot({ path: test.info().outputPath("minimum-overlay.png") });
  });
}
