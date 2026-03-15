/* ── Constants ─────────────────────────────────────────────────── */
const API = '';

/* ── Auth helpers ───────────────────────────────────────────────── */
function getToken() { return localStorage.getItem('authToken'); }
function setToken(t) { localStorage.setItem('authToken', t); }
function clearToken() { localStorage.removeItem('authToken'); }
function authHeaders() { return { 'Content-Type': 'application/json', Authorization: `Bearer ${getToken()}` }; }

/* ── Toast ──────────────────────────────────────────────────────── */
function showToast(msg, type = 'info') {
  const tc = document.getElementById('toast-container');
  const t = document.createElement('div');
  t.className = `toast toast-${type}`;
  t.textContent = msg;
  tc.appendChild(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, 3500);
}

/* ── Task polling ───────────────────────────────────────────────── */
// Map of taskId → intervalId for active polls
const activePolls = {};

// Track export downloads already triggered (avoid double-download on re-render)
const triggeredDownloads = new Set();

async function triggerDownload(url) {
  try {
    const r = await fetch(url, { headers: authHeaders() });
    if (!r.ok) throw new Error(`Server responded ${r.status}`);
    const blob = await r.blob();
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objectUrl;
    const cd = r.headers.get('content-disposition');
    const match = cd && cd.match(/filename="([^"]+)"/);
    a.download = match ? match[1] : 'export.zip';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(objectUrl), 10000);
  } catch (err) {
    showToast(`Download failed: ${err.message}`, 'error');
  }
}

function startPolling(taskId, onUpdate) {
  if (activePolls[taskId]) return;
  activePolls[taskId] = setInterval(async () => {
    try {
      const r = await fetch(`${API}/api/tasks/${taskId}`, { headers: authHeaders() });
      if (!r.ok) return;
      const { task } = await r.json();
      if (!task) return;
      onUpdate(task);
      if (task.status === 'completed' || task.status === 'failed') {
        clearInterval(activePolls[taskId]);
        delete activePolls[taskId];
      }
    } catch { /* keep polling */ }
  }, 1500);
}

/* ── Rendering helpers ──────────────────────────────────────────── */
function statusBadge(status) {
  const map = { pending: 'badge-muted', running: 'badge-blue', completed: 'badge-green', failed: 'badge-red' };
  return `<span class="badge ${map[status] || 'badge-muted'}">${status}</span>`;
}

function progressBar(pct) {
  return `<div class="progress-bar-wrap"><div class="progress-bar-fill" style="width:${pct}%"></div></div>`;
}

function renderProgressCell(task) {
  if (task.status === 'pending') return statusBadge('pending');
  if (task.status === 'failed') return `${statusBadge('failed')}<div class="task-error-hint">${escapeHtml(task.error || '')}</div>`;

  const p = task.progress;
  const pct = p && p.totalTables > 0 ? Math.round((p.processedTables / p.totalTables) * 100) : 0;
  let html = statusBadge(task.status);

  if (task.status === 'running' || task.status === 'completed') {
    const label = task.type.includes('mongo') ? 'collections' : 'tables';
    html += `<div class="task-progress-detail">${progressBar(pct)} ${pct}%`;
    if (task.status === 'running' && p && p.currentTable) {
      html += ` · <span class="current-table">${escapeHtml(p.currentTable)}</span>`;
    }
    html += `<br><small>${p ? p.processedTables : 0}/${p ? p.totalTables : 0} ${label}</small>`;
    html += `</div>`;
  }

  return html;
}

function renderPerTableProgress(task) {
  const tables = task.progress && task.progress.tables;
  if (!tables || tables.length === 0) return '';
  const label = task.type.includes('mongo') ? 'Collection' : 'Table';
  const icon = { pending: '○', processing: '◎', done: '✓', error: '✗' };
  const rows = tables.map(t => {
    const pct = t.totalRows > 0 ? Math.round((t.processedRows / t.totalRows) * 100) : 0;
    return `<tr>
      <td>${escapeHtml(t.name)}</td>
      <td>${t.totalRows.toLocaleString()}</td>
      <td>${t.processedRows.toLocaleString()}</td>
      <td>${progressBar(pct)}<span style="font-size:11px;margin-left:4px">${pct}%</span></td>
      <td class="status-${t.status}">${icon[t.status] || '?'} ${t.status}</td>
    </tr>`;
  }).join('');
  return `<table class="result-table" style="margin-top:8px">
    <thead><tr><th>${label}</th><th>Total</th><th>Processed</th><th>Progress</th><th>Status</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function renderActions(task) {
  if (task.status === 'pending') return '';
  return `<button class="btn btn-ghost btn-sm" onclick="openDetailsModal('${task._id}')">Details</button>`;
}

function escapeHtml(s) {
  if (!s) return '';
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

function fmtDate(d) {
  if (!d) return '—';
  return new Date(d).toLocaleString();
}

function taskTypeLabel(type) {
  const map = { 'mongo-export': 'Export', 'mongo-import': 'Import', 'mongo-sync': 'Sync', 'sql-export': 'Export', 'sql-import': 'Import', 'sql-sync': 'Sync' };
  return map[type] || type;
}

function taskTypeClass(type) {
  if (type.includes('export')) return 'badge-orange';
  if (type.includes('import')) return 'badge-purple';
  if (type.includes('sync'))   return 'badge-teal';
  return 'badge-muted';
}

function taskDatabase(task) {
  const p = task.params || {};
  if (p.databaseName) return escapeHtml(p.databaseName);
  if (p.database)     return escapeHtml(p.database);
  if (p.sourceDatabaseName) return `${escapeHtml(p.sourceDatabaseName)} → ${escapeHtml(p.targetDatabaseName || '')}`;
  if (p.source && p.source.database) return `${escapeHtml(p.source.database)} → ${escapeHtml((p.target || {}).database || '')}`;
  return '—';
}

/* ── Task Table ─────────────────────────────────────────────────── */
function renderTasksTable(tasks, _dbType, container) {
  if (tasks.length === 0) {
    container.innerHTML = `<div class="tasks-empty">No operations yet. Click <strong>Add Operation</strong> to get started.</div>`;
    return;
  }

  const rows = tasks.map(task => {
    return `<tr class="task-row" data-task-id="${task._id}">
      <td><span class="badge ${taskTypeClass(task.type)}">${taskTypeLabel(task.type)}</span></td>
      <td class="task-status-cell" id="status-${task._id}">${renderProgressCell(task)}</td>
      <td>${taskDatabase(task)}</td>
      <td>${fmtDate(task.startedAt || task.createdAt)}</td>
      <td class="task-actions-cell" id="actions-${task._id}">${renderActions(task)}</td>
    </tr>`;
  }).join('');

  container.innerHTML = `
    <table class="tasks-table">
      <thead>
        <tr>
          <th>Type</th>
          <th>Status</th>
          <th>Database</th>
          <th>Started</th>
          <th>Actions</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>`;

  // Start polling for running tasks
  tasks.filter(t => t.status === 'running' || t.status === 'pending').forEach(task => {
    startPolling(task._id, (updated) => {
      updateTaskRow(updated);
    });
  });
}

function updateTaskRow(task) {
  const statusCell = document.getElementById(`status-${task._id}`);
  const actionsCell = document.getElementById(`actions-${task._id}`);

  if (statusCell) statusCell.innerHTML = renderProgressCell(task);
  if (actionsCell) actionsCell.innerHTML = renderActions(task);

  // Auto-trigger download once when an export task completes
  if (task.status === 'completed' && task.result && task.result.downloadUrl && !triggeredDownloads.has(task._id)) {
    triggeredDownloads.add(task._id);
    triggerDownload(`${API}${task.result.downloadUrl}`);
    showToast('Export complete — downloading now', 'success');
  }
}

async function openDetailsModal(taskId) {
  try {
    const r = await fetch(`${API}/api/tasks/${taskId}`, { headers: authHeaders() });
    if (!r.ok) throw new Error('Failed to load task');
    const { task } = await r.json();
    if (task) showDetailsModal(task);
  } catch {
    showToast('Could not load task details', 'error');
  }
}

function showDetailsModal(task) {
  const existing = document.getElementById('details-overlay');
  if (existing) existing.remove();

  const tables = (task.progress && task.progress.tables) || [];
  const label = task.type.includes('mongo') ? 'Collection' : 'Table';
  const totalTables = (task.progress && task.progress.totalTables) || 0;
  const processedTables = (task.progress && task.progress.processedTables) || 0;
  const totalRecords = tables.reduce((s, t) => s + (t.totalRows || 0), 0);
  const processedRecords = tables.reduce((s, t) => s + (t.processedRows || 0), 0);
  const icon = { pending: '○', processing: '◎', done: '✓', error: '✗' };

  const tableRows = tables.map(t => {
    const pct = t.totalRows > 0 ? Math.round((t.processedRows / t.totalRows) * 100) : (t.status === 'done' ? 100 : 0);
    return `<tr>
      <td>${escapeHtml(t.name)}</td>
      <td>${(t.totalRows || 0).toLocaleString()}</td>
      <td>${(t.processedRows || 0).toLocaleString()}</td>
      <td>${progressBar(pct)}<span style="font-size:11px;margin-left:4px">${pct}%</span></td>
      <td class="status-${t.status}">${icon[t.status] || '?'} ${t.status}</td>
    </tr>`;
  }).join('');

  const overlay = document.createElement('div');
  overlay.id = 'details-overlay';
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal" style="max-width:680px">
      <div class="modal-header">
        <h3>Operation Details</h3>
        <button class="modal-close-btn" id="details-close-btn">
          <svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M18 6L6 18M6 6l12 12"/></svg>
        </button>
      </div>
      <div class="modal-body">
        <div class="details-stats">
          <div class="details-stat">
            <div class="stat-label">${label}s</div>
            <div class="stat-value">${processedTables} / ${totalTables}</div>
          </div>
          <div class="details-stat">
            <div class="stat-label">Records</div>
            <div class="stat-value">${processedRecords.toLocaleString()} / ${totalRecords.toLocaleString()}</div>
          </div>
          <div class="details-stat">
            <div class="stat-label">Status</div>
            <div class="stat-value" style="font-size:14px">${statusBadge(task.status)}</div>
          </div>
        </div>
        ${task.status === 'failed' ? `<div class="details-error">${escapeHtml(task.error || '')}</div>` : ''}
        ${tables.length > 0 ? `
        <table class="result-table">
          <thead><tr>
            <th>${label}</th><th>Total</th><th>Processed</th><th>Progress</th><th>Status</th>
          </tr></thead>
          <tbody>${tableRows}</tbody>
        </table>` : ''}
      </div>
    </div>`;

  document.body.appendChild(overlay);
  overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
  document.getElementById('details-close-btn').addEventListener('click', () => overlay.remove());
}

/* ── Load tasks ─────────────────────────────────────────────────── */
async function loadTasks(dbType) {
  const types = dbType === 'mongodb'
    ? 'mongo-export,mongo-import,mongo-sync'
    : 'sql-export,sql-import,sql-sync';

  const container = document.getElementById(`${dbType}-tasks-container`);
  container.innerHTML = '<div class="tasks-empty">Loading…</div>';

  try {
    const typeList = types.split(',');
    const results = await Promise.all(typeList.map(t =>
      fetch(`${API}/api/tasks?type=${t}`, { headers: authHeaders() }).then(r => r.json())
    ));

    const all = results.flatMap(r => r.tasks || []);
    all.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    renderTasksTable(all, dbType, container);
  } catch (err) {
    container.innerHTML = `<div class="tasks-empty">Failed to load tasks: ${err.message}</div>`;
  }
}

/* ── Stepper Modal ──────────────────────────────────────────────── */
const modal = {
  dbType: null,
  step: 1,
  operation: null, // 'export' | 'import' | 'sync'
  overlay: null,
  body: null,
  nextBtn: null,
  backBtn: null,
  title: null,

  init() {
    this.overlay = document.getElementById('modal-overlay');
    this.body = document.getElementById('modal-body');
    this.nextBtn = document.getElementById('modal-next-btn');
    this.backBtn = document.getElementById('modal-back-btn');
    this.title = document.getElementById('modal-title');

    document.getElementById('modal-close').addEventListener('click', () => this.close());
    this.overlay.addEventListener('click', e => { if (e.target === this.overlay) this.close(); });
    this.nextBtn.addEventListener('click', () => this.handleNext());
    this.backBtn.addEventListener('click', () => this.handleBack());
  },

  open(dbType) {
    this.dbType = dbType;
    this.step = 1;
    this.operation = null;
    this.formData = {};
    this.overlay.style.display = 'flex';
    this.title.textContent = `Add ${dbType === 'mongodb' ? 'MongoDB' : 'SQL'} Operation`;
    this.renderStep();
  },

  close() {
    this.overlay.style.display = 'none';
    this.step = 1;
    this.operation = null;
  },

  updateStepper() {
    document.querySelectorAll('.step-item').forEach(el => {
      const s = parseInt(el.dataset.step);
      el.classList.toggle('active', s === this.step);
      el.classList.toggle('done', s < this.step);
    });
    this.backBtn.style.display = this.step > 1 ? 'inline-flex' : 'none';
    this.nextBtn.textContent = this.step === 3 ? 'Start' : 'Next';
  },

  renderStep() {
    this.updateStepper();
    if (this.step === 1) this.renderStep1();
    else if (this.step === 2) this.renderStep2();
    else if (this.step === 3) this.renderStep3();
  },

  renderStep1() {
    this.body.innerHTML = `
      <p class="step-desc">What would you like to do?</p>
      <div class="op-cards">
        <div class="op-card" data-op="export">
          <div class="op-card-icon">
            <svg width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24">
              <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M17 8l-5-5-5 5M12 3v12"/>
            </svg>
          </div>
          <div class="op-card-label">Export</div>
          <div class="op-card-desc">Export a database to a ZIP backup file</div>
        </div>
        <div class="op-card" data-op="import">
          <div class="op-card-icon">
            <svg width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24">
              <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3"/>
            </svg>
          </div>
          <div class="op-card-label">Import</div>
          <div class="op-card-desc">Restore a database from a ZIP backup</div>
        </div>
        <div class="op-card" data-op="sync">
          <div class="op-card-icon">
            <svg width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24">
              <polyline points="1 4 1 10 7 10"/><polyline points="23 20 23 14 17 14"/>
              <path d="M20.49 9A9 9 0 005.64 5.64L1 10m22 4l-4.64 4.36A9 9 0 013.51 15"/>
            </svg>
          </div>
          <div class="op-card-label">Sync</div>
          <div class="op-card-desc">Copy data from a source to a target database</div>
        </div>
      </div>`;

    this.body.querySelectorAll('.op-card').forEach(card => {
      card.addEventListener('click', () => {
        this.body.querySelectorAll('.op-card').forEach(c => c.classList.remove('selected'));
        card.classList.add('selected');
        this.operation = card.dataset.op;
      });
    });
  },

  renderStep2() {
    const db = this.dbType;
    const op = this.operation;

    if (db === 'mongodb') {
      if (op === 'sync') {
        this.body.innerHTML = `
          <div class="form-grid">
            <div class="form-group full"><p class="form-section-label">Source Database</p></div>
            <div class="form-group full">
              <label>Source Connection String</label>
              <input id="m-src-conn" type="text" placeholder="mongodb://user:pass@host:27017" />
            </div>
            <div class="form-group">
              <label>Source Database Name</label>
              <input id="m-src-db" type="text" placeholder="source_db" />
            </div>
            <div class="form-group full"><p class="form-section-label" style="margin-top:8px">Target Database</p></div>
            <div class="form-group full">
              <label>Target Connection String</label>
              <input id="m-tgt-conn" type="text" placeholder="mongodb://user:pass@host:27017" />
            </div>
            <div class="form-group">
              <label>Target Database Name</label>
              <input id="m-tgt-db" type="text" placeholder="target_db" />
            </div>
          </div>`;
      } else {
        this.body.innerHTML = `
          <div class="form-grid">
            <div class="form-group full">
              <label>Connection String</label>
              <input id="m-conn" type="text" placeholder="mongodb://user:pass@host:27017" />
            </div>
            <div class="form-group">
              <label>Database Name</label>
              <input id="m-db" type="text" placeholder="my_database" />
            </div>
            ${op === 'import' ? `
            <div class="form-group">
              <label>Import Mode</label>
              <div class="select-wrapper"><select id="m-import-mode">
                <option value="merge">Merge — upsert by _id</option>
                <option value="replace">Replace — drop &amp; re-insert</option>
                <option value="append">Append — skip duplicates</option>
              </select></div>
            </div>` : ''}
          </div>`;
      }
    } else {
      // SQL
      const connFields = (prefix, label) => `
        ${label ? `<div class="form-group full"><p class="form-section-label">${label}</p></div>` : ''}
        <div class="form-group">
          <label>Database Type</label>
          <div class="select-wrapper"><select id="${prefix}-dialect">
            <option value="mysql">MySQL</option>
            <option value="postgres">PostgreSQL</option>
            <option value="sqlite">SQLite</option>
            <option value="mariadb">MariaDB</option>
            <option value="mssql">MSSQL</option>
          </select></div>
        </div>
        <div class="form-group">
          <label>Database Name / File Path</label>
          <input id="${prefix}-database" type="text" placeholder="my_database or /path/to/file.db" />
        </div>
        <div class="form-group sql-host-row">
          <label>Host</label>
          <input id="${prefix}-host" type="text" placeholder="localhost" />
        </div>
        <div class="form-group sql-host-row">
          <label>Port</label>
          <input id="${prefix}-port" type="number" placeholder="3306" />
        </div>
        <div class="form-group sql-host-row">
          <label>Username</label>
          <input id="${prefix}-username" type="text" placeholder="root" />
        </div>
        <div class="form-group sql-host-row">
          <label>Password</label>
          <input id="${prefix}-password" type="password" placeholder="••••••••" />
        </div>`;

      if (op === 'sync') {
        this.body.innerHTML = `<div class="form-grid">${connFields('s-src', 'Source Database')}${connFields('s-tgt', 'Target Database')}</div>`;
      } else {
        this.body.innerHTML = `<div class="form-grid">${connFields('s', '')}
          ${op === 'import' ? `
          <div class="form-group">
            <label>Import Mode</label>
            <div class="select-wrapper"><select id="s-import-mode">
              <option value="merge">Merge — upsert by primary key</option>
              <option value="replace">Replace — delete &amp; re-insert</option>
              <option value="append">Append — skip duplicates</option>
            </select></div>
          </div>` : ''}
        </div>`;
      }

      // Handle dialect → toggle host fields
      const toggleHostFields = (dialectEl) => {
        const isSqlite = dialectEl.value === 'sqlite';
        const parent = dialectEl.closest('.form-grid');
        parent.querySelectorAll('.sql-host-row').forEach(el => {
          el.style.display = isSqlite ? 'none' : '';
        });
        const prefix = dialectEl.id.replace('-dialect', '');
        const portEl = document.getElementById(`${prefix}-port`);
        if (portEl && !portEl.value) {
          const defaults = { mysql: 3306, postgres: 5432, mariadb: 3306, mssql: 1433 };
          portEl.placeholder = defaults[dialectEl.value] || '3306';
        }
      };

      setTimeout(() => {
        ['s-dialect', 's-src-dialect', 's-tgt-dialect'].forEach(id => {
          const el = document.getElementById(id);
          if (el) {
            el.addEventListener('change', () => toggleHostFields(el));
            toggleHostFields(el);
          }
        });
      }, 0);
    }
  },

  renderStep3() {
    const op = this.operation;

    if (op === 'import') {
      this.body.innerHTML = `
        <div class="form-grid">
          <div class="form-group full">
            <label>Backup File</label>
            <div class="file-drop" id="modal-file-drop">
              <input id="modal-file-input" type="file" accept=".zip,.json" />
              <div class="file-drop-icon">
                <svg width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24">
                  <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3"/>
                </svg>
              </div>
              <p>Drop a file here or click to browse</p>
              <span>ZIP or JSON — up to 100 MB</span>
              <div id="modal-file-name" class="file-selected-name"></div>
            </div>
          </div>
        </div>`;

      setTimeout(() => {
        const fileInput = document.getElementById('modal-file-input');
        const fileDrop = document.getElementById('modal-file-drop');
        const fileNameEl = document.getElementById('modal-file-name');

        fileDrop.addEventListener('click', () => fileInput.click());
        fileInput.addEventListener('change', () => {
          if (fileInput.files[0]) fileNameEl.textContent = fileInput.files[0].name;
        });
        fileDrop.addEventListener('dragover', e => { e.preventDefault(); fileDrop.classList.add('dragover'); });
        fileDrop.addEventListener('dragleave', () => fileDrop.classList.remove('dragover'));
        fileDrop.addEventListener('drop', e => {
          e.preventDefault();
          fileDrop.classList.remove('dragover');
          if (e.dataTransfer.files[0]) {
            fileInput.files = e.dataTransfer.files;
            fileNameEl.textContent = e.dataTransfer.files[0].name;
          }
        });
      }, 0);
    } else {
      const label = this.dbType === 'mongodb' ? 'Collections' : 'Tables';
      const syncModeHtml = op === 'sync' ? `
        <div class="form-group">
          <label>Sync Mode</label>
          <div class="select-wrapper"><select id="step3-sync-mode">
            <option value="merge">Merge — upsert by ID / primary key</option>
            <option value="replace">Replace — drop &amp; re-insert</option>
            <option value="append">Append — skip duplicates</option>
          </select></div>
        </div>` : '';

      this.body.innerHTML = `
        <div class="form-grid">
          ${syncModeHtml}
          <div class="form-group full">
            <div class="tables-label-row">
              <label>${label} to include</label>
              <span id="tables-fetch-status" class="tables-fetch-status">Loading…</span>
            </div>
            <div id="tables-select-container" class="tables-select-container">
              <div class="tables-loading">Connecting to database…</div>
            </div>
            <p class="form-hint">Select ${label.toLowerCase()} to include — leave all unchecked to include all</p>
          </div>
        </div>`;

      this.loadTablesForStep3();
    }
  },

  async loadTablesForStep3() {
    const container = document.getElementById('tables-select-container');
    const statusEl = document.getElementById('tables-fetch-status');
    const fd = this.formData;

    try {
      let items;
      if (this.dbType === 'mongodb') {
        const connStr = this.operation === 'sync' ? fd.sourceConnectionString : fd.connectionString;
        const dbName  = this.operation === 'sync' ? fd.sourceDatabaseName    : fd.databaseName;
        const r = await fetch(`${API}/api/export/collections`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ connectionString: connStr, databaseName: dbName }),
        });
        const data = await r.json();
        if (!data.success) throw new Error(data.error);
        items = data.collections;
      } else {
        const r = await fetch(`${API}/api/sql/export/tables`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({
            dialect:  fd.dialect  || fd.srcDialect,
            host:     fd.host     || fd.srcHost     || undefined,
            port:     fd.port     || fd.srcPort     || undefined,
            username: fd.username || fd.srcUsername || undefined,
            password: fd.password || fd.srcPassword || undefined,
            database: fd.database || fd.srcDatabase,
          }),
        });
        const data = await r.json();
        if (!data.success) throw new Error(data.error);
        items = data.tables;
      }

      if (statusEl) statusEl.textContent = `${items.length} found`;
      if (!container) return;

      if (items.length === 0) {
        container.innerHTML = '<div class="tables-loading">No tables found</div>';
        return;
      }

      const checkboxes = items.map(name =>
        `<label class="table-checkbox-item">
          <input type="checkbox" class="table-checkbox" value="${escapeHtml(name)}" />
          <span>${escapeHtml(name)}</span>
        </label>`
      ).join('');

      container.innerHTML = `
        <div class="tables-toolbar">
          <button type="button" class="btn btn-ghost btn-sm" id="tables-select-all">All</button>
          <button type="button" class="btn btn-ghost btn-sm" id="tables-select-none">None</button>
        </div>
        <div class="tables-checkbox-list">${checkboxes}</div>`;

      document.getElementById('tables-select-all')?.addEventListener('click', () => {
        container.querySelectorAll('.table-checkbox').forEach(cb => { cb.checked = true; });
      });
      document.getElementById('tables-select-none')?.addEventListener('click', () => {
        container.querySelectorAll('.table-checkbox').forEach(cb => { cb.checked = false; });
      });
    } catch (err) {
      if (statusEl) statusEl.textContent = 'failed to connect';
      if (container) container.innerHTML = `
        <div class="tables-error-msg">
          <span>${escapeHtml(err.message)}</span>
          <button type="button" class="btn btn-ghost btn-sm" id="tables-retry">Retry</button>
        </div>`;
      document.getElementById('tables-retry')?.addEventListener('click', () => this.loadTablesForStep3());
    }
  },

  handleNext() {
    if (this.step === 1) {
      if (!this.operation) { showToast('Please select an operation', 'error'); return; }
      this.step = 2;
      this.renderStep();
    } else if (this.step === 2) {
      if (!this.validateStep2()) return;
      this.saveStep2();
      this.step = 3;
      this.renderStep();
    } else if (this.step === 3) {
      this.submit();
    }
  },

  handleBack() {
    if (this.step > 1) {
      this.step--;
      this.renderStep();
    }
  },

  saveStep2() {
    const val = id => document.getElementById(id)?.value ?? '';
    const db = this.dbType;
    const op = this.operation;

    if (db === 'mongodb') {
      if (op === 'sync') {
        this.formData = {
          sourceConnectionString: val('m-src-conn'),
          sourceDatabaseName:     val('m-src-db'),
          targetConnectionString: val('m-tgt-conn'),
          targetDatabaseName:     val('m-tgt-db'),
        };
      } else {
        this.formData = {
          connectionString: val('m-conn'),
          databaseName:     val('m-db'),
          importMode:       val('m-import-mode') || 'merge',
        };
      }
    } else {
      if (op === 'sync') {
        this.formData = {
          srcDialect:  val('s-src-dialect'),
          srcDatabase: val('s-src-database'),
          srcHost:     val('s-src-host'),
          srcPort:     val('s-src-port'),
          srcUsername: val('s-src-username'),
          srcPassword: val('s-src-password'),
          tgtDialect:  val('s-tgt-dialect'),
          tgtDatabase: val('s-tgt-database'),
          tgtHost:     val('s-tgt-host'),
          tgtPort:     val('s-tgt-port'),
          tgtUsername: val('s-tgt-username'),
          tgtPassword: val('s-tgt-password'),
        };
      } else {
        this.formData = {
          dialect:     val('s-dialect'),
          database:    val('s-database'),
          host:        val('s-host'),
          port:        val('s-port'),
          username:    val('s-username'),
          password:    val('s-password'),
          importMode:  val('s-import-mode') || 'merge',
        };
      }
    }
  },

  validateStep2() {
    const db = this.dbType;
    const op = this.operation;

    if (db === 'mongodb') {
      if (op === 'sync') {
        const fields = ['m-src-conn', 'm-src-db', 'm-tgt-conn', 'm-tgt-db'];
        for (const id of fields) {
          if (!document.getElementById(id)?.value.trim()) { showToast('All connection fields are required', 'error'); return false; }
        }
      } else {
        if (!document.getElementById('m-conn')?.value.trim()) { showToast('Connection string is required', 'error'); return false; }
        if (!document.getElementById('m-db')?.value.trim()) { showToast('Database name is required', 'error'); return false; }
      }
    } else {
      if (op === 'sync') {
        for (const p of ['s-src', 's-tgt']) {
          if (!document.getElementById(`${p}-database`)?.value.trim()) { showToast('Database name is required for both source and target', 'error'); return false; }
        }
      } else {
        if (!document.getElementById('s-database')?.value.trim()) { showToast('Database name is required', 'error'); return false; }
      }
    }
    return true;
  },

  async submit() {
    const db = this.dbType;
    const op = this.operation;

    this.nextBtn.disabled = true;
    this.nextBtn.textContent = 'Starting…';

    try {
      let taskId;

      const fd2 = this.formData;

      if (db === 'mongodb') {
        if (op === 'export') {
          const collections = [...document.querySelectorAll('.table-checkbox:checked')].map(cb => cb.value);

          const r = await fetch(`${API}/api/export`, {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ connectionString: fd2.connectionString, databaseName: fd2.databaseName, collections: collections.length ? collections : undefined }),
          });
          const data = await r.json();
          if (!data.success) throw new Error(data.error);
          taskId = data.taskId;

        } else if (op === 'import') {
          const fileInput = document.getElementById('modal-file-input');
          if (!fileInput?.files[0]) { showToast('Please select a backup file', 'error'); return; }

          const fd = new FormData();
          fd.append('connectionString', fd2.connectionString);
          fd.append('databaseName', fd2.databaseName);
          fd.append('importMode', fd2.importMode);
          fd.append('backupFile', fileInput.files[0]);

          const r = await fetch(`${API}/api/import`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${getToken()}` },
            body: fd,
          });
          const data = await r.json();
          if (!data.success) throw new Error(data.error);
          taskId = data.taskId;

        } else if (op === 'sync') {
          const syncMode = document.getElementById('step3-sync-mode')?.value || 'merge';
          const collections = [...document.querySelectorAll('.table-checkbox:checked')].map(cb => cb.value);

          const r = await fetch(`${API}/api/sync`, {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ sourceConnectionString: fd2.sourceConnectionString, targetConnectionString: fd2.targetConnectionString, sourceDatabaseName: fd2.sourceDatabaseName, targetDatabaseName: fd2.targetDatabaseName, syncMode, collections: collections.length ? collections : undefined }),
          });
          const data = await r.json();
          if (!data.success) throw new Error(data.error);
          taskId = data.taskId;
        }

      } else {
        // SQL
        if (op === 'export') {
          const tables = [...document.querySelectorAll('.table-checkbox:checked')].map(cb => cb.value);

          const r = await fetch(`${API}/api/sql/export`, {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ dialect: fd2.dialect, database: fd2.database, host: fd2.host || undefined, port: fd2.port ? Number(fd2.port) : undefined, username: fd2.username || undefined, password: fd2.password || undefined, tables: tables.length ? tables : undefined }),
          });
          const data = await r.json();
          if (!data.success) throw new Error(data.error);
          taskId = data.taskId;

        } else if (op === 'import') {
          const fileInput = document.getElementById('modal-file-input');
          if (!fileInput?.files[0]) { showToast('Please select a backup file', 'error'); return; }

          const fd = new FormData();
          fd.append('dialect', fd2.dialect);
          fd.append('database', fd2.database);
          if (fd2.host) fd.append('host', fd2.host);
          if (fd2.port) fd.append('port', fd2.port);
          if (fd2.username) fd.append('username', fd2.username);
          if (fd2.password) fd.append('password', fd2.password);
          fd.append('importMode', fd2.importMode);
          fd.append('backupFile', fileInput.files[0]);

          const r = await fetch(`${API}/api/sql/import`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${getToken()}` },
            body: fd,
          });
          const data = await r.json();
          if (!data.success) throw new Error(data.error);
          taskId = data.taskId;

        } else if (op === 'sync') {
          const source = {
            dialect:  fd2.srcDialect,
            database: fd2.srcDatabase,
            host:     fd2.srcHost || undefined,
            port:     fd2.srcPort ? Number(fd2.srcPort) : undefined,
            username: fd2.srcUsername || undefined,
            password: fd2.srcPassword || undefined,
          };
          const target = {
            dialect:  fd2.tgtDialect,
            database: fd2.tgtDatabase,
            host:     fd2.tgtHost || undefined,
            port:     fd2.tgtPort ? Number(fd2.tgtPort) : undefined,
            username: fd2.tgtUsername || undefined,
            password: fd2.tgtPassword || undefined,
          };
          const syncMode = document.getElementById('step3-sync-mode')?.value || 'merge';
          const tables = [...document.querySelectorAll('.table-checkbox:checked')].map(cb => cb.value);

          const r = await fetch(`${API}/api/sql/sync`, {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ source, target, syncMode, tables: tables.length ? tables : undefined }),
          });
          const data = await r.json();
          if (!data.success) throw new Error(data.error);
          taskId = data.taskId;
        }
      }

      showToast('Operation started!', 'success');
      this.close();

      // Reload the task table for this db type
      await loadTasks(db);

      // Start polling the new task immediately
      startPolling(taskId, (updated) => {
        updateTaskRow(updated);
        if (updated.status === 'completed' || updated.status === 'failed') {
          loadTasks(db);
        }
      });

    } catch (err) {
      showToast(err.message || 'Failed to start operation', 'error');
    } finally {
      this.nextBtn.disabled = false;
      this.nextBtn.textContent = 'Start';
    }
  },
};

/* ── Section navigation ─────────────────────────────────────────── */
let currentSection = 'mongodb';

function showSection(section) {
  currentSection = section;
  document.querySelectorAll('.section').forEach(el => el.classList.remove('active'));
  document.querySelectorAll('.nav-item[data-section]').forEach(el => el.classList.remove('active'));

  document.getElementById(`section-${section}`)?.classList.add('active');
  document.querySelector(`.nav-item[data-section="${section}"]`)?.classList.add('active');

  const labels = { mongodb: 'MongoDB Operations', sql: 'SQL Operations' };
  document.getElementById('topbar-title').textContent = labels[section] || section;
  document.getElementById('topbar-badge').textContent = section === 'mongodb' ? 'MongoDB' : 'SQL';
  document.getElementById('topbar-badge').className = `badge ${section === 'mongodb' ? 'badge-blue' : 'badge-orange'}`;

  loadTasks(section);
}

/* ── Login / Auth ───────────────────────────────────────────────── */
async function initLogin() {
  const loginPage = document.getElementById('login-page');
  const app = document.getElementById('app');
  const form = document.getElementById('login-form');
  const errEl = document.getElementById('login-error');
  const btn = document.getElementById('login-btn');

  if (getToken()) {
    loginPage.style.display = 'none';
    app.style.display = 'flex';
    initApp();
    return;
  }

  loginPage.style.display = 'flex';

  form.addEventListener('submit', async e => {
    e.preventDefault();
    errEl.textContent = '';
    btn.disabled = true;
    btn.textContent = 'Signing in…';

    try {
      const r = await fetch(`${API}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: document.getElementById('login-password').value }),
      });
      const data = await r.json();
      if (!data.success || !data.token) throw new Error(data.error || 'Login failed');
      setToken(data.token);
      loginPage.style.display = 'none';
      app.style.display = 'flex';
      initApp();
    } catch (err) {
      errEl.textContent = err.message;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Sign in';
    }
  });
}

/* ── App init ───────────────────────────────────────────────────── */
function initApp() {
  // Nav
  document.querySelectorAll('.nav-item[data-section]').forEach(el => {
    el.addEventListener('click', () => {
      showSection(el.dataset.section);
      document.getElementById('sidebar').classList.remove('open');
      document.getElementById('sidebar-overlay').classList.remove('visible');
    });
  });

  // Add operation buttons
  document.querySelectorAll('.add-op-btn').forEach(btn => {
    btn.addEventListener('click', () => modal.open(btn.dataset.db));
  });

  // Logout
  document.getElementById('logout-btn').addEventListener('click', () => {
    clearToken();
    Object.values(activePolls).forEach(clearInterval);
    location.reload();
  });

  // Sidebar toggle
  document.getElementById('desktop-toggle')?.addEventListener('click', () => {
    document.getElementById('sidebar').classList.toggle('collapsed');
  });
  document.getElementById('mobile-menu-btn')?.addEventListener('click', () => {
    document.getElementById('sidebar').classList.toggle('open');
    document.getElementById('sidebar-overlay').classList.toggle('visible');
  });
  document.getElementById('sidebar-overlay')?.addEventListener('click', () => {
    document.getElementById('sidebar').classList.remove('open');
    document.getElementById('sidebar-overlay').classList.remove('visible');
  });

  // Theme
  const themeToggle = document.getElementById('theme-toggle');
  themeToggle.checked = document.documentElement.getAttribute('data-theme') === 'light';
  themeToggle.addEventListener('change', () => {
    const t = themeToggle.checked ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', t);
    localStorage.setItem('theme', t);
  });

  // Modal
  modal.init();

  // Load initial section
  showSection('mongodb');
}

document.addEventListener('DOMContentLoaded', initLogin);
