import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, type Page, test } from "@playwright/test";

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
  await expect(topRow).toHaveAttribute("aria-current", "page");
  const tabs = page.getByTestId("page-tab-strip");
  await expect(tabs.getByRole("button", { name: "トップ", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(tabs.getByTestId("view-mode-group")).toBeVisible();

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
