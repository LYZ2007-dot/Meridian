'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {version} = require('../mcp/package.json');
const file = name => path.resolve(__dirname,'..',name);
const read = name => fs.readFileSync(file(name),'utf8');
const windowsVersion = version+'.0';

test('MCP package and lockfile versions',()=>{
  assert.match(version,/^\d+\.\d+\.\d+$/);
  const lock = require('../mcp/package-lock.json');
  assert.equal(lock.version,version,'lockfile version');
  assert.equal(lock.packages[''].version,version,'lockfile root package');
});

test('Windows assembly versions',()=>{
  const cs = read('src/Windows.cs');
  const attributes = [...cs.matchAll(/^\s*\[assembly:\s*(Assembly(?:File)?Version)\s*\(\s*"([^"]+)"\s*\)\s*\]/gm)];
  assert.deepEqual(attributes.map(([,key])=>key).sort(),['AssemblyFileVersion','AssemblyVersion']);
  for(const [,key,value] of attributes) assert.equal(value,windowsVersion,key);
});

test('Windows manifest identity',()=>{
  const manifest = read('src/Windows.manifest');
  assert.equal(manifest.match(/<assemblyIdentity\b[^>]*\bversion="([^"]+)"/)?.[1],windowsVersion);
});

test('Xcode Debug and Release marketing versions',()=>{
  const project = read('ios/Zhaomu.xcodeproj/project.pbxproj');
  const configs = new Set();
  for(const [,settings,name] of project.matchAll(/buildSettings = \{([\s\S]*?)\};\s*name = (\w+);/g)){
    for(const [,value] of settings.matchAll(/MARKETING_VERSION\s*=\s*([^;]+);/g)){
      configs.add(name);
      assert.equal(value,version,name);
    }
  }
  assert.deepEqual(configs,new Set(['Debug','Release']));
});

test('README source badge text and URL',()=>{
  const badge = read('README.md').split(/\r?\n/).find(line=>line.startsWith('!['));
  assert.equal(badge,'![源码版本 v'+version+'](https://img.shields.io/badge/version-v'+version+'-356954)');
});

test('MCP README heading',()=>{
  assert.equal(read('mcp/README.md').split(/\r?\n/)[0],'# Meridian Windows 通用 MCP（v'+version+'）');
});

test('Bundled HTML version metadata',()=>{
  const bundles = ['ios/Zhaomu/Web/index.html'];
  if(fs.existsSync(file('Meridian.html'))) bundles.push('Meridian.html');
  for(const name of bundles){
    const tags = read(name).matchAll(/<meta name="meridian-version" content="([^"]+)">/g);
    assert.deepEqual(Array.from(tags,m=>m[1]),[version],name);
  }
});
