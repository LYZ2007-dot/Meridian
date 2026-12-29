# Meridian 同步服务

云同步默认关闭。登录和启用同步是两个独立动作。Windows、手机 PWA 与 Muse 共用条件 HTTP 计划协议，账号通过 WebSocket 获得修订提示。旧部署可保留共享密钥与 SSE。计划格式仍为 version 1。

## 选择部署模式

| AUTH_MODE | 存储与授权 | 实时通道 |
| --- | --- | --- |
| `token` | 使用 `SYNC_TOKEN` 读写原 `personal-plan` | 旧 SSE |
| `account` | 按会话访问用户自己的空间，残留旧密钥无授权 | 一次性票据 WS |
| `hybrid` | 账号照常使用。旧密钥仅访问 `personal-plan`，绑定站长后只读，站长停用后失效 | 账号 WS，旧密钥 SSE |

未显式选择时，Worker 有 `AUTH_DB` 默认 account，只有 `SYNC_TOKEN` 默认 token。Node 需显式选择 account 或 hybrid 才打开 SQLite。纯 token 不加载 `node:sqlite`，禁止混用已绑定的身份库。配置错误不回退。hybrid 的 `LEGACY_ACCESS` 默认 `readonly`，只有维护预检前可临时选 `readwrite`。切换前先更换与 `ms_` 会话格式冲突的旧密钥。账号失效时客户端不得尝试旧密钥。

三种模式都检查所有非空的 `ADMIN_SECRET`、`AUTH_PEPPER`、`SYNC_TOKEN` 和 `RESEND_API_KEY`，包括未启用的旧配置。各项须独立生成。明文相同、SHA-256 摘要相同，或一项为另一项的十六进制摘要时，API 返回 503 unavailable。

### Node 自托管与测试

纯 token 使用 Node 22 或更新版，账号使用具备 `node:sqlite` 的 Node 22.13+。运行服务只需内置模块。以下 PowerShell 示例从仓库根目录启动，测试密钥仅保存在当前会话的环境，正式服务使用持久密钥管理。先构建一次静态页面。

```powershell
node build-ios.js sync-server/dist
$env:HOST = '127.0.0.1'
$env:PORT = '8787'
$env:PUBLIC_ORIGIN = 'http://127.0.0.1:8787'
$env:ADMIN_ORIGIN = $env:PUBLIC_ORIGIN
```

旧密钥测试使用独立的新数据目录。

```powershell
$env:AUTH_MODE = 'token'
$env:SYNC_DATA_DIR = Join-Path $env:TEMP ([guid]::NewGuid().ToString())
$env:SYNC_TOKEN = node -p "require('node:crypto').randomBytes(32).toString('base64url')"
node sync-server/node-server.cjs
```

账号测试在新的环境中执行前面的静态构建与监听配置，再运行以下命令。没有 Resend 配置时，注册无需邮箱码，邮箱保持未验证。请让管理终端安全继承本次的 `ADMIN_SECRET` 和 `ADMIN_ORIGIN`。

```powershell
$env:AUTH_MODE = 'account'
$env:SYNC_DATA_DIR = Join-Path $env:TEMP ([guid]::NewGuid().ToString())
$env:ADMIN_SECRET = node -p "require('node:crypto').randomBytes(32).toString('base64url')"
$env:AUTH_PEPPER = node -p "require('node:crypto').randomBytes(32).toString('base64url')"
$env:REQUIRE_EMAIL = 'false'
$env:PLAN_MAINTENANCE = 'false'
node sync-server/node-server.cjs
```

- `HOST`、`PORT` 默认为 `127.0.0.1`、`8787`。`SYNC_ASSETS_DIR` 默认 `sync-server/dist`，`SYNC_DATA_DIR` 默认 `sync-server/data`。站点根和数据根不得互相包含。私有目录仅供单实例独占，禁止链接、共享写入或从站点根发布源码、数据库、快照与配置。快照为明文，限制操作系统访问权限并单独备份。
- 身份库为 `auth.sqlite`，按顺序事务应用 `migrations/`，开启外键。旧空间仍为 `plan.json`，新空间为 `spaces/<用户 UUID>/plan.json`。每空间独立队列、修订和推送集合。更新以同目录独占新文件写入、flush、rename 提交，损坏时停止操作。
- POSIX 上将数据目录、`spaces/` 和用户子目录设为 `0700`，SQLite 文件与计划快照设为 `0600`。已有路径含组或其他用户权限时拒绝启动。Windows 请使用系统访问控制保护这些路径。
- 外部访问只用 HTTPS/WSS。Node 各模式允许本机 `localhost`、`127.0.0.1`、`::ffff:127.0.0.1` 和 `::1` 直接明文连接。非回环连接须使用 TLS 或可信 HTTPS 反代。使用反代时将 `PUBLIC_ORIGIN` 设为外部 HTTPS 源，不带路径、尾斜杠、默认端口或凭据。将 `TRUSTED_PROXY` 设为唯一可信直连代理的精确 socket 地址。代理须覆盖并发送单值 `X-Forwarded-Proto: https`，覆盖 `X-Real-IP` 后才能用于限流。仅允许反代连接后端，转发真实 Origin 和 Upgrade，关闭 API 缓存、SSE 缓冲、重定向、压缩改写、跨域放行与敏感日志。Worker 使用平台连接 IP。
- 账号请求存在 Origin 时须与 `PUBLIC_ORIGIN` 精确一致，管理请求禁 Origin。直接回环 Node 测试可省略该配置，服务按真实监听地址和端口核对。原生与 CLI 可无 Origin。旧跨源部署如需兼容，请在原受信代理维护明确的源白名单。所有层关闭 URL 查询串、Authorization、请求/响应体、验证码、密钥和计划日志，包括追踪与异常采集。

### Worker、D1 与 Durable Objects

1. 在 `sync-server` 运行 `npm ci` 安装锁定的 Wrangler 开发工具，`npm run build:pwa` 生成静态资源。仅在获得授权的目标环境使用自己的 Wrangler 配置。从 `wrangler.toml.example` 核对原 Worker、账号、环境、路由、兼容日期、ASSETS 和 PLANS。旧部署不能照抄示例覆盖生产身份。纯 token 去掉示例中 v1 后的账号配置，保留 v1 迁移与 `PlanSync`，仅注入 `SYNC_TOKEN`。
2. 账号部署独立创建身份库，例如 `npx wrangler d1 create meridian-auth`，在 `AUTH_DB` 绑定填实际数据库 ID，禁读副本。应用 `npx wrangler d1 migrations apply AUTH_DB --remote` 前再次核对目标。`0001_identity.sql`、`0002_challenges.sql`、`0003_ws.sql` 共建八张表，仅存身份、授权、限流与预算数据。`v2-auth-kdf` 单独增加 `AuthKdf` DO 类。原 SQLite DO 表、`PlanSync` 类、命名空间及 `personal-plan` 名称都保持不变。普通账号 DO 名称为 `user:<用户 UUID>`。
3. 用 Wrangler Secret 或宿主机密钥管理分别注入 `AUTH_PEPPER`、可选 `ADMIN_SECRET`、hybrid 专用 `SYNC_TOKEN` 与可选 `RESEND_API_KEY`。前两项各自使用至少 32 随机字节。管理密钥缺省时所有管理路由 404。不要把秘密放在 TOML、argv、静态文件或版本库。`PUBLIC_ORIGIN` 与实际站点一致。`PLAN_MAINTENANCE`、`REQUIRE_EMAIL` 仅接受 true 或 false，默认 false。
4. 邮件使用固定已验证 `MAIL_FROM`，如 `Meridian <noreply@example.com>`。有 Key 缺合法发件人或强制发信缺 Key 时返回 503。启用后建议锁定 `REQUIRE_EMAIL=true`。Resend 通过固定 HTTPS 地址、8 秒超时、禁止重定向、挑战 ID 幂等键投递。邮件仅含用途、验证码、10 分钟有效期和非本人操作提示。供应商及邮箱可持有邮件，本站数据库仅存校验摘要。轮换 pepper 前暂停发码并保护原限流窗口。
5. 在隔离环境先跑 `node verify-local.cjs`。获授权后再按站点发布流程部署，在新环境确认健康响应、CPU 与用量。`AuthKdf` 的内部实例 `kdf-v1` 只接收密码字节与 16 B 盐，执行 PBKDF2-HMAC-SHA256 100000 次，输出 32 B。此参数遵守 workerd 限制，低于 OWASP 建议次数。真实云端配额与 CPU 需要单独度量，不能从本地休眠测试推断计费。

## HTTP 协议

所有 POST 只接收最多 16 KiB 的未压缩 UTF-8 `application/json` 对象，不允许多余字段、null 或无关查询参数。空参写 `{}`，GET 无请求体。默认 200，时间均为 UTC ISO 毫秒 Z，恰到截止时刻即失效。响应带 no-store、nosniff。A 表示账号会话 `Authorization: Bearer <token>`，P 表示公开。以下字段示例中的值均为占位符。

`GET /api/health` 公开，账号示例为

```json
{"ok":true,"service":"meridian-sync","protocolVersion":2,"authMode":"account","emailVerification":true,"realtime":"ws"}
```

token 的 `emailVerification` 为 false，`realtime` 为 sse。hybrid 的 ws 指账号通道。只有精确的旧响应 `{"ok":true,"service":"meridian-sync"}` 按 v1 token+sse 识别。连接失败、字段不全或未知版本均不可推断降级。

### 账号

用户名先 trim、NFKC，3–32 位，首字符限 ASCII 字母数字或一至鿿，后续允许下划线与连字符，ASCII 大小写不敏感。邮箱 trim 后整体小写，ASCII 总长不超过 254，本地部分 1–64，可含字母数字和 `._%+-`，点不可连续或首尾，域至少两段，每段 1–63，允许内部连字符。保留加号与点。含 @ 的 identifier 只按邮箱处理。新密码原样 8–128 个 Unicode 码点，排除控制字符、未配对代理项和全空白。

`user` 示例为 `{"id":"12345678-1234-4234-8234-123456789abc","username":"Alice","email":"alice@example.test","emailVerified":true}`。账号接口以 `/api/auth/` 为前缀。表中 `user` 指该完整对象。token 部署全部返回 404。

| 方法与权限 | JSON 请求 | 成功 JSON |
| --- | --- | --- |
| POST send-register-code P | `{"email":"alice@example.test","inviteCode":"mi_…"}` | 202 `{"ok":true,"retryAfter":60}` |
| POST register P | `{"username":"Alice","email":"alice@example.test","password":"<新密码>","inviteCode":"mi_…","code":"012345"}` | 201 `{user,token,recoveryCode}` |
| POST login P | `{"identifier":"Alice","password":"<密码>"}` | `{user,token}` |
| GET me A | 无 | `{user,expiresAt}` |
| POST logout A | `{}` | `{"ok":true}`，当前会话失效 |
| POST logout-all A | `{}` | `{"ok":true}`，全部会话失效 |
| POST change-password A | `{"currentPassword":"<旧密码>","newPassword":"<新密码>"}` | `{"ok":true}`，全端重登，未使用的恢复码仍有效 |
| POST send-reset-code P | `{"email":"alice@example.test"}` | 202 `{"ok":true,"retryAfter":60}` |
| POST reset-password P | `{"method":"email","email":"alice@example.test","code":"012345","newPassword":"<新密码>"}` | `{"ok":true,"recoveryCode":"mr_…"}` |
| POST reset-password P | `{"method":"recovery","identifier":"Alice","recoveryCode":"mr_…","newPassword":"<新密码>"}` | `{"ok":true,"recoveryCode":"mr_…"}` |
| POST send-verify-code A | `{}` | 202 `{"ok":true,"retryAfter":60}` |
| POST verify-email A | `{"code":"012345"}` | `{user}`，仅补验本账号邮箱 |

- 验证码始终传六位字符串，保留前导零。邮件开启时注册必传，关闭时必须省略。关闭后所有发码、补验及邮件重置均返回 409 email_disabled，恢复码仍可用。发信关闭时注册的邮箱以后须补验才能找回。
- 邀请码 `mi_`、恢复码 `mr_` 各加 24 随机字节的无填充 base64url，只有这两项可 trim。会话 `ms_`、WS 票 `mw_` 各加 32 字节。会话绝对有效期 30 天，不续期。两种重置都替换恢复码、使旧会话和在途重置码失效，需重新登录。邀请码与恢复码仅返回一次。断线后不可自动重试一次性动作，注册不确定先尝试登录。
- 先验邀请才预占注册发信额度，发码不扣注册次数。验证码 10 分钟有效，错五次作废，重发覆盖旧码。接受发码不保证送达。找回请求统一提示“如该邮箱可用于找回，我们会发送验证码”，不等待投递，不区分邮箱不存在、未验证、停用、邮箱超限或供应商失败。
- 固定窗口分别按 IP 和目标计数。登录每 15 分钟 30/IP、10/identifier、10/用户。注册每 15 分钟 12/IP、5/邮箱，另限 30/邀请/小时。三类发码合计每小时 15/IP、5/邮箱，注册另限 10/邀请/小时，同邮箱跨用途冷却 60 秒。两种重置共用每 15 分钟 15/IP、8/identifier、8/用户。改密、补验各每 15 分钟 20/IP、5/用户。WS 票每分钟 240/IP、12/会话。管理未授权每 15 分钟 30/IP，已授权每分钟 120。
- 真实投递每滚动 24 小时最多 90 封，其中注册最多 60 封，滚动 31 天最多 2700 封。失败不退额度，不重试。与其他业务共用供应商时需另扣其用量。仅由账号存在性引起的超限对外隐藏。

### 计划和实时通知

| 方法 | 授权与响应 |
| --- | --- |
| `GET /api/plan` | 账号或旧密钥，返回原文与带双引号的强 ETag。`If-None-Match` 匹配返回无体 304，空空间返回 404 empty |
| `PUT /api/plan` | 首次 `If-None-Match: *`，其后 `If-Match` 原 ETag。成功 200 无体带新 ETag，冲突 409 直接返回当前原文与 ETag，旧修订遇空库返回 404 empty |
| `GET /api/events` | 仅旧密钥。Bearer 和 `Accept: application/json` 换 `{"ticket":"<签名票>","expiresIn":30}`，否则 Bearer 或 `?ticket=…` 打开 SSE |
| `POST /api/ws-ticket` | 仅 A，`{}` 换 `{"ticket":"mw_…","expiresIn":30}` |
| `GET /api/ws?ticket=…` | 仅账号一次性票，标准 WebSocket Upgrade 返回 101，不带 Authorization、Cookie、额外参数或子协议 |

计划原文必须是 UTF-8 JSON，最多 2097152 字节。version 为正安全整数，1 时 tasks 必须是数组，保留未来版本、未知字段和原字节。ETag 形如 `"12345678-1234-4234-8234-123456789abc:1"`。旧 SSE 票在 30 秒内可复用，容许签发方快 5 秒，心跳 15 秒。SSE 和 WS 每空间各最多 32 条连接。票据不能互换。

WS 建立即就绪。每 25 秒发文本 `ping`，收到 `pong` 或如下更新即确认活动。服务器不推送正文。SSE 同名事件的 data 仅含 rev 和 updatedAt。

```json
{"type":"plan_updated","rev":"\"12345678-1234-4234-8234-123456789abc:1\"","updatedAt":"2026-12-29T00:00:00.000Z"}
```

- 连接成功、恢复前台与更新时用条件 HTTP 补查。握手超时 12 秒，连续 60 秒无有效消息则断开。重连先换票并调用 `reconnectDelay(attempt)`，稳定 15 秒或收到 pong 后重置退避，429/503 遵守 Retry-After。连续三次失败提示实时不可用，前台每五分钟条件补查直到恢复。
- 4401 会话结束、4403 停用，或计划、发票接口 401/403 时停止自动联网，保留草稿与基线。浏览器 1006 不足以判定授权失败，下一次发票或 me 确认。1011 内部错误、1013 过载均应退避。离线、后台、关闭和换号时取消旧任务。空闲到期的休眠连接可能仍收到固定 pong，广播会重新核验身份。
- Node 仅支持文本 ping、标准控制帧与有界续帧，不协商扩展。应用上限 8192 字节。1000 正常、1001 离开、1002 帧错误、1003 二进制、1007 非法 UTF-8、1008 非法应用消息、1009 超长。
- WS 达到上限时先批量核验并关闭失效连接，仅仍然有效且打开的连接占名额。Node 写入积压期间只保留最新修订提示，恢复可写后复核会话再补发。

### 固定错误映射

错误正文为 `{"error":"枚举值"}`，计划 409 冲突除外。unauthorized 带 WWW-Authenticate，405 带 Allow，429 带 Retry-After 整秒，流满 503 建议 30 秒后重试。

账号 JS 和 WS 票据请求按下表配对校验状态码与错误枚举。组合不匹配时抛出 `invalid_response`，保留原 HTTP 状态和重试时间。管理 CLI 收到与命令不符的 2xx 状态、响应结构或字段类型时仅向标准错误输出 `invalid_response`，退出码为 1。

| HTTP | 枚举 |
| --- | --- |
| 400 | invalid_json、invalid_request、invalid_username、invalid_email、weak_password、invalid_code、invalid_reset、invalid_plan、invalid_precondition、invalid_upgrade |
| 401 | unauthorized、invalid_credentials、invalid_ticket |
| 403 | invalid_invite、forbidden_origin、legacy_read_only、realtime_forbidden、admin_forbidden |
| 404 | not_found、empty |
| 405 | method_not_allowed |
| 409 | registration_unavailable、email_disabled、already_verified、bootstrap_unavailable、state_changed |
| 413 / 415 / 426 / 428 | payload_too_large / unsupported_media_type / upgrade_required / precondition_required |
| 429 | rate_limited |
| 500 / 503 | internal_error / unavailable、too_many_streams |

### 站长管理

在受控交互终端运行 `node sync-server/admin.cjs <命令>`。`ADMIN_ORIGIN` 为固定 HTTPS 或直连回环根地址，管理密钥取安全环境变量或隐藏输入，密码仅隐藏输入。签发值只在 TTY 输出一次，禁止管道、重定向、argv 传密钥或记录终端。退出码 0 成功、2 参数错、1 网络或 HTTP 失败。各命令固定 POST 至 `/api/admin/` 下列路径。

| 命令与参数 | 路径与字段 | 响应 |
| --- | --- | --- |
| `invite-create --expires-at <UTC毫秒Z> [--max-uses 1] [--note <备注>] [--bootstrap --bound-email <邮箱>]` | `invites/create`，`{maxUses,expiresAt,note,bootstrap,boundEmail?}` | 201 `{invite,inviteCode}` |
| `invite-list [--after <id>]` | `invites/list`，`{after?}` | `{items:[invite],next}` |
| `invite-revoke --id <id>` | `invites/revoke`，`{id}` | `{ok:true}` |
| `user-list [--after <id>]` | `users/list`，`{after?}` | `{items:[{id,username,email,emailVerified,disabled,legacyOwner,createdAt}],next}` |
| `user-disable --id <id>` 或 `user-enable --id <id>` | `users/disable` 或 `users/enable`，`{id}` | `{ok:true}` |
| `user-reset --id <id>` | `users/reset-password`，`{id,newPassword}` | `{ok:true,recoveryCode}` |
| `user-recovery --id <id>` | `users/rotate-recovery`，`{id}` | `{ok:true,recoveryCode}` |

invite 仅含 `{id,maxUses,used,expiresAt,note,bootstrap,boundEmail,revokedAt}`。每页 50 条，id 升序，next 为下一次 after 或 null。普通邀请 1–100 次、未来 365 天内，备注最多 120 码点，无控制符。引导邀请必须在维护窗口内单独签发，1 次、30 分钟内、强制绑定邮箱并在 CLI 二次核对。过期未用先撤销才可重签。找回前先线下核验本人。停用、管理重置或重签恢复码使全端会话失效，启用不会复活旧会话。

## 旧站长空间零复制迁移

1. 先在隔离环境演练。正式维护前，核对原账号、Worker、环境、PLANS 实际 namespace、PlanSync 类和 personal-plan 名称。让各端同步，分别导出未合并草稿，停止写入。用旧密钥 GET 原文，离线密封保存原始字节、ETag、字节数与 SHA-256。查不到旧对象、空库、修订或摘要不符均应停止，禁止初始化替代计划。
2. 在原命名空间启用已迁移 D1 和兼容服务，明确配置 hybrid、readonly、`PLAN_MAINTENANCE=true`。关闭旧 SSE 和旧实例，排空在途写请求，再 GET 核对，变化则重做备份。维护期间允许 GET 和账号管理，所有写计划及新实时连接返回 503。
3. bootstrap 邀请的签发和兑换都要求 `PLAN_MAINTENANCE=true`，模式为 account 或 hybrid，`LEGACY_ACCESS` 省略或设为 `readonly`。窗口外返回 409 bootstrap_unavailable。用无本地数据的受控客户端注册，保存恢复码。注册只写身份映射，绝不 PUT 或复制旧正文。绑定后即便重启为 hybrid + readwrite，旧密钥 PUT 仍返回 403 legacy_read_only。核对 user-list 唯一 legacyOwner、新会话 GET 的原字节、ETag、长度和 SHA-256，并以 If-None-Match 验证 304。普通账号首次 GET 必须 404 empty。
4. 保持维护，切 account，移除旧密钥，关闭旧实例和全部旧流。核实旧 Bearer、旧 SSE 票和再签请求均为 401。重新登录确认原文后解除维护。站长新档案先拉取，核对两端与 Muse 基线后再发普通邀请。
5. 回滚保持原 D1 和 PLANS，优先恢复只读维护。注册丢响应先查用户列表和登录，必要时重签恢复码。禁止二次绑定、删表、删对象、改类、恢复泄露密钥、回到仅 token 的旧代码或自动覆盖计划。异常时保全双方快照，核对原用户与空间映射再修复。

## 客户端接入

浏览器依次加载 `academic-weeks.js`、`model.js`、`desktop-sync.js`、`cloud-sync.js`。Node 可直接 `require('../src/cloud-sync.js')`。`CloudSync.createClient({baseUrl,token,fetchImpl})` 支持注入 `fetchImpl`。浏览器同源接入可省略 `baseUrl`。

调用 `client.sync({base,baseRev,local,signal})`。`base` 是最后一次同步成功的计划，`baseRev` 是对应 ETag，`local` 是当前可编辑计划。没有基线时把 `base` 和 `baseRev` 留空。没有本地副本时把 `local` 留空。

- 首次绑定时，只有本地有内容就尝试初始化上传，只有云端有内容就拉取。默认初始计划等同空本地，用户修改过的设置视为内容。两端计划相同可直接建立基线。两端已有不同计划时，返回 `Conflict`，由界面让用户选择。
- 已有基线时，`409` 触发 `DesktopSync.merge(base, local, remote)`，用最新 ETag 最多重试三次。每次都从原始草稿重新合并。分组和安排成员按 ID 合并，分组顺序、安排成员顺序的不同并发调整可能冲突。`doneStyle` 和 `academicCalendar` 是独立设置，整个校历作为一个值合并。
- 成功返回 `{ok:true,plan,rev,status}`。调用方持久化新的 `plan` 和 `rev` 作为一对，并负责处理网络请求期间用户继续进行的编辑。`rev:null` 表示尚未建立基线。
- 失败返回 `{ok:false,code,message,local,remote,base,baseRev,remoteRev}`。取得服务器正文时还会附上 `remoteText`。保留本地草稿和旧基线。对于可读的冲突，用户确认使用本地、云端或手工合成的计划后，可用 `remote` 和 `remoteRev` 作为新基线发起同步。遇到 `Incompatible` 时先使用支持该数据的 Meridian 版本。
- `client.openEvents({signal})` 返回可读流响应，调用方应检查状态与内容类型。将 UTF-8 解码后的文本分块传给 `CloudSync.createEventParser({onEvent,onRetry}).push(chunk)`。`client.eventSourceUrl()` 申请原生 EventSource 的短期票据 URL。重连时使用 `CloudSync.reconnectDelay(attempt)`，默认从 0.5–1 秒开始退避，最多 30 秒。

### 账号 JS 与跨阶段夹具

浏览器可省略 baseUrl 使用同源，Node 传规范绝对 origin。`createAuthClient` 不持久化会话，登录或注册成功后用返回的 token 新建实例。公开请求不带 Authorization。方法返回表中 JSON，不会自动重试 POST。新方法失败抛出带 `{code,httpStatus,retryAfter}` 的 Error，离线状态为 0，无退避头为 null。客户端补充 network_error、aborted、invalid_response、missing_token。旧 sync 的返回值保持不变。

```js
const a = CloudSync.createAuthClient({baseUrl, fetchImpl, token})
await a.health({signal})
await a.sendRegisterCode({email, inviteCode}, {signal})
await a.register({username, email, password, inviteCode, code}, {signal})
await a.login({identifier, password}, {signal})
await a.me({signal})
await a.logout({signal})
await a.logoutAll({signal})
await a.changePassword({currentPassword, newPassword}, {signal})
await a.sendResetCode({email}, {signal})
await a.resetPassword(payload, {signal})
await a.sendVerifyCode({signal})
await a.verifyEmail({code}, {signal})
const c = CloudSync.createClient({baseUrl, token, fetchImpl})
const url = await c.webSocketUrl({signal})
const event = CloudSync.parseSocketMessage(text)
```

各方法 options 可省略。`webSocketUrl` 返回单次可用 ws/wss 字符串，勿打印或缓存。`parseSocketMessage` 对合法文本返回 `{type:'pong'}` 或 `{type:'plan_updated',rev,updatedAt}`，其他返回 null。每账号单独保存本地副本、基线和草稿，切换前停止旧操作并检查档案代次。首次绑定不自动导入前一账号或离线副本。

Node 模块 `sync-server/node-server.cjs` 导出 `createServer({token,dataDir,assetsDir,authMode='token',adminSecret,authPepper,mailer,legacyAccess='readonly',publicOrigin,now=Date.now,requireEmail=false,planMaintenance=false})` 与 `createMemoryMailer()`。后者仅供进程内测试，提供 send、messages 和 drain。`server.meridian` 提供 `drainMail()`、`socketCount()`、`disconnectSockets()`、`shutdown()`，不暴露 HTTP 测试路由。

Stage 2 的 CommonJS 测试可按下例使用 `tests/helpers/auth-fixture.cjs`。随机回环端口、临时数据目录与随机密钥在夹具内管理。默认 emailVerification=true，hybrid=false。invite 接受可选管理创建参数，返回一次邀请码。register 自动领取验证码并返回完整注册响应。close 等待后台任务并清理。

```js
const {startAuthFixture} = require('./helpers/auth-fixture.cjs')
const f = await startAuthFixture({assetsDir, emailVerification:true, hybrid:false})
try {
  const {server, origin, mailer} = f
  const inviteCode = await f.invite()
  const {user, token, recoveryCode} = await f.register({username, email, password, inviteCode})
  await server.meridian.drainMail()
  // 仅在进程内断言，勿将 mailer.messages 或授权数据写入输出。
} finally {
  await f.close()
}
```

## 验证

在仓库根目录分组运行。最后一项使用已有 Wrangler 开发依赖，只在系统临时目录创建隔离配置和本地 D1。先 dry-run 未改动的源码，再用回环邮件服务验证 hybrid 只读维护窗口内的站长注册和恢复码，最后验证 workerd 休眠唤醒和 32 条空闲连接过期后新会话接入。无需登录、远端数据库或真实邮件。

```sh
node --test tests/cloud-sync.test.cjs
node --test tests/auth-server.test.cjs
node --test tests/ws-server.test.cjs
node --test tests/model.test.js tests/desktop-sync.test.cjs
npm ci --prefix sync-server
node sync-server/verify-local.cjs
```

默认用 Node 验证注册。若已安装 Playwright，先运行 `node build-ios.js`，将 `SHIYU_BROWSER` 设为 `msedge` 或 `webkit` 再运行最后一项，即可用手机 PWA 从发码一直验证到恢复码页。可用 `MERIDIAN_TEST_ORIGIN` 指定模拟的 HTTPS 源，浏览器请求全部拦截并转到本机 workerd。
