# @figdiff/mcp-server

FigDiff MCP Server — pixel-level design-vs-implementation diff tool for AI coding agents.

## Prerequisites

- Node.js 25+ (managed by mise: `mise install`)
- A [Figma Personal Access Token](https://www.figma.com/developers/api#authentication) (must start with `figd_`)

## Build

```bash
pnpm --filter @figdiff/mcp-server build
# Output: app/mcp-server/dist/index.js
```

## Registration

### Claude Code (repo-local — auto-loaded)

The repo root `.mcp.json` registers the server automatically when you open the repo in Claude Code.
Set `FIGMA_TOKEN` in your environment before starting Claude Code:

```bash
export FIGMA_TOKEN="figd_your_token_here"
claude  # .mcp.json is picked up automatically
```

Or register manually:

```bash
claude mcp add figdiff -- node "$(pwd)/app/mcp-server/dist/index.js"
# Then set FIGMA_TOKEN in your shell before running claude
```

### Codex CLI (`~/.codex/config.toml`)

```toml
[mcp_servers.figdiff]
command = "node"
args = ["/absolute/path/to/designdiff/app/mcp-server/dist/index.js"]

[mcp_servers.figdiff.env]
FIGMA_TOKEN = "figd_your_token_here"
```

### Codex Cloud environment

1. Build the server in the cloud env: `pnpm --filter @figdiff/mcp-server build`
2. Add the entry above to `~/.codex/config.toml` inside the cloud env, using the absolute path
3. Set `FIGMA_TOKEN` as an environment secret in the cloud env settings

## Available tools

Use MCP initialization instructions and `tools/list` for the current input schemas.

| Tool | Description |
|---|---|
| `compare_design` | Pixel diff between Figma design and implementation screenshot |
| `compare_design_batch` | Compare multiple frames/screens in one call, with per-frame verdicts and an aggregate report |
| `inspect_node` | Get CSS/layout details for a Figma node (`figma_url` + optional `node_id`/`node_ids`) |
| `compare_animation` | Compare a time-aligned sequence of frames to verify motion, not just one instant |
| `verify_fix` | Re-run comparison after a CSS fix to confirm improvement |
| `list_figma_frames` | List frames in a Figma file with dimensions |
| `list_projects` | List saved projects |
| `create_project` | Create a project with its comparison target and settings |
| `delete_project` | Delete a project and its saved settings |
| `get_design_tokens` | Extract design tokens (colors, typography) from a Figma file |
| `generate_diff_report` | Generate a structured diff report from a comparison result |
| `set_crop_region` | Save a crop region to focus comparison on a sub-area |
| `get_crop_region` | Retrieve saved crop region |
| `set_ignore_regions` | Save regions to exclude from diff (e.g. maps, ads) |
| `get_ignore_regions` | Retrieve saved ignore regions |
| `delete_ignore_region` | Delete one saved ignore region by ID |
| `set_figma_token` | Store a Figma Personal Access Token in the shared credential store |
| `report_issue` | Submit feedback to GitHub; confirm the destination and content before submitting |

## Minimal workflow

1. Call `list_projects` and use the intended saved target. For a new target, use
   `list_figma_frames` and `create_project`; do not guess a frame or credential.
2. Call `compare_design` with the design source and a readable screenshot or capture
   source. Inspect the original images, comparison conditions and diff regions.
   When a whole screen flow must be checked, call `compare_design_batch` with all frames
   instead of looping `compare_design` yourself; the per-frame verdicts and `loopGuard`
   are unchanged, and the aggregate `convergence`/`recurringIssues` are added.
3. Use `inspect_node` and `get_design_tokens` to investigate the relevant node before
   editing the implementation. Keep the same `campaign_id` for the same task.
4. Re-capture and use `verify_fix` with the previous comparison to check the claimed
   improvement and side effects. Retrieve the full result with `generate_diff_report`.
5. Stop when `loopGuard.stop` is true and report its reason. Missing stop information
   or `UNCERTAIN` requires investigation. Neither `PASS` nor a high match rate alone
   proves that the implementation is correct.

The [root workflow](../../README.md#scenario-b-ai-agent-via-mcp-server) includes
schema-checked examples and explains viewport, pixel ratio and coordinate origin.

### Project storage

Desktop and MCP resolve saved projects and ignore regions in the same order:
`FIGDIFF_PROJECTS_DIR`, then the `projects` directory under `FIGDIFF_HOME`, then
the `projects` directory under the current user's `.figdiff` home directory.
Set the same environment values for both processes when sharing settings. Blank
values are ignored; relative values resolve against each process's working directory,
so use absolute paths when the two processes start in different directories.

## Arrow-function rule

`pnpm lint` runs `lint:arrow` before the package lint tasks. It checks the added lines in
`app/mcp-server/src` and rejects new `function` declarations or function expressions. Existing
declarations are left untouched so this rule can be adopted without a risky bulk rewrite; any
new or edited behavior must use an arrow function assigned to a `const`.

## Notes

- `compare_design` returns a diff image as an `image` content block when differences exist
- Use `ignore_regions` to mask known intentional differences (placeholder text, embedded maps)
- Use `threshold` (0–1, default 0.1) to adjust color-diff sensitivity
- For large CSS-only diff (colors, shadows): check `threshold` and `ignore_regions` before spending time on pixel-perfect alignment

## 座標と位置合わせの読み方

比較結果の座標は、次の3つの単位を混ぜずに扱います。

- `normalization.screenshotWidth` / `screenshotHeight`: crop前の実スクリーンショットのnative px
- `normalization.designNativeWidth` / `designNativeHeight`: Figma exportの寸法（export px）
- `diffReport`の画素、`alignment.translation`、`normalization.workingCropRegion`: 比較に使ったworking px
- `normalization.cropRegion`: native pxへ換算した実適用crop

結果のmetadataは、少なくとも次の項目を確認します。

```json
{
  "normalization": {
    "designNativeWidth": 390,
    "screenshotWidth": 412,
    "cropApplied": true,
    "containResized": false,
    "appliedScale": 1,
    "cropRegion": { "x": 0, "y": 24, "width": 390, "height": 844 },
    "workingCropRegion": { "x": 0, "y": 12, "width": 195, "height": 422 },
    "cropSource": "explicit-project"
  },
  "diffReport": {
    "alignment": {
      "translation": { "x": 0, "y": 0 },
      "source": "none",
      "applied": false,
      "residual": 0,
      "baselineResidual": 0,
      "correctedResidual": 0
    }
  }
}
```

projectに保存した明示的なcropがある場合は、runnerの自動cropより優先されます。`cropSource`が`explicit-project`なら、寸法を見てauto cropへ置き換えたと解釈しません。自動cropの場合は`auto`、cropなしは`none`です。

designとscreenshotの幅が同じで、designだけが少し縦に長い場合（幅正規化後の高さ比が1.4以下）は、designを縮小せず上端揃えで1:1に比較します。足りない行はscreenshotの下端に足し、実装側に存在しない内容として差分に数えます。このとき`containResized`は`false`のままで、足した行数を`normalization.screenshotBottomPaddingRows`に出します。比較キャンバスの高さはdesign側の高さになり、`ignoreRegionResolution.effectiveCanvas`で確認できます。

`baselineResidual`と`correctedResidual`はpixelmatchのdiff率ではありません。位置候補のscoreと同じ不一致数を、working pxのサンプル点数で割った値です。`residual`も同じサンプル単位で読むため、raw pixel countやexport pxの寸法と直接比較しません。移動が検出されても採用されなかった場合は、`alignment.translation`に検出値を残し、`applied: false`と`source: "auto"`で区別します。

`alignment.scale`は軸ごとの伸縮率です。設計の座標`u`が撮影の`scale * u + scaleOffset`に写るとみなした値で、0.8から1.25の範囲で平行移動だけの場合より違って見える画素が15%以上減る倍率が見つかったときだけ1以外を返し、そのときだけ`scaleOffset`を載せます。比べるのは、比べる全ての写し方で設計の内側を指す画素だけです（縮小で撮影の端にできる設計の外の帯は数えません）。`alignment.scaleStatus`は軸ごとに`detected`（検出した）・`none`（測ったが範囲内に良い倍率が無かった）・`unmeasured`（測れなかった）を返します。`unmeasured`は、軸の長さが192px（`SCALE_MIN_AXIS_LENGTH`）未満、輪郭が無い、全画素がignoreMaskで外れた、伸縮の山が0.8から1.25の外にある（1.3倍や4/3倍など）、比べる全ての写し方で設計の内側を指す画素が標本点の半分に満たない、のどれかで、このとき`scale`は1ですが伸縮が無いという意味ではありません。倍率の誤差は画面の輪郭の量で変わり、保証ではありません。輪郭の多い画面（矩形30枚の検体）では192px以上の軸で±0.01（`SCALE_DETECTION_TOLERANCE`）以内が目安です。輪郭の少ない画面（矩形6枚の検体）では0.02ほど外れることがあり（192x300の白地で最大0.0207、400x300で0.0106）、`SCALE_SPARSE_SCENE_TOLERANCE`（0.025）以内で見ています。輪郭の少なさを検出の門にはしていないので、`detected`でも誤差は輪郭の量に依存します。画面の半分以上を占める部品だけが伸縮した画面は、画面全体の伸縮として報告されることがあります。倍率は報告するだけで、位置合わせの適用（`translation`と`applied`）や合否には使いません。`alignment.regionResiduals`は`regionScores`と同じ`regionId`ごとの残差で、`residual`と同じ単位（位置合わせを適用した後の画素で数えた不一致の割合）です。平行移動を適用した回は、設計を動かして空いた縁の帯を数えません。測れる画素が無い行は載せません。`computeVerdict`はこの残差が`POSITION_RESIDUAL_FAIL_THRESHOLD`（0.15）を超えた行をfailにします。判定にはFigmaノードに対応づいた行を優先し、無いときだけ`whole-frame`を使います。`whole-frame`の残差も採点と同じくcontain-resizeの余白を外して測ります。差分クラスタ行は差分画素のbboxなので残差が構造的に高く、合否には使いません。`localAlignment`や`rasterization_tolerance`で証明済みの残差は説明済みとして外し、strict比較では外しません。残差の行が無い（全面マスクや画面外で測れない）nodeだけでは、rootの残差を合否へ復活させません。

自動位置合わせで未知の移動を補正しても、実UIのずれを合格にしません。working pxで2px以上の採用済み移動はposition issueをcriticalとして扱い、PASSにしません。1px未満の描画誤差は許容範囲です。`verified-system-ui`は、capture deviceから検証済みのtop inset候補と完全一致し、実際に補正を適用した場合だけです。背景一致や、候補が不採用だったことだけではsystem UI例外になりません。
