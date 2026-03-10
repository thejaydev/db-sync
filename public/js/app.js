/* ── Config ─────────────────────────────────────────────────── */
const API = window.location.origin;
const TOKEN_KEY = 'db_sync_token';

/* ── Auth helpers ───────────────────────────────────────────── */
function getToken() { return localStorage.getItem(TOKEN_KEY); }
function setToken(t) { localStorage.setItem(TOKEN_KEY, t); }
function clearToken() { localStorage.removeItem(TOKEN_KEY); }

function authHeaders(extra = {}) {
  return { 'Content-Type': 'application/json', 'Authorization': `Bearer ${getToken()}`, ...extra };
}

async function apiFetch(url, opts = {}) {
  const res = await fetch(url, opts);
  if (res.status === 401) { logout(); return null; }
  return res;
}

/* ── Bootstrap ──────────────────────────────────────────────── */
document.addEventListener('DOMContentLoaded', () => {
  if (getToken()) {
    showApp();
  } else {
    showLogin();
  }
  initTheme();
  initSidebar();
  initNavigation();
  initExport();
  initImport();
  initSync();
  initLogin();
});

/* ── Theme ──────────────────────────────────────────────────── */
function initTheme() {
  const toggle = document.getElementById('theme-toggle');
  const saved = localStorage.getItem('theme') || 'dark';
  applyTheme(saved, toggle);

  toggle.addEventListener('change', () => {
    const theme = toggle.checked ? 'light' : 'dark';
    applyTheme(theme, toggle);
    localStorage.setItem('theme', theme);
  });
}

function applyTheme(theme, toggle) {
  document.documentElement.setAttribute('data-theme', theme);
  if (toggle) toggle.checked = (theme === 'light');
}

/* ── Login / Logout ─────────────────────────────────────────── */
function showLogin() {
  document.getElementById('login-page').style.display = 'flex';
  document.getElementById('app').style.display = 'none';
}

function showApp() {
  document.getElementById('login-page').style.display = 'none';
  document.getElementById('app').style.display = 'flex';
}

function logout() {
  clearToken();
  showLogin();
  toast('Logged out', 'info');
}

function initLogin() {
  const form = document.getElementById('login-form');
  const errEl = document.getElementById('login-error');
  const btn = document.getElementById('login-btn');

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errEl.textContent = '';
    const password = document.getElementById('login-password').value;

    btn.disabled = true;
    btn.textContent = 'Signing in…';

    try {
      const res = await fetch(`${API}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password })
      });
      const data = await res.json();

      if (data.success) {
        setToken(data.token);
        showApp();
        toast('Welcome back!', 'success');
        navigateTo('export');
      } else {
        errEl.textContent = data.error || 'Invalid password';
      }
    } catch {
      errEl.textContent = 'Server unreachable';
    } finally {
      btn.disabled = false;
      btn.textContent = 'Sign in';
    }
  });
}

/* ── Sidebar ────────────────────────────────────────────────── */
function initSidebar() {
  const sidebar = document.getElementById('sidebar');
  const overlay = document.getElementById('sidebar-overlay');

  // Desktop toggle
  document.getElementById('desktop-toggle').addEventListener('click', () => {
    sidebar.classList.toggle('collapsed');
  });

  // Mobile menu button
  document.getElementById('mobile-menu-btn').addEventListener('click', () => {
    sidebar.classList.add('mobile-open');
    overlay.classList.add('visible');
  });

  // Close on overlay click
  overlay.addEventListener('click', closeMobileSidebar);

  function closeMobileSidebar() {
    sidebar.classList.remove('mobile-open');
    overlay.classList.remove('visible');
  }

  // Logout button
  document.getElementById('logout-btn').addEventListener('click', logout);
}

/* ── Navigation ─────────────────────────────────────────────── */
function initNavigation() {
  document.querySelectorAll('.nav-item[data-section]').forEach(item => {
    item.addEventListener('click', () => {
      const section = item.dataset.section;
      navigateTo(section);
      // Close mobile sidebar
      document.getElementById('sidebar').classList.remove('mobile-open');
      document.getElementById('sidebar-overlay').classList.remove('visible');
    });
  });
}

function navigateTo(section) {
  // Update nav items
  document.querySelectorAll('.nav-item[data-section]').forEach(item => {
    item.classList.toggle('active', item.dataset.section === section);
  });

  // Update sections
  document.querySelectorAll('.section').forEach(s => {
    s.classList.toggle('active', s.id === `section-${section}`);
  });

  // Update topbar title
  const titles = { export: 'Export Database', import: 'Import Database', sync: 'Sync Databases' };
  document.getElementById('topbar-title').textContent = titles[section] || section;
}

/* ── Export ─────────────────────────────────────────────────── */
function initExport() {
  document.getElementById('export-form').addEventListener('submit', async (e) => {
    e.preventDefault();

    const btn = document.getElementById('export-btn');
    const progress = document.getElementById('export-progress');
    const result = document.getElementById('export-result');

    const body = {
      connectionString: document.getElementById('export-conn').value.trim(),
      databaseName: document.getElementById('export-db').value.trim(),
    };

    const collInput = document.getElementById('export-collections').value.trim();
    if (collInput) body.collections = collInput.split(',').map(s => s.trim()).filter(Boolean);

    btn.disabled = true;
    result.className = 'result-box';
    progress.classList.add('visible');

    try {
      const res = await apiFetch(`${API}/api/export`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify(body)
      });
      if (!res) return;

      const data = await res.json();
      progress.classList.remove('visible');

      if (data.success) {
        const d = data.data;
        result.className = 'result-box success visible';
        result.innerHTML = `
          <h4>✓ Export successful</h4>
          <div class="result-stats">
            <div class="stat-item"><div class="stat-label">Collections</div><div class="stat-value">${d.collections}</div></div>
            <div class="stat-item"><div class="stat-label">Documents</div><div class="stat-value">${d.total_documents.toLocaleString()}</div></div>
            <div class="stat-item"><div class="stat-label">File size</div><div class="stat-value">${(d.file_size / 1024 / 1024).toFixed(2)} MB</div></div>
            <div class="stat-item"><div class="stat-label">Duration</div><div class="stat-value">${(d.export_duration / 1000).toFixed(1)}s</div></div>
          </div>
          <div class="download-btn-wrap">
            <a href="${API}${d.download_url}" class="btn btn-primary" download>
              <svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3"/></svg>
              Download backup
            </a>
          </div>`;
        toast('Export complete', 'success');
      } else {
        result.className = 'result-box error visible';
        result.innerHTML = `<h4>✗ Export failed</h4><p>${data.error}</p>`;
        toast('Export failed', 'error');
      }
    } catch (err) {
      progress.classList.remove('visible');
      result.className = 'result-box error visible';
      result.innerHTML = `<h4>✗ Network error</h4><p>${err.message}</p>`;
    } finally {
      btn.disabled = false;
    }
  });
}

/* ── Import ─────────────────────────────────────────────────── */
function initImport() {
  const dropEl = document.getElementById('import-drop');
  const fileInput = document.getElementById('import-file');
  const fileName = document.getElementById('import-filename');

  dropEl.addEventListener('click', () => fileInput.click());

  dropEl.addEventListener('dragover', (e) => { e.preventDefault(); dropEl.classList.add('drag-over'); });
  dropEl.addEventListener('dragleave', () => dropEl.classList.remove('drag-over'));
  dropEl.addEventListener('drop', (e) => {
    e.preventDefault();
    dropEl.classList.remove('drag-over');
    if (e.dataTransfer.files[0]) {
      fileInput.files = e.dataTransfer.files;
      fileName.textContent = e.dataTransfer.files[0].name;
    }
  });

  fileInput.addEventListener('change', () => {
    fileName.textContent = fileInput.files[0]?.name || '';
  });

  document.getElementById('import-form').addEventListener('submit', async (e) => {
    e.preventDefault();

    const btn = document.getElementById('import-btn');
    const progress = document.getElementById('import-progress');
    const result = document.getElementById('import-result');

    if (!fileInput.files[0]) { toast('Please select a file', 'error'); return; }

    const formData = new FormData();
    formData.append('backupFile', fileInput.files[0]);
    formData.append('connectionString', document.getElementById('import-conn').value.trim());
    formData.append('databaseName', document.getElementById('import-db').value.trim());
    formData.append('importMode', document.getElementById('import-mode').value);

    btn.disabled = true;
    result.className = 'result-box';
    progress.classList.add('visible');

    try {
      const res = await apiFetch(`${API}/api/import`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${getToken()}` },
        body: formData
      });
      if (!res) return;

      const data = await res.json();
      progress.classList.remove('visible');

      if (data.success) {
        const d = data.data;
        result.className = 'result-box success visible';
        result.innerHTML = `
          <h4>✓ Import successful</h4>
          <div class="result-stats">
            <div class="stat-item"><div class="stat-label">Collections</div><div class="stat-value">${d.total_collections}</div></div>
            <div class="stat-item"><div class="stat-label">Documents</div><div class="stat-value">${d.total_documents_processed.toLocaleString()}</div></div>
            <div class="stat-item"><div class="stat-label">Errors</div><div class="stat-value">${d.total_errors}</div></div>
            <div class="stat-item"><div class="stat-label">Duration</div><div class="stat-value">${(d.import_duration / 1000).toFixed(1)}s</div></div>
          </div>`;
        toast('Import complete', 'success');
      } else {
        result.className = 'result-box error visible';
        result.innerHTML = `<h4>✗ Import failed</h4><p>${data.error}</p>`;
        toast('Import failed', 'error');
      }
    } catch (err) {
      progress.classList.remove('visible');
      result.className = 'result-box error visible';
      result.innerHTML = `<h4>✗ Network error</h4><p>${err.message}</p>`;
    } finally {
      btn.disabled = false;
    }
  });
}

/* ── Sync ───────────────────────────────────────────────────── */
function initSync() {
  document.getElementById('sync-form').addEventListener('submit', async (e) => {
    e.preventDefault();

    const btn = document.getElementById('sync-btn');
    const progress = document.getElementById('sync-progress');
    const result = document.getElementById('sync-result');

    const body = {
      sourceConnectionString: document.getElementById('sync-source-conn').value.trim(),
      sourceDatabaseName: document.getElementById('sync-source-db').value.trim(),
      targetConnectionString: document.getElementById('sync-target-conn').value.trim(),
      targetDatabaseName: document.getElementById('sync-target-db').value.trim(),
      syncMode: document.getElementById('sync-mode').value,
    };

    const collInput = document.getElementById('sync-collections').value.trim();
    if (collInput) body.collections = collInput.split(',').map(s => s.trim()).filter(Boolean);

    btn.disabled = true;
    result.className = 'result-box';
    progress.classList.add('visible');

    try {
      const res = await apiFetch(`${API}/api/sync`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify(body)
      });
      if (!res) return;

      const data = await res.json();
      progress.classList.remove('visible');

      if (data.success) {
        const d = data.data;
        result.className = 'result-box success visible';
        result.innerHTML = `
          <h4>✓ Sync successful</h4>
          <p style="font-size:12px;color:var(--text-muted);margin-bottom:10px">${d.source_database} → ${d.target_database} · mode: ${d.sync_mode}</p>
          <div class="result-stats">
            <div class="stat-item"><div class="stat-label">Collections</div><div class="stat-value">${d.total_collections}</div></div>
            <div class="stat-item"><div class="stat-label">Documents</div><div class="stat-value">${d.total_documents_processed.toLocaleString()}</div></div>
            <div class="stat-item"><div class="stat-label">Errors</div><div class="stat-value">${d.total_errors}</div></div>
            <div class="stat-item"><div class="stat-label">Duration</div><div class="stat-value">${(d.sync_duration / 1000).toFixed(1)}s</div></div>
          </div>`;
        toast('Sync complete', 'success');
      } else {
        result.className = 'result-box error visible';
        result.innerHTML = `<h4>✗ Sync failed</h4><p>${data.error}</p>`;
        toast('Sync failed', 'error');
      }
    } catch (err) {
      progress.classList.remove('visible');
      result.className = 'result-box error visible';
      result.innerHTML = `<h4>✗ Network error</h4><p>${err.message}</p>`;
    } finally {
      btn.disabled = false;
    }
  });
}

/* ── Toast ──────────────────────────────────────────────────── */
function toast(message, type = 'info') {
  const icons = { success: '✓', error: '✗', info: 'ℹ' };
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<span>${icons[type]}</span><span>${message}</span>`;
  container.appendChild(el);
  setTimeout(() => {
    el.classList.add('hiding');
    setTimeout(() => el.remove(), 220);
  }, 3500);
}
