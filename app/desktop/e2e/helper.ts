import { expect } from "@playwright/test";

import type { Page } from "@playwright/test";

/**
 * WHY: 設定の開き方は、ページと窓の間で変わるたびに複数の spec が同じ形で壊れた。
 * 直す場所が1つで済むように、ここにまとめる。
 */
export async function openSettings(page: Page): Promise<void> {
  await page.getByRole("navigation", { name: "Main navigation" }).getByText("設定").click();
  await expect(
    page.getByRole("dialog", { name: "設定" }).getByRole("heading", { name: "設定", exact: true }),
  ).toBeVisible();
}

export async function closeSettings(page: Page): Promise<void> {
  await page.getByRole("dialog", { name: "設定" }).getByRole("button", { name: "閉じる" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
}

/**
 * 設定画面で Personal Access Token の入力欄を出す。
 * 既定では畳まれていて、OAuth を先に見せる作りになっている。
 */
export async function revealPatInput(page: Page): Promise<void> {
  await page.getByRole("button", { name: "代わりに Personal Access Token を使用" }).click();
  await expect(page.getByPlaceholder("figd_...")).toBeVisible();
}
