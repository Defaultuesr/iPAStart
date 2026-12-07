'use strict';

const api = window.ipastart;
const $ = (sel) => document.querySelector(sel);

const els = {
  grid: $('#app-grid'),
  empty: $('#empty'),
  installModal: $('#install-modal'),
  installPreview: $('#install-preview'),
  installConfirm: $('#install-confirm'),
  installCancel: $('#install-cancel'),
  backendDrawer: $('#backend-drawer'),
  backendList: $('#backend-list'),
  toast: $('#toast'),
};

let pendingIpa = null;
let currentBackend = 'device';

/* ------------------------------ 初始化 ------------------------------ */
async function init() {
  await Promise.all([loadApps(), loadBackend()]);

  $('#btn-install').addEventListener('click', chooseIpa);
  $('#btn-install-empty').addEventListener('click', chooseIpa);
  $('#btn-backend').addEventListener('click', openBackendDrawer);
  $('#backend-close').addEventListener('click', () => els.backendDrawer.classList.add('hidden'));
  els.installCancel.addEventListener('click', () => els.installModal.classList.add('hidden'));
  els.installConfirm.addEventListener('click', confirmInstall);

  api.onRequestInstall((p) => showInstallPreview(p));

  // 拖拽安装
  document.body.addEventListener('dragover', (e) => { e.preventDefault(); });
  document.body.addEventListener('drop', (e) => {
    e.preventDefault();
    const f = e.dataTransfer.files[0];
    if (f && f.name.toLowerCase().endsWith('.ipa')) showInstallPreview(f.path);
  });
}

async function loadApps() {
  const apps = await api.getApps();
  els.grid.innerHTML = '';
  els.empty.classList.toggle('hidden', apps.length > 0);
  for (const app of apps) {
    els.grid.appendChild(createAppCard(app));
  }
}

function createAppCard(app) {
  const card = document.createElement('div');
  card.className = 'app-card';
  const icon = app.iconPath
    ? `<img class="app-icon" src="${toFileUrl(app.iconPath)}" alt="" />`
    : `<div class="app-icon fallback">${escapeHtml(app.displayName?.[0] || '?')}</div>`;
  card.innerHTML = `
    <div class="del" title="卸载" data-id="${escapeHtml(app.bundleId)}">🗑</div>
    ${icon}
    <div class="app-name" title="${escapeHtml(app.displayName)}">${escapeHtml(app.displayName)}</div>
    <div class="app-meta">v${escapeHtml(app.version)} · ${escapeHtml(app.bundleId)}</div>
  `;
  card.addEventListener('click', (e) => {
    if (e.target.classList.contains('del')) {
      e.stopPropagation();
      uninstall(app.bundleId);
      return;
    }
    launch(app.bundleId);
  });
  return card;
}

/* ------------------------------ 安装流程 ------------------------------ */
async function chooseIpa() {
  const p = await api.chooseIpa();
  if (p) showInstallPreview(p);
}

async function showInstallPreview(path) {
  toast('正在解析 iPA…', 1500);
  const r = await api.inspect(path);
  if (!r.ok) { toast('解析失败：' + r.message, 4000); return; }
  const d = r.data;
  pendingIpa = path;
  els.installPreview.innerHTML = `
    <div class="preview-row">
      <div class="fallback app-icon" style="display:grid;place-items:center;font-size:28px">📱</div>
      <div class="info">
        <h3>${escapeHtml(d.displayName)}</h3>
        <p><span class="badge">${escapeHtml(d.bundleId)}</span><span class="badge">v${escapeHtml(d.version)}</span></p>
        <p>
          <span class="badge ${d.codeSigned ? 'ok' : 'warn'}">${d.codeSigned ? '已签名' : '未签名'}</span>
          <span class="badge">${(d.size / 1048576).toFixed(1)} MB</span>
          <span class="badge">最低 iOS ${escapeHtml(d.minimumOSVersion || '?')}</span>
        </p>
        ${d.teamId ? `<p>团队 ID: ${escapeHtml(d.teamId)}</p>` : ''}
      </div>
    </div>
  `;
  els.installModal.classList.remove('hidden');
}

async function confirmInstall() {
  if (!pendingIpa) return;
  els.installConfirm.disabled = true;
  els.installConfirm.textContent = '安装中…';
  const r = await api.install(pendingIpa);
  els.installConfirm.disabled = false;
  els.installConfirm.textContent = '安装';
  els.installModal.classList.add('hidden');
  if (r.ok) {
    toast('安装成功：' + r.data.displayName);
    pendingIpa = null;
    await loadApps();
  } else {
    toast('安装失败：' + r.message, 5000);
  }
}

async function uninstall(id) {
  if (!confirm('确定卸载该应用？')) return;
  const r = await api.uninstall(id);
  toast(r.ok ? '已卸载' : '卸载失败：' + r.message);
  if (r.ok) await loadApps();
}

async function launch(id) {
  toast('正在启动…', 1200);
  const r = await api.launch(id);
  if (!r.ok) toast('启动失败：' + r.message, 4000);
}

/* ------------------------------ 后端设置 ------------------------------ */
async function loadBackend() {
  currentBackend = await api.getBackend();
}

async function openBackendDrawer() {
  els.backendList.innerHTML = '<p class="hint">正在检测运行环境…</p>';
  els.backendDrawer.classList.remove('hidden');
  const list = await api.listBackends();
  els.backendList.innerHTML = '';
  for (const b of list) {
    const item = document.createElement('div');
    item.className = 'backend-item' + (b.id === currentBackend ? ' active' : '');
    item.innerHTML = `
      <h3>${escapeHtml(b.label)} <span class="badge ${b.available ? 'ok' : 'warn'}">${b.available ? '可用' : '不可用'}</span></h3>
      <p>${escapeHtml(b.description)}</p>
      <p class="hint">${escapeHtml(b.reason || '')}</p>
      <ul>${(b.requirements || []).map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul>
    `;
    item.addEventListener('click', async () => {
      const r = await api.setBackend(b.id);
      if (r.ok) {
        currentBackend = b.id;
        [...els.backendList.children].forEach((c) => c.classList.remove('active'));
        item.classList.add('active');
        toast('已切换后端：' + b.label);
      } else {
        toast('切换失败：' + r.message);
      }
    });
    els.backendList.appendChild(item);
  }
}

/* ------------------------------ 工具函数 ------------------------------ */
function toFileUrl(p) {
  if (!p) return '';
  return 'file://' + p.replace(/\\/g, '/');
}
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
let toastTimer;
function toast(msg, ms = 2500) {
  els.toast.textContent = msg;
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), ms);
}

init();
