import type { Page } from "@playwright/test";

// Electron 本体なしで製品の renderer (index.html) を動かすための偽 electronAPI。
// 画像はブラウザの canvas で描くので、差分の位置と大きさが描画コードから決まる。
export const FIXTURE_PROJECT_NAME = "サンプル案件";

export async function installFakeElectronApi(page: Page): Promise<void> {
  await page.addInitScript((projectName) => {
    const draw = (defect: boolean): string => {
      const canvas = document.createElement("canvas");
      canvas.width = 320;
      canvas.height = 200;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("canvas 2d context is unavailable");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, 320, 200);
      context.fillStyle = "#1f2937";
      context.fillRect(24, 20, 272, 28);
      context.fillStyle = "#9ca3af";
      context.fillRect(24, 68, 180, 12);
      context.fillRect(24, 92, 220, 12);
      // 既知の欠陥: ボタンの色だけが違う
      context.fillStyle = defect ? "#dc2626" : "#2563eb";
      context.fillRect(24, 132, 112, 40);
      return canvas.toDataURL("image/png").replace("data:image/png;base64,", "");
    };
    const pageOf = (id: string, name: string, path: string) => ({
      id,
      name,
      path,
      designSources: [
        {
          type: "local_image",
          id: `${id}-source`,
          label: `${name}のデザイン`,
          filePath: `/fixture/design-${id}.png`,
        },
      ],
    });
    let project = {
      id: "sample",
      name: projectName,
      implementationUrl: "https://example.com",
      pages: [
        pageOf("top", "トップ", "/"),
        pageOf("pricing", "料金", "/pricing"),
        pageOf("contact", "お問い合わせ", "/contact"),
      ],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    Object.defineProperty(window, "electronAPI", {
      value: {
        getFigmaToken: async () => null,
        oauth: { status: async () => ({ mode: "none" }) },
        project: {
          list: async () => [
            {
              id: project.id,
              name: project.name,
              implementationUrl: project.implementationUrl,
              pageCount: project.pages.length,
              updatedAt: project.updatedAt,
            },
          ],
          load: async () => structuredClone(project),
          save: async (next: typeof project) => {
            project = structuredClone(next);
          },
          delete: async () => {},
        },
        readLocalImage: async (path: string) => draw(path.includes("/screen-")),
        ignoreRegion: { list: async () => [] },
        // ネイティブビューは無いので、呼び出しを受けるだけにする。
        overlay: {
          open: async () => {},
          close: async () => {},
          updateOffset: async () => {},
          onNavigated: () => () => {},
        },
      },
    });
  }, FIXTURE_PROJECT_NAME);
}

export async function openFixtureProject(page: Page): Promise<void> {
  await page.goto("/");
  await page
    .locator("article", { has: page.locator("h3", { hasText: FIXTURE_PROJECT_NAME }) })
    .click();
  await page.getByRole("button", { name: "Compare" }).waitFor();
}

/** 選択中ページのデザインと、欠陥入りの実装画像を製品の画面操作で比較する。 */
export async function runFixtureComparison(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Compare" }).click();
  await page
    .getByPlaceholder("URL またはファイルパス（例: http://localhost:3000）")
    .fill("/fixture/screen-defect.png");
  await page.getByRole("button", { name: "実装スクリーンショット", exact: true }).click();
  await page.getByRole("button", { name: "差分を検出", exact: true }).click();
  await page.getByTestId("compare-score-verdict-badge").waitFor();
}
