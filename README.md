# LogicMap

在左侧阅读论文 PDF，在右侧查看每个句子的承接、展开和可能缺少衔接的分支。[打开工作台](https://paper.thanejoss.com/)

## 使用

1. 打开即显示带人工标注的示例论文，可以直接体验原文与逻辑树的联动。
2. 选择或拖入不超过 50 MiB 且带文字层的 PDF。浏览器通过 pdf2md 转为 Markdown，并将清洗后的句子对应回原页位置。扫描件需先做 OCR。
3. 选择「分析句间关系」，输入自己的 OpenAI API 密钥。本站 Worker 将候选句、上下文和判定问题发送给 Decisions API。费用计入该密钥对应的 OpenAI 项目。
4. 悬浮原文句子查看深色高亮，点击固定选择。选中逻辑树节点可返回原文，查看该句承接的前文和后续展开。

PDF、密钥和分析结果只用于当前页面会话。应用没有上传原始 PDF、保存稿件、保存密钥或记录请求正文的业务代码。刷新页面将清除本次工作。

## 关系与生成树

关系集覆盖研究论文中可在句子之间观察到的论述功能，包括定义、背景、证据、推断、方法、结果、条件、转折、并列及推理缺口等。每种标签都有方向和判断标准。第一版包含 27 个可连边的标签，以及「无直接联系」「不确定」两种不连边判定。完整清单、研究来源、候选句与主边选择规则见 [关系研究与判定规则](src/analysis/README.md)。

每条边从先出现的句子指向后出现的句子。关系标签描述后句相对前句起的作用。因此，结论在前、证据在后时，后句仍可标为「提供证据」。系统先选取邻近句及有词汇联系的远处候选，再批量判断每对句子的联系。每个目标最多保留一条主边，强度足够的其余联系作为交叉引用保留。无法可靠连接的句子保留为独立根，具有独立引题功能的根与待复核分支分别显示。

系统不会穷举全文的每一种句对。候选检索可能漏掉没有共同字词的跨页呼应。模型给出的标签与置信度供作者复核，不能作为论证真伪的判定。

## 开发

使用 Node.js 24.22 或更高的 24.x 版本和 npm。在项目根目录运行：

```sh
npm ci
npm run lint
npm run typecheck
npm test
npm run build
```

运行 `npm run dev` 同时启动网页与本地 Worker。生产构建输出位于 `.cloudflare/output/v1`。在已获项目部署权限的环境中，`npm run deploy:built` 上传已构建版本，`npm run deploy` 会先重新构建。项目的 Worker 名称是 `logicmap`，自定义域名为 `paper.thanejoss.com`。

Cloudflare Worker 提供同源 `POST /api/analyze`，每批处理最多 12 个目标句，按整篇文档中的句子编号返回主边、交叉边和独立根。单次提交上限为 3000 句、每句 8000 个 UTF-16 代码单元、JSON 请求体 2 MiB。接口用本次请求携带的 Bearer 密钥访问 OpenAI。

协作规范取自 [ThaneJoss/Agents.md](https://github.com/ThaneJoss/Agents.md)。PR 和主分支的质量检查复用 [ThaneJoss/github-ci](https://github.com/ThaneJoss/github-ci)。

## 参考

- [OpenAI Decisions API](https://developers.openai.com/api/docs/guides/decisions)
- [Rhetorical Structure Theory 关系定义](https://www.sfu.ca/rst/01intro/definitions.html)
- [Penn Discourse Treebank](https://www.seas.upenn.edu/~pdtb/)
- [pdf2md](https://www.npmjs.com/package/@opendocsg/pdf2md)
