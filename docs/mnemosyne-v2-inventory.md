# Mnemosyne v2 · 日用功能盘点与取舍建议

**后续前端接入**　先读[跨模块前端基线](mnemosyne-v2-frontend.md)和[02d 设置原型](prototypes/Mnemosyne-02d-Settings.html)。包括没有样图的新功能。设置、悬浮球、气泡及控件以 02d 为准，其余沿用 R4 和已确认更正。

2027-01-02 更新 · 讨论版。日用基线 [v1.4.92 · 1b46d7e](https://github.com/Roballz/liminal-axis-mnemosyne/tree/1b46d7eb972d9874ba8029b60c6c131c5189c76d)（`work/daily-memory-mvp-baibai`）。本表以该提交的代码为准，不用旧说明推断当前行为。日用现状中的数值为代码常量或出厂默认值，个人配置与 v2 新默认值另行标明。

**先读[首版设计共识](mnemosyne-v2-design.md)。** 已确定世界地图双入口、生活小档案集中管理及个人视图、摘要三视图沿用既有压缩。2026-12-21 已确认 [B 楼层审核与批量修订](mnemosyne-v2-floor-review.md)、[C 摘要、合并与批量修订](mnemosyne-v2-summary.md)和 [D 模型输入、填表与返回审核](mnemosyne-v2-generation.md)。2026-12-22 已确认 [O 本机档案、分支与原文修订](mnemosyne-v2-archive.md)、[N 前情、状态与正文生成保护](mnemosyne-v2-injection.md)和 [E 人物名册与生活小档案](mnemosyne-v2-characters.md)。2026-12-24 已确认 [F 地点目录、空间关系与地图](mnemosyne-v2-map.md)和 [G 物品](mnemosyne-v2-items.md)。另已确认[物品正文旁注、时间标签与宏的取舍](mnemosyne-v2-design.md#正文标签与宏)。2026-12-25 确认 [H 计划与悬念](mnemosyne-v2-plans.md)、[I-A 事件链与概要](mnemosyne-v2-events.md)。2026-12-26 确认 [I-B、I-C](mnemosyne-v2-story.md)、[暗线与手动整理](mnemosyne-v2-side-prompts.md)和[正文归档提示词](mnemosyne-v2-story-prompts.md)。2026-12-27 确认 [J 自定义表格与批量补表](mnemosyne-v2-tables.md)及[完整提示词与四组 JSON](mnemosyne-v2-table-prompts.md)。2026-12-28 确认[删除 K 原变量系统](#k-变量与结构化状态)及[活跃 S 详情的选择](mnemosyne-v2-story.md#活跃-s-详情的选择)。2026-12-29 确认 [L 额外知识库与资料沉降](mnemosyne-v2-knowledge.md)。2026-12-30 确认 [M 剧情召回与测试台](mnemosyne-v2-recall.md)。2026-12-31 确认 [P 备份、恢复与空间维护](mnemosyne-v2-backup.md)。2027-01-01 确认 [Q 模型通道、设置与更新](mnemosyne-v2-channels.md)。2027-01-01 确认 [R 旧档迁移、资料整理与版本切换](mnemosyne-v2-migration.md)。2027-01-01 确认 [A 界面和搜索](mnemosyne-v2-interface.md)及 [N 前情固定](mnemosyne-v2-injection.md#前情固定与刷新)，首版盘点完成。没有删除日用功能，也没有读取私人档案或调用模型。

**2027-01-02 界面定稿**　[设计、交互及三处待改](mnemosyne-v2-r4.md) · [R4 单文件原型](prototypes/Mnemosyne-v2-Prototypes-R4.html)。三套主题全部保留。评审只更新界面与操作，未演示的功能按各模块已定方案执行。

## 用这份清单做决定

- **保留**表示保留使用效果和关键约束。符合新边界且有回归用例的实现可以复用。**重做**表示需求有价值，界面、写入方式或调用路径需要重建。
- **合并**表示共用入口或实现，仍保留各自的数据语义、权限和作用范围。**删除**只指独立版不再提供相应的运行路径，旧数据、迁移读取和必要回归样本另行处理。标记「待问」的项目先保留可恢复路径。
- 讨论时可以直接用编号，例如「D01 保留，D03 想调整」。每节列明主要依赖、来源和讨论进度。源码链接固定到日用提交，避免误读重构分支上较早的实现。

## 先看影响最大的几项

| 优先讨论 | 为什么会影响其他模块 |
| --- | --- |
| 聊天楼层怎样改一条记忆 | 改当时的记录、改当前资料、撤销本楼操作的影响范围不同。先定这一点，人物、物品、生活档案和表格才能共用编辑体验。 |
| 哪些事实随楼层回退 | 现有聊天旁注、逐楼变动、本机档案、表格快照各有职责。若直接删除旧字段，回退、来源审核和分支会同时受影响。 |
| 哪些功能值得独立存在 | 局势卡与 K 原变量系统彻底移除，好感默认关闭。压缩续聊暂缓，只留两个历史宏，移除专用迁入 Horae 的入口。隐藏一个入口和彻底停止记录需要分开决定。 |
| 独立插件怎样脱离柏宝书 | 当前向量存储仍能实际走柏宝库，旧设置与聊天数据也有兼容读取。建议先证明本机路线可重建，再移除在线依赖。 |
| 长档卡顿先查哪里 | 分组全量挂载、逐楼监听、状态重放、归档刷新和向量评分都值得测。已有的按需展开、分批展示、去重和后台任务应留下。 |

共 **18 个模块、153 条讨论项**。按当前表格归类，保留及优化 74 条、重做 39 条、合并 26 条、删除 13 条、新增 1 条。其中包含新视图的缺口和跨模块操作，条数不等于互相独立的已上线功能数。

| 模块 | 条数 | 模块 | 条数 |
| --- | ---: | --- | ---: |
| [A 全局界面与宿主入口](#a-全局界面与宿主入口) | 8 | [B 聊天楼层与逐项审核](#b-聊天楼层与逐项审核) | 10 |
| [C 摘要、合并与浏览](#c-摘要合并与浏览) | 11 | [D 模型输入、格式与返回审核](#d-模型输入格式与返回审核) | 9 |
| [E 人物名册与生活小档案](#e-人物名册与生活小档案) | 9 | [F 地点目录、空间关系与地图](#f-地点目录空间关系与地图) | 8 |
| [G 物品](#g-物品) | 5 | [H 局势、计划、悬念与伏笔](#h-局势计划悬念与伏笔) | 4 |
| [I 剧情档案](#i-剧情档案) | 11 | [J 自定义表格与批量补表](#j-自定义表格与批量补表) | 9 |
| [K 变量与结构化状态](#k-变量与结构化状态) | 4 | [L 额外知识库](#l-额外知识库) | 5 |
| [M 索引、召回、重排与详情](#m-索引召回重排与详情) | 17 | [N 前情、状态与正文生成保护](#n-前情状态与正文生成保护) | 7 |
| [O 本机档案、分支和原文修订](#o-本机档案分支和原文修订) | 12 | [P 备份、恢复与空间维护](#p-备份恢复与空间维护) | 9 |
| [Q 模型通道、设置与更新](#q-模型通道设置与更新) | 8 | [R 外部读取、迁移与发布边界](#r-外部读取迁移与发布边界) | 7 |

[基线对照、旧代码候选、参数和性能复核](#核查与迁移注意事项)

## A 全局界面与宿主入口

**2027-01-01 已定。** [A01–A08 界面与搜索](mnemosyne-v2-interface.md)统一承接 [Q04](mnemosyne-v2-channels.md#停止入口与行为)的后台任务及全插件提示。悬浮球关闭时保留提示与入口。

来源以柏宝书界面为主，后续增加独立品牌、备份提示和新页面。依赖 TT 或 ST 的扩展入口、消息 DOM 和本机偏好。

**[B 已定](mnemosyne-v2-floor-review.md#楼层卡片与写入方式)**　卡头紧凑、双页签、异常可直达。主题及快捷位遵循 A，视觉参数由原型验证。

**[C 已定](mnemosyne-v2-summary.md#日常摘要和积压)**　积压异常用插件气泡，直达未摘清单。记住摘要视图，临时定位不改偏好。

**[M14 已定](mnemosyne-v2-recall.md#召回测试台)**　提供召回测试台和独立结果页，能直接运行纯程序对照。入口与本轮正式注入详情区分。

| 编号 | 日用现状 | v2 建议与理由 |
| --- | --- | --- |
| A01 | 扩展菜单、可选顶栏和输入框上方快捷按钮，宿主重建时补挂 | **合并**　魔杖先开宿主菜单，再选插件入口。顶栏、输入框快捷按钮可选。共用导航与返回，不重复挂载。 |
| A02 | 可拖动悬浮球，自定义图片、形状、大小和透明度 | **重做**　保留自定义外观和拖动，短按恢复浏览，长按快捷菜单。聊天直达地图、详情与任务。 |
| A03 | 摘要、物品、场景、角色、变量、档案、事件、表格、设置九个一级入口 | **重做**　首页、记忆、世界、剧情、资料库、管理加独立设置。首页保留最近访问、固定访问、快捷操作与筛选视图。 |
| A04 | 导航上下位置、窄屏再点当前页关闭、窗口拖动和上次页面 | **保留**　六项常驻、各自保留路径。当前项深入时逐层退回，一级再点可收起。长按当前项或下滑底栏也可收起。适配系统返回，保护草稿和定位。 |
| A05 | 日间、夜间、粉彩、木白、跟随 ST，楼层样式与主窗联动 | **重做**　明暗与跟随宿主，独立字体、字号、行距及动效偏好。02d 仅自定义展开四款字库与本机导入，界面小、标准、大三档。[四档密度](mnemosyne-v2-interface.md#列表密度)可按模块覆盖。数码档案馆、深空终端、现代典藏均保留。每套自带通用封面，可换图。 |
| A06 | 样式隔离、键盘方向键保护、自增输入框、图标回退、弹窗选择器 | **合并**　统一搜索选择器、全屏编辑、输入法保护、帮助、图标回退与样式隔离。 |
| A07 | 显示内部编号、备份状态、更新提示与顶部通知 | **合并**　插件提示统一改走气泡，统一为全部、仅异常、关闭一般提示。任务缩成标记，严重阻塞持续可查。首页常显备份状态。气泡可调宽高、字号、透明度、阴影及局部玻璃。 |
| A08 | 补充需求，跨模块查找资料 | **新增**　[全局搜索](mnemosyne-v2-interface.md#全局搜索)支持同记录多关键词、高亮片段、分类、定位和返回。 |

**后续验证**　三套主题按 [R4 验收清单](mnemosyne-v2-r4.md#后续验收)复核真机阅读与管理。

源码与用例　[index.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/index.ts) · [App.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/App.vue) · [registry.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/pages/registry.ts) · [FloatingOrb.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/components/FloatingOrb.vue) · [ui.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/state/ui.ts) · [quickReply.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/quickReply.ts) · [ui-performance.test.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/pages/ui-performance.test.ts)

## B 聊天楼层与逐项审核

楼层卡和逐楼变动来自旧框架，事件、来源恢复、标签和生活记录已扩展。依赖消息身份、当前 swipe、L0、变动记录和档案校验。**B01–B10 已确认**，详见[楼层审核与批量修订](mnemosyne-v2-floor-review.md)。

| 编号 | 日用现状 | v2 建议与理由 |
| --- | --- | --- |
| B01 | 按设置在 AI 楼层挂摘要，卡头显示时间、预览和处理状态，抽屉按需创建 | **重做**　保留轻量卡头、摘要预览、状态和变动计数。展开为「摘要」「本楼变动」，首次显示摘要，以后记住上次选择。异常在两页签上方可见。 |
| B02 | 逐楼手动摘要、重生成、删除，显示忙碌状态 | **保留**　可仅重生成摘要正文，也可按 C 的选择只重生成指定字段。默认保留手改、补录、撤销意图和手动关联。列明影响，失败留原结果。 |
| B03 | 番外标记可撤销，排除该楼记忆处理 | **保留**　保留可逆排除。若已写入上层总结，提示影响范围与处理入口。与隐藏、未检查、删除分开。 |
| B04 | 就地改摘要正文、时间、地点及部分人物、主角、物品、场景、计划和变量变动 | **重做**　除已删除的 K 变量外，逐字段修正、撤销、补录，整类遗漏也可补。长文先看变化片段，可展开全文。区分纠正本楼、撤销本楼变动、修改当前资料。 |
| B05 | 在场、提及、概念、伏笔四组标签可增改删，区分未标注与空列表 | **保留**　保留分组去重、旧值核对和独立保存。在场与提及可直接移动，未标注与明确为空分开。 |
| B06 | 生活小档案按本楼新增、更新、沉降、移除呈现，可改或撤销单项 | **保留**　支持补录、修改、撤销、查看历史和当前条目。保留稳定编号与当时依据，撤销移除不得误删现有记录。 |
| B07 | 楼层查看关联事件，查链、选链、新建并关联或移除，支持从聊天多选 | **合并**　同一成员编辑器也给摘要页和事件页用。区分移出链与删除链。 |
| B08 | 楼层摘要待重新归档、核对原文及确认入口 | **合并**　共用档案审核动作，显示异常及恢复范围。手动停止正文生成时仅通知。 |
| B09 | 表格实际写入、字段前后差异等尚未形成统一的逐楼审核区 | **重做**　按表和行列出，再展开字段前后值。支持逐项修正、补录、撤销。区分待确认和真实写入，跨楼补表按区间去重。 |
| B10 | 聊天重绘、换楼、切换 swipe、切聊天时重新挂载或更新卡片 | **保留**　复用批量调度、共享样式和版本校验。切换后旧草稿需重新核对，勿重刷全部楼层。 |

**已定**　自动写入，可选检查标记，不做逐楼强制审批。受保护操作待确认与来源异常独立处理。

源码与用例　[floorPanel.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/floorPanel.ts) · [FloorPanel.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/components/FloorPanel.vue) · [floorMetadata.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/components/floorMetadata.ts) · [FloorEventAction.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/components/FloorEventAction.vue) · [UnarchivedSummaryAction.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/components/UnarchivedSummaryAction.vue) · [apply.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/apply.ts) · [FloorPanel.performance.test.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/components/FloorPanel.performance.test.ts)

## C 摘要、合并与浏览

柏宝书的摘要树和生成引擎已接入独立档案、来源验证和连续合并规则。**C01–C11 已确认**，详见[摘要、合并与批量修订](mnemosyne-v2-summary.md)。

**[B 已定](mnemosyne-v2-floor-review.md#单次审核与批量修订)**　主动开启批量修订，草稿在本机暂存并可跨视图继续，统一审核归档。仅重生成摘要正文与完整重生成分开。

| 编号 | 日用现状 | v2 建议与理由 |
| --- | --- | --- |
| C01 | 自动摘要、手动单楼、开场白建时间锚、发送或重新生成前处理已稳定的上一楼 | **保留**　按消息角色和最终版本选择目标。不能把正在改写的末楼先摘进去。时间按 D05 逐端提取。 |
| C02 | 未摘楼层清单与分页，发现积压时等待、补洞或暂停正文并提示 | **保留**　缺口清单和快捷处理配合插件气泡，积压提示不插入聊天记录。 |
| C03 | 按每批字数与楼数拆批，失败重试、回退逐楼、单楼失败停在原处、进度与停止 | **合并**　单楼、多楼共用「生成与修订」。支持快速补摘、快速补摘＋资料补建、完整补摘。已有摘要可补建资料或修订指定字段。保留重试、逐楼失败即停、计数和取消。 |
| C04 | 自动 L0→L1、二次及更高层总结，不同阈值、保留近期叶子、连续同层窗口和逐层检查 | **保留**　已定。沿用已有窗口与用户配置，禁止跨散点凑数，日期不改变压缩资格。L1 及以上按[时间锚点要求](mnemosyne-v2-summary.md#总结正文中的时间锚点)保留各阶段的日期和已有精度。 |
| C05 | 立即检查阈值、长按多选、全选根节点、连续手选合并、旧来源核对 | **保留**　分清手选和自动阈值。手选可跨层，预览覆盖区间和最高所选层再加一的结果，可调整起止范围再合并。 |
| C06 | 摘要树逐级展开、字数角标、首尾预览、搜索正文或时间、按楼号查找和高亮 | **重做**　首次时间线，以后记住上次视图。三种视图共用组合筛选、多选和草稿。时间不明、跨日及密集日仍可按楼定位。保留星轨时间线和来源层级。短标题及分章可选，旧档无须补齐。 |
| C07 | 单条编辑、删除、批量删除所选及后代，旧总结来源确认与单层重生成 | **保留**　增加批量解散合并并保留下级。区分解散、删指定记录和连同后代删除，预览覆盖、上层依赖及原文窗口变化。 |
| C08 | 粘贴旧总结，手填覆盖截止楼层，作为独立历史节点参与窗口计算 | **合并**　移入 R 的迁移工具，保留已有历史节点、导入来源、覆盖和解除覆盖，不补造逐楼依据。 |
| C09 | 按近期 AI 条数保留原文，旧楼自动隐藏或恢复，用户消息及特殊楼有各自规则 | **保留**　一起核对原文窗口、摘要覆盖和注入去重。只恢复插件自己改变的隐藏状态。[手动、A 滑窗和 B 分批](mnemosyne-v2-summary.md#原文隐藏与批次)与前情策略联动。 |
| C10 | 摘要与其他注入的本地 token 估算、已显示数量、加载更多 | **合并**　合入注入预览和列表统计，标出估算口径，避免滚动时重复拼装提示词。 |
| C11 | 逐条和批量标为公开，填写理由，影响人物相关筛选 | **删除**　首版用历史标签补齐替代独立的「标为公开」操作。迁移保留旧标记和理由，补齐覆盖与召回差异验证后再退出旧兜底。 |

**已定**　[分批与写入间隔](mnemosyne-v2-summary.md#分批与写入间隔)分别设置。资料默认整个区间末楼一次，也可每隔 N 楼或跟随分批区间。超字数拆小请求不改变写入点。

源码与用例　[summary/index.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/pages/summary/index.vue) · [SummaryNode.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/pages/summary/SummaryNode.vue) · [SummaryTags.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/pages/summary/SummaryTags.vue) · [engine.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/engine.ts) · [auto-resummary.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/auto-resummary.ts) · [select.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/select.ts) · [auto-resummary.test.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/auto-resummary.test.ts)

## D 模型输入、格式与返回审核

**D01–D09 首版方向已确认**，详见[模型输入、填表与返回审核](mnemosyne-v2-generation.md)。填表包括摘要和所有记忆资料写入。按任务减少重复判断。[共用、各层摘要、人物、地图、物品及事项提示词](mnemosyne-v2-prompts.md)和[事件提示词](mnemosyne-v2-event-prompts.md)已定稿，其余模块的提示词、字段和去留另议。

**[B 已定](mnemosyne-v2-floor-review.md#生活小档案的筛选与权限)**　日常单楼自动写入。按任务限制可写字段，校验本轮候选编号与版本。生活档案收紧准入，补充同一事实优先于新增。

**[C 已定](mnemosyne-v2-summary.md#生成与修订)**　按所选对象和字段限制模型写入，支持分组要求和历史混合取材。[起止时间](mnemosyne-v2-summary.md#时间提取与旧正文查错)由程序优先提取，多格式共存。

**[D03、D07、D08 单楼两步筛选](mnemosyne-v2-generation.md#单楼摘要的两步筛选)**　补充参照日用 [v1.4.97 的筛选与核对](https://github.com/Roballz/liminal-axis-mnemosyne/blob/59bb12de53d8e9fd2a563be8f5bd569ae9301cc1/src/memory/floor-filter.ts)和[摘要请求](https://github.com/Roballz/liminal-axis-mnemosyne/blob/59bb12de53d8e9fd2a563be8f5bd569ae9301cc1/src/memory/engine.ts#L1429-L1441)。v2 在可选的两步摘要中加入程序保底，保留人工增删，第二步失败退出后可[复用筛选结果](mnemosyne-v2-generation.md#摘要失败后复用筛选结果)。

**[L04 已定](mnemosyne-v2-generation.md#分块编辑和实际发送)**　正文手选不进入摘要。L0 默认不附外部文档，按需核对有权查看的沉降资料。高层总结不附外部文档，默认不附沉降资料。

| 编号 | 日用现状 | v2 已定方向 |
| --- | --- | --- |
| D01 | 单楼、批量、合并各有材料和输出协议。可选详尽程度、自定义模板、宏插入、恢复默认 | **保留**　分任务预设，分块编辑、启停，可自由调整发送顺序与消息角色。保留个人模板、[新版宏](mnemosyne-v2-design.md#正文标签与宏)、恢复默认、真实消息预览与重复检查。 |
| D02 | 读取角色卡、玩家设定、激活世界书，支持整本排除、条目名包含或正则排除、可选模板渲染 | **保留**　新增[摘要世界书与缓存断点](mnemosyne-v2-generation.md#摘要世界书与缓存断点)。可关闭绿灯自动触发，手选整本或单条常驻，含绿灯。固定设定放在断点前，动态补充去重后放在断点后。展示入选来源和排除原因，复用读取，历史按截止位置取材，不扩大写入范围。 |
| D03 | 摘要读取前情、近期正文、上楼衔接、人物状态、计划、事件目录及可用表格 | **重做**　[扩写、对戏](mnemosyne-v2-generation.md#两种玩法与原文范围)都给摘要模型本轮 User＋AI。上轮原文替换前情中对应 L0，仅供衔接。易漏提醒可选，默认关。[L0 默认 800–1000 字](mnemosyne-v2-summary.md#l0-正文与高层压缩)，保留关键原话。人物、地点、物品各一窗五段。分别用[人物](mnemosyne-v2-generation.md#中文人物数组)、[地点](mnemosyne-v2-generation.md#中文地点数组)、[物品](mnemosyne-v2-generation.md#中文物品数组)中文数组按目标填变化。计划与悬念共用[事项数组](mnemosyne-v2-generation.md#中文事项数组)。高层只压缩目标区间。[移动位置](mnemosyne-v2-generation.md#移动位置)按行程及分区定位，事件链随楼记录推进或揭露。 |
| D04 | 内置清洗、附加剔除标签、自定义正文起止边界、图片块与程序旁注过滤 | **合并**　共用清洗实现，摘要与原文召回／全文检索可各配一套规则。按用途预览，清洗只作用于工作副本，保留原文和定位依据。按 [I-C](mnemosyne-v2-generation.md#正文归档与摘要的分工) 分开提取主场景、暗线、滚动归档和评论。 |
| D05 | 时间提示、起止锚点读取、模型补缺、相对时间与年龄推算、隐藏标签正则 | **重做**　用户自行维护时间栏，插件只读，不生成或隐藏。按 C 独立逐端提取，单楼和批量都只补缺失的记忆字段。台词保留原字，可靠时间锚点在引号外说明。合并时保留下级正文时间，L1 与高层各在自己的默认写法中要求标时。 |
| D06 | 自定义破限提示、L1 以上是否附加、Query 独立开关，单楼与批量仍有预填充配置 | **重做**　删除预填充与强制检查块。保留可编辑的自定义破限、L1 及以上附加开关与 Query 独立控制，预览实际生效内容。 |
| D07 | 多段输出中提取完整 JSON、过滤尾部杂文、校验批次数量与结构、错误重试 | **保留**　取最后一个完整 JSON，按任务验证来源、权限、批内顺序与字段。独立正常部分先写，依赖项一起核对。无法安全拆分时不猜写。 |
| D08 | 查看多次请求返回、待应用 JSON、恢复 AI 原文、编辑后再提交、成功只读 | **合并**　共用返回审阅界面，按任务校验提交。异常可手改或[只重填问题字段](mnemosyne-v2-summary.md#局部错误与补填)，已成功项不重复应用。 |
| D09 | 成功后预览主要用于总结，L0 直接保存。确认上层后继续检查下一层 | **保留**　日常 L0 默认直存。成功预览可关闭或自选起始层级，支持 L1 起预览。[总结时间检查](mnemosyne-v2-generation.md#总结返回后的时间检查)只作提醒，不拦截保存、不触发重试。确认生效后继续检查下一层。来源复核、人工保护与批量统一审核独立生效。 |

**后续核对**　各模块沿用[13 组填表分工](mnemosyne-v2-generation.md#现有填表内容与简化方向)，逐项处理[日用矛盾与待删改项](mnemosyne-v2-generation.md#日用矛盾与待删改项)。L1 与高层按[总结消息顺序](mnemosyne-v2-generation.md#总结消息顺序)装入材料，逐项核对[旧版组装问题与回归用例](mnemosyne-v2-generation.md#旧版组装问题与回归用例)。

源码与用例　[prompts.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/prompts.ts) · [timeTag.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/timeTag.ts) · [json.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/json.ts) · [summary-response.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/summary-response.ts) · [SummaryResponsePanel.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/components/SummaryResponsePanel.vue) · [JsonResponseReview.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/components/JsonResponseReview.vue) · [prompts.test.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/prompts.test.ts) · [settings/index.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/pages/settings/index.vue)

## E 人物名册与生活小档案

人物状态、好感和生活档案来自旧版，主名识别、别名、逐楼修订及筛选已扩展。依赖地点、时间、摘要标签和当前分支的状态重放。**E01–E09 首版方向已确认**，详见[人物名册与生活小档案](mnemosyne-v2-characters.md)。

**[B 已定](mnemosyne-v2-floor-review.md#着装与局部更新)**　一件衣物一个部件，平时自然段显示，编辑时展开部件列表。另见[生活档案筛选与权限](mnemosyne-v2-floor-review.md#生活小档案的筛选与权限)，整条移除或变更人工维护、置顶条目须明确确认。

**[C 已定](mnemosyne-v2-summary.md#生成与修订)**　人物、着装部件和生活档案可按对象、字段重生成及分段补建。别名命中只作线索，保留人工保护。

**[D 已定](mnemosyne-v2-generation.md#中文人物数组)**　按人合并主角、NPC 和生活变化。用名称或本次短号定位，只写变化，局部着装用 `衣物变化`。一次移动派生随行和位置，区分全轮参与与楼末在场。

**[N 已定](mnemosyne-v2-injection.md#固定资料与动态补充)**　可逐人固定详情、简表、索引或指定字段。新人物不自动加入已选名单，触发在场展开时只在动态区补齐缺少的字段。

| 编号 | 日用现状 | v2 已定方向 |
| --- | --- | --- |
| E01 | 主角资料，性别、年龄、身份、外貌、着装和身体状态，手动改档 | **保留**　与其他人物共用可复用字段，区分年龄锚点、稳定特征及局部变化。主角性格和自定义补充由用户维护。 |
| E02 | NPC 登记、编辑、删除，身份、性格、关系、所在、穿着和状态 | **重做**　名册分总览与常驻，可切换卡片和紧凑行。取消星形常驻标记。自选头像或三种剪影。关联记忆可按事件或时间查。保留背景经历、能力与特长、自定义补充。多重分类，一主多附。父子分类可选。生存与剧情状态分开，死亡、失踪或退场不删除人物。 |
| E03 | 主要角色、随行、在场、同区域、不在场、所在不明 | **合并**　原重要标记的用途并入手动常驻。常驻、固定、随行、所在分开。按[关键词和 Query](mnemosyne-v2-characters.md#正文名册与详情展开)补充详情，保留辅助条件，额外自动展开人数默认不限、可设上限。[同乘](mnemosyne-v2-characters.md#同乘与楼末在场)区分同一空间、同程不同舱及未确认同乘。 |
| E04 | 主名与别名，卡头最多展示两个别名。单字名有专门识别规则 | **保留**　名册、检索与指代按主名、可靠别名、单字及重名消歧。标签用主名，改名保留稳定身份。疑似重名先核对。 |
| E05 | 人际关系文字、内心好感与外在态度估计、独立好感注入开关 | **重做**　按对象、称谓、详情和当前关系状态维护多重关系。好感估计默认关闭，只预留接口。关闭时不填、不更新、不注入评分及依据。 |
| E06 | 生活档案新增、编辑、删除、改归属、主题、关键词、时效日期、层级 | **保留**　主角默认允许自动记录，其他人物手动开启，可按分类批量设置。提高准入门槛，先补旧条，再查重。普通计划归 H，人工、置顶及整条移除受保护。 |
| E07 | 当前为可整体折叠的生活档案区，已有人物筛选、计数和加载更多 | **重做**　名册与全员管理双页签。个人预览连接同一管理页，支持筛选计数、组合搜索、排序、批量操作及回看来源。 |
| E08 | 生活档案按置顶、时效、沉降选择。当前置顶最多 5 条，单轮最多 6 条，过期不删除 | **重做**　正文置顶默认 5 条、动态默认 8 条，分别可调或不限量。与摘要筛选预算分开。过期不删除，沉降可按需唤起。 |
| E09 | 人物与生活记录手动修改常依赖已有摘要，操作写入最新叶子 | **重做**　沿用 O，无摘要也能开局建档。初始设定、剧情变动、修改当前状态和纠正历史区分来源，不挂到最新摘要。 |

**联动核对**　[完整人物提示词](mnemosyne-v2-prompts.md#人物记录)在同一个窗口编辑。[人物数组与局部变化](mnemosyne-v2-characters.md#人物数组与局部变化)含衣物示例。Query 识别预算为初评，人物展开的提示词和预算仍需用样本核对，剧情召回顺序见 [M09](mnemosyne-v2-recall.md#最终注入顺序)。

源码与用例　[npcs/index.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/pages/npcs/index.vue) · [npcRelations.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/npcRelations.ts) · [lifeDetails.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/lifeDetails.ts) · [select.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/select.ts) · [contextTags.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/contextTags.ts) · [local-signals.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/vector/local-signals.ts) · [npc-presence-performance.test.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/npc-presence-performance.test.ts)

## F 地点目录、空间关系与地图

地点树来自旧版，空间关系、路径匹配和注入现已扩展。日用版有目录和文本地图，已定的交互画布属于 v2 新界面。**F01–F08 首版方向已确认**，详见[地点目录、空间关系与地图](mnemosyne-v2-map.md)。

**[B 已定](mnemosyne-v2-floor-review.md#纠正历史与修改当前资料)**　允许楼层补录或撤销地点变化，复杂关系进入详情时保留历史修订范围。

**[C 已定](mnemosyne-v2-summary.md#生成与修订)**　摘要地点、地点档案、地点关系可分别选择，补建时核对历史截止范围与关系依据。

**[D 已定](mnemosyne-v2-generation.md#中文地点数组)**　楼末位置只报一次，按地点合并变化。单楼与完整补摘共用[五段地点提示词](mnemosyne-v2-prompts.md#地点与地图)，快速补摘只保留摘要地点。

**[N 已定](mnemosyne-v2-injection.md#注入位置与模块开关)**　地图文字可独立关闭，人物在场和物品定位仍按地点关系判定。地图条目及字段可单独固定。

| 编号 | 日用现状 | v2 已定方向 |
| --- | --- | --- |
| F01 | 地点层级树、展开收起、当前位置与祖先路径、描述、增改删及移动上级 | **重做**　稳定身份、别名、描述与临时状态分开。支持开局预建、合并、停用和恢复。默认只删本级，直属子地点上移一级并展开，直接关联待重新定位。删整棵子树需另选并确认。[临时行程](mnemosyne-v2-map.md#移动场景与同区域判定)独立于永久树，顶层无共同地点不判近。区域索引支持逐级进入、跳级、同级切换和跨层检索。下级目录视觉待改。 |
| F02 | 可搜索地点选择器，展开对焦当前上级，区域内方位含中央 | **合并**　人物、物品、关系和地图共用选择器。保留搜索、对焦和连续路径后缀唯一匹配，重名需消歧，断层不猜。 |
| F03 | 仅方位、相邻、连通、相邻且连通，单边编辑两端共享，含通路说明、条件、双向或单向、封闭、秘密与隐蔽 | **重做**　一对地点可有多条独立通路，新增「方向未明」。按单端记录、两端查看。区分客观秘密、主角知情与到访，其他人物按需记录差异。 |
| F04 | 以当前路径、同区和相关地点组织文本地图，合并同方位，通路与条件附对应关系，远处为已知地点树 | **保留**　同方位及同属性同知情范围的通路可合并。远处目录逐区域设置，默认完整精简树。支持别名、近期提及及 Query 展开。默认允许正文看见秘密，可按全局和单项限发。 |
| F05 | 区域总览开关、手填或从已存地图生成草稿、比较注入长度、保留冲突总览原稿 | **保留**　使用最近一级启用的非空总览，只替换对应远处目录。增加过时提醒及变动对比，保留原稿，临时状态、封闭和知情变化动态补充。 |
| F06 | 地点卡上列出寄存物品。人物按场景分类，存放位置可用唯一的连续路径后缀匹配 | **合并**　地点联查人物及物品，分开寄存与随身。未能精确定位时不据地图浏览中心推定同场或可用。 |
| F07 | 「前往」确认后将到达状态草稿追加到输入框，未发送也不提前改记忆 | **保留**　区分查看、定位、前往草稿与手动修改当前位置。只有最后一项直接修改记忆。 |
| F08 | 日用版尚无整合地点、人物、物品的交互画布 | **重做**　世界与聊天共用地图。世界首次看全局，之后恢复视野。聊天直达主角附近。全开和主角视角共用布局，未发现内容默认着色标记，可选完全隐藏。分层缩放、图层和底部详情按需加载。 |

**联动核对**　[主角视角](mnemosyne-v2-map.md#同一张地图的两种视角)只管画布，[正文地图说明](mnemosyne-v2-prompts.md#正文模型的地图说明)只随实际地图资料发送。分支知情与公共设定分开，不能借总览、固定目录或反向关系绕过限发。

源码与用例　[scenes/index.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/pages/scenes/index.vue) · [SceneEditor.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/pages/scenes/SceneEditor.vue) · [ScenePicker.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/pages/scenes/ScenePicker.vue) · [mapLocation.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/mapLocation.ts) · [sceneMap.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/sceneMap.ts) · [sceneContext.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/sceneContext.ts) · [sceneMap.test.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/sceneMap.test.ts)

## G 物品

物品页和基础规则仍与柏宝书基线路径同版，地点和楼层写入已有扩展。依赖人物归属、地点、上下文关键词和来源楼。**G01–G05 首版方向已确认**，详见[物品档案、注入与流转](mnemosyne-v2-items.md)。

**[B 已定](mnemosyne-v2-floor-review.md#着装与局部更新)**　持有人、存放地点可在楼层修正。着装中的独立装备可定位，物品事实保持一致。

**[C 已定](mnemosyne-v2-summary.md#生效回退与停止)**　按来源合并取得、转移、消耗等变动。分段只写净变化，重试不得重复增加数量。

**[D 已定](mnemosyne-v2-generation.md#中文物品数组)**　按动作记录获得、消耗、剩余和转交。程序核算数量及关联，按[单件历史策略和预算](mnemosyne-v2-items.md#试用预算与单件策略)给摘要模型提供旧资料。

**[N 已定](mnemosyne-v2-injection.md#固定内容的更新)**　物品条目和字段可单独固定，模型更新默认先确认。物品页的分组、线索触发与稳定注入位置分别处理。

| 编号 | 日用现状 | v2 已定方向 |
| --- | --- | --- |
| G01 | 物品新增、改名、修改数量、消耗与移除，描述、关键词、历史起源与增量经历 | **重做**　稳定身份、独立与堆叠、计量单位及历史物品。分开起源、历代所有者、重要经历和流转记录，支持数字资料副本与虚拟物品。 |
| G02 | 持有人、随身携带与指定存放地点 | **合并**　区分所有者、实际持有人和存放位置。支持多层容器、部分转交、装备与着装联动。未知不默认随身。 |
| G03 | 重要、次要、隐藏分组，修改立即生效，手动刷新才重新分组 | **重做**　自由多重分类、组合筛选、排序和批量调整。编辑时不跳位。旧重要、次要、隐藏分别迁至常驻、自动、仅触发，固定前缀由用户指定。按持有人分区或进入个人背包，寄存按地点路径分区。 |
| G04 | 常驻完整设定和隐藏互斥，关键词命中可展开，普通物品按位置和可达性决定详略 | **重做**　新增仅记录。按携带人和容器分组，寄存物归所有者，无归属再按分类。允许不同详略、关键词及 Query 展开。仅触发默认仅关键词。分别核对正文、Query 与摘要可见范围。 |
| G05 | 物品净变动写正文旁注，可解析受管记录，随楼修订与回放 | **删除**　[已定](mnemosyne-v2-design.md#正文标签与宏)。取消物品正文旁注、获得提示行及编辑旁注反写库存。变动核对归 B，状态注入按 G04、N03，逐楼来源和回退保留。 |

**联动核对**　[完整提示词](mnemosyne-v2-prompts.md#物品记录)与[中文 JSON 示例](mnemosyne-v2-items.md#中文物品数组与变化示例)分开，禁止重复全量清单和反向记账。测试流转、所有权、深层触发、数字副本与旧档模式。

源码与用例　[items/index.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/pages/items/index.vue) · [groups.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/pages/items/groups.ts) · [items.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/items.ts) · [apply.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/apply.ts) · [timeTag.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/timeTag.ts) · [items.test.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/items.test.ts)

## H 局势、计划、悬念与伏笔

**H01–H04 首版方向已确认**，详见[计划与悬念](mnemosyne-v2-plans.md)和[完整提示词](mnemosyne-v2-prompts.md#计划与悬念)。

**[B 已定](mnemosyne-v2-floor-review.md#纠正历史与修改当前资料)**　可在本楼纠正计划内容、状态和原因，伏笔标签单独维护。

**[C 已定](mnemosyne-v2-summary.md#生成与修订)**　可只补摘要伏笔标签。改标签不能越权改计划或悬念状态。

**[D 已定](mnemosyne-v2-generation.md#中文事项数组)**　按需返回一个中文事项数组。保留长线未决内容，增量更新和指定逐项复核分别处理。

| 编号 | 日用现状 | v2 已定方向 |
| --- | --- | --- |
| H01 | 眼下局势卡，局面、在场、焦点、张力、即将发生事项，自动更新、手写、清空及注入开关 | **删除**　彻底移除局势卡、开关、读写、提示词和注入。在场与位置独立保留。 |
| H02 | 计划、悬念分栏折叠和计数，手动增改删，创建及目标时间、当前进展、仍待解决 | **合并**　两类分栏管理，原始事项与当前进展分开。已做和未做合写，共同事实只写一次。默认给全部进行中事项的有效内容和进展，支持简表与触发展开。「计划与线索」抬头取本板块最新进展。 |
| H03 | 模型更新、解决、重开等变动，近期已完成计划的引用数量和最近单楼写入说明 | **保留**　完成、取消、失败分别记录结局与来源。手动结案、重开与删除分开。列明漏写原因，事件整理或独立批查可补结。 |
| H04 | 摘要的伏笔标签用于检索，计划或悬念描述持续状态，事件链串联多楼 | **保留**　标签、事项、事件链和 S 各自维护，双向查看关联。同词不自动合并，关联事项分别结案。 |

源码与用例　[summary/index.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/pages/summary/index.vue) · [plan-write.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/plan-write.ts) · [limits.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/limits.ts) · [apply.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/apply.ts) · [inject.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/inject.ts) · [types.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/types.ts)

## I 剧情档案

2026-12-26 三组均已确认。原表 11 项保留在 I-A，I-B、I-C 是新增设计，不计入上方日用盘点数。

- **[I-A 事件链与概要](mnemosyne-v2-events.md)**　I01–I11 已确认。支持正文提议、人工确认、历史回补、多链管理、随楼进展、独立概要和整链召回。
- **[I-B 隐秘与伏笔档案](mnemosyne-v2-story.md#i-b-隐秘与伏笔档案)**　S 固定简版与完整伏笔，F 按需。首版[手动、程序与 Query LLM 直接选 S](mnemosyne-v2-story.md#活跃-s-详情的选择)，普通关联供判断，强规则直接选中。档案与事件链可多对多关联。另见[人物暗线、手动整理与两组 JSON](mnemosyne-v2-side-prompts.md)。
- **[I-C 滚动记录与归档工作流](mnemosyne-v2-story.md#i-c-滚动记录与归档工作流)**　按剧情重心收束，支持当轮、同楼后台和下一轮（默认）。[提示词和显示](mnemosyne-v2-story-prompts.md)与[材料及缓存](mnemosyne-v2-injection.md#剧情档案与缓存)配套。[同批归档](mnemosyne-v2-story.md#同批归档与分工)只处理 S、F，其余保留原文供工作台使用，分开跟踪进度。

### I-A 事件链与概要

**I01–I11 首版方向已确认**，详见[事件链与概要](mnemosyne-v2-events.md)和[提示词与简化 JSON](mnemosyne-v2-event-prompts.md)。

**[B 已定](mnemosyne-v2-floor-review.md#重生成与人工记录保护)**　保留手动关联与排除。楼层、摘要、事件页共用成员操作，修订摘要不擅自改写概要。

**[C 已定](mnemosyne-v2-summary.md#生成与修订)**　未选事件时重写摘要不改变手动成员或排除，关联变动和概要重写分开。

**[D 已定](mnemosyne-v2-generation.md#事件关联与独立概要)**　L0 按短号选已有链，推进和揭露随楼记一句，提及只关联。独立概要默认只需正文，按需补关键词。

| 编号 | 日用现状 | v2 已定方向 |
| --- | --- | --- |
| I01 | 按名称查看、分页或加载更多，展开详情，手动新建、改标题、状态、关键词、删除 | **重做**　分类分页、人物筛选、链内时间线与大事件。手建或确认模型提议，保留范围、手动名称与锁定词。删除前预览影响，正文和摘要保留。「事件链」抬头取本板块最新进展。自选「正在追踪」仅在「全部」展示。去掉星形按钮，后续调整卡片等高与翻页过渡。 |
| I02 | 进行中、暂搁、已结束；另有归档、取消归档。归档链仍可参与召回 | **保留**　剧情状态、收起与恢复显示、可召回性和正文投放分开。追踪、查看和本轮指定分别处理。 |
| I03 | 从楼层、摘要标签、编辑后审核和事件页加入或移出，按范围和关键词跨页多选 | **合并**　多入口共用操作，支持一楼多链、跨页批量复制、移动、移除、改类型、拆分及合并去重。 |
| I04 | 新摘要可用已有目录的 eventIds 自动关联，归档核验后同步成员 | **保留**　默认自动归入已有链并保护人工排除。支持首个成员和历史候选回补。推进、揭露及提及共用中文数组。 |
| I05 | 概要、最新进展、进展来源与时间、追加史、成员摘要，移除来源联动进展 | **保留**　L0 即时更新进展，默认 150 字。程序维护历史、多来源和有效版本，旧楼回补不覆盖较新进展。 |
| I06 | 手写、保存并确认、AI 更新、按要求重写、批量更新、审阅返回、找回旧稿及备份提取 | **合并**　集中操作。支持手动保留和确认、增量更新、局部或全量重写、历史恢复和备份提取。 |
| I07 | 自动更新开关和间隔，摘要、正文或二者材料，分批预算、覆盖回执、旧链手动接入 | **保留**　默认关闭自动更新。开启后推荐按链每 5 条有效新增整理。默认摘要＋正文，每批估算 8 万 token。概要按分类设置，普通剧情默认上限 2000 字。 |
| I08 | 自动任务等待归档与摘要结束，切聊天失效，任务自身发布避免再次触发 | **保留**　按链串行，合并触发，停止后拒绝迟到结果，核验后可续做。整条成功后才替换，局部刷新。 |
| I09 | 分支继承可用成员，父链重新继承有预览、来源及已有修改检查 | **保留**　继承截止点内的有效记录，跨界概要回查旧稿。重新继承支持预览、逐条核对和子分支修改保护。 |
| I10 | 常驻事件信息与召回后事件补充，链数、概要节选、总字符及额外进展可配置 | **保留**　支持独立召回和成员触发。按优先级投放完整概要，不做事件简版或硬截取。额外补来源摘要默认关。 |
| I11 | 旧事件批处理、按楼生成事件的若干导出仍在源码中，与当前成员及概要流程并存 | **删除**　仅淘汰确认闲置的入口，保留旧回执、找回和人工建链。可设历史保留量，保护分支和修订依赖。 |

源码与用例　[events/index.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/pages/events/index.vue) · [EventMembershipDialog.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/components/EventMembershipDialog.vue) · [event-memberships.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/event-memberships.ts) · [manual-events.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/manual-events.ts) · [jobs.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/jobs.ts) · [event-settings.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/event-settings.ts) · [event-resync.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/event-resync.ts) · [event-overview-batches.test.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/event-overview-batches.test.ts)

## J 自定义表格与批量补表

**J01–J09 首版设计已确认。** 见[表格管理与批量补表](mnemosyne-v2-tables.md)和[完整提示词与四组 JSON](mnemosyne-v2-table-prompts.md)。日用基线及原分类用于对照，右列为已定处理。

**[B 已定](mnemosyne-v2-floor-review.md#纠正历史与修改当前资料)**　按表、行、字段逐级查看与修正，跨楼写入注明区间，长文可局部对照。

**[C 已定](mnemosyne-v2-summary.md#生效回退与停止)**　修订可限定授权表、行和字段。历史补建沿用补表权限和版本核对，不能借随摘入口覆盖当前表。

**[D 已定](mnemosyne-v2-generation.md#自定义表格与独立补表)**　短号、列名和一个「表格」数组。随摘与独立补表分开组装，漏表与已核对无变化分开。

**[N 已定](mnemosyne-v2-injection.md#自定义表格投放)**　可固定整表、行、列或字段，动态区去重。正文、摘要和填写权限分开，固定及模板遵守可见范围。

**[I-C 已定](mnemosyne-v2-story.md#同批归档与分工)**　正文归档里标为「其他」的外部表格保留原文供工作台使用，不能据此自动填写 J。

| 编号 | 日用现状 | v2 建议与理由 |
| --- | --- | --- |
| J01 | 建表、改名、表说明、随摘要填写开关、长按或菜单管理、删除 | **重做**　目录显示记录数、最近写入和待处理。排序、置顶、停用、复制结构和跨档模板分开。永久删除二次确认。 |
| J02 | 设计字段和顺序，名称、介绍、填写提示、文本数值布尔类型，覆写、追加、锁定 | **保留**　保留唯一性与类型校验。主键表自选主键列，流水表由程序编号。新增选项、剧情时间、关联、仅手动、默认值和转换预览。 |
| J03 | 首字段列表、搜索、分页、整行详情、长文本编辑、新增、删除、多选和批量隐藏或显示 | **重做**　手机默认卡片，自选标题和预览字段。表格视图可冻结标题列。支持按列筛选、批量操作、跨表复制与数据库分页。 |
| J04 | 包含最新有效 AI 楼的摘要任务同请求填表，纯历史补摘和高层压缩不推进当前表 | **保留**　默认仅手动。随摘与 L0 共用一次请求。每表单独开关允许模型新增，默认开启。按获准范围只写实际变化。 |
| J05 | 独立批量补表，选表、共享楼号区间、上次确认与缺口、每批楼数、请求估算和停止 | **保留**　选表、区间和列，仅补缺失或重新整理。按楼数和材料预算自动拆批。超限提示，不静默截行。支持停止续办。 |
| J06 | 补表返回 JSON 可审阅修改，来源和表版本变化会触发冲突处理 | **合并**　共用返回编辑器。默认各批接续草稿后统一审核，可逐批审核。按字段处理冲突，保留无关人工修改。 |
| J07 | 隐藏行不发模型，未注入待确认行可强制确认或编辑重填 | **保留**　隐藏行阻止向所有模型发送。待确认行展示来源和原因，支持选中确认、编辑或重填，权限保持原范围。 |
| J08 | 分支和回退按表历史选择版本，缺少完整历史给出提示，保留旧基线和撤离版本 | **保留**　表结构、行及字段按来源和生效点恢复。可撤销和恢复历史值，分支不带入未来版本，缺口明确提示。 |
| J09 | 表变动有独立记录，楼层缺少统一字段差异视图 | **合并**　接入 B09，按表、行、字段展开差异并跳回原表。跨楼写入标范围，同次变动只计一次。 |

**范围**　首版程序计算限于剧情时间差。次数和进度写最终值。公式与自动计次暂缓，J 独立于已删除的 K。

源码与用例　[tables/index.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/pages/tables/index.vue) · [TableBackfillAction.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/components/TableBackfillAction.vue) · [tables.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/tables.ts) · [summary-tables.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/summary-tables.ts) · [table-backfill.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/table-backfill.ts) · [table-history.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/table-history.ts) · [table-primary-key.test.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/table-primary-key.test.ts) · [table-injection.test.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/table-injection.test.ts)

## K 变量与结构化状态

**2026-12-28 已定，K01–K04 全部删除。** 日用版的自定义 JSON 状态树不进入 v2。保留编号供追溯，无独立入口，也不转移到资料库高级区。人物、地点、物品、计划、自定义表等专用资料不受影响。

| 编号 | 日用现状 | v2 决定 |
| --- | --- | --- |
| K01 | 全局、角色、聊天三层初始模板，含义、变化规则与结构编辑器 | **删除**　撤下变量页、配置、模板合并和初始树。 |
| K02 | 路径赋值、增减、对象与数组操作，逐楼重放和回退 | **删除**　不生成、执行或审核变量命令，不保留变量快照、路径查询和专用回退流程。 |
| K03 | 变量模板导入、导出、复制与分享 | **删除**　不提供新版变量模板管理。[旧资料](mnemosyne-v2-archive.md#原文与记忆分别保存)保留只读核对和原样导出，不自动转成平面表。 |
| K04 | 正文和摘要读取当前值与含义，摘要接收变化规则，近期正文带变量旁注 | **删除**　去掉变量提示块、返回字段、校验和注入。楼层编辑与重生成均不读写变量旁注。 |

**同步范围**　[B 楼层](mnemosyne-v2-floor-review.md)、C 补摘、[D 填表](mnemosyne-v2-generation.md#现有填表内容与简化方向)、N 注入、Q 设置、[R 宏与查询](mnemosyne-v2-design.md#正文标签与宏)统一退出 K。旧聊天、用户自写模板和脚本留存，不批量改写。S 的触发配置归 I-B，复用已有记录，不建立第二套状态树。

源码与用例　[vars/index.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/pages/vars/index.vue) · [JsonTreeEditor.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/components/JsonTreeEditor.vue) · [apply.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/apply.ts) · [store.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/store.ts) · [query.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/public/query.ts) · [register.test.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/public/register.test.ts)

## L 额外知识库

日用版按角色管理文档和区块。依赖本机存储、向量模型及配置身份。它与当前聊天的摘要索引、世界书和核心包边界不同。

**2026-12-29 已定**　[L01–L05](mnemosyne-v2-knowledge.md#盘点进度) 全部确认。外部文档和[沉降资料](mnemosyne-v2-knowledge.md#资料沉降)分入口。暂缓知识库自动摘要、酒馆历史聊天文件专用导入及直接挂入已有正文档案。

| 编号 | 日用现状 | v2 已定 |
| --- | --- | --- |
| L01 | TXT 或 MD 导入、文件编码、独占一行的分隔符、区块预览、确认向量化 | **保留并扩展**　[粘贴与自动分块](mnemosyne-v2-knowledge.md#导入与分块)。手分优先，对话保留一轮，普通文本按段落。长块分片检索。可预览调整、仅保存或确认向量化。 |
| L02 | 按角色刷新文件、启停、全文编辑、导出文本、删除，旧文件可由区块还原 | **重做**　[资料库](mnemosyne-v2-knowledge.md#管理与适用范围)支持单层分类、文件与区块管理、搜索和三种用途。默认当前分支，可选同故事共享和局部停用。 |
| L03 | 编辑先保存正文，再后台重建向量，显示进度、失败和重试，旧索引不能继续冒充新文档 | **保留并扩展**　[后台增量更新](mnemosyne-v2-knowledge.md#索引更新)。首次导入也先保存，未变有效块继续使用，任务可暂停、取消、恢复和局部重试。 |
| L04 | 与摘要检索并行，独立开关、块数、阈值和字符预算，使用 Query 向量及单独结果 | **重做**　[本地关键词和向量互补](mnemosyne-v2-knowledge.md#召回与注入)，整块展开，无独立重排。支持[本轮指定注入](mnemosyne-v2-knowledge.md#本轮指定注入)，外部文档与沉降资料单独计量。 |
| L05 | 手动复制旧柏宝书当前角色知识库及可复用索引，知识库文本另行备份 | **合并**　[统一迁移与备份](mnemosyne-v2-knowledge.md#迁移与备份)支持旧柏宝书和日用版。原文与分块默认随记忆备份，向量可选另备。 |

源码与用例　[KnowledgePanel.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/components/KnowledgePanel.vue) · [knowledge.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/vector/knowledge.ts) · [scope.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/vector/scope.ts) · [knowledgeRecall.test.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/vector/knowledgeRecall.test.ts) · [KnowledgePanel.test.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/components/KnowledgePanel.test.ts)

## M 索引、召回、重排与详情

**2026-12-30 已定**　[M 首版召回路径](mnemosyne-v2-recall.md)以现有摘要双路为基础。先做[召回测试台](mnemosyne-v2-recall.md#召回测试台)，再分别验证候选保护、正文精确检索及片段选择。下表第二列始终为日用基线。

向量链路沿用并改造了原框架，本地标签、图关联、分支过滤和诊断已有扩展。当前主检索对象是摘要，候选带正文供重排和注入。**正文能被展开，不等于已对全库原文做关键词检索。**

**[B 已定](mnemosyne-v2-floor-review.md#生活小档案的筛选与权限)**　为摘要按人物和内容本地筛选生活档案，新增前再按同人完整可见档案查重。草稿不参与正式索引和召回。

**[C 已定](mnemosyne-v2-summary.md#历史标签补齐与旧数据)**　历史标签补齐进入首版，公开兜底按覆盖与召回核对结果退出。只更新受影响的检索数据。

**[N 已定](mnemosyne-v2-injection.md#生成方式与召回缓存)**　重新生成正文和新建 swipe 优先复用上次成功的有效召回缓存。每个环节的失败策略独立设置，默认全部严格。[M 的选材与展示](mnemosyne-v2-recall.md#逐楼重排与材料选择)区分取舍排名和实际楼序。

**[I-A 已定](mnemosyne-v2-events.md#正文投放与独立召回)**　事件链独立召回，无成员命中也可入选。链的排序和预算独立，按事件样本另行校准。

**[L04 已定，M01–M04、M09、M13、M14](mnemosyne-v2-knowledge.md#召回与注入)**　外部文档用本地关键词和向量，复用已有 Query 和向量。分片命中合并到原块，不加独立重排或决策调用，不占剧情名额。默认最多 3 块、10000 字符，向量阈值初值 0.8，补相邻块默认关。手选可独立于命中，先核手选再取自动结果。同文档按原顺序。按有效版本、权限及索引覆盖复核缓存，详情单列命中片段、落选和实际投放。文档按块排序，M17 只查允许使用的聊天原文。

**[L03 已定，M11–M12](mnemosyne-v2-knowledge.md#索引更新)**　仅更新变化的有效片段，任务分批、可中断和续办，未变化的有效索引继续可用。区分本地和向量覆盖、失败与正常未命中。

**[L 已定](mnemosyne-v2-knowledge.md#按需取用与查重)**　沉降资料走本地线索、明确关联和可选向量检索，按原档身份去重。封存的结构化资料退出自动召回，I-B 的 F 档案保持原规则。

**[I-B 已定，M02、M13、M14](mnemosyne-v2-story.md#活跃-s-详情的选择)**　首版活跃 S 单独选择详情。程序处理手选、强触发词、强关联及组合条件，Query LLM 在原请求中直接返回要展开的编号。提供全部获准的活跃 S 简版、伏笔与必要线索，普通关联不加分。S 不经过 M03–M10 的 Embedding、词法打分、图排名、RRF、重排或补位，不受摘要名额限制。向量检索关闭时仍可选 S。其余召回对象各按原规则处理。

**[E 人物](mnemosyne-v2-characters.md#正文名册与详情展开)、[F 地点](mnemosyne-v2-map.md#正文地图与远处目录)、[G 物品](mnemosyne-v2-items.md#正文注入与触发)已定**　同一次 Query 可分别建议展开人物、地点和获准的物品，复用原有调用及总预算。各目录的提示词与配额仍需验证，不能挤占当前输入和消歧依据。

| 编号 | 日用现状 | v2 建议与理由 |
| --- | --- | --- |
| M01 | 总开关、AI 楼数起召门槛、近期窗口排除、角色库及聊天范围、知识库独立判断 | **保留并调整**　按故事、分支、截止位置和可用范围判断，各路分别启停。区分无需、主动关闭、无命中、未覆盖和失败。 |
| M02 | 独立 Query 渠道，经宿主低层转发。组装历史摘要、近期正文、状态和本轮输入，输出意图、多问题、重点问题和按需人物事件 | **保留**　一次请求，最多 6 个问题、1 条重点，意图 360 字、每题 220 字。不增加回忆类型分类。主名、单字及事件目录按权限核验。[活跃 S](mnemosyne-v2-story.md#活跃-s-详情的选择)直接选，独立于问题列表。 |
| M03 | 多问题向量检索，按摘要取相关命中，排除窗口内、无效和旧种子等条目 | **保留**　重排正文必须来自当前分支有效来源。旧向量携带的同名楼号或正文副本不能决定身份。 |
| M04 | 本地混合路用 MiniSearch、中文分词或二字回退、摘要正文、标签、人物别名、事件名和用户原句 | **保留**　区分用户原词、Query 改写和关联命中。测试台可直接输入或复用已保存的查询，单测本地榜，不要求开启 Embedding。 |
| M05 | 在场人物、相关事件权重和可选 PageRank 在本地混合阶段起作用 | **保留**　图关联只辅助本地排名，纯关联候选最多占本地上限的四分之一，向上取整。PageRank 可开关对比。参数与对应开关一起展示。 |
| M06 | 两路按名次做 RRF 融合去重，截取送重排的候选；本地候选数为零可走向量排序 | **优化**　[双路融合](mnemosyne-v2-recall.md#双路初筛与候选保护)保留完整榜和送排截点，保护重点中心楼及少量单路独有前列候选，去重回填。仅开一路可直接查原榜。 |
| M07 | 重点问题前两处向量命中按条件补相邻 AI 楼，可隔一条正常玩家消息，检查当前可用范围 | **优化**　先保障有效中心楼送排，再加邻楼独立打分。允许附加邻楼摘要，去重、限量、不递归、不自动展开跨楼场景。 |
| M08 | 重排读取清洗后的候选正文，缺失时用摘要；使用当前场景与可选重点问题，按预算分批及截断 | **保留**　[逐楼原文评分](mnemosyne-v2-recall.md#逐楼重排与材料选择)，不拼接三楼或追加决策模型。保留分批、限并发、取消与下标还原。无重排分留空。 |
| M09 | 原文择优后，本地混合、RRF、向量依次补摘要，按身份去重；原文在前，摘要在后，各按楼层正序 | **重做**　原有阈值、名额与各路补位加总字数预算。准确原句可保护，片段占普通名额。先选材，再将[摘要、片段、整楼原文按楼序混排](mnemosyne-v2-recall.md#最终注入顺序)，邻楼摘要前后紧贴、共用一次，不设分类开关。 |
| M10 | RRF 补位可优先在场或公开条目，高相似度和本地前 N 名可例外 | **保留**　在场优先与例外仅影响相应补位，不能与 M05 混用。旧公开优先按 C11 过渡退出。出厂 RRF 补位数为零，显示何时参数实际生效。 |
| M11 | 摘要增删改后防抖同步，召回前对账，文本未变只更新正文及时间，手动重建、统计和清空当前聊天索引 | **保留**　共享同一轮索引任务。清缓存、重建索引和删除档案分别确认，告知是否会调用模型。 |
| M12 | 本地词法索引使用 Worker、持久缓存、版本和差量同步；本地向量有索引元数据与评分逻辑 | **保留**　回归首次建库、增量、切聊天、取消、模型变化及缓存损坏。单独测主线程候选准备和评分耗时。 |
| M13 | 召回缓存、请求失效、聊天切换、来源版本复核和注入清理 | **保留**　正文重生成和新建 swipe 先查缓存，命中仍核验注入。自动隐藏、正常新增关联不打断有效召回。重生成已有摘要、人工改删或批量覆盖影响本轮依据时中断并通知。按 [N](mnemosyne-v2-injection.md#重新生成与新建-swipe-的复用条件)复核 S 目录、规则、来源及选中结果。 |
| M14 | 上次召回详情展示 Query、各路命中、融合灰卡、重排、补位、分数与最终注入 | **重做**　[正式详情](mnemosyne-v2-injection.md#本轮注入详情)保留各阶段、灰卡和投放依据，S 单列且无分数。新增[独立测试台](mnemosyne-v2-recall.md#关闭-embedding-单测本地混合)，可存题、固定 Query、关闭 Embedding 仅测本地混合和逐阶段对照，不触发正文生成。 |
| M15 | 启动设置页探测柏宝库，向量存储也会探测并在后端与本机实现之间选择 | **删除**　按独立版目标移除柏宝库探测、请求和安装提示。先把共用向量类型移出旧包，迁移有效资料并验证本地检索、索引重建和跨分支隔离。 |
| M16 | 带数据新聊可请求旧 bundle，旧元数据也影响起召判断 | **删除**　新流程不再生成远端快照。[R02](mnemosyne-v2-migration.md#旧来源和宿主适配)暂缓分卷续聊，旧种子总结与可证明来源继续兼容，不能只删接口文件。 |
| M17 | 全文检索、历史标签批量补填尚无对应的完整日用流程 | **重做**　C 已定四组标签按需补齐，默认混合取材，仅补未标注，保留确认空值。首版优先验证[本地原文精确检索](mnemosyne-v2-fulltext-recall.md#从长输入找回原话)和手动搜索。歧义命中不单独保送，覆盖及手机性能需实测。 |

**验证顺序**　先按 [D 的原文边界](mnemosyne-v2-generation.md#两种玩法与原文范围)在测试台固定问题、来源和预算。逐步核对初筛、送达重排和最终材料是否包含答案。保护数量、索引实现及手机耗时用样本验证，详见[首版验收](mnemosyne-v2-recall.md#首版验收)。

源码与用例　[recall.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/vector/recall.ts) · [rewrite.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/vector/rewrite.ts) · [bm25-index.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/vector/bm25-index.ts) · [local-pagerank.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/vector/local-pagerank.ts) · [hybrid.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/vector/hybrid.ts) · [contextRecall.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/vector/contextRecall.ts) · [store.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/vector/store.ts) · [baibaoku.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/api/baibaoku.ts) · [RecallSettings.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/pages/settings/RecallSettings.vue) · [hybridRecall.test.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/vector/hybridRecall.test.ts)

## N 前情、状态与正文生成保护

旧注入机制已接入本机档案校验和生成拦截。依赖宿主生成类型、分支有效性、摘要覆盖和提示槽。**N01–N07 已确认**，详见[前情、状态与正文生成保护](mnemosyne-v2-injection.md)。

**[B 已定](mnemosyne-v2-floor-review.md#单次审核与批量修订)**　草稿未提交时只用正式有效版本，失效依赖仍触发前情保护。正文生活档案投放与摘要候选预算分开。

**[C 已定](mnemosyne-v2-summary.md#生效回退与停止)**　窗口依赖有效覆盖，分段补建资料按生效楼取值。不能向较早楼层或分支注入之后的状态。

**[O 已定](mnemosyne-v2-archive.md#正文定稿与统一修订)**　原文已归档不代表记忆可用。按当轮模式、分支、截止位置和 swipe 核对有效来源。手动停止时仅通知，允许后续继续生成、重生成或编辑恢复。

**[L04 已定](mnemosyne-v2-injection.md#知识库与本轮指定注入)**　外部文档默认在动态剧情召回之后独立投放。手选整块必检，同轮重生可复用，下轮清除。自动超限跳过留痕，手选超限先提示处理。

**[M07–M09 已定](mnemosyne-v2-injection.md#剧情召回的排列与核验)**　按有效楼序混排原文、片段及摘要，复用缓存也核验顺序、去重和预算。测试预览不占正式注入槽。

| 编号 | 日用现状 | v2 建议与理由 |
| --- | --- | --- |
| N01 | 历史节点按隐藏范围和有效来源选择，最近已发送全文不重复注入。时间范围可附相对时间 | **保留**　按需接替的隐藏楼层逐段核对，保留有效导入节点。总结跨越窗口边界时按范围选取下层，应使用的高层总结失效则暂停，不临时退回下层。前情相对时间默认关闭。保留总结段内日期，不注入时间检查提示。[固定前情](mnemosyne-v2-injection.md#前情固定与刷新)支持只追加增量、集中换版和刷新并继续固定。按策略和偏好统一显隐刷新操作。 |
| N02 | 前情、当前状态、时间提示、动态召回各自写入提示槽，状态深度随末楼有效摘要变化 | **保留**　前情、固定资料、当前状态与召回分别配置位置、角色、顺序。[活跃 S](mnemosyne-v2-injection.md#剧情档案与缓存)固定简版与完整伏笔，动态区补选中详情。状态深度可自动调整或手动指定，拆分默认关闭，开启提示缓存影响。清理旧槽，移除旧时间标签提示块。 |
| N03 | 仅剧情摘要模式、局势、生活、主角、地图、名册、好感和物品开关，计划、事件、变量、表格也可进状态 | **重做**　移除 K 变量开关与注入。正文开关独立于记录，地图文字和位置判断解耦。条目、表行及字段可固定，动态区只补缺项。模型更新默认先确认，也可自动或锁定，手改不重复确认。事件名称与范围可固定，最新进展随有效成员更新。 |
| N04 | 普通、重新生成和 swipe 会走召回判断。续写仍核验前情，静默和扮演等路径有独立跳过条件 | **保留**　[重新生成和新建 swipe 优先复用召回缓存](mnemosyne-v2-injection.md#生成方式与召回缓存)，排除被替换回答及衍生记忆。命中跳过召回计算，仍核验注入。切回已有页恢复该页记忆，继续生成不重新召回。 |
| N05 | 生成前核对归档、召回结果、前情及提示槽。失败或取消、应有前情却缺失时暂停并通知 | **保留**　核对覆盖和所有应写块。各召回环节独立设置失败策略，默认全部严格。合法未命中或无需召回放行。暂停以插件异常气泡说明原因，详情直达修复入口。 |
| N06 | 宿主提供生成组装后事件及停止接口时，再检查请求中的前情，异常尝试停止并记录 | **保留**　宿主支持时复核所有应注入块，查缺失、重复、截断和位置异常。区分实际写入、组装后可见、无法核验与停止结果。 |
| N07 | 档案页可查看、导出和清空生成暂停诊断 | **合并**　「本轮注入详情」整合召回和暂停日志，点击展开才显示各块字数。对比上次成功生成，标明最早变化的插件块及原因。保留异常记录导出和清空。 |

**实现注意**　[生成保护与诊断](mnemosyne-v2-injection.md#本轮注入详情)复用本轮数据，避免在页面线程重复读库、复制整段聊天或逐块扫描长请求。

源码与用例　[generation.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/generation.ts) · [generation-diagnostics.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/generation-diagnostics.ts) · [inject.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/inject.ts) · [bridge.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/bridge.ts) · [depth.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/vector/depth.ts) · [generation.test.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/generation.test.ts) · [swipe-injection.test.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/swipe-injection.test.ts)

## O 本机档案、分支和原文修订

**[P 已定](mnemosyne-v2-archive.md#实际楼层与提交时间)**　逐楼资料按原消息和实际目标楼生效。现实提交时间只供追溯，不能代替资料生效位置。

日用版同时保留聊天内的旧摘要与变动记录、Mnemosyne 本机档案及可重建索引。**O01–O12 已确认**，详见[本机档案、分支与原文修订](mnemosyne-v2-archive.md)。

**[B 已定](mnemosyne-v2-floor-review.md#分支与性能验收)**　已有子分支不跟随父聊天事后修正，主动同步仅预留。修订时合并归档、状态计算与刷新，区分人工来源和模型写入。

**[C 已定](mnemosyne-v2-summary.md#生效回退与停止)**　分别保存资料来源区间、生效楼和有效版本。回退、继承和重试必须复核，不能将分段结果复制到每楼。

**[D、O 已定](mnemosyne-v2-archive.md#消息配对与模式切换)**　两种玩法都保留原始消息。扩写只有最终保留的 AI 正文进入剧情，续写（对戏）记双方正式正文。模式随轮保存，支持单轮配对调整及主动批量修改历史。

**[L02、L05 已定](mnemosyne-v2-archive.md#资料归属与公共设定)**　默认分支私有，同故事可共享，允许本分支单独停用共享块。继承和独立化保留有效引用及覆盖，不携带手选。

**[M13、M14 已定](mnemosyne-v2-recall.md#题目与结果)**　测试题按故事、分支、截止位置和有效版本核对目标。切换或编辑后不得用同号楼代替失效来源，测试不写剧情档案。

| 编号 | 日用现状 | v2 建议与理由 |
| --- | --- | --- |
| O01 | 打开聊天、保存、编辑、消息变化时识别宿主、故事、分支、消息与正文版本，自动归档 | **保留**　同内容不同楼不能串号，楼号只作显示。已绑定聊天重开不重复建档。 |
| O02 | 聊天里的 bbs_leaf、逐楼变动与高层树，本机当前正文、记忆版本、选择及来源记录共同参与 | **重做**　TT 保留聊天和必要标识。本机档案独立保存记忆及完整原文副本，单独备份。迁移前核对读写、回退与导出。 |
| O03 | 首载与旧格式适配、按楼重放得到当前人物物品等状态、保存前合并变动和刷新 | **重做**　按字段记录变动，限量快照加速重放。复用未变前缀和共享内容，按实际影响刷新。无摘要时也能维护当前资料。 |
| O04 | 同步队列合并重复请求，未变档案快速路径、来源指纹、提交代次和当前库检查 | **保留**　写入期间的新请求只补必要部分。切聊天、换库或任务过期后拒绝旧结果，不能仅比较楼数。 |
| O05 | 区分流式候选、错误或截断回复、编辑勾号与已定稿正文；定位阻塞楼、分页核对、确认当前版本并重试 | **保留**　定稿正文先归档。手动停止只发插件中断气泡，不提供操作按钮。历史问题可定位到具体版本核对恢复。 |
| O06 | 已有摘要的正文编辑弹窗，可保留、修订、AI 草稿、稍后处理；按受影响顺序处理上层总结与事件 | **保留**　统一修订面板按层批选、逐项改选。「本楼资料」默认折叠，一键全部保留涵盖结构化资料、本楼摘要及受影响的各级总结。 |
| O07 | 来源差异只读查看，待审核分页、批量确认符合条件的 L0、手动改写、批量更新与停止 | **合并**　单条和批量修订共用面板。由低至高使用本次下级新稿，未解决的上层暂缓，允许失败续办。明确标出模型调用。 |
| O08 | 旧包缺生成基线、聊天保留摘要但档案缺版本、旧隐藏 AI 曾被当系统消息 | **保留**　分开处理人工确认、重新归档、预览与修复来源角色。不能把人工认可改写成原生成证据。 |
| O09 | 宿主每个 swipe 可带自己的摘要，当前选中正文进入档案，替换时回收无引用记录 | **保留**　独立档案保留现存各页的最新有效原文及关联记忆，切回直接恢复。保护其他页、分支、审核证据和表历史。 |
| O10 | 新故事、自动识别分支、手选父聊天和消息前缀，已有[表历史继承](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/canonical.ts#L1243-L1245) | **保留**　按楼选择含末楼的范围，验证版本和截止点。支持公共设定、局部覆盖、选择性导入和子分支独立化。 |
| O11 | 聊天改名或失去绑定后查找、只读预览、确认接回原档案 | **保留**　可靠身份可自动接回，不确定时只读预览后选择。误建档案保留为未连接，不能凭同名或楼数猜测。 |
| O12 | 手动删除聊天档案，加载范围、查看共享原文保留数及确认 | **保留**　区分独立化和删除。预览共享引用，有依赖仍阻止删除。不删宿主聊天或公共设定，主动删除后暂停自动重建。 |

**实现注意**　[公共设定](mnemosyne-v2-archive.md#资料归属与公共设定)的跨分支撤销权限、重新发布与原独立覆盖的转换须另行明确。首版仅预留历史纠错同步的来源关联。

源码与用例　[archive/index.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/pages/archive/index.vue) · [bridge.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/bridge.ts) · [canonical.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/canonical.ts) · [current-body.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/current-body.ts) · [summary-edit-prompt.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/summary-edit-prompt.ts) · [fork-memory.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/fork-memory.ts) · [ReplyBlockerPanel.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/components/ReplyBlockerPanel.vue) · [SummaryReviewPanel.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/components/SummaryReviewPanel.vue) · [fork-review-continuity.test.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/fork-review-continuity.test.ts)

## P 备份、恢复与空间维护

**2026-12-31 已确认 P01–P09**，详见[备份、恢复与空间维护](mnemosyne-v2-backup.md)。下表区分日用基线与独立版设计。

**[统一回收站与撤销删除](mnemosyne-v2-backup.md#统一回收站与撤销删除)**　管理 → 档案维护集中查看，各模块更多菜单按类型直达。主动删除后短时通知可撤销，跨重启可恢复，保留必要关联和历史，随档备份。默认不自动清空。摘要、总结、整档与库沿用各自的保护机制。

**[B、E–J、O 与 P 共用](mnemosyne-v2-backup.md#变动历史与单个对象回看)**　模块、对象和聚焦字段共用变动历史。单个对象可按指定楼查看完整状态。逐楼资料以目标楼为准，#2400 补写 #2380，回退至 #2380 仍可见。区分撤销、纠正旧楼和修改当前资料。

**[C 已定](mnemosyne-v2-summary.md#跨模块验收)**　备份恢复核对分段生效点、来源、人工保护及旧标记，不把未提交草稿当正式记录。

**[L05 已定，P03–P05、P09](mnemosyne-v2-knowledge.md#迁移与备份)**　外部原文和分块、用途、顺序、启停、分类、共享及分支覆盖默认随记忆备份。单档案包含必要引用，整库内共享来源只存一份。沉降随原档，手选不入包。向量默认不含，可选另备。恢复不自动调用模型，冲突先核对。任务和异常共用入口。

**[M11–M14 已定](mnemosyne-v2-recall.md#索引缓存与维护)**　测试题、派生索引和日常召回缓存分开管理。重建索引不得覆盖题目或正式原文。恢复后的题目需复核目标，向量重建仍需确认。

| 编号 | 日用现状 | v2 建议与理由 |
| --- | --- | --- |
| P01 | TT 本机明文自动备份，前台检查当前活动档案，各档案独立轮换，间隔至少 30 分钟，正常保留最近 10 份自动副本 | **重做**　默认 30 分钟可调。各档最近 7 份加此前 7 个活跃日各 1 份。无变化跳过，不轮询闲置分支。 |
| P02 | 手动备份为新起点、固定副本、列文件、只校验所选、恢复前重新读取校验 | **保留**　手动和固定副本可命名、备注。显示剧情时间、末楼和现实日期时间。保护副本等不占轮换名额。恢复前重读校验。 |
| P03 | 单档案包导出与导入，携带必要共享记录，在现库仅恢复目标档案 | **保留**　手动单档可附当前 TT 原生 JSONL，分别提取、核对绑定。无原聊天也可只读搜索、复制和导出历史正文。 |
| P04 | 整库核心包包含全部档案、必要来源和非秘密配置，校验后恢复到新库再切换 | **重做**　目录与共享数据分块，按需导入一个或多个档案及依赖。完整恢复校验后切新库，保留原库。旧版 512 MiB 限制单列，物理分卷暂缓。 |
| P05 | 宿主聊天、额外知识库、向量索引、渠道配置和核心包边界不同 | **合并**　列出随档、另备、可重建及失败项。恢复不自动调用模型，密钥排除。 |
| P06 | 核心包按存储区、记录数和字节统计，复制体积报告，查看旧视图及历史索引规模 | **保留**　按需后台分析档案、索引、备份及旧库。区分磁盘占用、估算与导出体积，支持复制报告。 |
| P07 | 清理已替换历史、共享内容复用、选择节点与来源前缀压缩、无损整理到新库 | **保留**　分开清理可重建数据、无损整理和预览后清理无引用失效版本。保护回收站、历史回退和共享依赖。 |
| P08 | 列出现用库和旧库，禁用或解除禁用旧库 | **保留**　列明现用、旧库及回退条件。禁用不切库、不释放空间。只允许确认安全后手动删除非现用库。 |
| P09 | 备份 Worker、进度、健康记录、延后与重试、原生能力不可用时提示 | **合并**　首页常显最近成功时间和末楼。相同楼号也标未备份修改。任务中心统一处理延后、进度、失败起点、重试及宿主能力差异。 |

**[首版边界与验收](mnemosyne-v2-backup.md#首版边界与验收)**　暂缓跨模块统一历史浏览、任意区间整人回滚和外部备份多对象合并。保留现库同楼多项撤销、跨分支选择性导入及整库选档。

源码与用例　[CoreBackupPanel.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/components/CoreBackupPanel.vue) · [CoreLibraryPanel.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/components/CoreLibraryPanel.vue) · [core-backups.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/core-backups.ts) · [core-backup-runtime.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/core-backup-runtime.ts) · [archive-package.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/archive-package.ts) · [migration.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/migration.ts) · [history-cleanup.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/history-cleanup.ts) · [core-reorganization.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/core-reorganization.ts) · [restore-verification.test.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/restore-verification.test.ts)

## Q 模型通道、设置与更新

**2027-01-01 已确认 Q01–Q08。** 详见[模型通道、设置与更新](mnemosyne-v2-channels.md)。下表的日用现状保持固定基线。新版区分按任务跟随与仅本次换模型、插件请求次数与上游计费、本地停止与实际中断。

**[P05 已定](mnemosyne-v2-backup.md#内容清单)**　整库只收非秘密配置，密钥另配，恢复不自动发起模型请求。

副 API 与偏好从旧版演进，当前已有独立键、任务切换及宿主适配。依赖宿主配置、网络端点和具体任务。

**[C 已定](mnemosyne-v2-summary.md#分批与写入间隔)**　沿用可调的每批字数和楼数。资料写入可独立设间隔或跟随分批区间。支持[多套时间规则及试读](mnemosyne-v2-summary.md#多套规则逐楼识别)。

**[D 已定方向](mnemosyne-v2-generation.md)**　分块预设、消息角色、实际发送预览、按用途清洗及预览起始层级接入设置。[单楼两步筛选](mnemosyne-v2-generation.md#单楼摘要的两步筛选)可单独配置筛选渠道、程序保底及是否连发，分步显示用量与重试。L0 预设支持[常驻世界书清单、绿灯自动触发开关和缓存断点预览](mnemosyne-v2-generation.md#摘要世界书与缓存断点)。L1 单独设置字数，L2 及以上可分别调整参考百分比上下限。[总结预览](mnemosyne-v2-summary.md#时间锚点预览检查)默认在连续超过 1500 字没有新时间锚点时提醒。阈值可调，独立于生成篇幅与压缩比例。去除预填充和强制检查块，保留自定义破限。

**[L03、L04 已定](mnemosyne-v2-knowledge.md#索引更新)**　显示本地与向量检索各自开关和可用范围、实际发送内容及模型。更换 Embedding 模型时提示索引失效及重建，未确认不向新服务发送。

**[M14 已定](mnemosyne-v2-recall.md#关闭-embedding-单测本地混合)**　测试台独立选择 Query、Embedding、本地混合、PageRank、正文精确检索和 Rerank。关闭向量后无需向量服务，仅测本地混合时模型调用为零，绝不改动日用设置。

| 编号 | 日用现状 | v2 建议与理由 |
| --- | --- | --- |
| Q01 | 记忆引擎总开关、按角色排除、可选自动摘要、自动隐藏、编辑后处理和摘要模式 | **保留**　总开关优先，按角色名排除，单聊天可跟随、启用或停用。自动摘要、隐藏和正文注入分别控制。旧摘要模式改名「关闭结构化资料注入」。 |
| Q02 | 摘要与总结可分配副 API，未指定使用可用的主 API。事件和独立补表走专用发送函数，沿用摘要渠道或主 API | **保留**　各独立调用可分配、显式跟随及仅本次换模型。总结只分 L1 与 L2–L7。失效配置不自动回落主 API。 |
| Q03 | 渠道增删、地址、密钥、模型拉取与搜索、连通测试、温度、最大输出、超时、流式、思考强度和排除参数 | **重做**　连接和模型参数分层。实际请求预览、分项测试与缓存读写统计。保留 Chat Completions 和跟随主 API，原生 Responses 暂缓。 |
| Q04 | 摘要和总结可设备用渠道，仅命中特定内容错误时尝试一次；一般错误另走本任务重试 | **保留**　首发、自动重试和备用共用默认两次上限，可按任务调整。首页和发起页均可停止，取消后不续发、不写入迟到结果。 |
| Q05 | Query、Embedding、Rerank 各有独立配置，部分空值可继承。Query 走宿主转发，向量化和重排有前端请求路径 | **保留**　三路独立配置，连接显式复用。Query 默认经 TT 转发，向量和重排各自显示发送范围、实际路径和分批参数。 |
| Q06 | 宿主设置保存、旧本机值回迁、共享渠道与排除项版本、变更事件、防抖落盘 | **重做**　按模块防抖与关闭前保存。设置可分类导入导出，不带密钥和剧情。迁移时核对继承来源。 |
| Q07 | 运行期读取旧 baibai_book、bbs.*，以旧项目名发送共享事件和部分界面提示 | **删除**　退出柏宝系列实时共享与旧键依赖，保留一次性迁移。记事簿继续只读获取前情和助手默认基础提示词。 |
| Q08 | 后台查远端清单、版本角标、手动核对、确认后由宿主更新并刷新 | **重做**　新版发布来源、版本和目录独立。02b 启动、返回前台及前台定时检查，支持手动复查。确认安装并验证成功后刷新。繁忙时延后，数据库升级前提供保护备份。 |

**[实施验收](mnemosyne-v2-channels.md#实施验收)**　重点核对旧配置迁移、停止与重试、缓存未知值、分步复用和手机端性能。

源码与用例　[settings/index.vue](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/pages/settings/index.vue) · [settings.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/api/settings.ts) · [client.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/api/client.ts) · [taskSender.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/api/taskSender.ts) · [rewrite.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/vector/rewrite.ts) · [embed.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/vector/embed.ts) · [update.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/update.ts) · [settings-persistence.test.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/api/settings-persistence.test.ts)

## R 外部读取、迁移与发布边界

**2027-01-01 已定。** [R01–R07 设计与验收](mnemosyne-v2-migration.md)。迁移完成即可使用，资料可长期保留旧文。[日常资料整理](mnemosyne-v2-migration.md#日常资料整理)可选单个或批量，默认 B 整理去重，A 原文归类可选，审核确认后才替换。

**[Q06–Q08 已定](mnemosyne-v2-channels.md#设置保存迁移与记事簿)**　退出旧渠道与排除名单的实时共享。保留记事簿的只读前情接口及基础提示词读取能力，渠道仍独立。新旧安装目录和发布源分开。[R01、R05、R06](mnemosyne-v2-migration.md#全局版本切换)明确全局单版本接管、宿主重载与只读接口边界。

**[P03–P05 已定](mnemosyne-v2-backup.md#整库与选择性导入)**　选档只读取必要依赖。迁移保留原来源、逐楼及分段生效点和人工保护。旧包缺失历史时明示，不能用导入时间或当前末楼补造。

这些功能很容易在只看九个页面时漏掉。原则是先辨别消费者，旧数据兼容与旧代码常驻分别决定。

**[C 已定](mnemosyne-v2-summary.md#历史标签补齐与旧数据)**　接收普通旧总结导入入口，保留已有覆盖和旧公开标记、理由，迁移时区分未标注与已确认空值。

**[L05 已定，R04](mnemosyne-v2-knowledge.md#迁移与备份)**　统一只读导入旧柏宝书和日用版知识库。预览目标、来源、用途与异常，旧区块还原提示空白损失。向量不匹配也保留原文，不因同角色自动跨故事共享。

**[M15、M16 已定方向](mnemosyne-v2-recall.md#索引缓存与维护)**　独立版退出旧库运行探测和新建远端快照，保留旧数据的只读迁移与有效来源核对。R02 只接收既有种子，暂缓新建分卷。

| 编号 | 日用现状 | v2 建议与理由 |
| --- | --- | --- |
| R01 | 公共只读对象 STMnemosyne、就绪与变更通知、斜杠命令 /mnemosyne-get、宏和文档导出 | **保留**　保留记事簿、必要只读查询、通知和两个[历史宏](mnemosyne-v2-design.md#正文标签与宏)。支持实际楼层和覆盖核对，移除斜杠命令、其余低频宏和 K 变量查询。 |
| R02 | 带数据创建新对话可携带近期正文、压缩前情、起始状态与旧向量快照，群聊有限制 | **合并**　既有种子状态、前情和窗口映射并入 O 的旧档核对。首版暂缓压缩续聊和新建分卷，保留扩展空间。普通分支照常继承。 |
| R03 | 从 Horae 迁入旧摘要、物品和计划，已有当前数据时有覆盖确认 | **删除**　取消 Horae 专用入口。已迁入记录、旧文本清洗和普通旧总结导入分别保留。 |
| R04 | 旧插件聊天字段、隐藏标记、合并种子、时间和变动旁注、旧库复制入口 | **重做**　只读扫描、预览、按来源迁移并验证回退。保留未拆原文，支持审核、撤销、可停止的批量整理及试用后再次迁移。 |
| R05 | 宿主菜单、消息监听、正则注册与卸载、保存、发送前拦截、消息定位、文件读写和设置桥接 | **合并**　宿主操作集中在 TT／ST 适配层，启动与卸载幂等，切换时拒绝过期结果。能力缺失明确提示，核心模块不依赖页面 DOM。 |
| R06 | 旧品牌文案、构建常量、样式前缀、旧注入槽清理逻辑和资源版本 | **重做**　统一新版命名，独立安装和数据空间。全局 B 方案只运行一个版本，初期提供切回日用版及重返新版的入口。保留迁移键对照，无旧宏及旧标签专用正则。 |
| R07 | 仓库还保留较早的手动搜索、适配探针、导入、存储和工作台实验 | **删除**　早期实验排除在日用包外，保留历史和测试资料。正式原文检索和外部记事簿继续支持。 |

**实施前核对**　用合成旧档验证晚补记录、拆分来源、冲突、审核撤销和再次迁移。另核对记事簿窗口化读取、全局切换与宿主重载。

源码与用例　[register.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/public/register.ts) · [query.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/public/query.ts) · [carryover.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/carryover.ts) · [migrate.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/migrate.ts) · [context.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/st/context.ts) · [chat-save.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/st/chat-save.ts) · [index.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/index.ts) · [register.test.ts](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/public/register.test.ts)

## 核查与迁移注意事项

### 核查范围

以[插件清单](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/manifest.json)、[构建入口](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/vite.config.ts)、[启动文件](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/index.ts)和[页面注册表](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/pages/registry.ts)确定日用范围。对照[基线记录](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/notes/baibai-upstream-base.md)、[原版功能说明](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/notes/baibai-upstream-readme.md)和[固定上游树](https://github.com/Roballz/ST-BaiBai-Book/tree/393873acd27906a09308ae65fe7e636a3d3941ab)。旧说明与当前调用冲突时，优先取固定版本实际调用。

- 按 Git 对象核对日用 src 下 205 个非测试文件。与固定上游同路径同内容 26 个，同路径内容已改 52 个，新增路径 127 个。新增路径包括拆分和迁移，不能据此判定原创比例或可删除比例。
- 从启动文件沿静态引用可达 202 个文件，含类型、样式与 Worker 引用。其余是两份类型声明和一份测试夹具。可达不表示每个导出都在运行；公开接口、条件分支和历史读取仍需单看。
- 对照 154 个测试文件和 16 个脚本或示例入口的命名引用。仅做源码和引用核查，未运行测试、构建、TT 真机、模型请求、旧档导入或性能基准。清单是用户操作与后台行为的讨论单位，同一能力的不同入口有交叉。
- [历史工程目录](https://github.com/Roballz/liminal-axis-mnemosyne/tree/1b46d7eb972d9874ba8029b60c6c131c5189c76d/packages)和[独立应用](https://github.com/Roballz/liminal-axis-mnemosyne/tree/1b46d7eb972d9874ba8029b60c6c131c5189c76d/apps)只确认与当前构建入口的边界。日用安装包由根目录 src 构建，不能把旧工作台、独立导入器或技术试验当作本次日用功能。

### 旧代码先查调用方

| 建议处理 | 核查到的线索 | 保留条件 |
| --- | --- | --- |
| 迁走活跃依赖 | [向量存储](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/vector/store.ts)调用[柏宝库传输](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/api/baibaoku.ts)，[压缩续聊](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/carryover.ts)可创建 bundle，还有只引用类型的模块 | 用空库、现有档案、旧种子聊天分别跑通本地索引与回查。确认无旧服务网络调用后移除旧适配。 |
| 优先核查未引用的导出 | vecDelete、embedToBase64、readVarsTagText、QUERY_REWRITE_MACROS、buildInjectionText、upsertScene、reparentScene、dailyCapture、confirmBinding 在这次检索中只见定义 | 只表明没有找到同名调用。核查外部脚本、动态访问及等价替代，不能因旧包装未用而删除地点编辑或档案绑定。 |
| 保留测试意图 | commitEventBatch、prepareFloorEvent、joinFloorEvent、tablePrompt、parseTableOutput、restoreArchive、validateData 等在运行源码外仍有测试或脚本引用 | 先把测试迁到新入口并验证失败反例。表格现用的 summaryTablesPrompt 与旧 tablePrompt 不可混淆。 |
| 兼容和品牌分开 | 旧样式、标题和日志可替换；聊天内的 bbs_leaf、bbs_omit、bbs_hidden、旧旁注及本机设置仍有读写含义 | 先建立字段对照、只读导入和回退验证。不能批量替换所有 bbs 字符串，也不自动清除旧库。 |

### 值得保留的数值与语义对照

| 项目 | 固定版本所见 | 讨论时别混用 |
| --- | --- | --- |
| [提示词档位](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/prompts.ts) | 详细 L0 为 400–900 字、L1 为 800–1,000 字；精简分别为 80–150、150–300 字。更高层内置上限在两档分别按输入的 50% 和 40% 计算 | 以上为日用旧值。v2 按[各层篇幅和窗口](mnemosyne-v2-summary.md#总结篇幅与合并窗口)分开设置。L2 及以上默认按下级正文总字数的 30%–45% 换算参考范围，模板目标、实际输出和合并条数分别核对。 |
| [摘要设置](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/api/settings.ts)与[设置界面](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/pages/settings/index.vue) | 模板编辑入口包括摘要、总结、二次总结、事件概要、最新进展、附加提示和时间标签。单楼及批量与上层预填充路径不同 | 按 D06 移除预填充及强制检查块，设置页和发送结果要逐任务核对。 |
| [召回默认值](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/api/settings.ts) | 向量、本地、送重排各 20，原文最多 2，本地摘要补位 2，RRF 补位 0，主配额总数 5，起召 30 个 AI 楼 | 用户改过的值优先。主配额不等于最终所有附加内容之和。 |
| [事件材料](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/event-settings.ts)与[补表材料](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/table-backfill.ts) | 事件分批估算 token，表格按字符。事件概要和最新进展各有输出限制 | 累计成员数、每次材料量和每轮注入量分别计算。不能从分批提示词推断硬性的事件链容量。 |
| [存储格式](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/migration.ts)与[本机备份](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/mnemosyne/core-backups.ts) | 单档案外包版本、整库内容版本、数据库结构版本和扩展版本各自独立 | 不凭扩展版本号判定包可用。单档案恢复、整库切换和宿主聊天恢复是不同操作。 |

### 性能与一致性复核

下面是从代码结构识别的风险和建议验收方法，未测得真机耗时。每项先建立同设备、同数据的日用对照，再判断是否改善。

| 场景 | 已有措施和风险 | 建议验证 |
| --- | --- | --- |
| 名册、物品与场景 | 人物仍按多个分组循环创建卡片，地点和物品标题下可堆很多节点。生活条目、摘要、事件已有分批呈现 | 用 200 人、单人 100 条生活记录及多级地点测首屏与滚动。核对 DOM 数量、返回位置、每次筛选读取次数。 |
| 逐楼展开和编辑 | 抽屉已按需挂载，楼层挂载有批处理。新字段若每个卡头各自取历史会放大读取 | 约 1,500 条 L0 中只展开一楼，记录读库、重放和刷新次数。单改标签或物品不重写消息正文，不刷新无关列表。 |
| 主动生成与召回 | [公共接口](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/public/register.ts)仍单独深度监听总结树；[本地评分](https://github.com/Roballz/liminal-axis-mnemosyne/blob/1b46d7eb972d9874ba8029b60c6c131c5189c76d/src/memory/vector/store.ts)涉及向量遍历。词法检索已有 Worker | 对比冷启动、缓存命中、仅改一楼和切换聊天。分别量主线程计算、序列化、网络等待、重复读库，检查迟到结果。 |
| 状态与地图 | 已有位置索引和派生缓存，新画布可能在拖动或缩放时反复计算整区 | 连续拖动、打开人物再返回，记录布局次数。只变视野不应触发档案写入、重新组装注入或全图重排。 |
| 事件、表格与归档 | 事件与表格依赖档案版本，异步任务可能因自己的写入反复触发 | 流式回包、编辑保存、批量入链、补表冲突、手动停止和换库各跑一次，核对任务次数、重复保存及跨分支污染。 |
| 大包与恢复 | 已有后台校验和共享引用，结构转换、序列化与跨线程传输仍可能增加峰值内存 | 用合成大档测校验、导出、恢复、回退及取消，确认其他分支未变。记录峰值内存和界面响应，区分可重建索引与不可丢来源。 |

### 讨论次序建议

1. **第一阶段已盘完。** B 楼层审核、C 摘要与合并、D 模型输入与填表、O 档案与分支、N 前情与正文生成保护的首版需求已定。
2. **第二阶段已盘完，共 22 项。** [E 人物名册与生活小档案](mnemosyne-v2-characters.md)（9 项）、[F 地点目录、空间关系与地图](mnemosyne-v2-map.md)（8 项）、[G 物品](mnemosyne-v2-items.md)（5 项）首版需求已定。
3. **第三阶段已盘完，原盘点共 33 项。** H、I-A、I-B、I-C、J、K、L 已确认。范围包括 [H 局势、计划、悬念与伏笔](#h-局势计划悬念与伏笔)（4 项）、[I 剧情档案](#i-剧情档案)（I-A 原 11 项，另有 I-B 和 I-C）、[J 自定义表格与批量补表](#j-自定义表格与批量补表)（9 项）、[K 变量与结构化状态](#k-变量与结构化状态)（4 项）和 [L 额外知识库](#l-额外知识库)（5 项）。已明确自动写入、人工维护和模型可见范围，实施时核对跨入口一致性。
4. **运行与迁移边界已盘完。** [M 的首版召回方案](mnemosyne-v2-recall.md)、[P 备份与恢复](mnemosyne-v2-backup.md)、[Q 模型通道与设置](mnemosyne-v2-channels.md)和 [R 迁移与资料整理](mnemosyne-v2-migration.md)已定。[A](#a-全局界面与宿主入口)与前情固定已定，[R4 三套主题](mnemosyne-v2-r4.md)全部保留。正文精确检索纳入首版验证，时间树和按时间触发压缩仍留后续讨论。
