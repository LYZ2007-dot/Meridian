# Meridian 云同步服务

Workers Free 的 [Durable Objects 运行时长额度](https://developers.cloudflare.com/durable-objects/platform/pricing/)为每个账号每日 **13,000 GB-s**，UTC 00:00 重置。SSE 长连接与定时心跳会让对象保持活跃。按每个对象 128 MiB 计算，一个对象全天活跃约消耗 10,800 GB-s。建议避免同一免费账号下同时运行其他高活跃对象，以免超额导致同步失败。Windows 窗口连续最小化 1 分钟后会暂停 SSE，恢复时立即检查更新并重连。

每个部署保存一份个人计划，供 Windows 版、手机 PWA 和 [Muse MCP](../mcp/README.md) 共用。云同步默认关闭。部署后，在 Windows 版填入服务的 HTTPS 根地址，在同源 PWA 中保留默认地址。两端输入同一同步密钥并分别启用。首次同步前建议分别导出备份。

## 在 Cloudflare 上部署

1. 安装 [Node.js LTS](https://nodejs.org/)（22 或更新版）。准备一个已在 Cloudflare 中启用的域名，在仓库根目录打开终端。
2. 安装 Wrangler、登录并构建 PWA。Windows 如果限制执行 `npm.ps1` 或 `npx.ps1`，可使用 `npm.cmd` 和 `npx.cmd`。

   ```sh
   cd sync-server
   npm ci
   npx wrangler login
   npm run build:pwa
   ```

3. 在 `sync-server` 中复制 `wrangler.toml.example` 为 `wrangler.toml`。用文本编辑器把示例 `plan.example.com` 换成自己的子域名。域名应属于该 Cloudflare 账号下的活跃 DNS 区，子域名已有的 CNAME 需要先处理。发布后 Cloudflare 会为自定义域名管理 DNS 记录和 HTTPS 证书。[Cloudflare 自定义域名说明](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)
4. 在自己的终端生成同步密钥，并存入密码管理器。后续设备使用同一密钥访问这份计划。

   ```sh
   node -p "require('node:crypto').randomBytes(32).toString('base64url')"
   npx wrangler secret put SYNC_TOKEN
   npx wrangler deploy
   ```

   在 Wrangler 的提示中粘贴密钥。首次添加密钥时，如果 Wrangler 提议创建同名 Worker，接受后继续部署。密钥通过 Worker Secret 注入。[Cloudflare 密钥说明](https://developers.cloudflare.com/workers/configuration/secrets/)

5. 浏览器打开 `https://你的子域名/api/health`，看到 `{"ok":true,"service":"meridian-sync"}` 后，打开 `https://你的子域名/` 访问 PWA。

每个部署使用一个 SQLite Durable Object。绑定可在 Workers Free 上创建，配额由 Cloudflare 管理。PWA 静态文件和 API 使用同一域名。保持 API 路径遵循源站的 `Cache-Control`，并为 `/api/events` 保留流式响应。[Durable Objects 配额](https://developers.cloudflare.com/durable-objects/platform/limits/)

## 在本机试跑或自托管

在仓库根目录运行以下命令。Node 服务端直接使用 Node 内置模块。

```powershell
node build-ios.js sync-server/dist
$env:SYNC_TOKEN = node -p "require('node:crypto').randomBytes(32).toString('base64url')"
node sync-server/node-server.cjs
```

在 macOS 或 Linux 上可在 Bash 或 Zsh 中运行以下命令。

```sh
node build-ios.js sync-server/dist
export SYNC_TOKEN=$(node -p "require('node:crypto').randomBytes(32).toString('base64url')")
node sync-server/node-server.cjs
```

设置 `SYNC_TOKEN` 后，也可在仓库根目录用 `npm start --prefix sync-server` 一次完成构建和启动。打开 `http://127.0.0.1:8787/api/health` 检查服务。根地址是 PWA。`Ctrl+C` 停止服务，重启后会从同一目录恢复计划和修订号。长期使用时，把密钥保存在宿主机的服务配置或密钥管理器中。

| 环境变量 | 用途 |
| --- | --- |
| `SYNC_TOKEN` | 必填。设备共用的密钥 |
| `HOST`、`PORT` | 默认监听 `127.0.0.1:8787` |
| `SYNC_DATA_DIR` | 默认 `sync-server/data`，存放服务端使用的 JSON 快照。为每个运行实例分配独立目录 |
| `SYNC_ASSETS_DIR` | 默认 `sync-server/dist`，读取构建好的 PWA |

在 VPS 上可把 Node 服务绑定到回环地址，由 HTTPS 反向代理暴露同一域名。让代理及时转发 SSE 数据，并跳过 `/api/` 缓存。自托管数据以服务端明文 JSON 保存，备份由部署者管理。

Docker 方式在已完成 PWA 构建、且设置了 `SYNC_TOKEN` 的 Bash 或 Zsh 中运行一条命令。端口仅绑定宿主机回环地址，可由宿主机的 HTTPS 代理对外提供服务。

```sh
docker run --rm -p 127.0.0.1:8787:8787 -e SYNC_TOKEN -e HOST=0.0.0.0 \
  -e SYNC_DATA_DIR=/data -v meridian-sync-data:/data -v "$PWD:/repo:ro" \
  node:22-bookworm-slim node /repo/sync-server/node-server.cjs
```

## 同步协议

| 请求 | 响应 |
| --- | --- |
| `GET /api/health` | `200`，固定服务状态，公开访问 |
| `GET /api/plan` | `200`，返回 UTF-8 计划 JSON 和强 `ETag`。`If-None-Match` 与当前修订匹配时返回无正文的 `304`。空库返回 `404` 和 `{"error":"empty"}` |
| `PUT /api/plan` | 正常更新发送 `If-Match`，首次初始化发送 `If-None-Match: *`。写入成功返回无正文的 `200` 和新 `ETag`。旧修订或已有计划时再次初始化返回 `409`、当前 `ETag` 和当前计划 JSON。对空库提交旧修订返回 `404` |
| `GET /api/events` | `200 text/event-stream`。初次连接和每 15 秒发送一条 SSE 注释。每次成功写入广播 `plan_updated`，事件 JSON 只含 `rev` 和 UTC `updatedAt` |

计划读写和 SSE 默认用 `Authorization: Bearer <token>`。服务端将密钥散列成固定长度再做常量时间比较。JavaScript 和 C# 可使用带 Bearer 头的流式请求。原生 `EventSource` 可先用 Bearer 和 `Accept: application/json` 请求同一 `/api/events`，取得有效期 30 秒的签名票据，再打开 `/api/events?ticket=…`。票据仅用于建立事件流，在有效期内可重复使用。验票时允许签发节点的时钟快 5 秒，过期时间不延长。连接断开后由调用方申请新票据。手机 PWA 与桌面端在申请票据或建立事件流时收到 `401` 或 `403` 会停止自动重连，可修改密钥或点击「立即同步」恢复。服务端最多保留 32 个并发事件流。

修订号包含存储实例标识和单调递增序号。客户端把它当作不透明字符串，原样保留双引号。SSE 的 `rev` 值与 `ETag` 原文一致。事件流是变更通知，建立或重连后通过条件 GET 补齐断线间的变化。如本机已有基线且存在未上传的修改，可直接发条件 PUT，在 `409` 时合并。

服务端验证 UTF-8 和 JSON，保留计划原文，允许未来版本上传。请求体上限为 2 MiB，超限是 `413`。缺少写入前置条件是 `428`，JSON 或条件格式非法是 `400`，鉴权失败是 `401`。计划读取、写入、SSE 和错误响应都带 `Cache-Control: no-store`。含 ETag 的响应和事件流还带 `no-transform`，保护修订号与即时传输。Cloudflare 通过 SQLite 提交记录，Node 在私有目录先写临时文件，再原子替换持久快照。两种后端按到达存储队列的顺序执行比对和写入。 [Cloudflare 压缩说明](https://developers.cloudflare.com/speed/optimization/content/compression/)

## 客户端接入

浏览器依次加载 `academic-weeks.js`、`model.js`、`desktop-sync.js`、`cloud-sync.js`。Node 可直接 `require('../src/cloud-sync.js')`。`CloudSync.createClient({baseUrl,token,fetchImpl})` 支持注入 `fetchImpl`。浏览器同源接入可省略 `baseUrl`。

调用 `client.sync({base,baseRev,local,signal})`。`base` 是最后一次同步成功的计划，`baseRev` 是对应 ETag，`local` 是当前可编辑计划。没有基线时把 `base` 和 `baseRev` 留空。没有本地副本时把 `local` 留空。

- 首次绑定时，只有本地有内容就尝试初始化上传，只有云端有内容就拉取。默认初始计划等同空本地，用户修改过的设置视为内容。两端计划相同可直接建立基线。两端已有不同计划时，返回 `Conflict`，由界面让用户选择。
- 已有基线时，`409` 触发 `DesktopSync.merge(base, local, remote)`，用最新 ETag 最多重试三次。每次都从原始草稿重新合并。分组和安排成员按 ID 合并，分组顺序、安排成员顺序的不同并发调整可能冲突。`doneStyle` 和 `academicCalendar` 是独立设置，整个校历作为一个值合并。
- 成功返回 `{ok:true,plan,rev,status}`。调用方持久化新的 `plan` 和 `rev` 作为一对，并负责处理网络请求期间用户继续进行的编辑。`rev:null` 表示尚未建立基线。
- 失败返回 `{ok:false,code,message,local,remote,base,baseRev,remoteRev}`。取得服务器正文时还会附上 `remoteText`。保留本地草稿和旧基线。对于可读的冲突，用户确认使用本地、云端或手工合成的计划后，可用 `remote` 和 `remoteRev` 作为新基线发起同步。遇到 `Incompatible` 时先使用支持该数据的 Meridian 版本。
- `client.openEvents({signal})` 返回可读流响应，调用方应检查状态与内容类型。将 UTF-8 解码后的文本分块传给 `CloudSync.createEventParser({onEvent,onRetry}).push(chunk)`。`client.eventSourceUrl()` 申请原生 EventSource 的短期票据 URL。重连时使用 `CloudSync.reconnectDelay(attempt)`，默认从 0.5–1 秒开始退避，最多 30 秒。

可在仓库根目录运行 `node --test tests/cloud-sync.test.cjs`。测试使用临时目录、随机回环端口和内存 SQLite。
