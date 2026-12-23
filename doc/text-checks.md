# 本文チェック（#428）

issue・PR の本文には書き方チェックと公開内容チェックを、issue コメントと PR のレビューコメントには公開内容チェックだけを当てる。判定の本体は `.github/scripts/text-check/` にある `kouiso/brain#110` の写しで、写しは手で直さない。直す時は brain 側を直してから写し直す。

## 写しの確かめ方

```bash
TEXT_CHECKS_UPSTREAM_DIR=/path/to/brain node script/verify-text-check-source.mjs
```

brain は private なので、`kouiso/brain` を読める GitHub 認証を `gh` に入れて実行する。13ファイル全部が `.github/text-checks.source.json` の commit と sha256 に一致すれば `OK` で終わる。

## 呼び出し側の設定

- `.github/text-checks.config.json`: 目印、書き方チェックを飛ばすボット、対象外ラベル。
- `.github/text-checks.headings.json`: このリポの issue フォームと PR テンプレートの見出しを、本体の見出しへ対応づける。`{"text":"変更","match":"exact"}` のように、別名ごとに完全一致・前方一致を選べる。
- 追加の禁止語は公開リポに置かない。secret `PUBLIC_TEXT_EXTRA` に1行1語で入れると、runner の一時ファイル経由で本体へ渡す。

公開内容チェックはボットの投稿でも動く。通知コメントを新しく作らないのは、ボットのコメントで注意だけの場合だけ。違反（秘密・メール・金額など）がある時はボットでも通知する。

通知の upsert には `issues: write` と `pull-requests: write` の両方が要る。issue コメント API は PR 上では `pull-requests` 権限も見るため、`pull-requests` を外すと一覧の取得自体が 403 になる。どちらも通知対象そのものへコメントを書く最小限の権限として使う。

## 起動の経路

| 対象 | workflow | 結果の見え方 |
|---|---|---|
| issue 本文、issue コメント、PR のレビューコメント | `text-checks.yml`（チェック名 `Check issue / PR text`） | 通知コメントと workflow の実行 |
| PR 本文 | `text-checks-pr-signal.yml` → `text-checks-pr-relay.yml` | 通知コメントと、PR の head の commit status `text-checks / PR 本文` |

公開リポでは `pull_request_target` が既定で止められ、PR の実行がすべて `startup_failure` になった。リポの設定で有効に戻さず、2段に分けている。

1. signal は `pull_request` で起き、固定の文字を出すだけ。権限は空で、コードの取り出しも secret も無い。
2. relay は signal の完了（`workflow_run`）で、既定ブランチの定義とコードを使って起きる。PR のコードと成果物は取り出さない。`workflow_run` の値は PR を探す条件にだけ使い、番号・本文・投稿者・下書き・head は API から読む。signal の結論は問わない。

commit status の値は次のとおり。説明には規則の名前と件数などの決まった文だけを書き、当たった文字は書かない。

- `pending`: 確認中。途中で時間切れや取り消しになった時もこのまま残り、前の `success` は残らない。
- `success` / `failure`: 判定の結果。同じ commit を head にする開いた PR が複数ある時は全部を検査し、悪い方を付ける。
- `error`: 検査を実行できなかった。relay の実行も赤になる。

## 中継の限界

- relay の定義と caller は既定ブランチの版が使われる。導入する PR 自身では動作を確かめられず、既定ブランチへ入った後に効く。
- PR に merge conflict がある間、`pull_request` は起動しないので、本文の編集は検査されない。push で conflict を解消すると `synchronize` で起動し、今の本文を検査し直す。
- 外部の初回投稿者の PR は、実行の承認待ちになる。承認されるまで検査が走らないことがある。
- signal は PR 側の定義が使われるので、PR から書き換えや削除ができる。その場合は PR 本文の検査が起きない。下の CODEOWNERS レビューで止める。
- 件名だけの編集や base の変更でも、本文を検査し直す。同じ結果なら通知コメントは変わらないので害は無い。
- push（`synchronize`）でも起動し、新しい head に status を付ける。
- head の commit message に `[skip ci]` があると、signal は起動しない。
- PR を探す API が失敗した時は head が分からないので status を書き換えられない。relay の実行が赤になる。
- status を2回とも書けない時は、前の status が残る。relay の実行が赤になる。
- concurrency の group 名は大文字小文字を区別しない。同じリポの中で大文字小文字だけが違うブランチの検査が重なると、片方が取り消されて `pending` が残ることがある。本文を編集すれば再実行される。
- commit status は commit に付くので、同じ commit を head にする PR のどれかが違反していると、その PR が直るか閉じるまで他の PR も赤のままになる。fork から開いた PR も含む。
- 同じ commit を head にする別のブランチの PR を同時に編集すると、別々の実行が同じ status を書くので、後に終わった方が残る。

## 自己書き換えへの防御

`pull_request_review_comment` と、signal の `pull_request` では、GitHub の仕様で PR の merge ref にある workflow 定義が使われる。`text-checks.yml` や `text-checks-pr-signal.yml` を消すか弱く書き換える PR は、その PR 自身の検査を外せる。`.github/CODEOWNERS` は `* @kouiso` で workflow と判定部品を含む全ファイルを覆っているので、この抜け道はレビューで止める。CODEOWNERS を外す変更は、この検査の防御を弱める変更として扱う。
