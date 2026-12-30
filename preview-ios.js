'use strict';
// Preview a snapshot of the bundled iPhone UI. There are no plan or upload endpoints.
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const port = 4188;
const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== '--lan')) {
  console.error('用法为 node preview-ios.js 或 node preview-ios.js --lan');
  process.exit(1);
}

const files = new Map();
const dir = path.join(fs.realpathSync(__dirname), 'ios', 'Zhaomu', 'Web');
for (const [name, type] of [
  ['index.html', 'text/html; charset=utf-8'],
  ['manifest.webmanifest', 'application/manifest+json; charset=utf-8'],
  ['sw.js', 'text/javascript; charset=utf-8'],
  ['icon-180.png', 'image/png'],
  ['icon-192.png', 'image/png'],
  ['icon-512.png', 'image/png'],
  ...['sundial', 'sunbeam', 'linen', 'washi'].flatMap(id => [
    [`icons/${id}.html`, 'text/html; charset=utf-8'],
    [`icons/${id}.webmanifest`, 'application/manifest+json; charset=utf-8'],
    [`icons/${id}-180.png`, 'image/png'],
    [`icons/${id}-192.png`, 'image/png'],
    [`icons/${id}-512.png`, 'image/png']
  ])
]) {
  const file = path.join(dir, name);
  try {
    if (path.relative(file, fs.realpathSync(file)) || !fs.lstatSync(file).isFile()) throw Error();
    files.set('/' + name, {type, bytes: fs.readFileSync(file)});
  } catch {
    console.error('无法读取 ' + name + '，请先运行 node build-ios.js。');
    process.exit(1);
  }
}
files.set('/', files.get('/index.html'));

function privateAddress(address) {
  const [a, b] = address.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function serve(req, res) {
  const remote = req.socket.remoteAddress || '';
  if (remote !== '127.0.0.1' && !privateAddress(remote)) return res.writeHead(403).end();
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return res.writeHead(405, {Allow: 'GET, HEAD'}).end();
  }
  // Never use client-supplied strings as filesystem paths.
  const item = files.get(req.url.split('?')[0]);
  if (!item) return res.writeHead(404).end();
  res.writeHead(200, {
    'Content-Type': item.type, 'Content-Length': item.bytes.length, 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer'
  });
  res.end(req.method === 'HEAD' ? undefined : item.bytes);
}

const addresses = new Set(['127.0.0.1']);
if (args.includes('--lan')) {
  for (const entry of Object.values(os.networkInterfaces()).flat()) {
    if (entry && entry.family === 'IPv4' && !entry.internal && privateAddress(entry.address)) {
      addresses.add(entry.address);
    }
  }
  if (addresses.size === 1) console.warn('未发现私网 IPv4 地址，目前仅本机可用。');
  else console.log('请在同一可信 Wi-Fi 的 iPhone 上用 Safari 打开对应地址。HTTP 预览请用测试数据。');
}

const servers = [];
for (const address of addresses) {
  const server = http.createServer(serve);
  server.on('error', error => {
    console.error(`无法监听 ${address}:${port}（${error.code}）`);
    process.exitCode = 1;
  });
  server.listen(port, address, () => {
    const label = address === '127.0.0.1' ? '本机' : '局域网';
    console.log(`${label}  http://${address}:${port}/`);
  });
  servers.push(server);
}
console.log('Meridian · 按 Ctrl+C 停止预览。重新构建后请重启预览。');

function stop() {
  for (const server of servers) {
    server.close();
    server.closeIdleConnections?.();
  }
  setTimeout(() => servers.forEach(server => server.closeAllConnections?.()), 2000).unref();
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
