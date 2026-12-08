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
