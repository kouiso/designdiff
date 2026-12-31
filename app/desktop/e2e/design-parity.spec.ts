import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, type Page, test } from "@playwright/test";

// デザインの HTML の Workspace 案は、窓の帯より下が 1395x813。製品の窓の帯 (プロジェクトのタブ) を
// 足した大きさで開き、帯より下を撮ると、同じ大きさの絵どうしを比べられる。
const WORKSPACE = { width: 1395, height: 813 };
const TAB_BAR_HEIGHT = 42;

// 証跡の更新は ISSUE_445_EVIDENCE=1 のときだけ docs/ に書く。通常実行では追跡ファイルを汚さない。
const OUT_DIR = process.env.ISSUE_445_EVIDENCE
  ? resolve(dirname(fileURLToPath(import.meta.url)), "../../../docs/evidence/issue-445/parity")
  : resolve(dirname(fileURLToPath(import.meta.url)), "../test-results/parity");
const FIXTURE_PATH = "/src/test-fixture/design-parity-fixture.ts";
const PROJECT_NAME = "Aozora Bank — モバイル送金";

test.use({
  viewport: { width: WORKSPACE.width, height: WORKSPACE.height + TAB_BAR_HEIGHT },
  deviceScaleFactor: 2,
  locale: "ja-JP",
});

async function openCompare(page: Page): Promise<void> {
  await page.addInitScript((name) => {
    const timestamp = "2026-01-01T00:00:00.000Z";
    const project = {
      id: "p1",
      name,
      implementationUrl: "http://localhost:3000/transfer",
      // 比較画面はデザインソースのあるページからしか開けない。画像は後で差し替える。
      pages: [
        {
          id: "f1",
          name: "残高ホーム",
          path: "/f1",
          designSources: [
            { type: "local_image", id: "f1-source", label: "デザイン", filePath: "/f1.png" },
          ],
        },
      ],
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    Object.defineProperty(window, "electronAPI", {
      value: {
        getFigmaToken: async () => null,
        oauth: { status: async () => ({ mode: "none" }) },
        project: {
          list: async () => [{ ...project, pageCount: 1 }],
          load: async () => structuredClone(project),
          save: async () => {},
          delete: async () => {},
        },
        readLocalImage: async () =>
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        ignoreRegion: { list: async () => [] },
        overlay: {
          open: async () => {},
          close: async () => {},
          updateOffset: async () => {},
          onNavigated: () => () => {},
        },
      },
    });
  }, PROJECT_NAME);
  await page.goto("/");
  await page.locator("article", { has: page.locator("h3", { hasText: PROJECT_NAME }) }).click();
  await page.getByRole("button", { name: "Compare" }).click();
}

const seed = (page: Page, imageRatio?: number) =>
  page.evaluate(
    async ({ path, ratio }) => {
      const fixture: typeof import("../src/test-fixture/design-parity-fixture") = await import(
        /* @vite-ignore */ path
      );
      await fixture.seedDesignParity(ratio);
    },
    { path: FIXTURE_PATH, ratio: imageRatio },
  );

const shot = async (page: Page, name: string) => {
  await page.mouse.move(0, 0);
  // 帯の高さがずれると、製品の絵だけが上下にずれてデザインと比べられる。
  expect((await page.locator("aside").first().boundingBox())?.y).toBe(TAB_BAR_HEIGHT);
  await page.screenshot({
    path: resolve(OUT_DIR, `${name}.png`),
    animations: "disabled",
    clip: { x: 0, y: TAB_BAR_HEIGHT, ...WORKSPACE },
  });
};

// デザインの表示切替の順。画面の名前は製品の表示モードのもの。
const VIEWS = [
  { name: "side", button: "並べる表示", ratio: undefined },
  { name: "slider", button: "分割画面", ratio: 230 / 320 },
  { name: "diff", button: "ピクセル差分", ratio: 230 / 320 },
  { name: "design", button: "デザインのみ", ratio: 230 / 320 },
] as const;

test.beforeEach(async ({ page }) => {
  mkdirSync(OUT_DIR, { recursive: true });
  await openCompare(page);
});

for (const view of VIEWS) {
  test(`デザインと同じ中身の比較画面を撮る (${view.name})`, async ({ page }) => {
    await seed(page, view.ratio);
    await page.getByRole("button", { name: view.button, exact: true }).click();

    await expect(page.getByTestId("inspector-count-diff")).toHaveText("2 差分");
    await expect(page.getByTestId("inspector-count-review")).toHaveText("2 要確認");
    await expect(page.getByTestId("inspector-count-match")).toHaveText("1 一致");
    await expect(page.getByTestId("compare-status-bar")).toContainText("320 × 660");

    await shot(page, `${view.name}-dark`);
    await page.getByLabel("テーマ切替").click();
    await shot(page, `${view.name}-light`);
  });
}

test("キャンバスの枠と一覧のカードは、同じ選択を示す", async ({ page }) => {
  await seed(page);
  const boxes = page.getByTestId("region-box");
  const cards = page.getByTestId("issue-card");
  await expect(cards.nth(0)).toHaveAttribute("aria-pressed", "true");
  await expect(boxes).toHaveCount(4);

  await boxes.nth(2).click();
  await expect(cards.nth(2)).toHaveAttribute("aria-pressed", "true");
  await shot(page, "select-box");

  await page.getByTestId("match-card").click();
  await expect(boxes).toHaveCount(5);
  await expect(boxes.nth(4)).toHaveAttribute("aria-pressed", "true");
  await shot(page, "select-match");

  await page.getByRole("button", { name: "範囲指定の欄を開閉" }).click();
  await expect(page.getByRole("img", { name: "範囲選択キャンバス" })).toBeVisible();
  await shot(page, "crop-open");
});

test("枠の上の Space ドラッグはパンだけをして、選択を変えない", async ({ page }) => {
  await seed(page);
  const boxes = page.getByTestId("region-box");
  const cards = page.getByTestId("issue-card");
  // 先に枠を1回押す。焦点が枠に残ると、次の Space がパンにならない。
  await boxes.nth(2).click();
  await expect(cards.nth(2)).toHaveAttribute("aria-pressed", "true");

  const target = boxes.nth(1);
  const before = await target.boundingBox();
  if (!before) throw new Error("region box is not visible");
  const start = { x: before.x + before.width / 2, y: before.y + before.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.keyboard.down("Space");
  await page.mouse.down();
  await page.mouse.move(start.x + 60, start.y + 40, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up("Space");

  const after = await target.boundingBox();
  expect(Math.round((after?.x ?? 0) - before.x)).toBe(60);
  expect(Math.round((after?.y ?? 0) - before.y)).toBe(40);
  await expect(cards.nth(2)).toHaveAttribute("aria-pressed", "true");

  // キーボードで焦点を置いた枠は、Space で押せる。
  await target.focus();
  await page.keyboard.press("Space");
  await expect(cards.nth(1)).toHaveAttribute("aria-pressed", "true");
});

test("分割表示の枠は実装の画像に重なり、押すと選び、引くと分割線だけが動く", async ({ page }) => {
  await seed(page);
  await page.getByRole("button", { name: "分割画面", exact: true }).click();
  const boxes = page.getByTestId("region-box");
  const cards = page.getByTestId("issue-card");
  const line = page.getByTestId("split-line");
  await expect(boxes).toHaveCount(4);

  const canvas = await page.getByRole("img", { name: "デザイン比較キャンバス" }).boundingBox();
  const before = await line.boundingBox();
  const target = await boxes.nth(2).boundingBox();
  if (!canvas || !before || !target) throw new Error("split view is not visible");
  // 枠は画像の中に収まる。
  expect(target.x).toBeGreaterThanOrEqual(canvas.x);
  expect(target.x + target.width).toBeLessThanOrEqual(canvas.x + canvas.width);
  expect(target.y + target.height).toBeLessThanOrEqual(canvas.y + canvas.height);

  // 分割線より右の点は押せて、左の点は枠に当たらない。
  const right = { x: target.x + target.width * 0.8, y: target.y + target.height / 2 };
  const left = { x: target.x + target.width * 0.2, y: right.y };
  const testIdAt = (point: { x: number; y: number }) =>
    page.evaluate(
      ({ x, y }) =>
        document.elementFromPoint(x, y)?.closest("[data-testid]")?.getAttribute("data-testid"),
      point,
    );
  expect(await testIdAt(right)).toBe("region-box");
  expect(await testIdAt(left)).not.toBe("region-box");

  await page.mouse.click(right.x, right.y);
  await expect(cards.nth(2)).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("region-label")).toBeVisible();
  expect((await line.boundingBox())?.x).toBe(before.x);
  await shot(page, "split-select");

  const other = await boxes.nth(1).boundingBox();
  if (!other) throw new Error("region box is not visible");
  await page.mouse.move(other.x + other.width * 0.8, other.y + other.height / 2);
  await page.mouse.down();
  await page.mouse.move(canvas.x + canvas.width * 0.25, other.y + other.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await line.boundingBox())?.x).toBeLessThan(before.x);
  await expect(cards.nth(2)).toHaveAttribute("aria-pressed", "true");
});

test("大きい画像の枠にキーボードで移っても、中が送られず、焦点の枠が見える", async ({ page }) => {
  // 4倍 (1280x2640) は、下の方の枠が窓の外に出る大きさ。
  await seed(page, 4);
  await page.getByRole("button", { name: "分割画面", exact: true }).click();
  const boxes = page.getByTestId("region-box");
  await expect(boxes).toHaveCount(4);
  const reset = page.getByRole("button", { name: "リセット" });
  const resetBefore = await reset.boundingBox();

  const focusState = () =>
    page.evaluate(() => {
      const box = document.activeElement;
      const container = document.querySelector('[data-testid="compare-canvas-container"]');
      const line = document.querySelector('[data-testid="split-line"]');
      if (!box || !container || !line) throw new Error("focused box is missing");
      let scrolled = 0;
      for (let node = box.parentElement; node; node = node.parentElement) {
        scrolled += Math.abs(node.scrollTop) + Math.abs(node.scrollLeft);
      }
      const rect = box.getBoundingClientRect();
      const view = container.getBoundingClientRect();
      const left = Math.max(rect.left, view.left, line.getBoundingClientRect().right);
      return {
        testId: box.getAttribute("data-testid"),
        scrolled,
        seenWidth: Math.min(rect.right, view.right) - left,
        seenHeight: Math.min(rect.bottom, view.bottom) - Math.max(rect.top, view.top),
      };
    });

  const canvas = page.getByRole("img", { name: "デザイン比較キャンバス" });
  const canvasBefore = await canvas.boundingBox();

  await boxes.nth(0).focus();
  for (let index = 0; index < 4; index += 1) {
    if (index > 0) await page.keyboard.press("Tab");
    await expect(boxes.nth(index)).toBeFocused();
    await expect.poll(async () => (await focusState()).seenHeight).toBeGreaterThan(10);
    const state = await focusState();
    expect(state.testId).toBe("region-box");
    expect(state.scrolled).toBe(0);
    expect(state.seenWidth).toBeGreaterThan(20);
    expect(await reset.boundingBox()).toEqual(resetBefore);
  }

  // 戻すと、画像は元の位置に戻る。
  await page.keyboard.press("Control+0");
  await expect.poll(() => canvas.boundingBox()).toEqual(canvasBefore);
});

test("並べる表示でも、窓の外へ動かした枠は、キーボードで移ると見える位置に戻る", async ({
  page,
}) => {
  await seed(page);
  const box = page.getByTestId("region-box").nth(0);
  const view = await page.getByTestId("side-by-side-view").boundingBox();
  if (!view) throw new Error("side view is not visible");
  await page.mouse.move(view.x + view.width / 2, view.y + view.height / 2);
  await page.mouse.wheel(0, 2000);
  await expect.poll(async () => (await box.boundingBox())?.y).toBeLessThan(view.y - 100);

  await box.focus();
  await expect.poll(async () => (await box.boundingBox())?.y).toBeGreaterThanOrEqual(view.y);
  const scrolled = await box.evaluate((element) => {
    let total = 0;
    for (let node = element.parentElement; node; node = node.parentElement) {
      total += Math.abs(node.scrollTop) + Math.abs(node.scrollLeft);
    }
    return total;
  });
  expect(scrolled).toBe(0);
});
