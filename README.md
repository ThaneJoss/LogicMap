# LogicMap

在左侧阅读论文 PDF，在右侧查看每个句子的承接、展开和可能缺少衔接的分支。[打开工作台](https://paper.thanejoss.com/)

## 使用

1. 无需登录即可体验示例论文的关系图、论证块和大纲。上传 PDF 前，请用 [ThaneJoss 通行密钥](https://login.thanejoss.com/) 登录。已有统一账户可直接使用。
2. 选择或拖入不超过 50 MiB 且带文字层的 PDF。浏览器用 pdf2md 清洗和定位句子，成功读取后自动上传原件。扫描件需先做 OCR。存档失败时仍可阅读，并可点「重试存档」。
3. 在「我的文件」中点击文件名即可重新打开原件，分句和分析版本一致时自动恢复进度。列表按最近上传时间排序，同一份 PDF 只显示一次。刷新页面或换设备后，登录同一账户即可使用。未登录时上传的旧档案没有账户归属，需重新上传一次。
4. 需要新结果时，先在[账户中心的充值页](https://account.thanejoss.com/recharge)保存自己的 OpenAI 项目 API 密钥，再点「分析句间关系」或「继续分析」。每位用户都需单独设置，平台不提供共享密钥。每批会把整篇清洗后的句子发给本站，Worker 只把候选句、目标句、相关上下文和判定问题发给 Decisions API。新分析的费用计入该密钥对应的 OpenAI 项目。
5. 原文随整页滚动。悬浮句子预览上下文，点击固定选择。原文与右侧视图可以相互定位，切换视图沿用选中的句子。窄屏在「文稿原文」和「论证结构」间切换，未改选句子时切回原文会保留阅读位置。

## 从结论读回证据

选中示例的 S6。作者同时声称查询更快、检索质量得以保持。前一项要看 S4 的耗时变化，后一项要看 S5 的召回率。切换右侧视图可以分别核对这两句在论证和行文中的位置。

- **关系图**按原文顺序排列已分析的句子。每个圆点对应一句，箭头从前文指向后文，标签说明后句的作用。实线表示主要承接，虚线表示交叉联系。长距离连线可能共用一段路径。点击「聚焦本句」只保留与选中句直接相连的前后文，并展开这些句子的全文。再次点击可返回全图。
- **论证块**按文稿的小节和段落组织原句，列表项单独成块。点击块标题可以折叠内容，点击来源编号可以跳回对应原句。分析尚未完成时也可阅读全文，未处理的句子显示为「待分析」。
- **大纲**按主要承接关系展示可折叠的分支。选中句子的全部联系仍可在下方查看。

视图共享同一份分析结果，切换和聚焦均在浏览器内完成。段落边界只用于组织阅读，不会自动生成句间关系。

## 正文与分句

浏览器根据标题、图表题注和相邻文本块识别正文。图表内的标签与数值、题注、独立公式、致谢和参考文献等内容会尽量从分析中排除，仍可在 PDF 原文中查看。跨栏或跨页的同一句话共用一个编号，保留各部分在原文中的位置。复杂排版可能导致漏句或误拼，请结合原文核对。

图注前连续出现两个明确标签时，清洗器会检查整组文字。组内至少有四个文本块时，还会排除不超过 48 个字符、最多 8 个词的疑似图内操作名及拆开的单词。完整短句、列表项和以冒号结尾的引导语保留。

当前[分析版本](src/archive/index.ts)为 `analysis-5`。即使分句完全相同，旧版的分析结果也不会自动恢复或按批复用。原件、旧关系和操作日志继续保留。更新前已打开的文稿，请刷新页面后从「我的文件」重新打开。打开文稿不会触发推理，只有主动发起新分析才会使用个人密钥。

## 文件、日志与分析结果

**导入后，本站将保留 PDF 原件、文件名、操作日志和分析关系，直至管理员手动删除。** 只上传有权存档的文件。内置示例不触发上传。其他已登录用户仍须上传相同的 PDF 原件才能复用相同分句和版本的关系结果，无法使用别人的导入令牌。

- 私有 R2 存储桶以 `<小写 SHA-256>.pdf` 为对象名。Worker 校验实际上传的文件字节，改名不影响识别。网站没有按哈希公开下载、查询或删除档案的接口。
- D1 的 `documents` 记录文件摘要和大小，`visits` 记录每次导入和重新打开。
- `document_names` 按账户和文件摘要保存最近上传的文件名。其他账户即使上传了相同内容也看不到这个名称。以前登录后导入的文件未记录原名，列表用上传日期和摘要前八位代替。
- 每批关系、根节点、待复核分支和[逐题判定记录](src/analysis/README.md#逐题核查)写入 `relation_batches`，可通过 `relations` 视图逐条查询。只有文件哈希、分句摘要和分析版本都一致才复用结果。完整命中时无需密钥。中断后从首个缺失批次继续，失败的批次不会写入关系表。多人同时首次分析同一批时可能分别产生费用，系统只保留首个成功写入的结果。修改 PDF 清洗、分句、模型、提示词、组批或选边规则时应同步更新 [分析版本](src/archive/index.ts)。
- `activity` 按导入编号记录导入、恢复、成功分析、复用批次和分析失败，包含时间、句子范围和状态码。新导入通过 `visits.user_id` 关联统一账户 ID。接入前的匿名导入没有归属，不计入任何账户。日志不含论文正文、原文件名、浏览器标识、IP 地址或 API 密钥。PDF 自身可能包含作者等元数据。Worker 仅用请求来源 IP 做上传限速，每个 Cloudflare 执行位置每分钟允许 5 次导入。
- 账户中心按用户加密保存个人密钥。工作台没有密钥输入框，也不接收明文密钥。导入令牌只保存在页面内存，D1 中只存令牌的摘要，24 小时后可从列表重新打开以获取新令牌。令牌过期不会删除档案。OpenAI 另有[数据保留政策](https://developers.openai.com/api/docs/guides/your-data/#v1decisions)。

开始新分析前，工作台会先检查当前账户的个人密钥状态。密钥未设置、无效、权限受限或额度耗尽时，点击提示中的「前往账户中心充值」即可在新标签页处理。额度耗尽后不会继续请求 OpenAI，需更换密钥或在 OpenAI 补充额度后手动重新启用。回到原标签页即可继续分析。普通限流不会停用密钥，稍后可手动重试。

## 统一账户

[账户中心](https://account.thanejoss.com/login) 显示本月 UTC 的导入次数、去重论文篇数和新分析批次，从列表重开不计入导入次数或论文篇数，恢复或复用结果不计入新分析。退出当前统一会话后，其他站点上的同一会话也会失效。重新登录后可从「我的文件」恢复分析。

- `GET /api/auth/login` 跳转到统一登录。客户端 `logicmap` 只请求 `profile`，固定回调为 `https://paper.thanejoss.com/api/auth/callback`。使用随机 state、授权码和 S256 PKCE，令牌只保存在本域 Secure、HttpOnly、SameSite=Lax Cookie 中。
- `GET /api/auth/analysis-key` 通过当前登录会话确认个人密钥状态，要求 `X-LogicMap-User` 与当前账户一致。只返回状态，查询不会调用 OpenAI。每批新分析仍会单独检查用户和可用密钥。
- `GET /api/auth/get-session` 只返回当前账户 ID 与昵称或 null。`POST /api/auth/sign-out` 需要同源请求。上传和分析均由服务端再次校验会话，分析需要与导入时相同的账户。登录验证只向登录站发送站点令牌，不转发 PDF、导入令牌或 OpenAI 密钥。
- `GET /api/auth/usage` 仅接受账户中心的 `usage:read` 令牌，只返回本人本月汇总。统计以登录服务签发的账户 ID 为准。

## 关系与生成树

关系集覆盖研究论文中可在句子之间观察到的论述功能，包括定义、背景、证据、推断、方法、结果、条件、转折、并列及推理缺口等。每种标签都有方向和判断标准。第一版包含 27 个可连边的标签，以及「无直接联系」「不确定」两种不连边判定。完整清单、研究来源、候选句与主边选择规则见 [关系研究与判定规则](src/analysis/README.md)。

分析先让模型从多个前句中选出最直接的承接对象，也允许独立开篇、行文引导、图表或公式说明、承接整段。第一句无需前文。候选不足或前文选择分数偏低时，如果还有可补入的前文，系统会扩大范围再问一次。选择前文后，再判断后句相对前句的具体作用。

前文选择和关系类型分别打分。前文明确但具体类型分数偏低时，工作台会保留主边并标注「类型待核」。如果两个阶段相互矛盾，或扩展后仍没有可靠的选择，工作台会标明待核原因。可以在右侧下方的句子上下文中查看分数或点击相关段落的原句。

每批最多 12 个目标句，未命中缓存时依次调用 1 至 3 次 Decisions API。部分阶段失败时不保存半批结果。手动重试会重新处理该批，之前成功的请求可能已计费。账户中心的批次数统计按完整批记录。候选仍可能遗漏远距离指代，模型分数未经过概率校准，请结合原文复核。

## 开发

使用 Node.js 24.22 或更高的 24.x 版本和 npm。在项目根目录运行以下检查。

```sh
npm ci
npm run lint
npm run typecheck
npm test
npm run build
```

运行 `npm run dev` 将迁移本地模拟 D1 并启动网页和 Worker。首次运行如有提示，确认应用本地迁移即可。开发模式使用固定的本地 UUID，数据位于 `.cloudflare/state`，不会修改生产库。本地可浏览交互示例。OAuth 客户端只接受正式域名，测试使用隔离的 Miniflare D1、R2、本地登录服务替身和模拟推理服务。

- 同源 `POST /api/documents` 接收带长度的 `application/pdf` 原件。请求头 `X-Content-SHA256`、`X-Sentences-SHA256`、`X-Sentence-Count` 对应原件摘要、[分句摘要](src/archive/shared.ts)和句子数。可选请求头 `X-File-Name` 使用 `encodeURIComponent(file.name)` 编码。响应包含本次导入令牌、已完成句数和关系图。
- 文件列表与重开接口均要求同源 POST 和登录会话，`X-LogicMap-User` 必须与当前账户一致。`/api/documents/list` 按 `X-File-Offset` 指定的偏移量（默认 0）返回最多 30 个文件及 `hasMore`。`/api/documents/file` 按 `X-Content-SHA256` 取回当前账户曾上传的原件。浏览器校验文件、重新分句后，将原件摘要、分句摘要和句子数发送至 `/api/documents/reopen`，无需再传原件。返回格式与导入相同。
- 同源 `POST /api/analyze` 需要统一登录会话及 `X-Document-Token`，拒绝客户端提交的密钥。按全文编号每批处理 12 个目标句，最后一批可不足 12 句。一次分析上限为 3000 句、每句 8000 个 UTF-16 代码单元、JSON 请求体 2 MiB。

## 部署与管理

首次发布前在目标 Cloudflare 账号准备私有 R2 桶 `logicmap-pdfs` 和 D1 库 `logicmap-archive`。已有同名资源时核对归属与权限，跳过相应创建命令。保持桶私有，不配置自动清理规则。以下操作需要相应 Cloudflare 权限。

```sh
npx cf r2 buckets create --name logicmap-pdfs
npx cf d1 create --name logicmap-archive
export LOGICMAP_DB_ID='<上一步返回的生产 D1 UUID>'
npx cf d1 migrations apply "$LOGICMAP_DB_ID"
```

发布前先在 [统一登录](https://github.com/ThaneJoss/login) 登记上述回调和授权范围。核对 [Worker 绑定](cloudflare.config.ts) 中的 `LOGIN` 指向 `login`，以及 `DECISIONS` 指向 [account](https://github.com/ThaneJoss/account) 的具名入口 `LogicMapDecisions`，确认已应用截至 `0003_file_list.sql` 的全部迁移或由生产构建在部署前自动应用。`npm run deploy` 构建并部署，`npm run deploy:built` 上传 `.cloudflare/output/v1` 中的已有构建。Worker 名为 `logicmap`，自定义域名为 `paper.thanejoss.com`。上线后导入即开始长期保存数据，可能产生存储和请求费用。

管理员从有权限的终端运行以下命令，使用项目的 cf 登录凭据。先设置 `LOGICMAP_DB_ID`。如果更改桶名，也要设置 `LOGICMAP_BUCKET` 并保持与 Worker 绑定一致。

```sh
node scripts/archive-admin.mjs list
node scripts/archive-admin.mjs logs
export HASH='<完整的 64 位小写 SHA-256>'
node scripts/archive-admin.mjs show "$HASH"
node scripts/archive-admin.mjs logs "$HASH"
npx cf r2 objects get "$HASH.pdf" --bucket-name "${LOGICMAP_BUCKET:-logicmap-pdfs}" > "$HASH.pdf"
```

列表和日志每次最多显示最新 100 条。列表中 `imported=0` 表示尚未完成首次存档，可能仍在上传或遇到错误。删除单份档案时运行 `node scripts/archive-admin.mjs delete "$HASH"`，再次输入完整摘要确认。此操作影响共享该文件的所有导入记录。脚本先阻止新访问，删除 R2 原件后再级联删除 D1 中的文件名、关系、导入和日志。写入期间请稍后重试。若删除中断，核对数据库和桶后重跑同一命令。删除不阻止以后重新上传。

协作规范取自 [ThaneJoss/Agents.md](https://github.com/ThaneJoss/Agents.md)。PR 和主分支的质量检查复用 [ThaneJoss/github-ci](https://github.com/ThaneJoss/github-ci)。

## 参考

- [OpenAI Decisions API](https://developers.openai.com/api/docs/guides/decisions)
- [Rhetorical Structure Theory 关系定义](https://www.sfu.ca/rst/01intro/definitions.html)
- [Penn Discourse Treebank](https://www.seas.upenn.edu/~pdtb/)
- [pdf2md](https://www.npmjs.com/package/@opendocsg/pdf2md)
