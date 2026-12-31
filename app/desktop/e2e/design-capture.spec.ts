import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { expect, test } from "@playwright/test";

// デザインの HTML はリポジトリに入れないので、手元のファイルを渡したときだけ撮る。
// design-parity.spec.ts の製品の絵と同じ大きさ (2790x1626) で、同じ場所に書く。
const DESIGN_HTML = process.env.FIGDIFF_DESIGN_HTML;
// 通信できない機械では、HTML が CDN から読む script を置いたフォルダを渡す (ファイル名で引く)。
const VENDOR_DIR = process.env.FIGDIFF_DESIGN_VENDOR;
const WORKSPACE = { width: 1395, height: 813 };
const OUT_DIR = fileURLToPath(
  new URL(
    process.env.ISSUE_445_EVIDENCE
      ? "../../../docs/evidence/issue-445/parity"
      : "../test-results/parity",
    import.meta.url,
  ),
);
// デザインの表示切替の並び順。名前は design-parity.spec.ts の画面の名前にそろえる。
const VIEWS = ["side", "slider", "diff", "design"];

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: "ja-JP" });

test("デザインの比較画面を撮る", async ({ page }) => {
  test.skip(!DESIGN_HTML, "FIGDIFF_DESIGN_HTML が無いときは撮らない");
  if (!DESIGN_HTML) return;
  mkdirSync(OUT_DIR, { recursive: true });

  if (VENDOR_DIR) {
    await page.route(/^https?:/, (route) => {
      const file = resolve(VENDOR_DIR, basename(new URL(route.request().url()).pathname));
      return existsSync(file)
        ? route.fulfill({
            body: readFileSync(file),
            contentType: "text/javascript",
            headers: { "access-control-allow-origin": "*" },
          })
        : route.abort();
    });
  }
  await page.goto(pathToFileURL(resolve(DESIGN_HTML)).href);
  await page.getByRole("button", { name: /^Workspace/ }).click();

  // デザインの窓は画面の幅に比例するので、Workspace は小数の座標に小数の大きさで置かれる。
  // そのまま切り抜くと 2788x1624 になり、比べる側で引き伸ばされて全体がにじむ。
  // 製品と同じ大きさで、整数の座標に置き直してから撮る。
  await page.locator('div[style*="width: 300px"]').evaluate((inspector, size) => {
    const root = inspector.parentElement;
    if (!root) throw new Error("Workspace root is missing");
    // 親の transform などは、fixed の基準を画面の左上からずらす。
    for (let node = root.parentElement; node; node = node.parentElement) {
      for (const name of ["transform", "filter", "backdrop-filter", "contain", "animation"]) {
        node.style.setProperty(name, "none", "important");
      }
    }
    Object.assign(root.style, {
      position: "fixed",
      left: "0px",
      top: "0px",
      width: `${size.width}px`,
      height: `${size.height}px`,
      flex: "none",
      zIndex: "2147483646",
    });
  }, WORKSPACE);
  // 案を切り替える札はデザインの画面の一部ではない。
  await page.evaluate(() => {
    for (const element of document.querySelectorAll("div")) {
      const text = element.textContent ?? "";
      if (getComputedStyle(element).position === "static") continue;
      if (text.startsWith("Flow") && text.includes("Canvas")) element.style.display = "none";
    }
  });
  await page.evaluate(() => document.fonts.ready);

  const views = page.locator('button.icon-btn[style*="width: 30px"]');
  await expect(views).toHaveCount(VIEWS.length);
  const shoot = async (theme: string) => {
    for (const [index, view] of VIEWS.entries()) {
      await views.nth(index).dispatchEvent("click");
      await page.mouse.move(0, 0);
      const image = await page.screenshot({
        path: resolve(OUT_DIR, `design-${view}-${theme}.png`),
        animations: "disabled",
        clip: { x: 0, y: 0, ...WORKSPACE },
      });
      // PNG の IHDR の幅と高さ。
      expect([image.readUInt32BE(16), image.readUInt32BE(20)]).toEqual([
        WORKSPACE.width * 2,
        WORKSPACE.height * 2,
      ]);
    }
  };
  // デザインは明るいテーマで開く。
  await shoot("light");
  await views.nth(0).dispatchEvent("click");
  await page.locator('[title="テーマ切替"]').dispatchEvent("click");
  await shoot("dark");
});
