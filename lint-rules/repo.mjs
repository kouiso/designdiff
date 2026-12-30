// lint の無効化コメントに理由を必須にする（prohibition #8）。oxlint の標準に無いので jsPlugins で読む。
// oxlint は eslint-disable と oxlint-disable の両方を解釈するため、両方を対象にする。
// 行コメントで指示として効くのは disable / enable だけ。`// global ...` のような普通の文は対象にしない。
const LINE_DIRECTIVE = /^\s*(?:eslint|oxlint)-(?:disable(?:-next-line|-line)?|enable)(?=\s|$)/;
const BLOCK_DIRECTIVE = /^\s*(?:eslint(?:-env)?|globals?|exported)(?=\s|$)/;
const DESCRIPTION = /\s-{2,}\s+\S/;

const requireDisableDescription = {
  meta: {
    type: "problem",
    messages: {
      missing: "{{line}} 行目: lint の指示コメントには `-- 理由` を書く。",
    },
    schema: [],
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          const isDirective =
            LINE_DIRECTIVE.test(comment.value) ||
            (comment.type === "Block" && BLOCK_DIRECTIVE.test(comment.value));
          if (isDirective && !DESCRIPTION.test(comment.value)) {
            // コメントの位置へ報告すると、そのコメント自身に指摘を消される。ファイル先頭へ出す。
            context.report({
              loc: { start: { line: 1, column: 0 }, end: { line: 1, column: 0 } },
              messageId: "missing",
              data: { line: String(comment.loc.start.line) },
            });
          }
        }
      },
    };
  },
};

export default {
  meta: { name: "repo" },
  rules: { "require-disable-description": requireDisableDescription },
};
