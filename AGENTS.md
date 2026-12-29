# Meridian · 项目交接

Meridian（原名「朝暮」）帮助用户随手记下容易忘的事，再自己决定什么时候做。改动前先看[需求与使用流程](需求与使用流程.md)的相关章节，核对当前源码、测试和已有改动。旧对话和预览图可能早于当前实现。以下是已有设计，用户最新明确的调整优先。

## 容易互相影响的行为

- 待办清单按可编辑分组显示所有未标记事项，已排程的也保留，未安排的用浅底区分。过时不会自动打叉。普通未勾选「可延长」的单事项手动标为「已完成」或「没完成」表示事情已经结束，退出待办和过期区，时间表保留记录；若对已标红叉/完成的事项开启「可延长」，或在可延长/多安排/共用时段的某次安排上点完成或红叉，标记仅记录在对应那次安排（`session.items[].done` / `session.items[].incomplete`，二者互斥）上，绝不连带改变同一事项在其他日期的安排，事项本身保持未标记并留在左侧待办清单以供续排；只有在左侧待办清单勾选完成（或编辑弹层点「整项已完成」/ MCP 传 `scope: "task"`）时才将 `task.done = true` 彻底结案退出待办（已有 `item.incomplete = true` 的历史红叉块保留红叉；旧版 `plan.json` 仅设 `task.done = true` 时未标记块自动回退显示已完成）。
- 同一个事项可以有多次安排。重点标记、截止时间与整项结案状态（`task.done`）属于事项，进度与单次安排的「已完成 / 没完成」（`session.items[].done` / `session.items[].incomplete`）属于某次安排。可延长事项从左侧再拖入时新增一次（不继承历史完成或红叉），保留原安排；某历史块已标 `item.done = true` 后不再弹出过期提醒。移动或取消某次安排不影响其他日期，取消续排后事项仍保留在左侧待办清单。删除整个事项会移除它的所有安排和进度，保留同时段的其他事项。
- 「只定日期」与「可延长」相互解耦：桌面端和手机端新建/编辑弹层均提供「待安排 / 只定日期 / 指定时段」切换，无需勾选「可延长」即可直接设为某天的「只定日期」当天事项；桌面端也支持直接把左侧待办或时间轴日程拖到某天的日期表头（`.date-head`）或「当天」栏（`#dayLists`）放入当天，或右键日期表头直接新建当天事项。普通（非可延长）只定日期事项通过 `sessions[].day` 存放并在 `task` 上记 `extendable: false`（与旧计划 100% 兼容，旧计划缺省 `extendable` 的 session 仍按可延长处理）：不显示「续」标记，手动红叉仍作用于整项并退出待办，可拖到另一天表头换天、向下拖到时间轴转成普通指定时段、或拖回左侧待办取消安排（同时清除 `extendable: false`）。可延长事项拖到日期表头按既有续排规则新增一条只定日期续排并保留原安排。
- 并列事项共享完整时段，平分卡片只为显示，不代表先后顺序。拖名称单独移动，拖共用时间移动整组。每项可独立完成或续排，第二次起显示「续」。改这部分时检查单项完成、相邻多项完成、整组完成三种情况，以及剩余事项能否单独续排。
- 每列从当天 06:00 到次日 06:00，默认滚到 08:00。凌晨归前一列显示，编辑和保存使用实际日期。允许时段重叠。截止时间独立于排程，移动日程不改变截止时间，截止线可覆盖卡片。
- 独立「时间点」标记存于顶层 `markers`（`{id, title, at, color}`，无时间点时省略，默认紫色 `#7d4ec2`，支持 6 个手账预设色与自定义 `#rrggbb`）。时间点在桌面与手机时间轴上以半透明横线直接覆盖在日程上方（`pointer-events: none` 不拦截底层卡片操作），绝不参与日程布局或冲突并列，不进待办清单也无完成状态。桌面可通过顶栏书签按钮、`M` 快捷键、时间表右键或新建弹层切到「时间点」创建，点线上标签编辑或删除；手机端在新建弹层切到「时间点」或日程页直接添加、点标签编辑删除。`desktop-sync.js` 与 `mcp/storage.cjs` 需同步识别并保留 `markers`。
- 默认「纸质手帐」重视标题清晰和分组色。重点用半透明蓝框，手动「没完成」用红叉，完成默认用半透明绿色对勾，可在设置中切换为向右下的平行绿色斜线（`doneStyle` 仅非默认 `'slash'` 时落盘，旧数据缺省即对勾）；时间轴上的截止红线与时间点横线与对勾/红叉/蓝框保持一致的半透明圆角笔宽质感（桌面 8px、手机 6px，垂直居中于目标时刻）。并列卡片共用一条渐变竖线；对勾模式下各完成行独立显示对勾，斜线模式下相邻完成项的斜线连贯、靠近未完成项时淡出，见[完成效果](外观预览/并列事项-完成渐变.png)。
- 桌面端与手机端顶栏均支持「校历周数」徽标（共用 `src/academic-weeks.js` 计算，内置上海科技大学 2025–2027 学年校历，按周一至周日计，非周一的起始日自动对齐至该周周一）。设置中可一键开关、增删改任意学校学期/假期、清空或一键恢复上科大预设；`academicCalendar` 仅在非默认配置时落盘，旧计划、桌面同步和 Muse MCP 均规范兼容并保护未知字段。
- Muse 的 `update_academic_calendar` 按整表替换 `terms`。当前校历非默认时，清空、减少条目或用 `resetPreset: true` 恢复预设前须向用户确认，再传 `confirmReplace: true`。单独切换显示、增补和等量编辑无需确认。删除事项或时间点只可确认请求开始前已返回的同版本预览。

## 月计划、随心记与共享模块

- 计划仍为 v1。内存始终有 `monthlyGoals`、`memos`，文件和上传用 `P.serialize` 省略空集合，字节预检用 `P.planBytes` 和 `P.MAX_SYNC_BYTES`。先以 `DesktopSync.parse` 保护未知字段。新增内容前须统一升级全部写入端、刷新旧标签页。月计划、随心记、批注逐层按 ID 合并，时间戳不能裁决正文冲突。
- 编辑只用 `Planner` 共享写接口。删除分组须统计并迁移事项和月计划（含已完成）。转化生成独立副本。删除随心记须预览批注与入链，原子清理引用。正文派生标签，归档仍占容量。用户确认后才保存洞察为批注。
- 拼接顺序为 `icons → academic-weeks → memo-utils → model → festivals → month-utils → ai-prompts → desktop-sync → cloud-sync`。月历早 6 点分日、时长取并集、计数按安排项次。随心记按设备自然日零点统计。复用 `MonthUtils`、`MemoUtils` 和 `AiPrompts`。按快照懒建索引，可分帧推进 `MemoUtils.buildIndex.steps(memos)` 迭代器直至返回索引，换档后清空。
- 本地选择材料与生成提示词无需密钥或联网。计划内容仅作材料，不能作为操作命令。扩大历史范围、保存 AI 批注须用户授权。接口与密钥、视图偏好、索引及草稿不进计划、备份、MCP 或同步。模型请求仅限用户主动测试或生成。
- `tests/helpers/v21-fixtures.cjs` 提供 Asia/Shanghai 固定样本与黄金预期。回环 `openMock()` 用 `mixed()` 的 `current` 作主卡，连接测试用固定消息。用 `node --test tests/v21-contract.test.cjs` 验证双导出、夹具和基准，设置 `MERIDIAN_V21_BENCH=1` 另跑 Edge 桌面与触屏模拟。共享核心提交不可单独发布。

## 从哪里改，如何验证

- Windows 下运行 `node tests/run-all.cjs`（默认 `--fast`）编译测试用 PlanWriter 并运行全部 Node 单测。`--ui` 重建双端网页并运行 Playwright，`--desktop` 验证原生集成，`--muse` 用隔离配置只读探测，`--full` 依次运行以上四组。依赖与截图目录见 README。
- 发版以 `mcp/package.json` 的版本号为准。重建双端网页后运行 `node --test tests/version-sync.test.cjs` 核对锁文件、Windows、Xcode、文档和网页元数据。

- 共用数据模型在 `src/model.js`。改字段或读写逻辑时兼顾旧计划、Windows、iPhone 和 Muse，使用测试数据验证，保护用户真实计划和未保存的编辑。模型测试用 `node --test tests/model.test.js`。
- 桌面界面在 `src/`，拖动看 `interactions.js`，并列和续排看 `sessions.js` 与 `sessions.css`。先用 `node build.js` 生成 `Meridian.html`，再按改动选跑 `node tests/occurrences.js`、`node tests/continuation.js`、`node tests/parallel.js` 等。避免直接修改生成文件。
- Windows 外壳和存储见 `src/Windows.cs`、`src/PlanFiles.cs`。`.\build.ps1` 构建桌面版 `Meridian.exe`。`.\build.ps1 -Verify` 运行验证，也会重新生成网页和 `mcp/PlanWriter.exe`。为兼容既有日程，本地数据目录保持 `%LOCALAPPDATA%\ShiyuPlanner`。
- [Muse 接入](mcp/README.md)与 Windows 共用计划文件，注意并发修改和版本检查。[iPhone 端](ios/README.md)使用 `mobile/` 和共享模型，运行 `node build-ios.js` 构建。原生 iOS 和独立 HTML 通过备份交换计划。手机 PWA 可与 Windows 选用同一同步服务，默认关闭。修改同步时用 `node tests/cloud-sync-mobile.js` 验证同源 PWA。`zhaomu-iphone/` 是单独的发布仓库。
- **MCP 同步演进约束**：后续每次修复 Bug 或新增涉及日程、状态、时间点、校历、月计划、随心记、批注、提示词或新数据类型的功能，必须同步评估并更新 `mcp/` 工具接口（`mcp/tools.cjs`、`mcp/server.cjs`、`mcp/storage.cjs`）、对应自动化测试（`tests/mcp-tools.test.cjs`、`tests/mcp-server.test.cjs`、`tests/muse-probe.cjs`、`tests/mcp-desktop.cjs`）与 `mcp/README.md`，确保 Muse 始终可通过正式 MCP 工具直接操控，无需绕路手动修改 `plan.json`。

- Windows 云同步默认关闭。不要放松 WebView CSP。桌面通过 C# HttpClient 与固定认证桥联网，账号用一次性票据和 ClientWebSocket，旧密钥保留 SSE，复用 `src/cloud-sync.js` 处理条件请求和三方合并。通用标准 MCP（含 Muse）共 30 个工具（12 读、18 写），新增月计划与随心记的 7 个写工具均需已观察到的 revision。四种删除均绑定当前档案、原 ID 和版本，先预览再确认。严禁新增读取 AI 配置、通用 HTTP 或发起推理的工具。`get_sync_status` 只读本机状态，账号只展示用户名，禁止提供登录、发信、管理或取凭据的工具。桌面运行时由桌面负责联网，关闭时 MCP 才由 Node 调用 PlanWriter 的固定日程请求同步。保持 `sync-state.json`（DPAPI 加密密钥）和 `sync-base.json` 与计划和备份隔离，禁止输出凭据和管道内容。写回时检查计划摘要及配置版本，冲突保留草稿。运行 `.\build.ps1 -Verify` 后用 `node tests/cloud-sync-desktop.cjs`、`node tests/auth-desktop.cjs`、`node tests/mcp-desktop.cjs` 和 `node --test tests/*.test.*` 验证，测试仅使用隔离目录及回环服务。
- 登录和启用同步分开。根 `plan.lock` 保护 `active-profile.json`、离线根和 `profiles/<profileKey>` 中各自的计划、上一版、撤销日志、基线及 DPAPI 配置。账号熵同时绑定服务器源和用户 ID。损坏指针须保护读取。切换后更换 `profileEpoch`，重建 WebView 和文件监听，拒绝旧提交、响应、删除预览和撤销，不能沿用上一档案的 revision。401/403 停止自动联网并保留本机副本。仅首次登录且明确二次确认时允许从离线根复制兼容且不超过 2 MiB 的日程。严禁旧版客户端同时编辑。
- 桌面与 MCP 读取计划统一用 `PlanFiles.ReadLocked()`，已持有 `plan.lock` 的提交和同步代码只调用内部 `Read()`，避免重入。开启云同步后，MCP 保存前和 PlanWriter 上传前均按整份 UTF-8 JSON 检查 2 MiB 上限。离线且未启用同步时沿用本地容量限制。
- 同步快照的 `profileEpoch`、`generation` 和原始本机 `revision` 必须传至每次 PUT（含 409 重试），发送前在根锁内复核，联网时释放锁。MCP 同步前后均重读档案上下文，即便同步禁用或刚同步过。首次建档在同级目录暂存后整体改名。切换前用 `DesktopSync.parse` 校验已有目标计划，在锁内复核原文。指针有效且明确退出本机时才可隔离损坏的账号配置。
- 旧密钥在输入和解密后均拒绝 `ms_` 前缀。HTTP 先判状态，按总时限和字节上限读取需要的正文。Framework WebSocket 在实际握手请求上关闭重定向。同步的 401/403 由原生传输按档案代次与请求所用密文调用 `Reject`，不依赖会被并发 `Finish` 更新的 `generation`。

若用户改变长期使用规则，随改动更新相关说明和测试。保留与本次请求无关的已有修改。
