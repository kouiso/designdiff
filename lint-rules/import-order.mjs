// eslint-plugin-import は入口から読むと eslint 本体を require するので、使う order の規則だけを読む。
import order from "eslint-plugin-import/lib/rules/order.js";

export default { meta: { name: "import-js" }, rules: { order } };
