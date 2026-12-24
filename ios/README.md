# Meridian · iPhone 版

（原名「朝暮」，现更名为「Meridian」；为兼容既有工程与本地存档，Xcode 工程路径、默认标识与沙盒目录仍沿用 `Zhaomu`。）目标系统为 iOS 16 及以上。安装后的应用从本地加载日程和界面，支持离线使用。界面由 SwiftUI 内的 WKWebView 显示，Swift 负责本机文件、备份和系统文件选择器。手机和桌面共用同一套排期规则与 JSON 格式。

![日程、待办和编辑事项的 WebKit 预览，使用示例数据](../iPhone界面预览.png)

## 在 Windows 上试用

- **只看本机界面**。用浏览器打开 [Web/index.html](Zhaomu/Web/index.html)，缩窄窗口即可操作。应用初始为空，预览图片中的示例事项不会写入你的数据。
- **用 iPhone 试触控**。让电脑和手机连到同一可信 Wi-Fi。在安装了 Node.js 的电脑上双击项目根目录的 [iPhone预览.cmd](../iPhone预览.cmd)，保持窗口打开。在 iPhone Safari 输入窗口中标有「局域网」的电脑 Wi-Fi 地址。用完按 Ctrl+C 结束。
- 如有多个局域网地址，选电脑当前 Wi-Fi 对应的 IPv4 地址。127.0.0.1 仅供电脑本机使用。访客网络、设备隔离或防火墙可能使手机无法连接。
- 局域网预览通过 HTTP 临时提供界面文件。建议只用测试事项。数据由 Safari 在当前站点本地保存，关闭服务后无法保证重新打开网页。切换设备、地址、浏览器或安装 App 前，想保留的内容请先导出。

可在项目根目录运行 `node preview-ios.js` 仅供本机预览。加 `--lan` 与双击预览脚本相同。服务只读取 6 个静态文件，未提供数据上传或同步接口。若自行放到 HTTPS 站点，请将 `Zhaomu/Web` 中的全部文件放在同一目录，网页首次缓存完成后可离线重载。

## 在 Mac 上运行 iOS 应用

1. 将整个工程压缩包复制到 Mac，解压后从 Xcode 打开 [Zhaomu.xcodeproj](Zhaomu.xcodeproj)。保留旁边的 `Zhaomu` 和 `ZhaomuTests` 文件夹。工程内已包含打包后的界面，首次打开无需安装 Node.js。
2. 选择共享方案 `Zhaomu` 和一个 iPhone 模拟器，按 ⌘R 运行。按 ⌘U 运行 3 个 XCTest，分别检查存档轮换、备份读写和 WKWebView 与 Swift 之间的读写通道。测试使用单独的临时目录。
3. 真机调试时，在 Xcode 登录 Apple 账户，在应用 target 的 Signing & Capabilities 中选择 Team。若默认标识 `app.zhaomu.planner` 不可用，改为自己的唯一标识。选择已配对的 iPhone 作为运行目标，按 ⌘R。可参考 [Apple 的运行与签名说明](https://developer.apple.com/documentation/xcode/running-your-app-on-simulated-or-physical-devices)。

本次在 Windows 上完成移动网页和桥接协议模拟测试。原生编译、XCTest、真机安装及系统文件选择器仍待在 Apple 环境验证。交付文件是 Xcode 源码工程，未签名。

## 手机上怎么用

| 操作 | 方法 |
| --- | --- |
| 随手记下 | 在「待办」点分组旁的加号，写下名称即可保存。右侧小日历能把待办排进时间表 |
| 看安排 | 在「日程」点日期、横滑换日、在星期栏横滑换周，或点右上角年月选择日期 |
| 找空档 | 点时钟切换时间轴，点空白时段直接新建。每天从 06:00 排到次日 06:00，跨夜时填写真实结束日期 |
| 共用时间 | 选择「只定日期」，或选「指定时段」并打开「可延长」，再点「一起安排其他事项」。点任务修改单项，点共用时段的铅笔编辑整组 |
| 继续未完成的事 | 写下本次进度后点「保存并续排」，也可日后从「待办」点「续排」。在「历次安排」里回看或单独修改 |
| 确认结果 | 点圆圈完成，或在编辑页选「没完成」。过时不会自动打叉。在「全部」可搜索、按状态、重点或截止时间筛选并恢复 |
| 误操作 | 点保存提示里的「撤销」，或打开齿轮菜单撤销上一步。当前打开期间最多保留 30 步 |
| 个性化 | 齿轮菜单可管理分组、外观、字号、时间轴行高、起始位置和新建时段间隔 |

### 从 Windows 转到 iPhone

1. 在电脑的「设置与备份」点「导出备份」，将 JSON 文件传到 iPhone 的「文件」中。
2. 手机已有事项时先导出一份备份。点齿轮 →「导入备份」，选择文件并核对事项数和分组数。**确认导入会替换目标端的数据**。
3. 需要带回电脑时反向操作。原生 iOS 应用仍在本机保存。需要与 Windows 自动同步时，请使用[同源托管的手机 PWA](../sync-server/README.md)，在设置中填入同步密钥并启用云同步。

iOS 应用在沙盒的 `Application Support/Zhaomu` 中原子写入 `plan.json`，并保留前一个版本 `plan.previous.json`。需要时在设置中点「恢复上一次保存」。单份文件上限为 20 MiB。删除应用前请先导出备份。

## 修改和验证

- Swift 入口为 `Zhaomu/ZhaomuApp.swift`，文件通道和存储分别在 `PlannerBridge.swift`、`PlanStore.swift`。
- 手机界面源码在根目录 `mobile/`，与电脑版共用 `src/model.js` 和 `src/icons.js`。图标授权文本随打包页面内嵌。修改后在项目根目录运行 `node build-ios.js`，再重启预览或重新运行 Xcode 工程。无需改动桌面构建脚本。
- 在原项目目录中运行 `node --test tests/model.test.js` 检查通用日期和排期逻辑。以下界面测试需要 Playwright、WebKit 和 Microsoft Edge。用 `node tests/mobile.js` 测试 Edge，设置环境变量 `SHIYU_BROWSER=webkit` 后运行同一脚本测试 WebKit。用 `node tests/mobile-roundtrip.js` 验证桌面网页与手机版互转，`node tests/mobile-preview.js` 重新拍摄示例预览图。
- 真机验收应覆盖中文输入和键盘收起、横竖屏安全区、从「文件」导入和导出、关闭后重开、离线使用及跨凌晨日程。
