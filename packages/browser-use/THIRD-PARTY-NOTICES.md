# 第三方声明

`@free-lzj/dsh-browser-use` 的 `src/`、`tests/` 是为这个插件新写的代码；`extension/`
目录不是——它是第三方作品的构建产物，随本包一起分发，按 MIT 的要求在此附上版权与
许可声明。

## extension/

| 项 | 值 |
|---|---|
| 上游 | [Tencent/BrowserSkill](https://github.com/Tencent/BrowserSkill) |
| 基线 | tag `dsh-plugin-v0.6.0`，commit `84e3a24`，protocol 2.0 |
| 本仓库的 fork | [`vendor/browser-skill`](https://github.com/Free-LZJ/free-dsh-plugins/tree/main/vendor/browser-skill) |
| 形式 | wxt 构建出的 MV3 扩展（未压缩，解包加载） |
| 修改 | 有。会话就地接管用户窗口中的标签页（上游为新建 Agent Window），不搬动用户页面 |

被修改文件的清单与每处改动的语义见仓库内
[docs/browser-skill-fork.md](https://github.com/Free-LZJ/free-dsh-plugins/blob/main/docs/browser-skill-fork.md)
与 `vendor/browser-skill/FORK.md`。

## 许可全文

```text
MIT License

Copyright (c) 2026 Tencent

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 未随包分发

- **`bsk`（BrowserSkill CLI）**：本包通过 `bsk mcp`（stdio）调用使用者自己安装的
  可执行文件，不复制、不打包。其许可与授权见其发布方。
- **`browser-skill` 技能文本**：本包的 `src/skill.ts` 是按公开 CLI 契约与该技能的
  行为规范重写的说明文，不是原文复制。
