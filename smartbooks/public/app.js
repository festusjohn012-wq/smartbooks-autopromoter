/* SmartBooks AutoPromoter — frontend */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const state = {
  user: null,
  settings: null,
  books: [],
  dashboard: null,
  calMonth: new Date(),
  view: 'dashboard',
};

/* ------------------------------------------------------------------ utils */

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmt(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });
}

function fmtDay(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

function rel(ts) {
  if (!ts) return '';
  const diff = ts - Date.now();
  const abs = Math.abs(diff);
  const mins = Math.round(abs / 60000);
  const unit = mins < 60 ? `${mins} min` : mins < 1440 ? `${Math.round(mins / 60)} h` : `${Math.round(mins / 1440)} d`;
  return diff >= 0 ? `in ${unit}` : `${unit} ago`;
}

function toast(msg, kind = '') {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast show ${kind}`;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.className = 'toast'), 4200);
}

async function api(path, opts = {}) {
  const res = await fetch(`/api${path}`, {
    credentials: 'same-origin',
    ...opts,
    headers: opts.body instanceof FormData ? opts.headers : { 'content-type': 'application/json', ...(opts.headers || {}) },
  });
  let data = null;
  try { data = await res.json(); } catch { data = {}; }
  if (!res.ok) {
    const err = new Error(data?.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

/* ------------------------------------------------------------------ modal */

function openModal({ title, body, footer, onMount }) {
  const root = $('#modalRoot');
  root.innerHTML = `
    <div class="modal-backdrop">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-head"><h3>${esc(title)}</h3><button class="x-btn" data-close>✕</button></div>
        <div class="modal-body">${body}</div>
        ${footer ? `<div class="modal-foot">${footer}</div>` : ''}
      </div>
    </div>`;
  const close = () => (root.innerHTML = '');
  root.querySelector('[data-close]').onclick = close;
  root.querySelector('.modal-backdrop').addEventListener('click', (e) => {
    if (e.target.classList.contains('modal-backdrop')) close();
  });
  if (onMount) onMount(root, close);
  return close;
}

function confirmModal(title, message, confirmLabel = 'Confirm') {
  return new Promise((resolve) => {
    const close = openModal({
      title,
      body: `<p class="muted">${esc(message)}</p>`,
      footer: `<button class="btn btn-ghost" data-no>Cancel</button><button class="btn btn-coral" data-yes>${esc(confirmLabel)}</button>`,
      onMount(root, closeFn) {
        root.querySelector('[data-no]').onclick = () => { closeFn(); resolve(false); };
        root.querySelector('[data-yes]').onclick = () => { closeFn(); resolve(true); };
      },
    });
    void close;
  });
}

/* ------------------------------------------------------------------ auth */

async function bootAuth() {
  const { needsSetup } = await api('/setup-status');
  $('#authTitle').textContent = needsSetup ? 'Create your account' : 'Welcome back';
  $('#authSub').textContent = needsSetup
    ? 'One account, one dashboard. Takes 20 seconds.'
    : 'Sign in to your promotion dashboard.';
  $('#authSubmit').textContent = needsSetup ? 'Create account' : 'Sign in';
  $('#authForm').dataset.mode = needsSetup ? 'setup' : 'login';
  $('#authScreen').classList.remove('hidden');
  $('#app').classList.add('hidden');

  $('#authForm').onsubmit = async (e) => {
    e.preventDefault();
    const form = new FormData(e.target);
    const mode = e.target.dataset.mode;
    $('#authError').textContent = '';
    $('#authSubmit').disabled = true;
    try {
      await api(`/${mode}`, {
        method: 'POST',
        body: JSON.stringify({ email: form.get('email'), password: form.get('password') }),
      });
      await bootApp();
    } catch (err) {
      $('#authError').textContent = err.message;
    } finally {
      $('#authSubmit').disabled = false;
    }
  };
}

/* ------------------------------------------------------------------ shell */

async function bootApp() {
  try {
    const me = await api('/me');
    state.user = me.user;
  } catch {
    return bootAuth();
  }
  $('#authScreen').classList.add('hidden');
  $('#app').classList.remove('hidden');

  $('#logoutBtn').onclick = async () => {
    await api('/logout', { method: 'POST' });
    location.reload();
  };
  $('#newBookBtn').onclick = () => bookFormModal();
  $('#autoSwitch').onclick = toggleAuto;

  window.addEventListener('hashchange', route);
  route();

  const params = new URLSearchParams(location.search);
  const fb = params.get('fb');
  if (fb) {
    history.replaceState({}, '', location.pathname + '#settings');
    const map = {
      connected: ['Facebook Page connected 🎉', 'ok'],
      choose_page: ['Choose which Page to publish to.', ''],
      denied: ['Facebook connection cancelled.', 'err'],
      state_mismatch: ['Security check failed. Please try connecting again.', 'err'],
    };
    const [msg, kind] = map[fb] || [`Facebook error: ${fb}`, 'err'];
    setTimeout(() => toast(msg, kind), 400);
  }
}

function route() {
  const view = (location.hash || '#dashboard').slice(1).split('?')[0];
  state.view = ['dashboard', 'books', 'calendar', 'history', 'settings'].includes(view) ? view : 'dashboard';
  $$('.nav a, .bottomnav a').forEach((a) => a.classList.toggle('active', a.dataset.view === state.view));
  render();
}

const TITLES = {
  dashboard: ['Dashboard', 'Your promotion engine at a glance.'],
  books: ['My Books', 'Upload once — promote forever.'],
  calendar: ['Promotion Calendar', 'Everything scheduled, published and failed.'],
  history: ['Post History', 'Every post we sent to your Facebook Page.'],
  settings: ['Settings', 'Facebook, AI and scheduling preferences.'],
};

async function render() {
  const [title, sub] = TITLES[state.view];
  $('#pageTitle').textContent = title;
  $('#pageSub').textContent = sub;
  const view = $('#view');
  view.innerHTML = `<div class="skeleton" style="height:120px"></div>`;
  try {
    if (state.view === 'dashboard') await renderDashboard(view);
    if (state.view === 'books') await renderBooks(view);
    if (state.view === 'calendar') await renderCalendar(view);
    if (state.view === 'history') await renderHistory(view);
    if (state.view === 'settings') await renderSettings(view);
  } catch (err) {
    view.innerHTML = `<div class="card"><p class="muted">Could not load this page: ${esc(err.message)}</p></div>`;
  }
}

function setAutoUI(on) {
  $('#autoSwitch').setAttribute('aria-checked', on ? 'true' : 'false');
  const chip = $('#autoChip');
  chip.className = `auto-chip ${on ? '' : 'off'}`;
  chip.textContent = on ? 'Auto promotion is ON' : 'Auto promotion is OFF';
}

async function toggleAuto() {
  const on = $('#autoSwitch').getAttribute('aria-checked') !== 'true';
  try {
    const { settings } = await api('/settings', { method: 'PUT', body: JSON.stringify({ auto_promote: on }) });
    state.settings = settings;
    setAutoUI(settings.auto_promote);
    toast(on ? 'Automatic promotion turned on 🚀' : 'Automatic promotion paused.', on ? 'ok' : '');
    render();
  } catch (err) {
    toast(err.message, 'err');
  }
}

/* -------------------------------------------------------------- dashboard */

async function renderDashboard(view) {
  const d = await api('/dashboard');
  state.dashboard = d;
  state.settings = d.settings;
  setAutoUI(d.settings.auto_promote);

  const s = d.stats;
  const next = d.next_post;

  view.innerHTML = `
    <div class="stat-grid">
      <div class="stat blue"><div class="stat-ico">📚</div><div class="stat-val">${s.total_books}</div><div class="stat-label">Books uploaded</div></div>
      <div class="stat turq"><div class="stat-ico">🚀</div><div class="stat-val">${s.active_books}</div><div class="stat-label">Books being promoted</div></div>
      <div class="stat green"><div class="stat-ico">✅</div><div class="stat-val">${s.published}</div><div class="stat-label">Posts published</div></div>
      <div class="stat yellow"><div class="stat-ico">⏰</div><div class="stat-val">${s.upcoming}</div><div class="stat-label">Upcoming posts</div></div>
      <div class="stat coral"><div class="stat-ico">⚠️</div><div class="stat-val">${s.failed}</div><div class="stat-label">Failed posts</div></div>
    </div>

    <div class="hero">
      <div class="hero-row" style="justify-content:space-between">
        <div>
          <h2>${d.settings.auto_promote ? 'Automatic promotion is running' : 'Automatic promotion is paused'}</h2>
          <p class="hero-meta">${d.settings.auto_promote
            ? 'Your queue is live in the cloud. Posts publish even when your phone is off.'
            : 'Turn the switch on to start publishing on your schedule.'}</p>
        </div>
        <span class="pill">${d.settings.auto_promote ? '● Live' : '○ Paused'}</span>
      </div>
      <div class="hero-row">
        <div style="flex:1;min-width:200px">
          <div class="hero-meta">Next scheduled publication</div>
          <div class="hero-time">${next ? fmt(next.scheduled_for) : 'Nothing scheduled'}</div>
          <div class="hero-meta">${next ? `${esc(next.book_title)} · ${rel(next.scheduled_for)}` : 'Add a book and turn on auto promotion.'}</div>
        </div>
        <div style="display:flex;gap:10px;flex-wrap:wrap">
          <button class="btn btn-ghost" id="goCal">View calendar</button>
          <button class="btn btn-coral" id="goAdd">Add a book</button>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-head"><h3>Recently promoted</h3><span class="link" id="goHistory">See all →</span></div>
      ${d.recent.length ? `<div class="row-list">${d.recent.map(postRow).join('')}</div>` : emptyBlock('🕘', 'No posts yet', 'Once a scheduled post is published it will appear here.')}
    </div>

    <div class="card">
      <div class="card-head"><h3>Your books</h3><span class="link" id="goBooks">Manage →</span></div>
      ${d.books.length ? `<div class="row-list">${d.books.map(bookRow).join('')}</div>` : emptyBlock('📚', 'No books yet', 'Upload your first book to start promoting it.')}
    </div>
  `;

  $('#goCal').onclick = () => (location.hash = '#calendar');
  $('#goAdd').onclick = () => bookFormModal();
  $('#goHistory').onclick = () => (location.hash = '#history');
  $('#goBooks').onclick = () => (location.hash = '#books');
}

function postRow(p) {
  const tone = p.status === 'published' ? 'green' : p.status === 'failed' ? 'coral' : 'blue';
  return `<div class="row">
    <div class="thumb" style="background:${tone === 'green' ? 'linear-gradient(135deg,#2fbf71,#12c2b4)' : tone === 'coral' ? 'linear-gradient(135deg,#ff6b4a,#ffc93c)' : 'linear-gradient(135deg,#1b4de4,#12c2b4)'}">${p.status === 'published' ? '✓' : p.status === 'failed' ? '!' : '⏰'}</div>
    <div class="row-main">
      <div class="row-title">${esc(p.book_title)}</div>
      <div class="row-sub">${p.status === 'published' ? `Published ${fmt(p.published_at)}` : p.status === 'failed' ? `Failed · ${esc(p.error || '')}` : `Scheduled ${fmt(p.scheduled_for)}`}</div>
    </div>
    <span class="pill ${p.status}">${p.status}</span>
  </div>`;
}

function bookRow(b) {
  return `<div class="row">
    ${b.cover_url ? `<img class="thumb" src="${esc(b.cover_url)}" alt="" />` : `<div class="thumb">${esc((b.title || '?').slice(0, 1).toUpperCase())}</div>`}
    <div class="row-main">
      <div class="row-title">${esc(b.title)}</div>
      <div class="row-sub">${b.promote_count} post${b.promote_count === 1 ? '' : 's'} · ${b.last_promoted_at ? `last ${rel(b.last_promoted_at)}` : 'never promoted'}</div>
    </div>
    <span class="pill ${b.status}">${b.status}</span>
  </div>`;
}

function emptyBlock(emoji, title, text) {
  return `<div class="empty"><div class="emoji">${emoji}</div><h3>${esc(title)}</h3><p>${esc(text)}</p></div>`;
}

/* ------------------------------------------------------------------ books */

async function renderBooks(view) {
  const { books } = await api('/books');
  state.books = books;

  view.innerHTML = `
    <div class="card-head" style="margin:0">
      <p class="muted">${books.length} book${books.length === 1 ? '' : 's'} · ${books.filter((b) => b.status === 'active').length} active</p>
      <button class="btn btn-primary btn-sm" id="addBook">+ Add book</button>
    </div>
    ${books.length
      ? `<div class="book-grid">${books.map(bookCard).join('')}</div>`
      : `<div class="card">${emptyBlock('📚', 'Your shelf is empty', 'Add your first book with a cover, description and Amazon link. SmartBooks will handle the rest.')}</div>`}
  `;

  $('#addBook').onclick = () => bookFormModal();

  $$('[data-act]', view).forEach((btn) => {
    btn.onclick = () => {
      const id = btn.dataset.id;
      const act = btn.dataset.act;
      if (act === 'edit') bookFormModal(books.find((b) => b.id === id));
      if (act === 'delete') deleteBook(id);
      if (act === 'toggle') toggleBook(id, btn.dataset.status);
      if (act === 'promote') promoteNow(id, btn);
      if (act === 'preview') previewCaption(id);
    };
  });
}

function bookCard(b) {
  return `<div class="book-card">
    <div class="book-cover">
      ${b.cover_url
        ? `<img src="${esc(b.cover_url)}" alt="${esc(b.title)} cover" loading="lazy" />`
        : `<div class="cover-fallback">${esc(b.title)}</div>`}
      <span class="badge pill ${b.status}">${b.status}</span>
    </div>
    <div class="book-body">
      <h4>${esc(b.title)}</h4>
      <p class="desc">${esc(b.description)}</p>
      <div class="book-meta">
        <span>${b.promote_count} post${b.promote_count === 1 ? '' : 's'}</span>
        <span>${b.last_promoted_at ? `last ${rel(b.last_promoted_at)}` : 'not promoted yet'}</span>
      </div>
    </div>
    <div class="book-actions">
      <button class="btn btn-primary btn-sm" data-act="promote" data-id="${b.id}">Promote now</button>
      <button class="btn btn-ghost btn-sm" data-act="toggle" data-id="${b.id}" data-status="${b.status}">${b.status === 'active' ? 'Pause' : 'Resume'}</button>
      <button class="btn btn-outline btn-sm" data-act="preview" data-id="${b.id}">Preview</button>
      <button class="btn btn-outline btn-sm" data-act="edit" data-id="${b.id}">Edit</button>
      <button class="btn btn-danger btn-sm" data-act="delete" data-id="${b.id}">Delete</button>
    </div>
  </div>`;
}

function bookFormModal(book = null) {
  const isEdit = Boolean(book);
  openModal({
    title: isEdit ? 'Edit book' : 'Add a book',
    body: `
      <form id="bookForm" class="form-grid">
        <label class="field"><span>Book cover image</span>
          <input type="file" name="cover" accept="image/png,image/jpeg,image/webp" />
          <span class="hint">JPG, PNG or WEBP · up to 8 MB. Used as the Facebook post image.</span>
        </label>
        <label class="field"><span>Book title *</span>
          <input name="title" required maxlength="200" value="${esc(book?.title || '')}" placeholder="e.g. The Quiet Entrepreneur" />
        </label>
        <label class="field"><span>Book description *</span>
          <textarea name="description" required minlength="20" maxlength="4000" placeholder="What is the book about? This is the only material the AI is allowed to use.">${esc(book?.description || '')}</textarea>
          <span class="hint">The AI will never invent details beyond what you write here.</span>
        </label>
        <div class="form-2">
          <label class="field"><span>Target audience</span>
            <input name="audience" maxlength="300" value="${esc(book?.audience || '')}" placeholder="e.g. first-time freelancers" />
          </label>
          <label class="field"><span>Category</span>
            <input name="category" maxlength="120" value="${esc(book?.category || '')}" placeholder="e.g. Business" />
          </label>
        </div>
        <label class="field"><span>Amazon purchase link *</span>
          <input name="amazon_url" type="url" required value="${esc(book?.amazon_url || '')}" placeholder="https://www.amazon.com/dp/..." />
        </label>
      </form>`,
    footer: `<button class="btn btn-ghost" data-cancel>Cancel</button><button class="btn btn-primary" id="saveBook">${isEdit ? 'Save changes' : 'Add book'}</button>`,
    onMount(root, close) {
      root.querySelector('[data-cancel]').onclick = close;
      root.querySelector('#saveBook').onclick = async () => {
        const form = root.querySelector('#bookForm');
        if (!form.reportValidity()) return;
        const fd = new FormData(form);
        if (!fd.get('cover')?.size) fd.delete('cover');
        const btn = root.querySelector('#saveBook');
        btn.disabled = true;
        btn.textContent = 'Saving…';
        try {
          if (isEdit) {
            await api(`/books/${book.id}`, { method: 'PUT', body: fd });
          } else {
            await api('/books', { method: 'POST', body: fd });
          }
          close();
          toast(isEdit ? 'Book updated.' : 'Book added 🎉', 'ok');
          render();
        } catch (err) {
          toast(err.message, 'err');
          btn.disabled = false;
          btn.textContent = isEdit ? 'Save changes' : 'Add book';
        }
      };
    },
  });
}

async function deleteBook(id) {
  const ok = await confirmModal('Delete this book?', 'Its scheduled posts will be cancelled. Published history is kept.', 'Delete');
  if (!ok) return;
  try {
    await api(`/books/${id}`, { method: 'DELETE' });
    toast('Book deleted.', 'ok');
    render();
  } catch (err) { toast(err.message, 'err'); }
}

async function toggleBook(id, status) {
  const next = status === 'active' ? 'paused' : 'active';
  try {
    await api(`/books/${id}/status`, { method: 'POST', body: JSON.stringify({ status: next }) });
    toast(next === 'paused' ? 'Book paused.' : 'Book resumed.', 'ok');
    render();
  } catch (err) { toast(err.message, 'err'); }
}

async function promoteNow(id, btn) {
  btn.disabled = true;
  const original = btn.textContent;
  btn.textContent = 'Publishing…';
  try {
    const res = await api(`/books/${id}/promote-now`, { method: 'POST' });
    toast('Published to your Facebook Page ✅', 'ok');
    showPostModal(res.post);
    render();
  } catch (err) {
    toast(err.message, 'err');
    if (err.data?.post) showPostModal(err.data.post);
  } finally {
    btn.disabled = false;
    btn.textContent = original;
  }
}

async function previewCaption(id) {
  const close = openModal({
    title: 'AI caption preview',
    body: `<div class="skeleton" style="height:140px"></div>`,
    footer: `<button class="btn btn-ghost" data-close2>Close</button>`,
    onMount(root, closeFn) {
      root.querySelector('[data-close2]').onclick = closeFn;
    },
  });
  try {
    const res = await api('/ai/preview', { method: 'POST', body: JSON.stringify({ bookId: id }) });
    const body = document.querySelector('.modal-body');
    if (!body) return;
    body.innerHTML = `
      <div class="post-foot"><span class="pill scheduled">${esc(res.angle)}</span><span>${res.source === 'ai' ? 'Generated by AI' : 'Template fallback'}</span></div>
      <div class="post-caption">${esc(res.caption)}</div>
      ${res.warning ? `<div class="post-error">${esc(res.warning)}</div>` : ''}
      <p class="muted" style="font-size:12px">Previews are not published. Every scheduled post gets a freshly generated caption.</p>`;
  } catch (err) {
    const body = document.querySelector('.modal-body');
    if (body) body.innerHTML = `<div class="post-error">${esc(err.message)}</div>`;
  }
  void close;
}

function showPostModal(post) {
  openModal({
    title: post.status === 'published' ? 'Published ✅' : 'Publishing failed',
    body: `
      <div class="post-foot"><span class="pill ${post.status}">${post.status}</span><span>${esc(post.book_title)}</span></div>
      ${post.status === 'failed' ? `<div class="post-error">${esc(post.error || 'Facebook rejected this post.')}</div>` : ''}
      <div class="post-caption">${esc(post.caption || '')}</div>`,
    footer: `<button class="btn btn-ghost" data-close3>Close</button>`,
    onMount(root, close) { root.querySelector('[data-close3]').onclick = close; },
  });
}

/* --------------------------------------------------------------- calendar */

async function renderCalendar(view) {
  const base = state.calMonth;
  const first = new Date(base.getFullYear(), base.getMonth(), 1);
  const last = new Date(base.getFullYear(), base.getMonth() + 1, 0, 23, 59, 59);
  const { posts } = await api(`/posts?from=${first.getTime()}&to=${last.getTime()}&limit=300`);

  const byDay = {};
  for (const p of posts) {
    const d = new Date(p.scheduled_for).toDateString();
    (byDay[d] ||= []).push(p);
  }

  const startPad = first.getDay();
  const daysInMonth = last.getDate();
  const cells = [];
  for (let i = 0; i < startPad; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(new Date(base.getFullYear(), base.getMonth(), d));
  while (cells.length % 7) cells.push(null);

  const today = new Date().toDateString();

  view.innerHTML = `
    <div class="card">
      <div class="cal-head">
        <div style="display:flex;align-items:center;gap:10px">
          <button class="btn btn-ghost btn-sm" id="prevM">←</button>
          <h3 style="min-width:170px;text-align:center">${first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h3>
          <button class="btn btn-ghost btn-sm" id="nextM">→</button>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <span class="pill scheduled">scheduled</span>
          <span class="pill published">published</span>
          <span class="pill failed">failed</span>
        </div>
      </div>
      <div class="cal-grid">
        ${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => `<div class="cal-dow">${d}</div>`).join('')}
        ${cells.map((d) => {
          if (!d) return `<div class="cal-day out"></div>`;
          const key = d.toDateString();
          const evs = byDay[key] || [];
          const cls = evs.length ? `has-ev ${evs.some((e) => e.status === 'failed') ? 'failed' : evs.some((e) => e.status === 'published') ? 'published' : 'scheduled'}` : '';
          return `<div class="cal-day ${key === today ? 'today' : ''} ${cls}">
            <div class="dnum">${d.getDate()}</div>
            ${evs.slice(0, 3).map((e) => `<button class="cal-ev ${e.status}" data-post="${e.id}" title="${esc(e.book_title)}">${esc(e.book_title)}</button>`).join('')}
            ${evs.length > 3 ? `<div class="dnum" style="color:var(--muted)">+${evs.length - 3} more</div>` : ''}
          </div>`;
        }).join('')}
      </div>
    </div>
    <div class="card">
      <div class="card-head"><h3>Upcoming in this month</h3></div>
      ${posts.filter((p) => p.status === 'scheduled').length
        ? `<div class="row-list">${posts.filter((p) => p.status === 'scheduled').sort((a, b) => a.scheduled_for - b.scheduled_for).map((p) => `
            <div class="row">
              <div class="thumb">⏰</div>
              <div class="row-main">
                <div class="row-title">${esc(p.book_title)}</div>
                <div class="row-sub">${fmt(p.scheduled_for)} · ${rel(p.scheduled_for)}</div>
              </div>
              <button class="btn btn-danger btn-sm" data-cancel-post="${p.id}">Cancel</button>
            </div>`).join('')}</div>`
        : emptyBlock('🗓', 'Nothing scheduled this month', 'Turn on auto promotion or add more books to fill the calendar.')}
    </div>`;

  $('#prevM').onclick = () => { state.calMonth = new Date(base.getFullYear(), base.getMonth() - 1, 1); render(); };
  $('#nextM').onclick = () => { state.calMonth = new Date(base.getFullYear(), base.getMonth() + 1, 1); render(); };

  $$('[data-post]', view).forEach((b) => {
    b.onclick = () => {
      const p = posts.find((x) => x.id === b.dataset.post);
      if (p) showPostModal(p);
    };
  });
  $$('[data-cancel-post]', view).forEach((b) => {
    b.onclick = async () => {
      try {
        await api(`/posts/${b.dataset.cancelPost}/cancel`, { method: 'POST' });
        toast('Scheduled post cancelled.', 'ok');
        render();
      } catch (err) { toast(err.message, 'err'); }
    };
  });
}

/* ---------------------------------------------------------------- history */

async function renderHistory(view) {
  const { posts } = await api('/posts?status=all&limit=200');
  const done = posts.filter((p) => ['published', 'failed', 'cancelled'].includes(p.status));

  view.innerHTML = `
    <div class="card-head" style="margin:0">
      <p class="muted">${done.filter((p) => p.status === 'published').length} published · ${done.filter((p) => p.status === 'failed').length} failed</p>
    </div>
    ${done.length
      ? done.map((p) => `
        <div class="post-card">
          <div class="post-top">
            <h4>${esc(p.book_title)}</h4>
            <span class="pill ${p.status}">${p.status}</span>
          </div>
          ${p.caption ? `<div class="post-caption clamp">${esc(p.caption)}</div>` : `<p class="muted">No caption stored.</p>`}
          ${p.error ? `<div class="post-error">${esc(p.error)}</div>` : ''}
          <div class="post-foot">
            <span>${p.published_at ? `Published ${fmt(p.published_at)}` : `Scheduled ${fmt(p.scheduled_for)}`}</span>
            ${p.angle ? `<span class="pill">${esc(p.angle)}</span>` : ''}
            ${p.caption ? `<button class="btn btn-ghost btn-sm" data-expand="${p.id}">Read full</button>` : ''}
          </div>
        </div>`).join('')
      : `<div class="card">${emptyBlock('🕘', 'No history yet', 'Published and failed posts will be listed here with their full captions.')}</div>`}
  `;

  $$('[data-expand]', view).forEach((b) => {
    b.onclick = () => {
      const p = done.find((x) => x.id === b.dataset.expand);
      if (p) showPostModal(p);
    };
  });
}

/* --------------------------------------------------------------- settings */

const TZ_OPTIONS = [
  ['-480', 'UTC−8 (Pacific)'], ['-420', 'UTC−7 (Mountain)'], ['-360', 'UTC−6 (Central)'],
  ['-300', 'UTC−5 (Eastern)'], ['0', 'UTC+0 (London)'], ['60', 'UTC+1 (Lagos / Paris)'],
  ['120', 'UTC+2 (Cairo / Johannesburg)'], ['180', 'UTC+3 (Nairobi)'], ['240', 'UTC+4 (Dubai)'],
  ['330', 'UTC+5:30 (India)'], ['480', 'UTC+8 (Singapore)'], ['540', 'UTC+9 (Tokyo)'],
  ['600', 'UTC+10 (Sydney)'],
];

async function renderSettings(view) {
  const { settings } = await api('/settings');
  state.settings = settings;
  setAutoUI(settings.auto_promote);

  const hours = settings.posting_hours.split(',').map(Number);
  const days = settings.posting_days.split(',').map(Number);

  view.innerHTML = `
    <div class="card">
      <div class="card-head"><h3>Facebook Page</h3>
        ${settings.fb_connected ? `<span class="pill published">connected</span>` : `<span class="pill failed">not connected</span>`}
      </div>
      ${settings.fb_connected
        ? `<div class="row" style="margin-bottom:14px">
             <div class="thumb" style="background:linear-gradient(135deg,#1877f2,#12c2b4)">f</div>
             <div class="row-main">
               <div class="row-title">${esc(settings.fb_page_name || 'Facebook Page')}</div>
               <div class="row-sub">Page ID ${esc(settings.fb_page_id)}</div>
             </div>
           </div>
           ${settings.fb_needs_reconnect ? `<div class="post-error" style="margin-bottom:14px">Facebook permissions expired. Reconnect to resume publishing.</div>` : ''}
           <div style="display:flex;gap:10px;flex-wrap:wrap">
             <button class="btn btn-primary btn-sm" id="fbConnect">Reconnect</button>
             <button class="btn btn-danger btn-sm" id="fbDisconnect">Disconnect</button>
           </div>`
        : `<p class="muted" style="margin-bottom:14px">Connect the Facebook Page you manage. SmartBooks publishes with the official Meta Graph API using <code>pages_manage_posts</code>.</p>
           <button class="btn btn-primary" id="fbConnect">Connect Facebook Page</button>`}
      <div id="fbPages" style="margin-top:14px"></div>
    </div>

    <div class="card">
      <div class="card-head"><h3>Automatic promotion</h3></div>
      <div class="form-grid">
        <div class="auto-toggle" style="justify-self:start">
          <span class="auto-label">Run the scheduler</span>
          <button class="switch" id="setAuto" role="switch" aria-checked="${settings.auto_promote}"><span></span></button>
        </div>
        <div class="form-2">
          <label class="field"><span>Interval between posts (hours)</span>
            <input type="number" id="interval" min="1" max="720" value="${settings.interval_hours}" />
            <span class="hint">Minimum gap before the next book is promoted.</span>
          </label>
          <label class="field"><span>Your timezone</span>
            <select id="tz">${TZ_OPTIONS.map(([v, l]) => `<option value="${v}" ${Number(v) === settings.timezone_offset ? 'selected' : ''}>${l}</option>`).join('')}</select>
          </label>
        </div>
        <div class="field"><span>Preferred posting hours</span>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            ${Array.from({ length: 24 }, (_, h) => `<button class="btn btn-sm ${hours.includes(h) ? 'btn-primary' : 'btn-ghost'}" data-hour="${h}">${String(h).padStart(2, '0')}</button>`).join('')}
          </div>
          <span class="hint">Click the hours you want posts to go out.</span>
        </div>
        <div class="field"><span>Days of the week</span>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            ${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, i) => `<button class="btn btn-sm ${days.includes(i) ? 'btn-primary' : 'btn-ghost'}" data-day="${i}">${d}</button>`).join('')}
          </div>
        </div>
        <label class="field"><span>AI model</span>
          <select id="model">
            ${[
              ['@cf/meta/llama-3.3-70b-instruct-fp8-fast', 'Llama 3.3 70B (best quality)'],
              ['@cf/meta/llama-3.1-8b-instruct', 'Llama 3.1 8B (fastest / cheapest)'],
            ].map(([v, l]) => `<option value="${v}" ${settings.ai_model === v ? 'selected' : ''}>${l}</option>`).join('')}
          </select>
          <span class="hint">Runs on Cloudflare Workers AI — no API key needed.</span>
        </label>
        <div style="display:flex;gap:10px;flex-wrap:wrap">
          <button class="btn btn-primary" id="saveSettings">Save settings</button>
          <button class="btn btn-ghost" id="previewSchedule">Preview next 5 slots</button>
        </div>
        <div id="slotPreview"></div>
      </div>
    </div>

    <div class="card">
      <div class="card-head"><h3>How it runs</h3></div>
      <p class="muted" style="font-size:13.5px;line-height:1.7">
        A Cloudflare Cron Trigger wakes the scheduler every 5 minutes. It picks the next due slot,
        generates a fresh caption, publishes to your Page, records the result and queues the next post.
        Nothing depends on your phone, browser or laptop being on.
      </p>
    </div>
  `;

  let pickedHours = new Set(hours);
  let pickedDays = new Set(days);

  $$('[data-hour]', view).forEach((b) => {
    b.onclick = () => {
      const h = Number(b.dataset.hour);
      pickedHours.has(h) ? pickedHours.delete(h) : pickedHours.add(h);
      b.className = `btn btn-sm ${pickedHours.has(h) ? 'btn-primary' : 'btn-ghost'}`;
    };
  });
  $$('[data-day]', view).forEach((b) => {
    b.onclick = () => {
      const d = Number(b.dataset.day);
      pickedDays.has(d) ? pickedDays.delete(d) : pickedDays.add(d);
      b.className = `btn btn-sm ${pickedDays.has(d) ? 'btn-primary' : 'btn-ghost'}`;
    };
  });

  $('#setAuto').onclick = async () => {
    const on = $('#setAuto').getAttribute('aria-checked') !== 'true';
    try {
      const res = await api('/settings', { method: 'PUT', body: JSON.stringify({ auto_promote: on }) });
      $('#setAuto').setAttribute('aria-checked', String(res.settings.auto_promote));
      setAutoUI(res.settings.auto_promote);
      toast(on ? 'Scheduler is live 🚀' : 'Scheduler paused.', on ? 'ok' : '');
    } catch (err) { toast(err.message, 'err'); }
  };

  $('#saveSettings').onclick = async () => {
    if (!pickedHours.size) return toast('Pick at least one posting hour.', 'err');
    if (!pickedDays.size) return toast('Pick at least one day.', 'err');
    try {
      const res = await api('/settings', {
        method: 'PUT',
        body: JSON.stringify({
          interval_hours: Number($('#interval').value),
          timezone_offset: Number($('#tz').value),
          posting_hours: [...pickedHours].join(','),
          posting_days: [...pickedDays].join(','),
          ai_model: $('#model').value,
        }),
      });
      state.settings = res.settings;
      toast('Settings saved. Queue rebuilt.', 'ok');
      render();
    } catch (err) { toast(err.message, 'err'); }
  };

  $('#previewSchedule').onclick = async () => {
    try {
      const { slots } = await api('/schedule/preview');
      $('#slotPreview').innerHTML = slots.length
        ? `<div class="row-list">${slots.map((s) => `<div class="row"><div class="thumb">⏰</div><div class="row-main"><div class="row-title">${fmt(s)}</div><div class="row-sub">${rel(s)}</div></div></div>`).join('')}</div>`
        : `<p class="muted">No slots match your current settings.</p>`;
    } catch (err) { toast(err.message, 'err'); }
  };

  const connectBtn = $('#fbConnect');
  if (connectBtn) {
    connectBtn.onclick = async () => {
      try {
        const { url } = await api('/fb/start');
        location.href = url;
      } catch (err) { toast(err.message, 'err'); }
    };
  }
  const disc = $('#fbDisconnect');
  if (disc) {
    disc.onclick = async () => {
      const ok = await confirmModal('Disconnect Facebook?', 'Automatic promotion will be turned off and queued posts cancelled.', 'Disconnect');
      if (!ok) return;
      await api('/fb/disconnect', { method: 'POST' });
      toast('Facebook disconnected.', 'ok');
      render();
    };
  }

  // If we came back from OAuth with several Pages, let the user choose.
  if (!settings.fb_connected) {
    try {
      const { pages } = await api('/fb/pages');
      if (pages?.length) {
        $('#fbPages').innerHTML = `
          <p class="muted" style="margin-bottom:10px">Choose the Page to publish to:</p>
          <div class="row-list">${pages.map((p) => `
            <div class="row">
              <div class="thumb" style="background:linear-gradient(135deg,#1877f2,#12c2b4)">f</div>
              <div class="row-main"><div class="row-title">${esc(p.name)}</div><div class="row-sub">${esc(p.id)}</div></div>
              <button class="btn btn-primary btn-sm" data-page="${esc(p.id)}">Use this Page</button>
            </div>`).join('')}</div>`;
        $$('[data-page]', view).forEach((b) => {
          b.onclick = async () => {
            try {
              await api('/fb/select-page', { method: 'POST', body: JSON.stringify({ pageId: b.dataset.page }) });
              toast('Facebook Page connected 🎉', 'ok');
              render();
            } catch (err) { toast(err.message, 'err'); }
          };
        });
      }
    } catch {
      /* no pending OAuth session — nothing to show */
    }
  }
}

/* ------------------------------------------------------------------- init */

bootApp().catch(() => bootAuth());
