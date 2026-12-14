'use strict';

/* ==========================================================================
   Listo — client
   A small single-page app. All data lives on the server; this file only
   renders it. Routes (hash based): #/login  #/signup  #/  #/lists/:id
   ========================================================================== */

const state = {
  user: null,
  lists: [],
  listsLoaded: false,
  current: null, // { list, items }
  filter: 'all', // all | open | done
  editingTitle: false,
  editingItemId: null,
};

const $app = document.getElementById('app');

/* ---------- Helpers ------------------------------------------------------ */

/** Tiny DOM builder. Text children are always inserted as text (no XSS). */
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value == null || value === false) continue;
    if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'class') el.className = value;
    else if (key === 'value' || key === 'checked') el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el;
}

const ICONS = {
  edit: '<path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/>',
  trash: '<path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="M6 7l1 13h10l1-13"/><path d="M9 7V4h6v3"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 019.5 4 8 8 0 1020 14.5z"/>',
  back: '<path d="M15 18l-6-6 6-6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
};

function icon(name) {
  const span = document.createElement('span');
  span.className = 'icon';
  span.setAttribute('aria-hidden', 'true');
  // Static, trusted markup from the ICONS table above.
  span.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
  return span;
}

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function api(method, url, body) {
  const options = { method, headers: { Accept: 'application/json' }, credentials: 'same-origin' };
  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(`/api${url}`, options);
  } catch {
    throw new ApiError('Could not reach the server. Check your connection and try again.', 0);
  }
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (res.status === 401 && !url.startsWith('/auth/')) {
    // Session ended (expired or logged out elsewhere): back to login.
    resetState();
    go('#/login');
    throw new ApiError('Your session has ended. Please log in again.', 401);
  }
  if (!res.ok) throw new ApiError(data?.error || 'Something went wrong. Please try again.', res.status);
  return data;
}

let toastTimer;
function toast(message, kind = 'info') {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.dataset.kind = kind;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 4000);
}

function showError(err) {
  if (err?.status === 401) return; // already redirected
  toast(err?.message || 'Something went wrong.', 'error');
}

function confirmDialog({ title, message, confirmLabel = 'Delete' }) {
  const dialog = document.getElementById('confirm');
  document.getElementById('confirm-title').textContent = title;
  document.getElementById('confirm-message').textContent = message;
  document.getElementById('confirm-ok').textContent = confirmLabel;
  dialog.returnValue = '';
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true });
    dialog.showModal();
  });
}

function todayISO() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function formatDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const opts = { month: 'short', day: 'numeric' };
  if (y !== new Date().getFullYear()) opts.year = 'numeric';
  return date.toLocaleDateString(undefined, opts);
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function resetState() {
  Object.assign(state, {
    user: null,
    lists: [],
    listsLoaded: false,
    current: null,
    filter: 'all',
    editingTitle: false,
    editingItemId: null,
  });
}

function focusById(id, select = false) {
  if (!id) return;
  const el = document.getElementById(id);
  if (el) {
    el.focus();
    if (select && el.select) el.select();
  }
}

/* ---------- Routing ------------------------------------------------------ */

function go(hash) {
  if (location.hash === hash) route();
  else location.hash = hash;
}

window.addEventListener('hashchange', route);

async function route() {
  const hash = location.hash || '#/';

  if (!state.user) {
    // Signed-out visitors can only see the login and sign-up pages.
    if (hash === '#/signup') return renderAuth('signup');
    if (hash !== '#/login') history.replaceState(null, '', '#/login');
    return renderAuth('login');
  }

  if (hash === '#/login' || hash === '#/signup') history.replaceState(null, '', '#/');
  const match = location.hash.match(/^#\/lists\/(\d+)$/);
  await showMain(match ? Number(match[1]) : null);
}

/* ---------- Auth screens ------------------------------------------------- */

function renderAuth(mode) {
  const isLogin = mode === 'login';
  document.title = `${isLogin ? 'Log in' : 'Sign up'} — Listo`;

  const error = h('p', { class: 'form-error', role: 'alert', id: 'auth-error', hidden: true });
  const email = h('input', {
    id: 'email',
    name: 'email',
    type: 'email',
    autocomplete: 'email',
    inputmode: 'email',
    placeholder: 'you@example.com',
    'aria-describedby': 'auth-error',
  });
  const password = h('input', {
    id: 'password',
    name: 'password',
    type: 'password',
    autocomplete: isLogin ? 'current-password' : 'new-password',
    placeholder: isLogin ? 'Your password' : 'At least 8 characters',
    'aria-describedby': isLogin ? 'auth-error' : 'auth-error password-hint',
  });
  const submit = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, isLogin ? 'Log in' : 'Create account');

  function fail(message, field) {
    error.textContent = message;
    error.hidden = false;
    for (const input of [email, password]) input.removeAttribute('aria-invalid');
    if (field) {
      field.setAttribute('aria-invalid', 'true');
      field.focus();
    }
  }

  async function onSubmit(e) {
    e.preventDefault();
    const emailValue = email.value.trim();
    const passwordValue = password.value;
    if (!emailValue && !passwordValue) return fail('Please enter your email and password.', email);
    if (!emailValue) return fail('Please enter your email address.', email);
    if (!passwordValue) return fail(isLogin ? 'Please enter your password.' : 'Please choose a password.', password);
    if (!isLogin && passwordValue.length < 8) return fail('Your password must be at least 8 characters.', password);

    submit.disabled = true;
    submit.textContent = isLogin ? 'Logging in…' : 'Creating account…';
    try {
      const data = await api('POST', isLogin ? '/auth/login' : '/auth/signup', {
        email: emailValue,
        password: passwordValue,
      });
      resetState();
      state.user = data.user;
      go('#/');
    } catch (err) {
      submit.disabled = false;
      submit.textContent = isLogin ? 'Log in' : 'Create account';
      const field = err.status === 409 ? email : err.status === 401 ? password : null;
      fail(err.message, field);
      if (err.status === 401) password.value = '';
    }
  }

  $app.replaceChildren(
    h(
      'main',
      { class: 'auth' },
      h(
        'div',
        { class: 'auth-card' },
        h('div', { class: 'brand brand-lg' }, h('span', { class: 'brand-mark', 'aria-hidden': 'true' }), 'Listo'),
        h('h1', {}, isLogin ? 'Welcome back' : 'Create your account'),
        h(
          'p',
          { class: 'muted' },
          isLogin ? 'Log in to see your lists.' : 'Simple to-do lists that follow you to every device.'
        ),
        h(
          'form',
          { novalidate: true, onSubmit },
          error,
          h('label', { for: 'email' }, 'Email'),
          email,
          h('label', { for: 'password' }, 'Password'),
          password,
          !isLogin && h('p', { class: 'hint', id: 'password-hint' }, 'Use at least 8 characters.'),
          submit
        ),
        h(
          'p',
          { class: 'auth-switch' },
          isLogin ? "Don't have an account? " : 'Already have an account? ',
          h('a', { href: isLogin ? '#/signup' : '#/login' }, isLogin ? 'Sign up' : 'Log in')
        )
      ),
      h('button', { class: 'icon-btn theme-toggle floating', type: 'button', onClick: toggleTheme, 'aria-label': 'Toggle dark mode' }, themeIcon())
    )
  );
  email.focus();
}

/* ---------- Theme -------------------------------------------------------- */

function currentTheme() {
  return document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
}

function themeIcon() {
  return icon(currentTheme() === 'dark' ? 'sun' : 'moon');
}

function toggleTheme(e) {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem('theme', next);
  } catch {
    /* ignore */
  }
  e.currentTarget.replaceChildren(themeIcon());
}

/* ---------- Main screen -------------------------------------------------- */

function renderShell() {
  $app.replaceChildren(
    h(
      'header',
      { class: 'topbar' },
      h('a', { class: 'brand', href: '#/' }, h('span', { class: 'brand-mark', 'aria-hidden': 'true' }), 'Listo'),
      h(
        'div',
        { class: 'topbar-right' },
        h('span', { class: 'user-email', title: state.user.email }, state.user.email),
        h('button', { class: 'icon-btn theme-toggle', type: 'button', onClick: toggleTheme, 'aria-label': 'Toggle dark mode' }, themeIcon()),
        h('button', { class: 'btn btn-ghost', type: 'button', onClick: logout }, 'Log out')
      )
    ),
    h(
      'div',
      { class: 'layout', id: 'shell' },
      h('aside', { class: 'sidebar', id: 'sidebar', 'aria-label': 'Your lists' }),
      h('main', { class: 'panel', id: 'panel', tabindex: '-1' })
    )
  );
}

async function showMain(listId) {
  if (!document.getElementById('shell')) renderShell();

  try {
    if (!state.listsLoaded) {
      const data = await api('GET', '/lists');
      state.lists = data.lists;
      state.listsLoaded = true;
    }
    if (listId && state.current?.list.id !== listId) {
      state.editingTitle = false;
      state.editingItemId = null;
      state.filter = 'all';
      try {
        state.current = await api('GET', `/lists/${listId}`);
      } catch (err) {
        if (err.status === 404) {
          state.current = null;
          toast('That list does not exist or is not yours.', 'error');
          history.replaceState(null, '', '#/');
        } else throw err;
      }
    } else if (!listId) {
      state.current = null;
    }
  } catch (err) {
    showError(err);
  }

  if (!state.user) return; // session ended while loading
  document.title = state.current ? `${state.current.list.name} — Listo` : 'Your lists — Listo';
  renderSidebar();
  renderPanel();
}

async function logout() {
  try {
    await api('POST', '/auth/logout');
  } catch {
    /* log out locally regardless */
  }
  resetState();
  go('#/login');
}

/* ---------- Sidebar (all lists) ------------------------------------------ */

function renderSidebar() {
  const sidebar = document.getElementById('sidebar');
  if (!sidebar) return;
  document.getElementById('shell').classList.toggle('has-selection', !!state.current);

  const input = h('input', {
    id: 'new-list',
    type: 'text',
    maxlength: '100',
    placeholder: 'New list name',
    autocomplete: 'off',
  });

  async function onSubmit(e) {
    e.preventDefault();
    const name = input.value.trim();
    if (!name) {
      toast('Please give your list a name.', 'error');
      return input.focus();
    }
    try {
      const { list } = await api('POST', '/lists', { name });
      state.lists.push(list);
      state.current = { list, items: [] };
      state.filter = 'all';
      history.pushState(null, '', `#/lists/${list.id}`);
      document.title = `${list.name} — Listo`;
      renderSidebar();
      renderPanel();
      focusById('new-item');
    } catch (err) {
      showError(err);
    }
  }

  const items = state.lists.map((list) => {
    const selected = state.current?.list.id === list.id;
    return h(
      'li',
      {},
      h(
        'a',
        { class: 'list-link', href: `#/lists/${list.id}`, 'aria-current': selected ? 'page' : null },
        h('span', { class: 'list-name' }, list.name),
        h(
          'span',
          { class: `badge${list.open_count ? '' : ' badge-zero'}`, title: `${plural(list.open_count, 'open item')}` },
          h('span', { class: 'sr-only' }, ', '),
          String(list.open_count),
          h('span', { class: 'sr-only' }, ' open')
        )
      )
    );
  });

  sidebar.replaceChildren(
    h('h2', { class: 'sidebar-title' }, 'Your lists'),
    h(
      'form',
      { class: 'inline-form', onSubmit },
      h('label', { for: 'new-list', class: 'sr-only' }, 'New list name'),
      input,
      h('button', { class: 'btn btn-primary', type: 'submit' }, icon('plus'), h('span', {}, 'Add'))
    ),
    items.length
      ? h('ul', { class: 'list-nav' }, items)
      : h('p', { class: 'empty-small' }, 'No lists yet. Name your first list above and press Add.')
  );
}

/* ---------- Panel (one list) --------------------------------------------- */

function syncListCounts() {
  const { list, items } = state.current;
  list.total_count = items.length;
  list.open_count = items.filter((i) => !i.done).length;
  const summary = state.lists.find((l) => l.id === list.id);
  if (summary) Object.assign(summary, { name: list.name, total_count: list.total_count, open_count: list.open_count });
}

function rerender(focusId) {
  syncListCounts();
  renderSidebar();
  renderPanel();
  focusById(focusId);
}

function renderPanel() {
  const panel = document.getElementById('panel');
  if (!panel) return;

  if (!state.current) {
    panel.replaceChildren(
      h(
        'div',
        { class: 'empty-state' },
        h('div', { class: 'empty-illustration', 'aria-hidden': 'true' }, icon('plus')),
        state.lists.length
          ? [h('h2', {}, 'Pick a list'), h('p', { class: 'muted' }, 'Choose one of your lists, or create a new one.')]
          : [
              h('h2', {}, 'Create your first list'),
              h('p', { class: 'muted' }, 'Type a name like “Groceries” in the box and press Add.'),
            ]
      )
    );
    return;
  }

  const { list, items } = state.current;
  const openItems = items.filter((i) => !i.done);
  const doneItems = items.filter((i) => i.done);
  const visible =
    state.filter === 'open' ? openItems : state.filter === 'done' ? doneItems : [...openItems, ...doneItems];

  panel.replaceChildren(
    h('a', { class: 'back-link', href: '#/' }, icon('back'), 'All lists'),
    renderTitle(list),
    h(
      'p',
      { class: 'counts', 'aria-live': 'polite' },
      h('strong', {}, plural(openItems.length, 'open item')),
      items.length ? ` · ${doneItems.length} done` : ''
    ),
    renderAddItem(list),
    items.length ? renderToolbar(openItems.length, doneItems.length) : null,
    visible.length
      ? h('ul', { class: 'items', 'aria-label': `Items in ${list.name}` }, visible.map(renderItem))
      : h(
          'p',
          { class: 'empty-small' },
          !items.length
            ? 'No items yet. Add your first one above.'
            : state.filter === 'open'
              ? 'Nothing left to do. Nice work!'
              : 'No completed items yet. Tick the box next to an item to mark it done.'
        )
  );
}

function renderTitle(list) {
  if (state.editingTitle) {
    const input = h('input', { id: 'rename-input', type: 'text', maxlength: '100', value: list.name, 'aria-label': 'List name' });
    const cancel = () => {
      state.editingTitle = false;
      renderPanel();
      focusById('rename-btn');
    };
    input.addEventListener('keydown', (e) => e.key === 'Escape' && cancel());
    setTimeout(() => focusById('rename-input', true));
    return h(
      'form',
      {
        class: 'title-row inline-form',
        onSubmit: async (e) => {
          e.preventDefault();
          const name = input.value.trim();
          if (!name) return toast('A list needs a name.', 'error');
          try {
            const data = await api('PATCH', `/lists/${list.id}`, { name });
            list.name = data.list.name;
            state.editingTitle = false;
            document.title = `${list.name} — Listo`;
            rerender('rename-btn');
          } catch (err) {
            showError(err);
          }
        },
      },
      input,
      h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save'),
      h('button', { class: 'btn', type: 'button', onClick: cancel }, 'Cancel')
    );
  }

  return h(
    'div',
    { class: 'title-row' },
    h('h1', { class: 'list-title' }, list.name),
    h(
      'div',
      { class: 'title-actions' },
      h(
        'button',
        {
          class: 'btn btn-ghost',
          id: 'rename-btn',
          type: 'button',
          onClick: () => {
            state.editingTitle = true;
            renderPanel();
          },
        },
        icon('edit'),
        h('span', {}, 'Rename')
      ),
      h('button', { class: 'btn btn-ghost btn-danger-text', type: 'button', onClick: () => deleteList(list) }, icon('trash'), h('span', {}, 'Delete'))
    )
  );
}

async function deleteList(list) {
  const count = state.current?.items.length ?? 0;
  const ok = await confirmDialog({
    title: `Delete “${list.name}”?`,
    message: `This list${count ? ` and its ${plural(count, 'item')}` : ''} will be deleted for good. This can't be undone.`,
    confirmLabel: 'Delete list',
  });
  if (!ok) return;
  try {
    await api('DELETE', `/lists/${list.id}`);
    state.lists = state.lists.filter((l) => l.id !== list.id);
    state.current = null;
    toast(`Deleted “${list.name}”.`);
    go('#/');
  } catch (err) {
    showError(err);
  }
}

function renderAddItem(list) {
  const text = h('input', { id: 'new-item', type: 'text', maxlength: '500', placeholder: 'Add an item…', autocomplete: 'off' });
  const due = h('input', { id: 'new-item-due', type: 'date', title: 'Due date (optional)' });

  return h(
    'form',
    {
      class: 'add-item',
      onSubmit: async (e) => {
        e.preventDefault();
        const value = text.value.trim();
        if (!value) {
          toast('Type something to add first.', 'error');
          return text.focus();
        }
        try {
          const { item } = await api('POST', `/lists/${list.id}/items`, { text: value, due_date: due.value || null });
          state.current.items.push(item);
          if (state.filter === 'done') state.filter = 'all';
          rerender('new-item');
        } catch (err) {
          showError(err);
        }
      },
    },
    h('label', { for: 'new-item', class: 'sr-only' }, 'New item'),
    text,
    h('label', { for: 'new-item-due', class: 'sr-only' }, 'Due date (optional)'),
    due,
    h('button', { class: 'btn btn-primary', type: 'submit' }, icon('plus'), h('span', {}, 'Add'))
  );
}

function renderToolbar(openCount, doneCount) {
  const filters = [
    ['all', 'All', openCount + doneCount],
    ['open', 'Open', openCount],
    ['done', 'Done', doneCount],
  ];
  return h(
    'div',
    { class: 'toolbar' },
    h(
      'div',
      { class: 'filters', role: 'group', 'aria-label': 'Show items' },
      filters.map(([key, label, n]) =>
        h(
          'button',
          {
            type: 'button',
            id: `filter-${key}`,
            class: 'filter',
            'aria-pressed': String(state.filter === key),
            onClick: () => {
              state.filter = key;
              renderPanel();
              focusById(`filter-${key}`);
            },
          },
          label,
          h('span', { class: 'filter-count' }, String(n))
        )
      )
    ),
    h(
      'button',
      { type: 'button', class: 'btn btn-ghost btn-sm', disabled: doneCount === 0, onClick: clearCompleted },
      'Clear completed'
    )
  );
}

async function clearCompleted() {
  const { list, items } = state.current;
  const doneCount = items.filter((i) => i.done).length;
  const ok = await confirmDialog({
    title: 'Clear completed items?',
    message: `${plural(doneCount, 'done item')} will be deleted from “${list.name}”.`,
    confirmLabel: 'Clear',
  });
  if (!ok) return;
  try {
    await api('DELETE', `/lists/${list.id}/items/completed`);
    state.current.items = items.filter((i) => !i.done);
    if (state.filter === 'done') state.filter = 'all';
    rerender('new-item');
  } catch (err) {
    showError(err);
  }
}

function renderItem(item) {
  if (state.editingItemId === item.id) return renderItemEditor(item);

  const today = todayISO();
  const overdue = !item.done && item.due_date && item.due_date < today;
  const dueToday = !item.done && item.due_date === today;
  const checkboxId = `item-${item.id}`;

  return h(
    'li',
    { class: `item${item.done ? ' is-done' : ''}${overdue ? ' is-overdue' : ''}` },
    h('input', {
      type: 'checkbox',
      id: checkboxId,
      class: 'check',
      checked: item.done,
      onChange: () => toggleItem(item),
    }),
    h(
      'label',
      { for: checkboxId, class: 'item-text' },
      item.text,
      item.done ? h('span', { class: 'sr-only' }, ' (done)') : null
    ),
    item.due_date
      ? h(
          'span',
          { class: `due${overdue ? ' due-overdue' : ''}${dueToday ? ' due-today' : ''}` },
          icon('calendar'),
          overdue ? `Overdue · ${formatDate(item.due_date)}` : dueToday ? 'Due today' : formatDate(item.due_date)
        )
      : null,
    h(
      'div',
      { class: 'item-actions' },
      h(
        'button',
        {
          type: 'button',
          class: 'icon-btn',
          id: `edit-${item.id}`,
          'aria-label': `Edit “${item.text}”`,
          title: 'Edit',
          onClick: () => {
            state.editingItemId = item.id;
            renderPanel();
            focusById(`edit-text-${item.id}`, true);
          },
        },
        icon('edit')
      ),
      h(
        'button',
        {
          type: 'button',
          class: 'icon-btn icon-btn-danger',
          'aria-label': `Delete “${item.text}”`,
          title: 'Delete',
          onClick: () => deleteItem(item),
        },
        icon('trash')
      )
    )
  );
}

function renderItemEditor(item) {
  const text = h('input', {
    id: `edit-text-${item.id}`,
    type: 'text',
    maxlength: '500',
    value: item.text,
    'aria-label': 'Item text',
  });
  const due = h('input', { type: 'date', value: item.due_date || '', 'aria-label': 'Due date (optional)' });
  const cancel = () => {
    state.editingItemId = null;
    renderPanel();
    focusById(`edit-${item.id}`);
  };
  const form = h(
    'form',
    {
      class: 'item-editor',
      onSubmit: async (e) => {
        e.preventDefault();
        const value = text.value.trim();
        if (!value) return toast('An item needs some text. Use Delete to remove it.', 'error');
        try {
          const { item: updated } = await api('PATCH', `/items/${item.id}`, { text: value, due_date: due.value || null });
          Object.assign(item, updated);
          state.editingItemId = null;
          rerender(`edit-${item.id}`);
        } catch (err) {
          showError(err);
        }
      },
    },
    text,
    due,
    h('button', { class: 'btn btn-primary btn-sm', type: 'submit' }, 'Save'),
    h('button', { class: 'btn btn-sm', type: 'button', onClick: cancel }, 'Cancel')
  );
  form.addEventListener('keydown', (e) => e.key === 'Escape' && cancel());
  return h('li', { class: 'item editing' }, form);
}

async function toggleItem(item) {
  try {
    const { item: updated } = await api('PATCH', `/items/${item.id}`, { done: !item.done });
    Object.assign(item, updated);
    rerender(`item-${item.id}`);
  } catch (err) {
    renderPanel(); // revert the checkbox
    showError(err);
  }
}

async function deleteItem(item) {
  try {
    await api('DELETE', `/items/${item.id}`);
    state.current.items = state.current.items.filter((i) => i.id !== item.id);
    rerender('new-item');
    toast(`Deleted “${item.text}”.`);
  } catch (err) {
    showError(err);
  }
}

/* ---------- Boot --------------------------------------------------------- */

(async function boot() {
  try {
    const data = await api('GET', '/auth/me');
    state.user = data.user;
  } catch {
    state.user = null;
  }
  route();
})();
