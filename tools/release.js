#!/usr/bin/env node
/* 发版脚本：建 GitHub Release 并上传 APK。
 *
 * 用法：
 *   GH_TOKEN=github_pat_xxx node tools/release.js
 *   GH_TOKEN=xxx node tools/release.js --notes /path/to/notes.md
 *
 * 默认行为：从 index.html 读 APP_VERSION 作为版本号，上传根目录的 便签.apk，
 * 附件名固定 notes-v<版本>.apk（必须纯 ASCII，否则 GitHub 会改名成 default.apk）。
 * 上传后回读 API 的 digest 字段与本地 sha256 逐位对账，不一致直接报错退出。
 *
 * --notes 指定正文文件；不指定就用上一条 commit 的 message。
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const OWNER = 'mikoi6';
const REPO = 'notes-app';

const TOKEN = process.env.GH_TOKEN;
if (!TOKEN) {
  console.error('缺少 GH_TOKEN 环境变量');
  console.error('  生成：https://github.com/settings/tokens/new （勾 repo 整组）');
  console.error('  细粒度 token 需 Contents: Read and write，且 Repository access 不能选 Public repositories');
  process.exit(1);
}

/* ---------- 版本号：以 index.html 为唯一真源 ---------- */
const pagePath = path.join(ROOT, 'index.html');
const page = fs.readFileSync(pagePath, 'utf8');
const mV = page.match(/APP_VERSION\s*=\s*'([^']+)'/);
if (!mV) { console.error('index.html 里找不到 APP_VERSION'); process.exit(1); }
const VERSION = mV[1];

const APK = path.join(ROOT, '便签.apk');
const ASSET_NAME = `notes-v${VERSION}.apk`;
const TAG = `v${VERSION}`;

if (!fs.existsSync(APK)) { console.error('找不到', APK); process.exit(1); }

/* ---------- 一致性预检：别把旧包传上新版本 ---------- */
const apkStat = fs.statSync(APK);
const pageStat = fs.statSync(pagePath);
if (apkStat.mtimeMs < pageStat.mtimeMs) {
  console.error('APK 比 index.html 旧，先跑 build-apk.sh');
  console.error('  APK :', apkStat.mtime.toISOString());
  console.error('  页面:', pageStat.mtime.toISOString());
  process.exit(1);
}

/* 三端版本号对账 */
const gradle = fs.readFileSync(path.join(ROOT, 'android/app/build.gradle'), 'utf8');
const gv = (gradle.match(/versionName\s+"([^"]+)"/) || [])[1];
if (gv !== VERSION) {
  console.error(`版本不一致：index.html=${VERSION} build.gradle=${gv}`);
  process.exit(1);
}
const desktopPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'desktop/package.json'), 'utf8'));
if (desktopPkg.version !== VERSION) {
  console.error(`版本不一致：index.html=${VERSION} desktop/package.json=${desktopPkg.version}`);
  process.exit(1);
}

/* ---------- 正文 ---------- */
function arg(name) {
  const i = process.argv.indexOf(name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : null;
}

let body;
const notesPath = arg('--notes');
if (notesPath) {
  // 注意：不支持 /dev/stdin —— Windows 上会被解析成 C:\proc\self\fd\0
  body = fs.readFileSync(path.resolve(notesPath), 'utf8');
} else {
  body = execFileSync('git', ['log', '-1', '--pretty=%b'], { cwd: ROOT, encoding: 'utf8' }).trim();
  if (!body) body = `v${VERSION}`;
}
const TITLE = arg('--name') || TAG;

/* ---------- API ---------- */
async function api(p, opts = {}) {
  const res = await fetch('https://api.github.com' + p, {
    ...opts,
    headers: {
      Authorization: 'Bearer ' + TOKEN,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'notes-app-release',
      ...(opts.headers || {})
    }
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  if (!res.ok) {
    let hint = '';
    if (res.status === 403) hint = '（403 多半是 token 权限不足：细粒度需 Contents: Read and write）';
    if (res.status === 401) hint = '（401 是 token 无效或已撤销）';
    throw new Error(`${res.status} ${json.message || text.slice(0, 200)}${hint}`);
  }
  return json;
}

(async () => {
  const buf = fs.readFileSync(APK);
  const localSha = crypto.createHash('sha256').update(buf).digest('hex');
  console.log(`目标版本 ${TAG}，APK ${buf.length} 字节`);
  console.log('本地 sha256', localSha);

  let rel = null;
  try {
    rel = await api(`/repos/${OWNER}/${REPO}/releases/tags/${TAG}`);
    console.log('该版本 Release 已存在，复用 id =', rel.id);
  } catch (e) {
    if (!e.message.startsWith('404')) throw e;
  }

  if (!rel) {
    rel = await api(`/repos/${OWNER}/${REPO}/releases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tag_name: TAG, name: TITLE, body, draft: false, prerelease: false })
    });
    console.log('已创建 Release id =', rel.id);
  } else {
    // 已存在就把标题和正文刷新成本次的内容，否则改了说明文件重跑也不生效
    rel = await api(`/repos/${OWNER}/${REPO}/releases/${rel.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: TITLE, body })
    });
    console.log('已刷新标题与正文');
  }

  // 同名附件先删掉，重跑才是幂等的
  for (const a of rel.assets) {
    if (a.name === ASSET_NAME) {
      await api(`/repos/${OWNER}/${REPO}/releases/assets/${a.id}`, { method: 'DELETE' });
      console.log('清掉同名旧附件', a.id);
    }
  }

  const up = await fetch(
    `https://uploads.github.com/repos/${OWNER}/${REPO}/releases/${rel.id}/assets?name=${encodeURIComponent(ASSET_NAME)}`,
    {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + TOKEN,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(buf.length),
        'User-Agent': 'notes-app-release'
      },
      body: buf
    }
  );
  const upJson = await up.json();
  if (!up.ok) throw new Error(`上传失败 ${up.status} ${upJson.message || ''}`);

  const fresh = await api(`/repos/${OWNER}/${REPO}/releases/${rel.id}`);
  const asset = fresh.assets.find(a => a.name === ASSET_NAME);
  const remoteSha = asset && asset.digest ? asset.digest.replace(/^sha256:/, '') : null;

  console.log('---');
  console.log('Release  ', fresh.html_url);
  console.log('附件     ', asset.name, asset.size, '字节');
  console.log('远端 sha256', remoteSha || '(API 未返回 digest)');
  console.log('大小一致 ', asset.size === buf.length);
  console.log('哈希一致 ', remoteSha === localSha);

  if (asset.size !== buf.length || (remoteSha && remoteSha !== localSha)) {
    console.error('校验不通过，请检查上传结果');
    process.exit(1);
  }
  console.log('完成');
})().catch(e => {
  console.error('失败:', e.message);
  process.exit(1);
});
