/**
 * MathJax 启动配置。
 *
 * 必须作为独立脚本、在 tex-svg.js 之前加载：站点 CSP 是 `script-src 'self'`，
 * 不能用内联 <script>，MathJax 又要求 window.MathJax 在加载时就已经存在。
 *
 * macros.ert
 *   作者在多篇正文里用 `\ert x \ert` 表示绝对值（`|f'(x)|`、`|\delta\lambda_i|`），
 *   这是作者侧的宏，不是 TeX 标准命令。不定义会报
 *   “Missing or unrecognized delimiter for \left”，整条公式变成红色错误块。
 *   数学含义就是一对竖线，所以定义成 `|`；`\left\ert ... \right\ert` 也随即可用。
 */
window.MathJax = {
  tex: {
    macros: {
      ert: "|",
    },
  },
};
