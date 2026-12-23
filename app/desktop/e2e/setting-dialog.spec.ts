import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, type Page, test } from "@playwright/test";

import { closeSettings, openSettings } from "./helper";
import {
  FIXTURE_PROJECT_NAME,
  installFakeElectronApi,
  openFixtureProject,
} from "./project-tree-fixture";

// NOTE: 証跡の更新は ISSUE_445_EVIDENCE=1 のときだけ docs/ に書く。通常実行では追跡ファイルを汚さない。
const EVIDENCE_DIR = process.env.ISSUE_445_EVIDENCE
  ? resolve(dirname(fileURLToPath(import.meta.url)), "../../../docs/evidence/issue-445")
  : resolve(dirname(fileURLToPath(import.meta.url)), "../test-results/issue-445");

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: "ja-JP" });

const shot = (page: Page, name: string) =>
  page.screenshot({ path: resolve(EVIDENCE_DIR, `${name}.png`), animations: "disabled" });

const loadScreenshot = async (page: Page, path: string) => {
  await page.getByPlaceholder("URL またはファイルパス（例: http://localhost:3000）").fill(path);
  await page.getByRole("button", { name: "実装スクリーンショット", exact: true }).click();
};

test.beforeEach(async ({ page }) => {
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  await installFakeElectronApi(page);
  await openFixtureProject(page);
});

test("設定の窓はデザインと同じ幅で開き、閉じると元の画面に戻る", async ({ page }) => {
  await openSettings(page);
  const dialog = page.getByRole("dialog", { name: "設定" });
  expect((await dialog.boundingBox())?.width).toBe(460);
  await shot(page, "setting-after");

  await closeSettings(page);
  await expect(page.getByRole("button", { name: "Compare" })).toBeVisible();
  await page.getByLabel("テーマ切替").click();
  await openSettings(page);
  await shot(page, "setting-after-light");
});

test("最小の窓 800x600 でも設定の全項目に届く", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await openSettings(page);
  await page.getByRole("button", { name: "代わりに Personal Access Token を使用" }).click();

  const box = await page.getByRole("dialog", { name: "設定" }).boundingBox();
  expect(box?.y).toBeGreaterThanOrEqual(0);
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(600);
  await page.getByLabel("言語", { exact: true }).scrollIntoViewIfNeeded();
  await expect(page.getByLabel("言語", { exact: true })).toBeInViewport({ ratio: 1 });
});

test("自動再比較は切なら比較せず、入れると画像の変更だけで結果が出る", async ({ page }) => {
  await page.getByRole("button", { name: "Compare" }).click();
  await loadScreenshot(page, "/fixture/screen-defect.png");
  await expect(page.getByRole("button", { name: "変更", exact: true })).toBeVisible();
  await expect(page.getByTestId("inspector-score-value")).toHaveText("—");

  await openSettings(page);
  await page.getByRole("switch", { name: "自動再比較" }).click();
  await closeSettings(page);
  await expect(page.getByTestId("compare-score-verdict-badge")).toBeVisible();
  const defectScore = await page.getByTestId("inspector-score-value").innerText();

  await page.getByRole("button", { name: "変更", exact: true }).click();
  await loadScreenshot(page, "/fixture/design-top.png");
  await expect(page.getByTestId("compare-score-verdict-badge")).toBeVisible();
  await expect(page.getByTestId("inspector-score-value")).toHaveText("100");
  expect(defectScore).not.toBe("100");

  await page.reload();
  await openSettings(page);
  await expect(page.getByRole("switch", { name: "自動再比較" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
});

test("比較の画面の上で開いた設定でも、Space でスイッチを切り替えられる", async ({ page }) => {
  await page.getByRole("button", { name: "Compare" }).click();
  await loadScreenshot(page, "/fixture/screen-defect.png");
  await expect(page.getByRole("button", { name: "変更", exact: true })).toBeVisible();

  await openSettings(page);
  const autoCompare = page.getByRole("switch", { name: "自動再比較" });
  await autoCompare.focus();
  await page.keyboard.press("Space");
  await expect(autoCompare).toHaveAttribute("aria-checked", "true");
});

test("最後のタブを閉じると専用の案内が出て、ホームから開き直せる", async ({ page }) => {
  await page.getByLabel(`${FIXTURE_PROJECT_NAME} を閉じる`).click();
  await expect(
    page.getByRole("heading", { name: "開いているプロジェクトがありません" }),
  ).toBeVisible();
  await expect(page.getByTestId("navigator")).toBeHidden();
  await shot(page, "empty-window-after");

  await page.getByRole("button", { name: "プロジェクトを開く", exact: true }).click();
  await page
    .locator("article", { has: page.locator("h3", { hasText: FIXTURE_PROJECT_NAME }) })
    .click();
  await expect(page.getByRole("button", { name: "Compare" })).toBeVisible();
});
