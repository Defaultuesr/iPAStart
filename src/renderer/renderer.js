'use strict';

const api = window.ipastart;
const $ = (sel) => document.querySelector(sel);

const els = {
  appGrid: $('#app-grid'),
  empty: $('#empty'),
  installModal: $('#install-modal'),
  installPreview: $('#install-preview'),
  installConfirm: $('#install-confirm'),
  installCancel: $('#install-cancel'),
  backendList: $('#backend-list'),
  foreignResult: $('#foreign-result'),
  infoBar: $('#infobar'),
  infoBarMsg: $('#infobar-message'),
  infoBarIcon: $('#infobar-icon'),
  viewTitle: $('#view-title'),
  btnInstall: $('#btn-install'),
  btnOpenForeign: $('#btn-open-foreign'),
};

let pendingIpa = null;
let currentBackend = 'device';
let activeView = 'apps';

/* ------------------------------ 初始化 ------------------------------ */
async function init() {
  initTheme();
  initNavigation();
  bindActions();
  switchView('apps');

  await Promise.all([loadApps(), loadBackend()]);
  api.getVersion().then((v) => { $('#version-label').textContent = 'v' + v; }).catch(() => {});

  api.onRequestInstall((p) => { switchView('apps'); showInstallPreview(p); });
  api.onRequestOpenForeign((p) => { switchView('open'); openForeignPath(p); });

  setupDragDrop();
}

function bindActions() {
  els.installConfirm.addEventListener('click', confirmInstall);
  els.installCancel.addEventListener('click', () => els.installModal.classList.add('hidden'));
  $('#btn-install').addEventListener('click', chooseIpa);
  $('#btn-open-foreign').addEventListener('click', chooseForeign);
  $('#btn-open-foreign-hero').addEventListener('click', chooseForeign);
  $('#infobar-close').addEventListener('click', hideInfoBar);
  $('#theme-btn').addEventListener('click', toggleTheme);
  $('#win-min').addEventListener('click', () => api.winMinimize());
  $('#win-max').addEventListener('click', () => api.winMaximize());
  $('#win-close').addEventListener('click', () => api.winClose());
}

/* ------------------------------ 主题 ------------------------------ */
function initTheme() {
  const saved = localStorage.getItem('ipastart-theme') || 'light';
  document.documentElement.setAttribute('data-theme', saved);
}
function toggleTheme() {
  const cur = document.documentElement.getAttribute('data-theme') || 'light';
  const next = cur === 'light' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('ipastart-theme', next);
}

/* ------------------------------ 导航 ------------------------------ */
function initNavigation() {
  document.querySelectorAll('.nav-item').forEach((item) => {
    item.addEventListener('click', () => switchView(item.dataset.view));
  });
}
function switchView(view) {
  activeView = view;
  document.querySelectorAll('.nav-item').forEach((n) => n.classList.toggle('active', n.dataset.view === view));
  ['apps', 'open', 'backend'].forEach((v) => {
    $('#view-' + v).classList.toggle('hidden', v !== view);
  });
  const titles = { apps: '我的应用', open: '打开外部包', backend: '运行时后端' };
  els.viewTitle.textContent = titles[view] || '';
  els.btnInstall.classList.toggle('hidden', view !== 'apps');
  els.btnOpenForeign.classList.toggle('hidden', view !== 'open');
  if (view === 'backend') renderBackendList();
}

/* ------------------------------ 应用列表 ------------------------------ */
async function loadApps() {
  const apps = await api.getApps();
  els.appGrid.innerHTML = '';
  els.empty.classList.toggle('hidden', apps.length > 0);
  for (const app of apps) els.appGrid.appendChild(createAppCard(app));
}

function createAppCard(app) {
  const card = document.createElement('div');
  card.className = 'app-card';
  const icon = app.iconPath
    ? `<img class="app-icon" src="${toFileUrl(app.iconPath)}" alt="" />`
    : `<div class="app-icon fallback">${escapeHtml(app.displayName?.[0] || '?')}</div>`;
  card.innerHTML = `
    <div class="del" title="卸载" data-id="${escapeHtml(app.bundleId)}">
      <svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12ZM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4Z"/></svg>
    </div>
    ${icon}
    <div class="app-name" title="${escapeHtml(app.displayName)}">${escapeHtml(app.displayName)}</div>
    <div class="app-meta">v${escapeHtml(app.version)} · ${escapeHtml(app.bundleId)}</div>
  `;
  card.addEventListener('click', (e) => {
    if (e.target.closest('.del')) {
      e.stopPropagation();
      uninstall(app.bundleId);
      return;
    }
    launch(app.bundleId);
  });
  return card;
}

/* ------------------------------ iPA 安装 ------------------------------ */
async function chooseIpa() {
  const p = await api.chooseIpa();
  if (p) showInstallPreview(p);
}

async function showInstallPreview(path) {
  infoBar('正在解析 iPA…', 'info');
  const r = await api.inspect(path);
  if (!r.ok) { infoBar('解析失败：' + r.message, 'error'); return; }
  const d = r.data;
  pendingIpa = path;
  els.installPreview.innerHTML = `
    <div class="preview-row">
      <div class="prev-icon" style="display:grid;place-items:center;font-size:30px">📱</div>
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
    infoBar('安装成功：' + r.data.displayName, 'success');
    pendingIpa = null;
    await loadApps();
  } else {
    infoBar('安装失败：' + r.message, 'error');
  }
}

async function uninstall(id) {
  if (!confirm('确定卸载该应用？')) return;
  const r = await api.uninstall(id);
  infoBar(r.ok ? '已卸载' : '卸载失败：' + r.message, r.ok ? 'success' : 'error');
  if (r.ok) await loadApps();
}

async function launch(id) {
  infoBar('正在启动…', 'info');
  const r = await api.launch(id);
  if (!r.ok) infoBar('启动失败：' + r.message, 'error');
}

/* ------------------------------ 外部包查看器 ------------------------------ */
async function chooseForeign() {
  const p = await api.chooseForeign();
  if (p) openForeignPath(p);
}

async function openForeignPath(path) {
  infoBar('正在解析文件…', 'info');
  const r = await api.inspectForeign(path);
  if (!r.ok) { infoBar('无法打开：' + r.message, 'error'); return; }
  renderForeignResult(r.data);
  infoBar('已解析：' + r.data.title, 'success');
}

function renderForeignResult(d) {
  const iconHtml = d.icon?.data
    ? `<img class="result-icon" src="data:${d.icon.mime};base64,${d.icon.data.toString('base64')}" alt="" />`
    : `<div class="result-icon fallback"><svg viewBox="0 0 24 24" width="34" height="34"><path fill="currentColor" d="M6 2c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V8l-6-6H6Zm7 7V3.5L18.5 9H13Z"/></svg></div>`;

  const rows = (d.summary || []).map((s) =>
    `<div class="kv-row"><div class="kv-key">${escapeHtml(s.label)}</div><div class="kv-value">${escapeHtml(s.value)}</div></div>`
  ).join('');

  const cap = d.capability || {};
  const capClass = cap.canRunHere ? 'capability ok' : 'capability';

  els.foreignResult.innerHTML = `
    <div class="result-head">
      ${iconHtml}
      <div class="result-titles">
        <h3>${escapeHtml(d.title)}</h3>
        <p>${escapeHtml(d.subtitle || '')} · ${(d.size / 1048576).toFixed(1)} MB</p>
      </div>
    </div>
    <div class="result-body">${rows}</div>
    <div class="${capClass}">
      <div class="headline">${escapeHtml(cap.headline || '')}</div>
      <div class="detail">${escapeHtml(cap.detail || '')}</div>
    </div>
    <div class="result-actions">
      <button class="standard-button" id="result-reveal">在文件夹中显示</button>
    </div>
  `;
  els.foreignResult.classList.remove('hidden');
  $('#result-reveal').addEventListener('click', () => api.revealPath(d.filePath));
}

/* ------------------------------ 后端设置 ------------------------------ */
async function loadBackend() {
  currentBackend = await api.getBackend();
}

async function renderBackendList() {
  els.backendList.innerHTML = '';
  const list = await api.listBackends();
  for (const b of list) {
    const item = document.createElement('div');
    item.className = 'backend-item' + (b.id === currentBackend ? ' active' : '');
    item.innerHTML = `
      <h3>${escapeHtml(b.label)} <span class="badge ${b.available ? 'ok' : 'warn'}">${b.available ? '可用' : '不可用'}</span></h3>
      <p>${escapeHtml(b.description)}</p>
      ${b.reason ? `<p style="color:var(--text-tertiary)">${escapeHtml(b.reason)}</p>` : ''}
      <ul>${(b.requirements || []).map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul>
    `;
    item.addEventListener('click', async () => {
      const r = await api.setBackend(b.id);
      if (r.ok) {
        currentBackend = b.id;
        [...els.backendList.children].forEach((c) => c.classList.remove('active'));
        item.classList.add('active');
        infoBar('已切换后端：' + b.label, 'success');
      } else {
        infoBar('切换失败：' + r.message, 'error');
      }
    });
    els.backendList.appendChild(item);
  }
}
/* ------------------------------ 拖拽 ------------------------------ */
function setupDragDrop() {
  document.body.addEventListener('dragover', (e) => { e.preventDefault(); });
  document.body.addEventListener('drop', (e) => {
    e.preventDefault();
    const f = e.dataTransfer.files[0];
    if (!f) return;
    const name = f.name.toLowerCase();
    if (name.endsWith('.ipa')) { switchView('apps'); showInstallPreview(f.path); }
    else if (/\.(dmg|exe|dll|msi|app)$/.test(name)) { switchView('open'); openForeignPath(f.path); }
    else infoBar('不支持的文件类型：' + f.name, 'warning');
  });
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
function infoBar(msg, type = 'info') {
  els.infoBarMsg.textContent = msg;
  els.infoBar.className = 'infobar ' + (type || '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideInfoBar, 3200);
}
function hideInfoBar() { els.infoBar.classList.add('hidden'); }

init();
