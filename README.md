# Meridian

![源码版本 v2.0.0](https://img.shields.io/badge/version-v2.0.0-356954)

Meridian（原名「朝暮」）是一款手账风的离线时间管理与日程计划软件。先把事情记在左边，有空时再拖进右边的时间表。一件事可以分几天做，几件事也可以共用一个时段。

[下载最新版本](https://github.com/LYZ2007-dot/Meridian/releases/latest) · [使用指南](需求与使用流程.md) · [iPhone 安装](ios/README.md) · [云同步部署](sync-server/README.md) · [Muse 接入](mcp/README.md)

![Meridian 纸质手帐周视图，使用示例数据展示左侧待办、校历周数、冬至、开票时间点与论文截止线](外观预览/Meridian-v1.8.0.png)

## 下载与快速开始

| 平台 | 如何开始 |
| --- | --- |
| Windows x64 | 下载 [Meridian.exe](https://github.com/LYZ2007-dot/Meridian/releases/latest/download/Meridian.exe)，双击运行。桌面端使用原生 Windows 窗口和 Microsoft Edge WebView2，需要安装 WebView2 运行时。 |
| 桌面浏览器 | 将 [Meridian.html](https://github.com/LYZ2007-dot/Meridian/releases/latest/download/Meridian.html) 保存到固定位置，用浏览器打开即可离线使用。无需同时下载桌面端。 |
| iPhone | 将 [移动网页](ios/Zhaomu/Web) 部署到 HTTPS 站点，在 Safari 中打开并选择「添加到主屏幕」。PWA 首次缓存后可离线使用。也可在 Mac 上用 Xcode 构建 [iOS 工程](ios/README.md)。 |

**试着安排一次写作。** 在桌面端点左侧分组旁的「＋」，输入「写报告」并按回车。把它拖到周三晚上，双击卡片，将截止时间设为周五 15:30。如果周三临时有事，把卡片移到周四，周五的截止红线会留在原处。

## 安排一周

- **从早晨到次日清晨。** 每列从 06:00 到次日 06:00，周五 23:30 到周六 02:00 的安排会完整显示在周五列。可切换日、三日和周视图。时间相近但不重叠的短日程沿纵向紧凑排列，真正重叠的日程才会错开显示。
- **自己整理待办。** 点「待办清单」旁的铅笔，调整分组名称、颜色、图标和顺序。已排程的事项也留在清单里，未安排的用浅底区分。重要事项可加蓝框，按 `Ctrl + K` 搜索全部事项。
- **一次只做一部分。** 勾选「可延长」，每次单独记进度。再从左侧拖入另一时段就能续排，历史安排保留。普通事项再次拖入则会改期。
- **多件事共用一段时间。** 选择「一起安排其他事项」，每项都享有完整时段，可分别完成或续排。拖名称只移动一项，拖共用时间则移动整组。

## v2.0.0 更新

- 支持多用户邀请码注册和邮箱验证码验证。注册后可用邮箱或用户名登录。
- 每个账号的云端日程使用独立的 Cloudflare Durable Object。WebSocket Hibernation 让对象在连接空闲时休眠，减少计算用量。
- Windows 和手机 PWA 支持多账号本地档案。Windows 用 DPAPI 保护会话密钥，PWA 用 IndexedDB 隔离各账号的数据。Muse MCP 跟随 Windows 当前档案，并在读写时校验档案。
- 站长可将原有 `personal-plan` 直接绑定到新账号，无需复制日程。

## v1.9.7 更新

- 加固 MCP 安全边界，修复 Windows `File.Replace` 与无锁读取之间的竞态，在云同步前校验计划的 UTF-8 字节数（上限 2 MiB），封堵并发删除绕过确认的窗口，并要求整表替换自定义校历时传入 `confirmReplace`。
- 新增 4 组安全回归测试，覆盖上述读写竞态、同步大小校验、删除确认与校历替换。

## v1.9.6 更新

- 新增 7 处版本号一致性测试和 `tests/run-all.cjs` 一键测试入口。`build.ps1` 会在程序占用构建目标时提示进程及关闭方式。
- 拆分 `mobile/editor.js` 的编辑职责，并将桌面设置从 `src/dialogs.js` 移至 `src/settings.js`，保持双端原有操作行为。

## v1.9.5 更新

- 统一待安排、只定日期和指定时段的排期逻辑，以及整项和单次安排的状态转换。
- 桌面、手机、Muse MCP 与云同步复用同一套排期规则，原有操作与计划格式保持兼容。

## v1.9.4 更新

- 桌面和手机端可单独标记可延长事项或续排事项的某次安排为「已完成」或「没完成」，事项保留在待办中，可以继续安排。
- Muse MCP 支持查询和设置同样的单次完成状态，启用云同步后会在 Windows 和手机 PWA 之间同步。

## v1.9.3 更新

- 电脑端与手机端的设置底部显示当前版本号。

## v1.9.2 更新

- 修复拖动、续排和进度记录问题，并改进「只定日期」事项的并发合并及 Muse 操作。
- 改进 Windows 关机和启动时的同步处理。计划接口拒绝授权时，客户端会关闭当前事件流。
- 手机 PWA 与原生 iOS 使用统一的计划校验读取备份，并修复手机端续排与标签显示问题。

### 启用跨设备云同步

**默认离线，登录后也需手动开启同步。** 这份源码支持多人共用一台同步服务器，每个账号有自己的日程。使用账号功能时，请配套使用同一版桌面端、手机 PWA、MCP 和同步服务。

1. 按[部署指南](sync-server/README.md)托管同步服务与同源手机 PWA，或向站长领取网址和邀请码。
2. 在 Windows「设置与备份」中点「使用账号」，输入服务器根地址，选择「邀请码注册」。新密码需有 8–128 个字符，修改和找回密码时也适用。若站点启用了邮件验证，输入邮箱收到的 6 位验证码。妥善保存只显示一次的恢复码，确认账号后勾选「启用云同步」。
3. 在 iPhone 上用 Safari 打开同一网址，添加到主屏幕。从主屏幕打开 PWA，点「使用账号」，用用户名或邮箱和密码登录。新设备选「空白开始」并开启同步，即可拉取云端日程。

账号通过 WebSocket 接收日程变更通知，再按修订号拉取计划。Cloudflare 的 PlanSync 对象空闲时可休眠，唤醒后继续通知。旧版单人密钥服务仍使用 SSE。离线时可以继续编辑，重连后会尝试合并。首次绑定计划不同或同一处修改冲突时，请先分别备份，再选择保留哪份计划。

[Muse MCP](mcp/README.md) 现有 **19 个工具**。`get_sync_status` 只读取本机同步状态。启用同步后，窗口打开时由桌面端联网，窗口关闭时由 MCP 在查询日程前和本机写入后尝试同步。

## 只定日期与当天事项

- **只定日期。** 在桌面端或 iPhone 上新建、编辑事项时，直接选「只定日期」即可放入「当天」栏，无需勾选「可延长」，也不占用时间格。
- **把待办拖到日期表头。** 桌面端可将左侧待办或时间轴上的日程拖到目标日期表头，也可右键表头新建当天事项。确定时间后，再从「当天」栏拖入时间轴。
- **Muse 同步支持普通当天事项。** 用 `create_task` 指定 `day` 即可新建普通当天事项。用 `update_task` 可在日期和具体时段之间切换。需要续排时，设置 `extendable: true`。

## 时间与进度

### 区分截止时间和独立时间点

| 想记住什么 | 在时间表上怎么标 |
| --- | --- |
| 周五 15:30 前交报告 | 在事项里添加截止时间（DDL）。红线跟随截止时间，改期不影响它。 |
| 周六 14:00 音乐节开票 | 在桌面按 `M`，或在手机新建时选择「时间点」。半透明横线有 6 种预设色，也可自选颜色。它不占时段、不改变排版、不进待办，也没有完成状态。 |

### 记录这次的进度

过了计划时间，Meridian 不会自动打叉。普通单次事项标为「已完成」或「没完成」后退出待办。可延长事项或续排事项在时间表上标记完成或打红叉时，状态只记在当次安排上，下次续排从未标记状态开始。要完成整项，在左侧待办勾选完成，或在编辑弹层点「整项已完成」。在设置中可把默认的绿色对勾换成绿色斜线。

### 在日期旁查看节日与校历

- 离线计算常见公历、农历节日与二十四节气。通过高精度太阳黄经计算确定节气在东八区的日期，日期栏用不同样式区分节日和节气。
- 顶栏可显示「校历周数」，内置上海科技大学 2025–2027 校历模板。可在设置中一键关闭、恢复预设，或自定义学校的学期与假期。填写第 1 周开始日期和总周数即可确定起止范围，首周自动对齐到当周周一。

## 本地数据与隐私

- **本地档案** 按服务器和账号分开保存日程、上一版与同步基线。Windows 离线和旧密钥模式沿用 `%LOCALAPPDATA%\ShiyuPlanner\plan.json`，账号副本保存在该目录的 `profiles` 子目录中。切换账号会清空窗口中的撤销记录。退出后本机副本仍在。
- **云同步** 会把整份计划和外观设置发送到所选服务器，服务端可以读取这些内容。请只使用可信服务。Windows 用当前用户的 DPAPI 保护凭据，手机 PWA 在本站点的 IndexedDB 中保存账号会话，同源脚本可以读取。计划备份不包含同步配置或登录凭据。
- **独立的 Meridian.html 和原生 iOS 应用** 仍各自保存数据，通过 JSON 备份转移计划。清除浏览器数据、移动 HTML 文件或切换设备前，请先导出 JSON 备份。**导入会替换目标端的现有计划**，请先备份目标端。
- **可选的 Muse MCP 接口** 与 Windows 桌面端共用本地计划。除时间点和校历外，还能查空档和冲突、编辑事项、续排及撤销最近一次写入。接入需另按 [Muse 配置说明](mcp/README.md) 安装服务。工具返回的日程内容可能进入所选模型的上下文，请只在可信工作区启用并保留写入审批。

## 从源码构建与测试

账号服务与测试需要支持内置 SQLite 的 Node.js 22.13 或更新版本。在仓库根目录执行以下命令。桌面网页和移动网页的构建只依赖 Node.js 内置模块。

```sh
node build.js       # 生成 Meridian.html
node build-ios.js   # 更新 ios/Zhaomu/Web，供 PWA 和 Xcode 共用
```

在 Windows x64 上关闭运行中的 Meridian，使用 PowerShell 和 .NET Framework 的 64 位 C# 编译器构建。首次构建会下载并校验 WebView2 SDK。

```powershell
.\build.ps1         # 生成 Meridian.exe、Meridian.html 和 mcp\PlanWriter.exe
```

在 Windows x64 上用隔离数据运行回归测试。默认模式只编译 MCP 写入器，运行全部 Node 单测。`tests/version-sync.test.cjs` 以 `mcp/package.json` 为准，核对锁文件、Windows 程序集和清单、Xcode、两份 README 及双端网页的版本号。

```powershell
npm.cmd ci --prefix mcp --ignore-scripts
node tests/run-all.cjs            # 等同于 --fast
node tests/run-all.cjs --ui       # 重建双端网页，运行 Playwright（Edge 与 WebKit）
node tests/run-all.cjs --desktop  # 原生验证、桌面与 PWA、MCP 三端联调及旧计划迁移演练
node tests/run-all.cjs --muse     # 使用真实 Muse CLI 和回环服务，只读查询隔离计划
node tests/run-all.cjs --full     # 按上述顺序运行全部测试
```

三端联调需要 Microsoft Edge 和 Playwright。UI 测试还需要对应的 WebKit（`npx.cmd playwright install webkit`），手机回归按引擎分别报告。截图默认写入新建的临时目录，也可用 `SHIYU_TEST` 指定。子工作树可用 `NODE_PATH` 指向已有的 `node_modules`，测试入口还会只读查找 Git 主工作树及其 `mcp` 子目录中的依赖，以及 Windows 用户临时目录下的 `meridian-mobile-playwright/node_modules`。

另用 `npm.cmd ci --prefix sync-server` 安装服务端开发依赖，运行 `node sync-server/verify-local.cjs` 在临时目录验证 Wrangler dry-run、本地 D1、AuthKdf 和 PlanSync 休眠唤醒。云端用量与 CPU 需另行实测。

## 更多文档

- [需求与使用流程](需求与使用流程.md)详解拖动、并列、续排、快捷键与备份。
- [iPhone 使用与构建](ios/README.md)介绍局域网预览、离线缓存和 Xcode 签名。
- [Windows 与 Muse MCP](mcp/README.md)列出 19 个工具、注册命令与并发写入保护。
