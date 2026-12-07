'use strict';

/**
 * 从 GitHub Actions run 下载构建产物（exe/dmg），上传到指定 Release。
 *
 * 用法：
 *   GITHUB_TOKEN=<PAT> RUN_ID=<runId> node scripts/attach-release.js
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

const TOKEN = process.env.GITHUB_TOKEN;
const RUN_ID = process.env.RUN_ID;
const OWNER = 'Defaultuesr';
const REPO = 'iPAStart';
const TAG = 'v0.1.0';
const API_HOST = 'api.github.com';
const API_IP = '140.82.114.6';
const WORK = path.join(os.tmpdir(), 'ipastart-artifacts');

if (!TOKEN || !RUN_ID) {
  console.error('✗ 需要 GITHUB_TOKEN 与 RUN_ID 环境变量');
  process.exit(1);
}

function req(method, endpoint, body) {
  const args = ['-s', '-w', '\n%{http_code}', '--max-time', '120',
    '--resolve', `${API_HOST}:443:${API_IP}`,
    '-X', method, `https://${API_HOST}${endpoint}`,
    '-H', `Authorization: Bearer ${TOKEN}`,
    '-H', 'Accept: application/vnd.github+json',
    '-H', 'X-GitHub-Api-Version: 2022-11-28',
    '-H', 'User-Agent: iPAStart-publish'];
  if (body) { args.push('-H', 'Content-Type: application/json'); args.push('--data-binary', '@-'); }
  const r = spawnSync('curl', args, { input: body ? JSON.stringify(body) : undefined, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw r.error;
  const out = r.stdout, i = out.lastIndexOf('\n');
  const code = parseInt(out.slice(i + 1).trim(), 10), raw = out.slice(0, i);
  let d; try { d = raw ? JSON.parse(raw) : {}; } catch { d = { raw }; }
  if (code >= 200 && code < 300) return d;
  throw new Error(`${method} ${endpoint} -> ${code}: ${raw.slice(0, 200)}`);
}

function download(url, dest) {
  // 产物下载走重定向后的 blob storage，沙箱代理对 api.github.com 才需 --resolve，
  // 这里直接让 curl 跟随系统代理访问 blob URL
  const r = spawnSync('curl', ['-sL', '--max-time', '180', '-o', dest, url,
    '-H', 'User-Agent: iPAStart-publish'], { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
  if (r.error) throw r.error;
  if (!fs.existsSync(dest) || fs.statSync(dest).size === 0) {
    throw new Error(`下载失败或文件为空: ${dest}`);
  }
  return fs.statSync(dest).size;
}

async function main() {
  fs.mkdirSync(WORK, { recursive: true });

  // 1. 获取 release
  const release = await req('GET', `/repos/${OWNER}/${REPO}/releases/tags/${TAG}`);
  console.log('Release:', release.html_url);

  // 2. 列出该 run 的 artifacts
  const arts = await req('GET', `/repos/${OWNER}/${REPO}/actions/runs/${RUN_ID}/artifacts`);
  console.log('Artifact 数:', arts.total_count);
  if (!arts.artifacts || arts.artifacts.length === 0) throw new Error('没有找到构建产物');

  // 3. 下载每个 artifact zip 并解压，找出 exe / dmg / zip 安装包
  const installers = [];
  for (const a of arts.artifacts) {
    const zipPath = path.join(WORK, a.name + '.zip');
    console.log('下载 artifact:', a.name, a.size, 'bytes');
    download(a.archive_download_url, zipPath);
    // 解压
    spawnSync('unzip', ['-o', zipPath, '-d', path.join(WORK, a.name)], { encoding: 'utf8' });
    const dir = path.join(WORK, a.name);
    const walk = (d) => {
      for (const n of fs.readdirSync(d)) {
        const f = path.join(d, n);
        if (fs.statSync(f).isDirectory()) walk(f);
        else if (/\.(exe|dmg|zip|msi|pkg)$/i.test(n)) installers.push(f);
      }
    };
    walk(dir);
  }
  console.log('找到安装包:', installers.map((p) => path.basename(p)).join(', '));

  // 4. 上传到 release assets
  for (const file of installers) {
    const name = path.basename(file);
    // 若已存在同名 asset 先删除
    const existing = await req('GET', `/repos/${OWNER}/${REPO}/releases/${release.id}/assets`);
    const dup = existing.find((x) => x.name === name);
    if (dup) await req('DELETE', `/repos/${OWNER}/${REPO}/releases/assets/${dup.id}`);
    console.log('上传:', name, fs.statSync(file).size, 'bytes');
    // 用 curl 以二进制流上传
    const upArgs = ['-s', '-w', '\n%{http_code}', '--max-time', '300',
      '--resolve', `${API_HOST}:443:${API_IP}`,
      '-X', 'POST',
      `https://uploads.github.com/repos/${OWNER}/${REPO}/releases/${release.id}/assets?name=${encodeURIComponent(name)}`,
      '-H', `Authorization: Bearer ${TOKEN}`,
      '-H', 'Accept: application/vnd.github+json',
      '-H', 'Content-Type: application/octet-stream',
      '-H', 'User-Agent: iPAStart-publish',
      '--data-binary', '@' + file];
    const r = spawnSync('curl', upArgs, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const out = r.stdout, i = out.lastIndexOf('\n');
    const code = parseInt(out.slice(i + 1).trim(), 10), raw = out.slice(0, i);
    if (code < 200 || code >= 300) throw new Error(`上传 ${name} 失败 HTTP ${code}: ${raw.slice(0, 200)}`);
    console.log('  ✓ 已上传:', name);
  }

  console.log('\n🎉 安装包已附加到 Release:', release.html_url);
}

main().catch((e) => { console.error('✗', e.message); process.exit(1); });
