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

## 自己書き換えへの防御

`pull_request_review_comment` では、GitHub の仕様で PR の merge ref にある workflow 定義が使われる。`text-checks.yml` を消すか検査を弱く書き換える PR は、その PR 自身のレビューコメントへ検査が掛からない。`.github/CODEOWNERS` は `* @kouiso` で workflow と判定部品を含む全ファイルを覆っているので、この抜け道はレビューで止める。CODEOWNERS を外す変更は、この検査の防御を弱める変更として扱う。
