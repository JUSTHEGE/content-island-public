# 内容岛 · Content Island

**让编导从一段参考视频走到一版能拍的稿子，再把确认过的片段剪成短片。**

我负责内容岛的需求梳理、交互设计、开发和团队推广。这里展示从原工程抽取的 TypeScript 源码，沿用原来的目录，方便从界面找到请求、业务规则和测试。

![内容岛工作台功能总览](docs/assets/overview.svg)

## 从三个问题读代码

| 产品问题 | 实现 | 验收 |
| --- | --- | --- |
| 同一段逐字稿只换标题，评分为什么会变？ | [正文与规则版本的指纹、PostgreSQL 并发锁](lib/material-analysis-cache.ts) | [5 个并发请求只触发 1 次模拟调用](scripts/material-analysis-cache.integration.test.ts) |
| 两个模型改同一份稿，其中一个超时怎么办？ | [文案改写接口](app/api/rewrite/route.ts) · [编辑约束](lib/writing.ts) · [模型适配](lib/models.ts) | [并行返回与失败隔离](scripts/rewrite-runner.test.ts) · [字数、事实与段落校验](scripts/writing.test.ts) |
| 怎么避免混剪时突然冒出第二个开场？ | [前贴定位](lib/mixcut/placement.ts) · [片段组合约束](lib/mixcut/rules.ts) · [切镜时保护口播](lib/mixcut/scene-boundaries.ts) | [片段选择与顺序](scripts/mixcut.test.ts) · [切点测试](scripts/mixcut-scene-boundaries.test.ts) |

## 产品里的取舍

**筛选参考稿**　有一次，相同正文在两个标题下分别得到 57 分和 61 分，刚好落在 60 分筛选线两侧。把标题移出评分输入后，同版本、同正文共用一份分析。正文或量表变化仍会重新计算。这次修复验证了评分一致性，素材是否值得拍还要由编导判断。

**交付成片**　[混剪界面](app/components/mixcut-workspace.tsx)把模型建议变成可以回看的片段。编导可以核对原句、微调切点，确认后才交给[渲染流程](lib/video-workbench/render.ts)。[时间线](lib/video-workbench/timeline.ts)保留成片片段与原素材之间的映射。

![内容岛制作流程](docs/assets/workflow.svg)

## 本地验证

Node.js 22.13+，推荐 Node.js 24。默认测试不需要登录、外部 API 密钥或数据库。

```sh
npm ci
npm test
```

默认测试覆盖评分规则、并发返回、文案输入、素材权限判断、前贴处理、切镜和时间线等。需要模型返回的用例使用模拟响应。

另外提供 `npm run test:pg` 验证真实数据库上的并发去重。仅使用单独创建的本机测试库 `island_scoring_cache_test`，将连接地址写入环境变量 `ISLAND_TEST_DATABASE_URL`。测试账号需要在该库创建测试表的权限。请使用全新的空库，避免已有缓存影响结果。该项独立于默认测试。

## 公开版边界

这是内容岛的**核心源码展示版**。改写路由、混剪界面、素材队列和渲染模块保留业务代码供阅读，依赖未公开的鉴权、存储、队列及运行环境，无法单独启动完整站点。公开版替换了数据库测试连接和视频模型适配器，新增独立的测试入口。企业品牌、业务数据、账号、部署配置、内部运维文档和提交历史均未迁入。

仅供查阅与技术交流。本仓库未授予额外的代码复用许可。
