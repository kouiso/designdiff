# 位置の残差を合否の判定に入れる Implementation Plan

**Goal:** `computeVerdict` が位置残差 0.15 超を fail にし、1px/2px drift と局所 drift の期待 verdict を固定する。

**Architecture:** shared の verdict 判定に閾値ゲートを足す。測定済みの `alignment.regionResiduals` を読み、Figma node 行を優先し、無ければ root fallback だけを見る。クラスタ行は差分 bbox 由来なので除外する。

**Spec:** `spec/438-position-residual-verdict/design.md`

## Global Constraints

- コメントは日本語で理由だけ。
- `any`・`@ts-ignore`・`eslint-disable` 禁止。
- 変更は TDD。先に落ちるテストを書く。
- ユーザー向け変更なので `CHANGELOG.md` に同じ PR で記載する。
- 英語 Conventional Commits。

## Task 1: computeVerdict の残差ゲート

**Files:**
- Modify: `package/shared/src/type.ts`
- Test: `package/shared/src/type.test.ts`

- [x] `figmaNodeId` 行の residual 0.151 で pass 条件でも fail になる落ちるテストを書く。
- [x] residual 0.15 ちょうどでは fail にならないテストを書く。
- [x] `diff-cluster-` 行の高い residual だけでは fail にならないテストを書く。
- [x] `POSITION_RESIDUAL_FAIL_THRESHOLD = 0.15` を実装し、rationale に regionId・実測値・閾値を入れる。
- [x] `Alignment.regionResiduals` の「合否に使わない」コメントを更新する。
- [x] `pnpm --filter @figdiff/shared test` が緑。

## Task 2: fixture の判定を固定

**Files:**
- Test: `app/mcp-server/src/service/fixture-runner.test.ts` または近い integration test

- [x] `impl-correct` 基準で `impl-drift-1px` は pass、`impl-drift-2px` は fail になるテストを書く。
- [x] 対象テストだけ実行して赤 → 実装後に緑を確かめる。

## Task 3: 文書と検証

**Files:**
- Modify: `app/mcp-server/README.md`
- Modify: `CHANGELOG.md`

- [x] `regionResiduals` が verdict に使われること、閾値 0.15、クラスタ行を除外する理由を README に書く。
- [x] CHANGELOG に user-facing behavioral change を書く。
- [x] `pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build` を通す。
- [x] 一時測定スクリプトを消して commit 対象に入れない。
