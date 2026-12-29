'use strict';
const path = require('node:path');
const {createRequire} = require('node:module');
const {randomUUID} = require('node:crypto');
const os = require('node:os');
const assert = require('node:assert/strict');
const pkg = createRequire(path.resolve(__dirname,'../mcp/package.json'));
const {Client} = pkg('@modelcontextprotocol/sdk/client/index.js');
const {StdioClientTransport,getDefaultEnvironment} = pkg('@modelcontextprotocol/sdk/client/stdio.js');
const cache = path.join(os.tmpdir(),'ShiyuPlanner-build-1218');
function profile() {
  const id = randomUUID().replaceAll('-','');
  return {id,dir:path.join(cache,'verify-'+id)};
}
async function connect(id,extraEnv={},onStderr) {
  assert.match(id,/^[a-f0-9]{32}$/);
  const client = new Client({name:'zhaomu-tests',version:'1.0'});
  const transport = new StdioClientTransport({
    stderr:onStderr?'pipe':'inherit',
    command:process.execPath,args:[path.resolve(__dirname,'../mcp/server.cjs'),'--verify',id],
    env:{...getDefaultEnvironment(),...(process.env.NODE_PATH?{NODE_PATH:process.env.NODE_PATH}:{}),...extraEnv}
  });
  if(onStderr)transport.stderr.on('data',onStderr);
  await client.connect(transport);
  const raw = (name,args={})=>client.callTool({name,arguments:args});
  async function call(name,args) {
    const response = await raw(name,args);
    assert.ok(!response.isError,response.content[0].text);
    assert.deepEqual(JSON.parse(response.content[0].text),response.structuredContent);
    return response.structuredContent;
  }
  return {client,raw,call};
}
module.exports = {cache,profile,connect};
