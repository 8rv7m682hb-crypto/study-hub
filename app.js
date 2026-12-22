(() => {
  'use strict';

  const DB_NAME = 'StudyHubDB_v1';
  const DB_VERSION = 1;
  const META_KEY = 'study_hub_meta_v2';
  const THEME_KEY = 'study_hub_theme_v1';
  const UNCATEGORIZED_ID = '__uncategorized__';

  const COLOR_VARS = [
    '#2563eb', '#0d9488', '#d97706', '#e11d48',
    '#4f46e5', '#65a30d', '#0891b2', '#9333ea'
  ];

  const state = {
    data: { categories: [], docs: [] },
    activeNav: 'all', // 'all' | 'pdf' | 'starred' | 'todo' | 'done' | '__uncategorized__' | catId
    selectedDocId: null,
    mode: 'read',
    search: '',
    sort: 'updated',
    editingCategoryId: null,
    selectedColor: COLOR_VARS[0],
    currentPdfUrl: null,
    db: null
  };

  // --- IndexedDB Helper for PDF Blobs ---
  function openDB() {
    return new Promise((resolve) => {
      if (!('indexedDB' in window)) {
        resolve(null);
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains('pdfs')) {
          db.createObjectStore('pdfs', { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    });
  }

  function idbPutPdf(id, blob, name) {
    return new Promise((resolve, reject) => {
      if (!state.db) return reject(new Error('瀏覽器不支援 IndexedDB'));
      const tx = state.db.transaction('pdfs', 'readwrite');
      tx.objectStore('pdfs').put({ id, blob, name, size: blob.size, updatedAt: Date.now() });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  function idbGetPdf(id) {
    return new Promise((resolve) => {
      if (!state.db || !id) return resolve(null);
      const tx = state.db.transaction('pdfs', 'readonly');
      const req = tx.objectStore('pdfs').get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  }

  function idbDeletePdf(id) {
    return new Promise((resolve) => {
      if (!state.db || !id) return resolve();
      const tx = state.db.transaction('pdfs', 'readwrite');
      tx.objectStore('pdfs').delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  }

  // --- Metadata Persistence ---
  function loadMeta() {
    try {
      const raw = localStorage.getItem(META_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.categories) && Array.isArray(parsed.docs)) {
          state.data = parsed;
          return;
        }
      }
    } catch (_) { /* ignore */ }
    // Start completely clean so user defines their own subjects!
    state.data = { categories: [], docs: [] };
  }

  function saveMeta() {
    try {
      localStorage.setItem(META_KEY, JSON.stringify(state.data));
    } catch (_) {
      document.getElementById('storage-status').textContent = '儲存空間已滿，請先匯出備份';
    }
  }

  // --- Theme ---
  function initTheme() {
    let saved = null;
    try { saved = localStorage.getItem(THEME_KEY); } catch (_) {}
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    applyTheme(saved || (prefersDark ? 'dark' : 'light'));
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    document.getElementById('theme-icon-moon').classList.toggle('hidden', theme === 'dark');
    document.getElementById('theme-icon-sun').classList.toggle('hidden', theme !== 'dark');
    try { localStorage.setItem(THEME_KEY, theme); } catch (_) {}
  }

  // --- Utilities ---
  function uid(prefix) {
    return `${prefix}-${Math.random().toString(36).slice(2, 9)}-${Date.now().toString(36)}`;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatBytes(bytes) {
    if (!bytes) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function formatTime(ts) {
    const diff = Date.now() - ts;
    const min = Math.floor(diff / 60000);
    if (min < 1) return '剛剛';
    if (min < 60) return `${min} 分鐘前`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr} 小時前`;
    const d = new Date(ts);
    return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
  }

  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => el.classList.add('hidden'), 2400);
  }

  function revokePdfUrl() {
    if (state.currentPdfUrl) {
      URL.revokeObjectURL(state.currentPdfUrl);
      state.currentPdfUrl = null;
    }
  }

  function getCategoryInfo(categoryId) {
    if (!categoryId || categoryId === UNCATEGORIZED_ID) {
      return { id: UNCATEGORIZED_ID, name: '未分類', color: '#908a80' };
    }
    const found = state.data.categories.find(c => c.id === categoryId);
    return found || { id: UNCATEGORIZED_ID, name: '未分類', color: '#908a80' };
  }

  function renderMarkdown(text) {
    if (!text || !text.trim()) return '';
    const blocks = [];
    let src = text.replace(/```([\s\S]*?)```/g, (_, code) => {
      const idx = blocks.length;
      blocks.push(`<pre><code>${escapeHtml(code.replace(/^\n/, '').trimEnd())}</code></pre>`);
      return `@@CODE_${idx}@@`;
    });
    src = escapeHtml(src);

    const inline = (s) => s
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*]+)\*/g, '<em>$1</em>');

    const out = [];
    let inUl = false;
    let inOl = false;
    const closeLists = () => {
      if (inUl) { out.push('</ul>'); inUl = false; }
      if (inOl) { out.push('</ol>'); inOl = false; }
    };

    for (const line of src.split('\n')) {
      const t = line.trim();
      if (t.startsWith('@@CODE_') && t.endsWith('@@')) {
        closeLists();
        out.push(blocks[Number(t.slice(7, -2))] || '');
        continue;
      }
      if (!t) { closeLists(); continue; }
      if (/^---+$/.test(t)) { closeLists(); out.push('<hr />'); continue; }
      if (t.startsWith('### ')) { closeLists(); out.push(`<h3>${inline(t.slice(4))}</h3>`); continue; }
      if (t.startsWith('## ')) { closeLists(); out.push(`<h2>${inline(t.slice(3))}</h2>`); continue; }
      if (t.startsWith('# ')) { closeLists(); out.push(`<h1>${inline(t.slice(2))}</h1>`); continue; }
      if (t.startsWith('&gt; ')) { closeLists(); out.push(`<blockquote>${inline(t.slice(5))}</blockquote>`); continue; }
      if (/^[-*]\s+/.test(t)) {
        if (inOl) { out.push('</ol>'); inOl = false; }
        if (!inUl) { out.push('<ul>'); inUl = true; }
        out.push(`<li>${inline(t.replace(/^[-*]\s+/, ''))}</li>`);
        continue;
      }
      if (/^\d+\.\s+/.test(t)) {
        if (inUl) { out.push('</ul>'); inUl = false; }
        if (!inOl) { out.push('<ol>'); inOl = true; }
        out.push(`<li>${inline(t.replace(/^\d+\.\s+/, ''))}</li>`);
        continue;
      }
      closeLists();
      out.push(`<p>${inline(line)}</p>`);
    }
    closeLists();
    return out.join('\n');
  }

  // --- Filtering ---
  function getFilteredDocs() {
    let list = [...state.data.docs];
    switch (state.activeNav) {
      case 'all': break;
      case 'pdf': list = list.filter(d => Boolean(d.pdf)); break;
      case 'starred': list = list.filter(d => d.starred); break;
      case 'todo': list = list.filter(d => !d.studied); break;
      case 'done': list = list.filter(d => d.studied); break;
      case UNCATEGORIZED_ID: list = list.filter(d => !d.categoryId || d.categoryId === UNCATEGORIZED_ID || !state.data.categories.some(c => c.id === d.categoryId)); break;
      default: list = list.filter(d => d.categoryId === state.activeNav);
    }

    const q = state.search.trim().toLowerCase();
    if (q) {
      list = list.filter(d =>
        (d.title || '').toLowerCase().includes(q) ||
        (d.content || '').toLowerCase().includes(q) ||
        (d.pdf?.name || '').toLowerCase().includes(q) ||
        (d.tags || []).some(t => t.toLowerCase().includes(q))
      );
    }

    if (state.sort === 'updated') list.sort((a, b) => b.updatedAt - a.updatedAt);
    else if (state.sort === 'title') list.sort((a, b) => (a.title || '').localeCompare(b.title || '', 'zh-Hant'));
    else if (state.sort === 'todo') list.sort((a, b) => Number(a.studied) - Number(b.studied) || b.updatedAt - a.updatedAt);
    else if (state.sort === 'pdf') list.sort((a, b) => Number(Boolean(b.pdf)) - Number(Boolean(a.pdf)) || b.updatedAt - a.updatedAt);

    return list;
  }

  function getNavTitle() {
    if (state.activeNav === 'all') return '全部文件';
    if (state.activeNav === 'pdf') return 'PDF 文件';
    if (state.activeNav === 'starred') return '重點星號';
    if (state.activeNav === 'todo') return '待溫習';
    if (state.activeNav === 'done') return '已溫習';
    return getCategoryInfo(state.activeNav).name;
  }

  // --- Rendering ---
  function renderProgress() {
    const total = state.data.docs.length;
    const done = state.data.docs.filter(d => d.studied).length;
    const pct = total === 0 ? 0 : Math.round((done / total) * 100);
    document.getElementById('header-progress-fill').style.width = `${pct}%`;
    document.getElementById('header-progress-text').textContent = `${done}/${total}`;
  }

  function renderSidebar() {
    const docs = state.data.docs;
    document.getElementById('count-all').textContent = docs.length;
    document.getElementById('count-pdf').textContent = docs.filter(d => Boolean(d.pdf)).length;
    document.getElementById('count-starred').textContent = docs.filter(d => d.starred).length;
    document.getElementById('count-todo').textContent = docs.filter(d => !d.studied).length;
    document.getElementById('count-done').textContent = docs.filter(d => d.studied).length;

    document.querySelectorAll('.sidebar .nav-item[data-nav]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.nav === state.activeNav);
    });

    const catListEl = document.getElementById('category-list');
    if (state.data.categories.length === 0) {
      catListEl.innerHTML = `
        <div class="empty-cat-hint">
          <span>尚未建立科目分類</span>
          <button type="button" class="btn btn-sm btn-primary" id="btn-sidebar-first-cat">+ 建立第一個科目</button>
        </div>
      `;
      document.getElementById('btn-sidebar-first-cat').addEventListener('click', () => openCategoryModal(null));
    } else {
      const uncatCount = docs.filter(d => !d.categoryId || d.categoryId === UNCATEGORIZED_ID || !state.data.categories.some(c => c.id === d.categoryId)).length;
      const rows = state.data.categories.map(cat => {
        const count = docs.filter(d => d.categoryId === cat.id).length;
        const active = state.activeNav === cat.id;
        return `
          <div class="cat-row ${active ? 'active' : ''}">
            <button type="button" class="nav-item" data-cat-id="${escapeHtml(cat.id)}">
              <span class="nav-item-label truncate">
                <span class="cat-dot" style="background:${cat.color}"></span>
                <span class="truncate">${escapeHtml(cat.name)}</span>
              </span>
              <span class="nav-count">${count}</span>
            </button>
            <button type="button" class="cat-edit-btn" data-edit-cat="${escapeHtml(cat.id)}" title="編輯科目" aria-label="編輯科目">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="6" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="18" r="1"/></svg>
            </button>
          </div>
        `;
      });

      if (uncatCount > 0) {
        rows.push(`
          <div class="cat-row ${state.activeNav === UNCATEGORIZED_ID ? 'active' : ''}">
            <button type="button" class="nav-item" data-cat-id="${UNCATEGORIZED_ID}">
              <span class="nav-item-label truncate">
                <span class="cat-dot" style="background:#908a80"></span>
                <span>未分類</span>
              </span>
              <span class="nav-count">${uncatCount}</span>
            </button>
          </div>
        `);
      }

      catListEl.innerHTML = rows.join('');

      catListEl.querySelectorAll('[data-cat-id]').forEach(btn => {
        btn.addEventListener('click', () => {
          state.activeNav = btn.dataset.catId;
          closeSidebar();
          renderAll();
        });
      });

      catListEl.querySelectorAll('[data-edit-cat]').forEach(btn => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          openCategoryModal(btn.dataset.editCat);
        });
      });
    }

    // Mobile/tablet chip strip
    const chips = [
      { id: 'all', name: '全部' },
      { id: 'pdf', name: 'PDF' },
      { id: 'starred', name: '★ 重點' },
      ...state.data.categories.map(c => ({ id: c.id, name: c.name, color: c.color }))
    ];
    const chipStrip = document.getElementById('chip-strip');
    chipStrip.innerHTML = chips.map(ch => `
      <button type="button" class="chip ${state.activeNav === ch.id ? 'active' : ''}" data-chip="${escapeHtml(ch.id)}">
        ${ch.color ? `<span class="cat-dot" style="background:${ch.color}; width:7px; height:7px;"></span>` : ''}
        ${escapeHtml(ch.name)}
      </button>
    `).join('');
    chipStrip.querySelectorAll('[data-chip]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.activeNav = btn.dataset.chip;
        renderAll();
      });
    });
  }

  function renderDocList() {
    document.getElementById('list-title').textContent = getNavTitle();
    const docs = getFilteredDocs();
    const listEl = document.getElementById('doc-list');

    if (docs.length === 0) {
      const hasAny = state.data.docs.length > 0;
      listEl.innerHTML = `
        <div class="list-empty">
          <strong>${hasAny ? '找不到符合的文件' : '暫時沒有文件'}</strong>
          <span style="font-size:12px;">${hasAny ? '試試清除搜尋或切換其他科目。' : '點右上角「新增文件」上傳 PDF 或撰寫筆記。'}</span>
        </div>
      `;
      return;
    }

    listEl.innerHTML = docs.map(doc => {
      const cat = getCategoryInfo(doc.categoryId);
      const selected = doc.id === state.selectedDocId;
      const snippet = doc.pdf
        ? (doc.content?.trim() ? doc.content.replace(/[#*`>]/g, '').slice(0, 60) : `PDF 檔案：${doc.pdf.name}`)
        : (doc.content || '').replace(/[#*`>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60) || '空白筆記';
      return `
        <button type="button" class="doc-card ${selected ? 'active' : ''}" data-doc-id="${escapeHtml(doc.id)}">
          <div class="doc-card-top">
            <span class="doc-card-title">
              ${doc.pdf ? '<span class="type-badge type-pdf">PDF</span>' : '<span class="type-badge type-note">筆記</span>'}
              <span class="truncate">${escapeHtml(doc.title || '未命名文件')}</span>
            </span>
            <span style="display:flex; align-items:center; gap:5px; flex-shrink:0;">
              ${doc.starred ? '<span style="color:var(--warning); font-size:13px;">★</span>' : ''}
              ${doc.studied ? '<span class="status-dot" title="已溫習"></span>' : ''}
            </span>
          </div>
          <p class="doc-card-snippet line-clamp-2">${escapeHtml(snippet)}</p>
          <div class="doc-card-meta">
            <span class="doc-meta-cat truncate">
              <span class="cat-dot" style="background:${cat.color}; width:7px; height:7px;"></span>
              <span class="truncate">${escapeHtml(cat.name)}</span>
            </span>
            <span style="white-space:nowrap;">${formatTime(doc.updatedAt)}</span>
          </div>
        </button>
      `;
    }).join('');

    listEl.querySelectorAll('[data-doc-id]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.selectedDocId = btn.dataset.docId;
        state.mode = 'read';
        document.getElementById('workspace').classList.add('show-detail');
        renderDocList();
        renderDetail();
      });
    });
  }

  async function renderDetail() {
    revokePdfUrl();
    const doc = state.data.docs.find(d => d.id === state.selectedDocId);
    const emptyEl = document.getElementById('empty-detail');
    const viewEl = document.getElementById('doc-view');

    if (!doc) {
      emptyEl.classList.remove('hidden');
      viewEl.classList.add('hidden');
      return;
    }
    emptyEl.classList.add('hidden');
    viewEl.classList.remove('hidden');

    // Studied & Star buttons
    const studiedBtn = document.getElementById('btn-toggle-studied');
    if (doc.studied) {
      studiedBtn.className = 'btn btn-sm btn-success';
      studiedBtn.textContent = '✓ 已溫習';
    } else {
      studiedBtn.className = 'btn btn-sm';
      studiedBtn.textContent = '標記已溫習';
    }

    const starBtn = document.getElementById('btn-toggle-star');
    starBtn.innerHTML = doc.starred
      ? '<span style="color:var(--warning); font-size:16px;">★</span>'
      : '<span style="color:var(--text-muted); font-size:16px;">☆</span>';

    document.getElementById('mode-read').classList.toggle('active', state.mode === 'read');
    document.getElementById('mode-edit').classList.toggle('active', state.mode === 'edit');

    const reader = document.getElementById('reader-container');
    const editor = document.getElementById('editor-container');

    if (state.mode === 'read') {
      reader.classList.remove('hidden');
      editor.classList.add('hidden');

      const cat = getCategoryInfo(doc.categoryId);
      document.getElementById('read-category-badge').innerHTML = `<span class="cat-dot" style="background:${cat.color}; width:8px; height:8px;"></span>${escapeHtml(cat.name)}`;
      const typeBadge = document.getElementById('read-type-badge');
      typeBadge.textContent = doc.pdf ? 'PDF 文件' : '文字筆記';
      typeBadge.className = `type-badge ${doc.pdf ? 'type-pdf' : 'type-note'}`;
      document.getElementById('read-updated').textContent = `更新於 ${formatTime(doc.updatedAt)}`;
      document.getElementById('read-title').textContent = doc.title || '未命名文件';

      document.getElementById('read-tags').innerHTML = (doc.tags || []).map(t =>
        `<span class="tag-pill">#${escapeHtml(t)}</span>`
      ).join('');

      // PDF Card
      const pdfCard = document.getElementById('read-pdf-card');
      if (doc.pdf) {
        pdfCard.classList.remove('hidden');
        document.getElementById('read-pdf-name').textContent = doc.pdf.name;
        document.getElementById('read-pdf-size').textContent = formatBytes(doc.pdf.size);
        const rec = await idbGetPdf(doc.id);
        const iframe = document.getElementById('pdf-iframe');
        if (rec && rec.blob) {
          state.currentPdfUrl = URL.createObjectURL(rec.blob);
          iframe.src = state.currentPdfUrl;
        } else {
          iframe.removeAttribute('src');
        }
      } else {
        pdfCard.classList.add('hidden');
        document.getElementById('pdf-iframe').removeAttribute('src');
      }

      // Markdown / Notes
      const bodyEl = document.getElementById('read-body');
      const rendered = renderMarkdown(doc.content);
      if (!rendered && doc.pdf) {
        bodyEl.classList.add('hidden');
      } else {
        bodyEl.classList.remove('hidden');
        bodyEl.innerHTML = rendered || '<p style="color:var(--text-muted); margin:0;">尚未輸入內容，點擊右上角「編輯」開始撰寫筆記。</p>';
      }
    } else {
      reader.classList.add('hidden');
      editor.classList.remove('hidden');

      const catSelect = document.getElementById('edit-category');
      const opts = [
        `<option value="${UNCATEGORIZED_ID}">未分類</option>`,
        ...state.data.categories.map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`)
      ];
      catSelect.innerHTML = opts.join('');
      catSelect.value = state.data.categories.some(c => c.id === doc.categoryId) ? doc.categoryId : UNCATEGORIZED_ID;

      document.getElementById('edit-tags').value = (doc.tags || []).join(', ');
      document.getElementById('edit-title').value = doc.title || '';
      document.getElementById('edit-content').value = doc.content || '';

      updateDropzoneUI(doc);
    }
  }

  function updateDropzoneUI(doc) {
    const titleEl = document.getElementById('dropzone-title');
    const descEl = document.getElementById('dropzone-desc');
    const removeBtn = document.getElementById('btn-remove-pdf');
    if (doc && doc.pdf) {
      titleEl.textContent = `已附加 PDF：${doc.pdf.name}`;
      descEl.textContent = `檔案大小 ${formatBytes(doc.pdf.size)}，可點擊右側更換或移除。`;
      removeBtn.classList.remove('hidden');
    } else {
      titleEl.textContent = '附加或上傳 PDF 檔案';
      descEl.textContent = '拖曳 PDF 到這裡，或點擊選擇檔案（儲存在目前裝置瀏覽器中）';
      removeBtn.classList.add('hidden');
    }
  }

  function renderAll() {
    renderProgress();
    renderSidebar();
    renderDocList();
    renderDetail();
  }

  // --- Actions ---
  function defaultCategoryForNew() {
    if (state.data.categories.some(c => c.id === state.activeNav)) return state.activeNav;
    return state.data.categories[0]?.id || UNCATEGORIZED_ID;
  }

  function createNoteDoc() {
    const newDoc = {
      id: uid('doc'),
      title: '',
      categoryId: defaultCategoryForNew(),
      tags: [],
      content: '',
      pdf: null,
      starred: state.activeNav === 'starred',
      studied: false,
      updatedAt: Date.now()
    };
    state.data.docs.unshift(newDoc);
    state.selectedDocId = newDoc.id;
    state.mode = 'edit';
    saveMeta();
    document.getElementById('workspace').classList.add('show-detail');
    renderAll();
    setTimeout(() => document.getElementById('edit-title').focus(), 40);
  }

  async function createPdfDocFromFile(file) {
    if (!file) return;
    if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) {
      showToast('請選擇 PDF 格式檔案');
      return;
    }
    const id = uid('doc');
    try {
      await idbPutPdf(id, file, file.name);
    } catch (err) {
      showToast('儲存 PDF 失敗：瀏覽器可能限制了本機儲存空間');
      return;
    }
    const baseName = file.name.replace(/\.pdf$/i, '');
    const newDoc = {
      id,
      title: baseName,
      categoryId: defaultCategoryForNew(),
      tags: [],
      content: '',
      pdf: { name: file.name, size: file.size },
      starred: state.activeNav === 'starred',
      studied: false,
      updatedAt: Date.now()
    };
    state.data.docs.unshift(newDoc);
    state.selectedDocId = id;
    state.mode = 'read';
    saveMeta();
    document.getElementById('workspace').classList.add('show-detail');
    renderAll();
    showToast(`已上傳 PDF「${file.name}」`);
  }

  async function attachPdfToCurrentDoc(file) {
    const doc = state.data.docs.find(d => d.id === state.selectedDocId);
    if (!doc || !file) return;
    if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) {
      showToast('請選擇 PDF 格式檔案');
      return;
    }
    try {
      await idbPutPdf(doc.id, file, file.name);
    } catch (_) {
      showToast('儲存 PDF 失敗');
      return;
    }
    const patch = { pdf: { name: file.name, size: file.size } };
    if (!doc.title.trim()) {
      const base = file.name.replace(/\.pdf$/i, '');
      patch.title = base;
      document.getElementById('edit-title').value = base;
    }
    updateActiveDoc(patch);
    updateDropzoneUI(doc);
    showToast(`已附加 PDF「${file.name}」`);
  }

  function updateActiveDoc(patch) {
    const doc = state.data.docs.find(d => d.id === state.selectedDocId);
    if (!doc) return;
    Object.assign(doc, patch, { updatedAt: Date.now() });
    saveMeta();
    document.getElementById('autosave-hint').textContent = `已於 ${new Date().toLocaleTimeString('zh-Hant', { hour: '2-digit', minute: '2-digit', second: '2-digit' })} 自動儲存`;
    renderProgress();
    renderSidebar();
    renderDocList();
  }

  // --- Drawer & Modals ---
  function openSidebar() {
    document.getElementById('sidebar').classList.add('open');
    document.getElementById('drawer-backdrop').classList.remove('hidden');
  }
  function closeSidebar() {
    document.getElementById('sidebar').classList.remove('open');
    document.getElementById('drawer-backdrop').classList.add('hidden');
  }

  function openCategoryModal(editId = null) {
    state.editingCategoryId = editId;
    const modal = document.getElementById('modal-category');
    const title = document.getElementById('modal-cat-title');
    const input = document.getElementById('cat-name-input');
    const delBtn = document.getElementById('btn-delete-cat');

    if (editId) {
      const cat = state.data.categories.find(c => c.id === editId);
      if (!cat) return;
      title.textContent = '編輯科目';
      input.value = cat.name;
      state.selectedColor = cat.color;
      delBtn.classList.remove('hidden');
    } else {
      title.textContent = '新增科目';
      input.value = '';
      state.selectedColor = COLOR_VARS[state.data.categories.length % COLOR_VARS.length];
      delBtn.classList.add('hidden');
    }
    renderColorGrid();
    modal.classList.remove('hidden');
    setTimeout(() => input.focus(), 40);
  }

  function closeCategoryModal() {
    document.getElementById('modal-category').classList.add('hidden');
  }

  function renderColorGrid() {
    const grid = document.getElementById('cat-color-grid');
    grid.innerHTML = COLOR_VARS.map(color => `
      <button type="button" class="color-swatch ${state.selectedColor === color ? 'active' : ''}" data-color="${color}" style="background:${color}" aria-label="選擇顏色"></button>
    `).join('');
    grid.querySelectorAll('[data-color]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.selectedColor = btn.dataset.color;
        renderColorGrid();
      });
    });
  }

  let confirmCallback = null;
  function openConfirm(title, desc, onOk) {
    confirmCallback = onOk;
    document.getElementById('confirm-title').textContent = title;
    document.getElementById('confirm-desc').textContent = desc;
    document.getElementById('modal-confirm').classList.remove('hidden');
  }
  function closeConfirm() {
    confirmCallback = null;
    document.getElementById('modal-confirm').classList.add('hidden');
  }

  // --- Event Binding ---
  function bindEvents() {
    document.getElementById('btn-open-sidebar').addEventListener('click', openSidebar);
    document.getElementById('btn-close-sidebar').addEventListener('click', closeSidebar);
    document.getElementById('drawer-backdrop').addEventListener('click', closeSidebar);

    document.getElementById('btn-theme-toggle').addEventListener('click', () => {
      const cur = document.documentElement.getAttribute('data-theme');
      applyTheme(cur === 'dark' ? 'light' : 'dark');
    });

    document.querySelectorAll('.sidebar .nav-item[data-nav]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.activeNav = btn.dataset.nav;
        closeSidebar();
        renderAll();
      });
    });

    document.getElementById('search-input').addEventListener('input', (e) => {
      state.search = e.target.value;
      renderDocList();
    });
    document.getElementById('sort-select').addEventListener('change', (e) => {
      state.sort = e.target.value;
      renderDocList();
    });

    // New Doc Modal
    const newDocModal = document.getElementById('modal-new-doc');
    document.getElementById('btn-new-doc').addEventListener('click', () => newDocModal.classList.remove('hidden'));
    document.getElementById('close-new-doc').addEventListener('click', () => newDocModal.classList.add('hidden'));
    document.getElementById('choose-new-note').addEventListener('click', () => {
      newDocModal.classList.add('hidden');
      createNoteDoc();
    });
    document.getElementById('choose-new-pdf').addEventListener('click', () => {
      newDocModal.classList.add('hidden');
      document.getElementById('quick-pdf-input').click();
    });
    document.getElementById('quick-pdf-input').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) createPdfDocFromFile(file);
      e.target.value = '';
    });

    // Empty state shortcuts
    document.getElementById('btn-empty-add-cat').addEventListener('click', () => openCategoryModal(null));
    document.getElementById('btn-empty-upload-pdf').addEventListener('click', () => document.getElementById('quick-pdf-input').click());
    document.getElementById('btn-empty-new-note').addEventListener('click', createNoteDoc);

    // Category Modal
    document.getElementById('btn-add-category').addEventListener('click', () => openCategoryModal(null));
    document.getElementById('close-cat-modal').addEventListener('click', closeCategoryModal);
    document.getElementById('cancel-cat-modal').addEventListener('click', closeCategoryModal);
    document.getElementById('form-category').addEventListener('submit', (e) => {
      e.preventDefault();
      const name = document.getElementById('cat-name-input').value.trim();
      if (!name) return;
      if (state.editingCategoryId) {
        const cat = state.data.categories.find(c => c.id === state.editingCategoryId);
        if (cat) {
          cat.name = name;
          cat.color = state.selectedColor;
          showToast(`已更新科目「${name}」`);
        }
      } else {
        const newCat = { id: uid('cat'), name, color: state.selectedColor };
        state.data.categories.push(newCat);
        state.activeNav = newCat.id;
        showToast(`已新增科目「${name}」`);
      }
      saveMeta();
      closeCategoryModal();
      renderAll();
    });

    document.getElementById('btn-delete-cat').addEventListener('click', () => {
      const cat = state.data.categories.find(c => c.id === state.editingCategoryId);
      if (!cat) return;
      closeCategoryModal();
      openConfirm('刪除科目', `確定要刪除「${cat.name}」嗎？此科目裡的文件會保留並移至「未分類」。`, () => {
        state.data.categories = state.data.categories.filter(c => c.id !== cat.id);
        state.data.docs.forEach(d => {
          if (d.categoryId === cat.id) d.categoryId = UNCATEGORIZED_ID;
        });
        if (state.activeNav === cat.id) state.activeNav = 'all';
        saveMeta();
        renderAll();
        showToast(`已刪除科目「${cat.name}」`);
      });
    });

    // Detail Toolbar
    document.getElementById('btn-back-list').addEventListener('click', () => {
      document.getElementById('workspace').classList.remove('show-detail');
    });
    document.getElementById('mode-read').addEventListener('click', () => {
      state.mode = 'read';
      renderDetail();
    });
    document.getElementById('mode-edit').addEventListener('click', () => {
      state.mode = 'edit';
      renderDetail();
    });
    document.getElementById('btn-save-done').addEventListener('click', () => {
      state.mode = 'read';
      renderDetail();
      showToast('已儲存文件');
    });
    document.getElementById('btn-toggle-studied').addEventListener('click', () => {
      const doc = state.data.docs.find(d => d.id === state.selectedDocId);
      if (!doc) return;
      updateActiveDoc({ studied: !doc.studied });
      renderDetail();
      showToast(doc.studied ? '已標記為「已溫習」' : '已移回「待溫習」');
    });
    document.getElementById('btn-toggle-star').addEventListener('click', () => {
      const doc = state.data.docs.find(d => d.id === state.selectedDocId);
      if (!doc) return;
      updateActiveDoc({ starred: !doc.starred });
      renderDetail();
    });
    document.getElementById('btn-delete-doc').addEventListener('click', () => {
      const doc = state.data.docs.find(d => d.id === state.selectedDocId);
      if (!doc) return;
      openConfirm('刪除文件', `確定要刪除「${doc.title || '未命名文件'}」嗎？如有附加 PDF 亦會一併移除。`, async () => {
        if (doc.pdf) await idbDeletePdf(doc.id);
        state.data.docs = state.data.docs.filter(d => d.id !== doc.id);
        state.selectedDocId = null;
        saveMeta();
        document.getElementById('workspace').classList.remove('show-detail');
        renderAll();
        showToast('已刪除文件');
      });
    });

    // PDF actions
    document.getElementById('btn-open-pdf-tab').addEventListener('click', () => {
      if (state.currentPdfUrl) window.open(state.currentPdfUrl, '_blank', 'noopener');
    });
    document.getElementById('btn-download-pdf').addEventListener('click', () => {
      const doc = state.data.docs.find(d => d.id === state.selectedDocId);
      if (!state.currentPdfUrl || !doc?.pdf) return;
      const a = document.createElement('a');
      a.href = state.currentPdfUrl;
      a.download = doc.pdf.name;
      a.click();
    });

    // Editor inputs
    document.getElementById('edit-category').addEventListener('change', (e) => updateActiveDoc({ categoryId: e.target.value }));
    document.getElementById('edit-tags').addEventListener('input', (e) => {
      const tags = e.target.value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
      updateActiveDoc({ tags });
    });
    document.getElementById('edit-title').addEventListener('input', (e) => updateActiveDoc({ title: e.target.value }));
    document.getElementById('edit-content').addEventListener('input', (e) => updateActiveDoc({ content: e.target.value }));

    document.getElementById('input-pdf-file').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) attachPdfToCurrentDoc(file);
      e.target.value = '';
    });

    document.getElementById('btn-remove-pdf').addEventListener('click', async () => {
      const doc = state.data.docs.find(d => d.id === state.selectedDocId);
      if (!doc || !doc.pdf) return;
      await idbDeletePdf(doc.id);
      updateActiveDoc({ pdf: null });
      updateDropzoneUI(doc);
      showToast('已移除附加 PDF');
    });

    // Dropzone drag & drop
    const dz = document.getElementById('pdf-dropzone');
    ['dragenter', 'dragover'].forEach(ev => {
      dz.addEventListener(ev, (e) => {
        e.preventDefault();
        dz.classList.add('dragover');
      });
    });
    ['dragleave', 'drop'].forEach(ev => {
      dz.addEventListener(ev, (e) => {
        e.preventDefault();
        dz.classList.remove('dragover');
      });
    });
    dz.addEventListener('drop', (e) => {
      const file = e.dataTransfer?.files?.[0];
      if (file) attachPdfToCurrentDoc(file);
    });

    // Import Markdown/TXT
    document.getElementById('input-md-file').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const text = String(reader.result || '');
        document.getElementById('edit-content').value = text;
        const patch = { content: text };
        const titleInput = document.getElementById('edit-title');
        if (!titleInput.value.trim()) {
          const base = file.name.replace(/\.(txt|md|markdown)$/i, '');
          titleInput.value = base;
          patch.title = base;
        }
        updateActiveDoc(patch);
        showToast(`已匯入「${file.name}」`);
      };
      reader.readAsText(file);
      e.target.value = '';
    });

    // Confirm modal
    document.getElementById('cancel-confirm').addEventListener('click', closeConfirm);
    document.getElementById('ok-confirm').addEventListener('click', () => {
      if (confirmCallback) confirmCallback();
      closeConfirm();
    });

    // Backup modal
    const backupModal = document.getElementById('modal-backup');
    document.getElementById('btn-open-backup').addEventListener('click', () => backupModal.classList.remove('hidden'));
    document.getElementById('close-backup').addEventListener('click', () => backupModal.classList.add('hidden'));
    document.getElementById('btn-export-json').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(state.data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `study-hub-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('已匯出 JSON 備份檔');
    });
    document.getElementById('input-import-json').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result || ''));
          if (!Array.isArray(parsed.categories) || !Array.isArray(parsed.docs)) {
            throw new Error('bad format');
          }
          state.data = parsed;
          state.activeNav = 'all';
          state.selectedDocId = parsed.docs[0]?.id || null;
          saveMeta();
          backupModal.classList.add('hidden');
          renderAll();
          showToast('已還原科目與筆記');
        } catch (_) {
          showToast('匯入失敗：JSON 格式不正確');
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    });

    // Close modals on backdrop click
    [newDocModal, document.getElementById('modal-category'), document.getElementById('modal-confirm'), backupModal].forEach(m => {
      m.addEventListener('click', (e) => {
        if (e.target === m) m.classList.add('hidden');
      });
    });
  }

  // --- Boot ---
  async function init() {
    initTheme();
    state.db = await openDB();
    if (!state.db) {
      document.getElementById('storage-status').textContent = '目前瀏覽器不支援 PDF 儲存';
    }
    loadMeta();
    bindEvents();
    if (window.innerWidth > 720 && state.data.docs.length > 0) {
      state.selectedDocId = state.data.docs[0].id;
    }
    renderAll();
  }

  init();
})();
