#!/usr/bin/env node
/**
 * HarmonyOS 构建配置的改写入口：app.debug / signingConfig / SDK 版本副作用还原。
 *
 * 为什么需要它：hvigor 会顺手改写 apps/harmony/build-profile.json5（把
 * compatibleSdkVersion 降成 6.0.0(20)），以前只能 `git checkout --` 整份还原，
 * 会连带把刚换好的签名一起冲掉。这里改成定点改字段。
 *
 * 用法：
 *   node scripts/harmony/build-config.mjs app-debug <true|false>
 *   node scripts/harmony/build-config.mjs signing <product> <signingConfigName>
 *   node scripts/harmony/build-config.mjs restore-sdk <snapshotFile>
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');
const appJsonPath = path.join(repoRoot, 'apps', 'harmony', 'AppScope', 'app.json5');
const buildProfilePath = path.join(repoRoot, 'apps', 'harmony', 'build-profile.json5');

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, data) {
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}

function fail(message) {
  console.error(`[build-config] ${message}`);
  process.exit(1);
}

function commandAppDebug(value) {
  const app = readJson(appJsonPath);
  if (!app.app) fail('app.json5 缺少 app 字段');
  app.app.debug = value === 'true';
  writeJson(appJsonPath, app);
  console.log(`[build-config] app.json5 → app.debug=${app.app.debug}`);
}

function commandSigning(productName, configName) {
  const profile = readJson(buildProfilePath);
  const products = profile?.app?.products;
  if (!Array.isArray(products)) fail('build-profile.json5 缺少 app.products');
  const target = products.find((item) => item.name === productName);
  if (!target) fail(`build-profile.json5 里没有 product: ${productName}`);
  target.signingConfig = configName;
  writeJson(buildProfilePath, profile);
  console.log(`[build-config] product ${productName} → signingConfig=${configName}`);
}

function commandRestoreSdk(snapshotFile) {
  const snapshot = readJson(snapshotFile);
  const profile = readJson(buildProfilePath);
  const products = profile?.app?.products;
  if (!Array.isArray(products)) fail('build-profile.json5 缺少 app.products');
  for (const target of products) {
    const source = (snapshot?.app?.products ?? []).find((item) => item.name === target.name);
    if (!source) continue;
    for (const key of ['compatibleSdkVersion', 'targetSdkVersion']) {
      if (source[key] !== undefined) target[key] = source[key];
    }
  }
  writeJson(buildProfilePath, profile);
  console.log('[build-config] 已还原 hvigor 降级的 SDK 版本字段（签名配置保持不变）');
}

const [command, ...args] = process.argv.slice(2);

if (command === 'app-debug') {
  commandAppDebug(args[0]);
} else if (command === 'signing') {
  commandSigning(args[0], args[1]);
} else if (command === 'restore-sdk') {
  commandRestoreSdk(args[0]);
} else {
  fail('用法: build-config.mjs app-debug <true|false> | signing <product> <signing> | restore-sdk <snapshot>');
}