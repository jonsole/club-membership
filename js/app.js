/*
 * The page: start screen, Members, Payments, Reports, Import and Settings.
 * All data handling lives in core.js / importer.js; this file is UI only.
 */
(function () {
  'use strict';
  const C = window.ClubCore;
  const X = window.ClubXlsx;
  const I = window.ClubImporter;
  const S = window.ClubStorage;
  const G = window.ClubGitHub;
  const K = window.ClubCrypto;

  const state = {
    data: null,
    store: null,
    year: null,
    view: 'members',
    version: 0,
    savedVersion: 0,
    saving: false,
    saveTimer: null,
    lastSaved: null,
    saveError: null,
    cryptor: null, // set when the data files are encrypted; holds the key for this session
    saveConflict: false, // the save failed because someone else saved to GitHub first
    memberSort: { key: 'name', dir: 1 },
    paymentSort: { key: 'date', dir: -1 },
    // Each list holds the values to show; an empty list means any.
    memberFilter: { q: '', status: ['current'], type: [], dues: [], indoor: [], bmfa: [] },
    paymentFilter: { q: '', method: '', unlinked: false, unconfirmed: false },
    pendingImport: { members: null, payments: null },
  };

  const $ = (id) => document.getElementById(id);
  const main = $('main');

  // ------------------------------------------------------------- helpers

  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    let value;
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'value') value = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'checked' || k === 'selected' || k === 'disabled' || k === 'hidden') el[k] = true;
      else el.setAttribute(k, v === true ? '' : v);
    }
    add(el, kids);
    if (value !== undefined) el.value = value;
    return el;
  }

  function add(el, kids) {
    for (const k of kids.flat(Infinity)) {
      if (k == null || k === false) continue;
      el.append(k instanceof Node ? k : String(k));
    }
    return el;
  }

  function clear(el) {
    while (el.firstChild) el.firstChild.remove();
    return el;
  }

  const st = () => state.data.settings;
  const money = (v) => C.formatMoney(v, st());
  const dateText = (iso) => C.formatDate(iso, st());
  const yearText = (y) => C.yearLabel(y, st());

  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => t.classList.remove('show'), 3500);
  }

  async function copyText(text, what) {
    if (!text) { toast('Nothing to copy.'); return; }
    try {
      await navigator.clipboard.writeText(text);
      toast(`Copied ${what}.`);
    } catch (e) {
      window.prompt(`Copy ${what}:`, text);
    }
  }

  function option(value, label, selected) {
    return h('option', { value, selected: String(value) === String(selected) }, label);
  }

  function select(options, value, onchange, props) {
    return h('select', Object.assign({ onchange: (e) => onchange(e.target.value) }, props || {}),
      options.map(([v, l]) => option(v, l, value)));
  }

  /**
   * A dropdown of tick boxes. `selected` is an array that is edited in place;
   * nothing ticked means "any". The label shows what is ticked.
   */
  function multiSelect(title, options, selected, onchange) {
    const summary = h('summary', null);
    const label = () => {
      const names = options.filter(([v]) => selected.includes(v)).map(([, l]) => l);
      summary.textContent = `${title}: ${names.length ? names.join(', ') : 'any'}`;
    };
    const menu = h('div', { class: 'multi-menu' }, options.map(([v, l]) => h('label', null,
      h('input', { type: 'checkbox', checked: selected.includes(v), onchange: (e) => {
        const i = selected.indexOf(v);
        if (e.target.checked && i < 0) selected.push(v);
        if (!e.target.checked && i >= 0) selected.splice(i, 1);
        label();
        onchange();
      } }), ' ', l)));
    label();
    return h('details', { class: 'multi' }, summary, menu);
  }

  document.addEventListener('click', (e) => {
    document.querySelectorAll('details.multi[open]').forEach((d) => { if (!d.contains(e.target)) d.open = false; });
  });

  function moneyInput(value, oninput, props) {
    return h('input', Object.assign({
      type: 'text', inputmode: 'decimal', value: value ? C.moneyToPlain(value) : '', placeholder: '0.00',
      oninput: (e) => oninput(e.target.value),
    }, props || {}));
  }

  function safeName(s) {
    return String(s).replace(/[^\w\-]+/g, '-');
  }

  function exportCSV(name, text) {
    S.download(name, text, 'text/csv;charset=utf-8');
  }

  function memberLabel(m) {
    if (!m) return '';
    const name = m.surname ? `${m.surname}, ${m.firstName || m.initials || ''}`.replace(/, $/, '') : (m.email || '(no name)');
    return name;
  }

  function memberById(id) {
    return state.data.members.find((m) => m.id === id) || null;
  }

  function badge(status) {
    const text = { paid: 'Paid', part: 'Part paid', unpaid: 'Unpaid', nofee: 'No fee', inactive: 'Not current' }[status] || status;
    return h('span', { class: 'badge ' + status }, text);
  }

  // --------------------------------------------------------------- dialogs

  function openDialog(build) {
    const dlg = h('dialog');
    document.body.append(dlg);
    const close = () => { dlg.close(); };
    dlg.addEventListener('close', () => dlg.remove());
    dlg.append(build(close));
    dlg.showModal();
    return dlg;
  }

  /** `edit` marks a dialog for changing data: with a read-only token its fields are locked and Cancel becomes Close. */
  function dialogFrame(title, body, buttons, headerExtra, edit) {
    const form = dialogForm(title, body, buttons, headerExtra);
    if (edit && state.readOnly) lockFields(form);
    return form;
  }

  function lockFields(root) {
    root.querySelectorAll('input, select, textarea, button').forEach((el) => { el.disabled = true; });
    root.querySelectorAll('footer button').forEach((b) => { if (b.textContent === 'Cancel') { b.disabled = false; b.textContent = 'Close'; } });
  }

  function dialogForm(title, body, buttons, headerExtra) {
    return h('form', { class: 'dlg', method: 'dialog', onsubmit: (e) => e.preventDefault() },
      h('header', null, h('h2', null, title), headerExtra),
      h('div', { class: 'body' }, body),
      h('footer', null, buttons));
  }

  // ------------------------------------------------------------ saving

  /** Milliseconds to wait after a change before saving on its own; null means only when asked. */
  function autosaveDelay() {
    const kind = state.store && state.store.kind;
    return kind === 'folder' ? 400 : kind === 'github' ? 5000 : null; // each GitHub save is a commit
  }

  function changed() {
    if (state.readOnly) return;
    state.version++;
    updateSaveStatus();
    const delay = autosaveDelay();
    if (delay != null) {
      clearTimeout(state.saveTimer);
      state.saveTimer = setTimeout(saveNow, delay);
    }
  }

  function isDirty() {
    return state.version !== state.savedVersion;
  }

  async function saveNow() {
    if (!state.store || state.saving || !isDirty()) return;
    if (state.store.kind === 'memory' || state.readOnly) return;
    state.saving = true;
    updateSaveStatus();
    const v = state.version;
    try {
      await state.store.save(await filesToSave());
      state.savedVersion = v;
      state.lastSaved = new Date();
      state.saveError = null;
      state.saveConflict = false;
    } catch (e) {
      state.saveError = e.message || String(e);
      state.saveConflict = !!e.conflict;
    }
    state.saving = false;
    updateSaveStatus();
    if (isDirty() && autosaveDelay() != null && !state.saveError) { clearTimeout(state.saveTimer); state.saveTimer = setTimeout(saveNow, autosaveDelay()); }
  }

  /** The files as they will be written: members and payments encrypted when encryption is on. */
  async function filesToSave() {
    const files = C.serialise(state.data);
    if (state.store.kind === 'github' && !state.cryptor) {
      throw new Error('Data kept in GitHub must be encrypted. Set a passphrase in Settings first.');
    }
    if (state.cryptor) {
      for (const name of ['members.json', 'payments.json']) {
        files[name] = JSON.stringify(await state.cryptor.seal(name, files[name]), null, 2) + '\n';
      }
    }
    return files;
  }

  /** After a conflict: throw away unsaved changes and load what is on GitHub now. */
  async function reloadFromGitHub() {
    if (!confirm('Reload from GitHub? Changes made here that have not been saved will be lost.')) return;
    clearTimeout(state.saveTimer);
    try {
      const { raw, found } = await state.store.load();
      if (await openLoaded(state.store, raw, found, state.cryptor)) toast('Reloaded the latest data from GitHub.');
    } catch (e) {
      state.saveError = e.message;
      updateSaveStatus();
    }
  }

  function updateSaveStatus() {
    const el = $('save-status');
    const btn = $('save-now');
    if (!state.store) return;
    el.className = 'save-status';
    const kind = state.store.kind;
    $('reload-github').hidden = !(state.saveConflict && !state.readOnly);
    if (state.readOnly) {
      btn.hidden = true;
      el.textContent = 'Read only: ' + state.store.name;
      return;
    }
    btn.hidden = !(kind === 'files' || state.saveError || (kind === 'github' && isDirty()));
    btn.textContent = kind === 'files' ? 'Download files' : 'Save now';
    if (kind === 'memory') {
      el.textContent = 'Sample data, not saved';
      return;
    }
    if (state.saveError) {
      el.textContent = 'Not saved: ' + state.saveError;
      el.classList.add('error');
      if (kind !== 'files') btn.textContent = 'Retry save';
      return;
    }
    if (state.saving) el.textContent = 'Saving…';
    else if (isDirty()) {
      el.textContent = kind === 'files' ? 'Changes not downloaded yet' : 'Unsaved changes';
      el.classList.add('dirty');
    } else if (state.lastSaved) {
      el.textContent = (kind === 'files' ? 'Downloaded ' : 'Saved to ' + state.store.name + ' at ') +
        state.lastSaved.toLocaleTimeString(st().locale || undefined, { hour: '2-digit', minute: '2-digit' });
    } else {
      el.textContent = kind === 'folder' ? 'Folder: ' + state.store.name : kind === 'github' ? 'GitHub: ' + state.store.name : 'Opened from files';
    }
  }

  window.addEventListener('beforeunload', (e) => {
    if (state.store && state.store.kind !== 'memory' && isDirty()) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  // Colour theme: auto (follow the system) -> light -> dark. Remembered in this browser only.
  const THEMES = [['auto', 'Theme: Auto'], ['light', 'Theme: Light'], ['dark', 'Theme: Dark']];
  let theme = 'auto';
  try { theme = localStorage.getItem('club-theme') || 'auto'; } catch (e) { /* storage blocked: stay on auto */ }
  if (!THEMES.some(([k]) => k === theme)) theme = 'auto';
  function applyTheme() {
    if (theme === 'auto') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', theme);
    $('theme').textContent = THEMES.find(([k]) => k === theme)[1];
  }
  applyTheme();
  $('theme').addEventListener('click', () => {
    theme = THEMES[(THEMES.findIndex(([k]) => k === theme) + 1) % THEMES.length][0];
    try { localStorage.setItem('club-theme', theme); } catch (e) { /* ignore */ }
    applyTheme();
  });

  $('save-now').addEventListener('click', async () => {
    if (state.saveConflict) {
      // The branch has moved on (a stale answer from GitHub, or another device): save this version over it.
      try { await state.store.takeOver(); } catch (e) { state.saveError = e.message; updateSaveStatus(); return; }
      state.saveConflict = false;
    }
    if (state.store.kind !== 'files') state.saveError = null;
    saveNow();
  });
  $('reload-github').addEventListener('click', reloadFromGitHub);

  $('close-data').addEventListener('click', () => {
    const kind = state.store && state.store.kind;
    if ((kind === 'files' || kind === 'github') && isDirty() &&
      !confirm(`You have changes that have not been ${kind === 'files' ? 'downloaded' : 'saved to GitHub'}. Close anyway?`)) return;
    clearTimeout(state.saveTimer);
    state.cryptor = null;
    state.data = null;
    state.store = null;
    renderStart();
  });

  // -------------------------------------------------------- start screen

  async function renderStart(message) {
    $('tabs').hidden = true;
    $('topright').hidden = true;
    $('club-name').textContent = 'Club Membership';
    clear(main);
    const wrap = h('div', { class: 'start' });
    main.append(wrap);
    wrap.append(h('h1', null, 'Club membership'));
    wrap.append(h('p', { class: 'muted' },
      'Members, subscriptions and payments, kept in three JSON files (members.json, payments.json and settings.json) in a folder on this computer, or in a private GitHub repository.'));
    if (message) wrap.append(h('div', { class: 'error-box' }, message));
    const choices = h('div', { class: 'choices' });
    wrap.append(choices);

    if (S.FolderStore.supported()) {
      const remembered = await S.FolderStore.remembered();
      if (remembered) {
        choices.append(h('div', { class: 'panel choice' },
          h('div', null, h('strong', null, `Reopen “${remembered.name}”`), h('p', { class: 'muted' }, 'The data folder you used last time.')),
          h('button', { class: 'btn primary', onclick: () => openFolder(remembered) }, 'Reopen')));
      }
      choices.append(h('div', { class: 'panel choice' },
        h('div', null, h('strong', null, 'Open a data folder'),
          h('p', { class: 'muted' }, 'Choose the folder with your JSON files, or an empty folder to start a new set. Changes save straight back to it.')),
        h('button', { class: 'btn' + (remembered ? '' : ' primary'), onclick: pickFolder }, 'Choose folder…')));
    } else {
      wrap.insertBefore(h('div', { class: 'notice' },
        'This browser can’t save straight to a folder, so you will open your files here and download them again after making changes. ',
        'In Chrome or Edge, changes save automatically.'), choices);
      const input = h('input', { type: 'file', accept: '.json,application/json', multiple: true, hidden: true, onchange: (e) => openFiles(e.target.files) });
      choices.append(h('div', { class: 'panel choice' },
        h('div', null, h('strong', null, 'Open data files'), h('p', { class: 'muted' }, 'Select members.json, payments.json and settings.json together.')),
        input, h('button', { class: 'btn primary', onclick: () => input.click() }, 'Open files…')));
      choices.append(h('div', { class: 'panel choice' },
        h('div', null, h('strong', null, 'Start a new set of files'), h('p', { class: 'muted' }, 'Then import your spreadsheets.')),
        h('button', { class: 'btn', onclick: () => openData(new S.FileStore(), {}, 0) }, 'Start new')));
    }
    choices.append(githubPanel());
    choices.append(h('div', { class: 'panel choice' },
      h('div', null, h('strong', null, 'Try with sample data'), h('p', { class: 'muted' }, 'Made-up members and payments, to look around. Nothing is saved.')),
      h('button', { class: 'btn', onclick: () => openSample() }, 'Try it')));
  }

  // ---------------------------------------------------------------- GitHub

  const GITHUB_KEY = 'club-github';
  function savedGitHub() {
    try { return JSON.parse(localStorage.getItem(GITHUB_KEY)) || null; } catch (e) { return null; }
  }
  function rememberGitHub(config) {
    try { localStorage.setItem(GITHUB_KEY, JSON.stringify(config)); } catch (e) { /* storage blocked: sign in again next time */ }
  }
  function forgetGitHub() {
    try { localStorage.removeItem(GITHUB_KEY); } catch (e) { /* ignore */ }
  }

  function githubPanel() {
    const saved = savedGitHub();
    const field = (label, props) => h('label', null, label, h('input', Object.assign({ type: 'text', autocomplete: 'off', spellcheck: 'false' }, props)));
    const repo = field('Repository', { placeholder: 'owner/name, e.g. myclub/membership-data', value: saved ? `${saved.owner}/${saved.repo}` : '' });
    const dir = field('Folder in the repository (optional)', { value: saved ? saved.dir || '' : '' });
    const branch = field('Branch (optional, default branch if empty)', { value: saved ? saved.branch || '' : '' });
    const token = field('Access token', { type: 'password', autocomplete: 'off', placeholder: saved ? '(saved in this browser)' : 'github_pat_…' });
    const connect = () => {
      const parsed = G.parseRepo(repo.querySelector('input').value);
      const tok = token.querySelector('input').value.trim() || (saved && saved.token) || '';
      if (!parsed) { renderStart('Enter the repository as owner/name, e.g. myclub/membership-data.'); return; }
      if (!tok) { renderStart('Paste an access token for the repository.'); return; }
      openGitHub(Object.assign(parsed, { token: tok, dir: dir.querySelector('input').value.trim(), branch: branch.querySelector('input').value.trim() }));
    };
    return h('div', { class: 'panel' },
      h('div', { class: 'choice' },
        h('div', null, h('strong', null, saved ? `Open GitHub repository ${saved.owner}/${saved.repo}` : 'Open from a private GitHub repository'),
          h('p', { class: 'muted' }, 'Keep the data files in a private repository, so they can be used from any device. Each save is a commit.')),
        saved ? h('button', { class: 'btn primary', onclick: () => openGitHub(saved) }, 'Open') : null),
      h('details', { class: 'github-setup' }, h('summary', null, saved ? 'Use a different repository or token' : 'Connect'),
        h('div', { class: 'fields' }, repo, dir, branch, token),
        h('p', { class: 'muted small' },
          'Use a private repository that holds only this data (not the code). Create a fine-grained token at GitHub → Settings → Developer settings, ',
          'limited to that one repository with Contents: read and write permission. The token is kept in this browser only, so on a shared computer use “Forget token”.'),
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn primary', onclick: connect }, 'Connect'),
          saved ? h('button', { class: 'btn', onclick: () => { forgetGitHub(); renderStart(); } }, 'Forget token') : null)));
  }

  async function openGitHub(config) {
    const store = new G.GitHubStore(config);
    toast('Connecting to GitHub…');
    try {
      const { raw, found } = await store.load();
      rememberGitHub(store.config);
      await openLoaded(store, raw, found);
    } catch (e) {
      renderStart('Could not open the GitHub repository: ' + e.message);
    }
  }

  async function pickFolder() {
    let store;
    try {
      store = await S.FolderStore.pick();
    } catch (e) {
      if (e.name !== 'AbortError') renderStart('Could not open that folder: ' + e.message);
      return;
    }
    openFolder(store);
  }

  async function openFolder(store) {
    try {
      if (!(await store.permit())) { renderStart('Permission to use the folder was not given.'); return; }
      const { raw, found } = await store.load();
      await openLoaded(store, raw, found);
    } catch (e) {
      renderStart('Could not read the data folder: ' + e.message);
    }
  }

  async function openFiles(files) {
    try {
      const { raw, found } = await S.FileStore.load(files);
      await openLoaded(new S.FileStore(), raw, found);
    } catch (e) {
      renderStart(e.message);
    }
  }

  function openSample() {
    state.cryptor = null;
    state.store = new S.MemoryStore();
    state.data = window.ClubSample.build();
    startApp('members');
  }

  /** Ask for the passphrase; resolves to the text entered, or null if cancelled. */
  function askPassphrase(message) {
    return new Promise((resolve) => {
      let answer = null;
      const dlg = openDialog((close) => {
        const input = h('input', { type: 'password', autocomplete: 'current-password', style: 'width:100%' });
        const submit = () => { answer = input.value; close(); };
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
        setTimeout(() => input.focus(), 0);
        return dialogFrame('Enter the passphrase', [
          message ? h('div', { class: 'error-box' }, message) : null,
          h('p', null, 'The data files are encrypted. Enter the passphrase to open them.'),
          input,
        ], [
          h('button', { type: 'button', class: 'btn', onclick: close }, 'Cancel'),
          h('button', { type: 'button', class: 'btn primary', onclick: submit }, 'Unlock'),
        ]);
      });
      dlg.addEventListener('close', () => resolve(answer));
    });
  }

  /**
   * Decrypt any encrypted files in what the store loaded, asking for the
   * passphrase (again if it is wrong). Returns { raw, cryptor } with plain
   * data, or null if the person cancelled. `existing` is a key already in hand.
   */
  async function unlock(raw, existing) {
    const names = ['members', 'payments'].filter((k) => K.isEncrypted(raw[k]));
    if (!names.length) return { raw, cryptor: null };
    let cryptor = existing && existing.matches(raw[names[0]]) ? existing : null;
    let message = '';
    for (;;) {
      if (!cryptor) {
        const pass = await askPassphrase(message);
        if (pass == null) return null;
        toast('Unlocking…');
        cryptor = await K.Cryptor.forEnvelope(pass, raw[names[0]]);
      }
      try {
        const plain = Object.assign({}, raw);
        for (const k of names) plain[k] = JSON.parse(await cryptor.open(k + '.json', raw[k]));
        return { raw: plain, cryptor };
      } catch (e) {
        if (!(e instanceof K.WrongPassphrase)) throw e;
        cryptor = null;
        message = e.message;
      }
    }
  }

  /** Ask for a new passphrase twice. Resolves to it, or null if cancelled. */
  function askNewPassphrase(title, intro) {
    return new Promise((resolve) => {
      let answer = null;
      const dlg = openDialog((close) => {
        const err = h('div');
        const one = h('input', { type: 'password', autocomplete: 'new-password', style: 'width:100%' });
        const two = h('input', { type: 'password', autocomplete: 'new-password', style: 'width:100%' });
        const sure = h('input', { type: 'checkbox' });
        const go = () => {
          clear(err);
          const problem = one.value.length < 8 ? 'Use at least 8 characters. A few random words make a good passphrase.'
            : one.value !== two.value ? 'The two passphrases do not match.'
              : !sure.checked ? 'Tick the box to confirm you understand.' : '';
          if (problem) { err.append(h('div', { class: 'error-box' }, problem)); return; }
          answer = one.value;
          close();
        };
        setTimeout(() => one.focus(), 0);
        return dialogFrame(title, [err, h('p', null, intro),
          h('div', { class: 'fields' }, h('label', { class: 'wide' }, 'Passphrase', one), h('label', { class: 'wide' }, 'Type it again', two)),
          h('div', { class: 'notice' },
            h('strong', null, 'If you lose this passphrase the data cannot be recovered. '),
            'Keep it somewhere safe, such as a password manager, and keep an unencrypted export (Members → Export CSV) in a safe place.'),
          h('label', { class: 'checks' }, sure, ' I understand')],
        [h('button', { type: 'button', class: 'btn', onclick: close }, 'Cancel'),
          h('button', { type: 'button', class: 'btn primary', onclick: go }, 'Use this passphrase')]);
      });
      dlg.addEventListener('close', () => resolve(answer));
    });
  }

  /**
   * Unlock if needed, then open the data. Data kept in GitHub is always
   * encrypted: a repository with plain files, or a new one, asks for a
   * passphrase first and is saved encrypted straight away. Returns false if
   * it was not opened.
   */
  async function openLoaded(store, raw, found, existing) {
    const github = store.kind === 'github';
    if (!github && ['members', 'payments'].some((k) => K.isEncrypted(raw[k]))) {
      if (!state.data) renderStart('These files are encrypted, and encryption is only supported for data kept in GitHub. Open them from the GitHub repository instead.');
      return false;
    }
    if (github && store.canWrite === false && !existing && !['members', 'payments'].some((k) => K.isEncrypted(raw[k]))) {
      if (!state.data) renderStart('This token can only read, and the data in this repository is not encrypted yet. Open it once with a read and write token to encrypt it.');
      return false;
    }
    const opened = await unlock(raw, existing);
    if (!opened) {
      if (!state.data) renderStart('Not opened: the passphrase is needed to read the encrypted files.');
      return false;
    }
    let cryptor = opened.cryptor;
    const plain = github && found ? ['members', 'payments'].filter((k) => raw[k] && !K.isEncrypted(raw[k])) : [];
    if (github && !cryptor) {
      const pass = await askNewPassphrase('Choose a passphrase',
        found ? 'The data in this GitHub repository is not encrypted. Data kept in GitHub is always encrypted, so choose a passphrase. The files are saved encrypted straight away.'
          : 'Data kept in GitHub is always encrypted. Choose a passphrase for this new set of data. You enter it each time you open the data.');
      if (pass == null) {
        if (!state.data) renderStart('Not opened: data kept in GitHub must be encrypted, so a passphrase is needed.');
        return false;
      }
      toast('Encrypting…');
      cryptor = await K.Cryptor.create(pass);
    }
    openData(store, opened.raw, found, cryptor);
    if (plain.length) changed(); // write the plain files back encrypted at once
    return true;
  }

  function openData(store, raw, found, cryptor) {
    let data;
    try {
      data = C.normaliseData(raw);
    } catch (e) {
      renderStart(e.message);
      return;
    }
    state.store = store;
    state.readOnly = store.kind === 'github' && store.canWrite === false;
    document.body.classList.toggle('readonly', state.readOnly);
    state.cryptor = cryptor || null;
    state.data = data;
    state.version = state.savedVersion = 0;
    state.lastSaved = null;
    state.saveError = null;
    state.saveConflict = false;
    const empty = !data.members.length && !data.payments.length;
    startApp(empty ? 'import' : 'members');
    if (!found) {
      changed(); // write the new files straight away
      toast('Started a new set of data files. Import your spreadsheets to fill them.');
    }
  }

  // ---------------------------------------------------------- app frame

  function startApp(view) {
    state.year = C.currentMembershipYear(st());
    state.view = view;
    $('tabs').hidden = false;
    $('topright').hidden = false;
    render();
    updateSaveStatus();
  }

  function renderYearSelect() {
    const years = new Set(C.knownYears(state.data));
    const cur = C.currentMembershipYear(st());
    years.add(cur + 1);
    years.add(state.year);
    const sel = clear($('year'));
    [...years].sort((a, b) => b - a).forEach((y) => sel.append(option(y, yearText(y), state.year)));
  }

  $('year').addEventListener('change', (e) => { state.year = +e.target.value; render(); });

  document.querySelectorAll('#tabs button').forEach((b) =>
    b.addEventListener('click', () => { state.view = b.dataset.view; render(); }));

  function render() {
    $('club-name').textContent = st().clubName || 'Club Membership';
    document.title = (st().clubName || 'Club') + ' membership';
    renderYearSelect();
    document.querySelectorAll('#tabs button').forEach((b) => {
      b.classList.toggle('active', b.dataset.view === state.view);
      b.hidden = !!state.readOnly && b.dataset.view === 'import';
    });
    clear(main);
    ({ members: renderMembers, payments: renderPayments, reports: renderReports, import: renderImport, settings: renderSettings })[state.view]();
  }

  // ------------------------------------------------------------- members

  const anyOf = (list, v) => !list.length || list.includes(v);

  /** A member as they stand for the selected year (a junior who is 18 by 1 January counts as a senior). */
  const asOf = (m) => C.forYear(m, state.year, st());

  /** A column header that sorts on click (or Enter). `sort` is { key, dir }, edited in place. */
  function sortTh(label, key, sort, redraw, cls) {
    const active = sort.key === key;
    const click = () => {
      if (active) sort.dir = -sort.dir;
      else { sort.key = key; sort.dir = cls === 'num' ? -1 : 1; } // numbers start largest first
      redraw();
    };
    return h('th', {
      class: `sortable ${cls || ''}`.trim(), tabindex: '0', onclick: click,
      onkeydown: (e) => { if (e.key === 'Enter') click(); },
      'aria-sort': active ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none',
    }, label, active ? (sort.dir > 0 ? ' ▲' : ' ▼') : null);
  }

  const DUES_ORDER = { unpaid: 0, part: 1, paid: 2, nofee: 3 };
  const MEMBER_SORT = {
    name: null, // by surname, handled by the tie-break
    type: ({ m }) => C.typeName(asOf(m).type, st()),
    indoor: ({ m }) => asOf(m).indoor,
    club: ({ dues }) => dues.club.due - dues.club.paid,
    indoorSub: ({ dues }) => dues.indoor.due - dues.indoor.paid,
    dues: ({ dues }) => DUES_ORDER[dues.status],
    bmfaNo: ({ m }) => m.bmfaNumber,
    bmfaExpires: ({ m }) => m.bmfaExpires,
    email: ({ m }) => m.email,
    phone: ({ m }) => m.phone,
  };

  function filteredMembers() {
    const f = state.memberFilter;
    const q = C.norm(f.q);
    const today = C.todayISO();
    const end = C.yearEnd(state.year, st());
    const rows = [];
    for (const m of state.data.members) {
      if (!anyOf(f.status, m.status || 'current')) continue;
      const now = asOf(m);
      if (!anyOf(f.type, now.type || '')) continue;
      if (!anyOf(f.indoor, now.indoor || '')) continue;
      if (!anyOf(f.bmfa, C.bmfaState(m, today, end))) continue;
      if (q) {
        const hay = C.norm([m.surname, m.initials, m.firstName, m.email, m.phone, m.bmfaNumber, m.address, m.notes, m.parentName].join(' '));
        if (!q.split(' ').every((w) => hay.includes(w))) continue;
      }
      const dues = C.duesFor(m, state.data.payments, state.year, st());
      if (!anyOf(f.dues, dues.status)) continue;
      rows.push({ m, dues });
    }
    const byName = (a, b) => C.compareMembers(a.m, b.m);
    const s = state.memberSort;
    if (!MEMBER_SORT[s.key]) return rows.sort((a, b) => byName(a, b) * s.dir);
    return C.sortRows(rows, MEMBER_SORT[s.key], s.dir, byName);
  }

  function renderMembers() {
    const f = state.memberFilter;
    const tableBox = h('div');
    const refresh = () => drawMemberTable(tableBox);
    const set = (k) => (v) => { f[k] = v; refresh(); };
    const types = st().membershipTypes || [];
    main.append(h('div', { class: 'toolbar' },
      h('input', { type: 'search', placeholder: 'Search name, email, BMFA no., notes…', value: f.q, oninput: (e) => set('q')(e.target.value) }),
      multiSelect('Status', C.MEMBER_STATUSES.map((s) => [s.key, s.name]), f.status, refresh),
      multiSelect('Type', types.map((t) => [t.code, t.name]), f.type, refresh),
      multiSelect('Indoor', [['Y', 'Y'], ['N', 'N'], ['Free', 'Free']], f.indoor, refresh),
      multiSelect('Dues', [['paid', 'Paid'], ['part', 'Part paid'], ['unpaid', 'Unpaid'], ['nofee', 'No fee']], f.dues, refresh),
      multiSelect('BMFA', [['expired', 'Expired'], ['lapsing', 'Expires this year'], ['none', 'No expiry recorded'], ['ok', 'Up to date']], f.bmfa, refresh),
      h('span', { class: 'grow' }),
      h('button', { class: 'btn', onclick: () => copyText(emailsOf(filteredMembers().map((r) => r.m)), 'email addresses of the members shown') }, 'Copy emails'),
      h('button', { class: 'btn', onclick: () => exportCSV(`members-${safeName(yearText(state.year))}.csv`, C.membersCSV(filteredMembers().map((r) => r.m), state.data, state.year)) }, 'Export CSV'),
      h('button', { class: 'btn primary write', onclick: () => openMember(null) }, 'Add member')));
    main.append(tableBox);
    refresh();
  }

  function emailsOf(members, withParents) {
    const set = new Set();
    for (const m of members) {
      if (m.email) set.add(m.email);
      if (withParents !== false && asOf(m).type === 'J' && m.parentEmail) set.add(m.parentEmail);
    }
    return [...set].join('; ');
  }

  function subCell(part) {
    if (!part.due && !part.paid) return h('td', { class: 'num muted' }, '–');
    const short = part.paid < part.due;
    return h('td', { class: 'num' + (short ? ' flag-bad' : '') }, `${money(part.paid)} / ${money(part.due)}`);
  }

  function drawMemberTable(box) {
    clear(box);
    const rows = filteredMembers();
    const end = C.yearEnd(state.year, st());
    box.append(h('p', { class: 'muted small' },
      `${rows.length} member${rows.length === 1 ? '' : 's'} shown. Subs columns show paid / due for ${yearText(state.year)}.`));
    const tbody = h('tbody');
    for (const { m, dues } of rows) {
      const bmfaLate = m.status === 'current' && (!m.bmfaExpires || m.bmfaExpires < end);
      tbody.append(h('tr', { class: 'clickable', onclick: () => openMember(m) },
        h('td', null, h('strong', null, memberLabel(m))),
        h('td', null, C.typeName(asOf(m).type, st()), asOf(m) !== m ? h('span', { class: 'muted small', title: 'Turns 18 by 1 January, so pays as a senior this year' }, ' (was junior)') : null),
        h('td', null, asOf(m).indoor || ''),
        subCell(dues.club),
        subCell(dues.indoor),
        h('td', null, badge(dues.status)),
        h('td', null, m.bmfaNumber || ''),
        h('td', { class: 'nowrap' + (bmfaLate ? ' flag-warn' : '') }, m.bmfaExpires ? dateText(m.bmfaExpires) : (m.status === 'current' ? 'none' : '')),
        h('td', null, m.email || ''),
        h('td', { class: 'nowrap' }, m.phone || '')));
    }
    box.append(h('div', { class: 'table-wrap' }, h('table', null,
      h('thead', null, h('tr', null, [
        ['Name', 'name'], ['Type', 'type'], ['Indoor', 'indoor'], ['Club sub', 'club', 'num'], ['Indoor sub', 'indoorSub', 'num'],
        ['Dues', 'dues'], ['BMFA no.', 'bmfaNo'], ['BMFA expires', 'bmfaExpires'], ['Email', 'email'], ['Tel', 'phone'],
      ].map(([t, k, cls]) => sortTh(t, k, state.memberSort, () => drawMemberTable(box), cls)))),
      tbody)));
    if (!rows.length) box.append(h('p', { class: 'muted' }, state.data.members.length ? 'No members match.' : 'No members yet. Use Import to load your membership spreadsheet, or Add member.'));
  }

  const MEMBER_FORM = [
    ['Details', [
      ['surname', 'Surname'], ['initials', 'Initials'], ['firstName', 'First name'],
      ['status', 'Status', 'status'], ['type', 'Membership type', 'type'], ['indoor', 'Indoor flyer subs.', 'indoor'],
      ['joined', 'Joined (date or year)', 'joined'], ['email', 'Email', 'email'], ['phone', 'Tel', 'tel'],
      ['address', 'Address', 'textarea'],
    ]],
    ['Juniors', [
      ['dob', 'Date of birth', 'date'], ['parentName', 'Parent or guardian'], ['parentMobile', 'Parent mobile', 'tel'],
      ['parentEmail', 'Parent email', 'email'], ['parentAgreesNoSupervision', 'Parent agrees to no supervision'],
    ]],
    ['BMFA', [
      ['bmfaNumber', 'BMFA number'], ['bmfaRenewal', 'BMFA renewal', 'yn'], ['ivcOnBmfa', 'Club on BMFA record', 'yn'],
      ['bmfaType', 'BMFA type'], ['bmfaExpires', 'BMFA expires', 'date'],
    ]],
    ['Notes', [['notes', 'Notes', 'textarea']]],
  ];

  function memberField(draft, [key, label, kind]) {
    const set = (v) => { draft[key] = v; };
    let input;
    const val = draft[key] || '';
    switch (kind) {
      case 'status': input = select(C.MEMBER_STATUSES.map((s) => [s.key, s.name]), val || 'current', set); break;
      case 'type': input = select([['', '—'], ...(st().membershipTypes || []).map((t) => [t.code, `${t.name} (${t.code})`])], val, set); break;
      case 'indoor': input = select(C.INDOOR_OPTIONS.map((o) => [o, o]), val || 'N', set); break;
      case 'yn': input = select([['', '—'], ['Y', 'Y'], ['N', 'N']], val, set); break;
      case 'textarea': input = h('textarea', { rows: 3, value: val, oninput: (e) => set(e.target.value) }); break;
      case 'joined': input = h('input', { type: 'text', value: val, placeholder: 'e.g. 14/03/2025 or 2019', oninput: (e) => set(e.target.value) }); break;
      default: input = h('input', { type: kind || 'text', value: val, oninput: (e) => set(e.target.value) });
    }
    return h('label', { class: kind === 'textarea' ? 'wide' : '' }, label, input);
  }

  function openMember(member) {
    const isNew = !member;
    const draft = Object.assign({ status: 'current', type: 'S', indoor: 'N' }, member ? JSON.parse(JSON.stringify(member)) : {});
    openDialog((close) => {
      const err = h('div');
      const sections = MEMBER_FORM.map(([title, fields]) =>
        h('fieldset', null, h('legend', null, title), h('div', { class: 'fields' }, fields.map((f) => memberField(draft, f)))));
      const seniorYear = C.seniorFromYear(draft, st());
      const ageNote = seniorYear == null ? null : h('p', { class: 'notice' },
        `Turns 18 by 1 January ${seniorYear}, so counts as a senior from membership year ${yearText(seniorYear)}, paying the senior club sub and the indoor sub (an indoor setting of Free is treated as Y). The record stays as a junior, so earlier years are unchanged.`);
      const extras = [];
      if (draft.extra && Object.keys(draft.extra).length) {
        extras.push(h('fieldset', null, h('legend', null, 'Other columns from the spreadsheet'),
          h('div', { class: 'extra-list' }, Object.entries(draft.extra).map(([k, v]) => [h('span', { class: 'muted' }, k), h('span', null, v)]))));
      }
      const pay = isNew ? null : memberPaymentsSection(member, close);

      const save = () => {
        clear(err);
        const out = {};
        for (const [k, v] of Object.entries(draft)) {
          const s = typeof v === 'string' ? v.trim() : v;
          if (s !== '' && s != null) out[k] = s;
        }
        if (!out.surname && !out.firstName) { err.append(h('div', { class: 'error-box' }, 'Enter a surname or first name.')); return; }
        if (out.joined && !/^\d{4}$/.test(out.joined)) {
          const d = C.parseDate(out.joined, st().dateOrder);
          if (!d) { err.append(h('div', { class: 'error-box' }, `Can’t read the joining date “${out.joined}”. Use a date like 14/03/2025 or just a year.`)); return; }
          out.joined = d;
        }
        if (out.email) out.email = out.email.toLowerCase();
        if (isNew) {
          out.id = C.uid('m');
          state.data.members.push(out);
        } else {
          for (const k of Object.keys(member)) delete member[k];
          Object.assign(member, out);
        }
        changed();
        close();
        render();
        toast(isNew ? 'Member added.' : 'Member saved.');
      };

      const del = () => {
        const n = state.data.payments.filter((p) => p.memberId === member.id).length;
        const msg = `Delete ${memberLabel(member)}?` + (n ? `\n\nTheir ${n} payment${n === 1 ? '' : 's'} will be kept but no longer linked to a member. ` +
          'Setting the status to Left is usually better.' : '');
        if (!confirm(msg)) return;
        state.data.members = state.data.members.filter((m) => m !== member);
        for (const p of state.data.payments) if (p.memberId === member.id) delete p.memberId;
        changed();
        close();
        render();
        toast('Member deleted.');
      };

      return dialogFrame(isNew ? 'Add member' : memberLabel(member),
        [err, ageNote, pay, sections, extras],
        [
          isNew ? null : h('button', { type: 'button', class: 'btn danger left write', onclick: del }, 'Delete'),
          h('button', { type: 'button', class: 'btn', onclick: close }, 'Cancel'),
          h('button', { type: 'button', class: 'btn primary write', onclick: save }, isNew ? 'Add member' : 'Save'),
        ],
        isNew ? null : badge(C.duesFor(member, state.data.payments, state.year, st()).status), true);
    });
  }

  function memberPaymentsSection(member, closeMember) {
    const d = C.duesFor(member, state.data.payments, state.year, st());
    const list = state.data.payments.filter((p) => p.memberId === member.id)
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    const items = C.itemList(st());
    return h('fieldset', null, h('legend', null, 'Subscriptions and payments'),
      h('p', null,
        `${yearText(state.year)}: club sub ${money(d.club.paid)} of ${money(d.club.due)}`,
        d.indoor.due || d.indoor.paid ? `, indoor ${money(d.indoor.paid)} of ${money(d.indoor.due)}` : '',
        d.outstanding ? h('strong', { class: 'flag-bad' }, ` — ${money(d.outstanding)} outstanding`) : ''),
      list.length ? h('table', null,
        h('thead', null, h('tr', null, h('th', null, 'Date'), h('th', null, 'Year'), h('th', null, 'Items'), h('th', { class: 'num' }, 'Total'), h('th', null, 'Method'))),
        h('tbody', null, list.map((p) => h('tr', { class: 'clickable', onclick: () => openPayment(p, null, () => { closeMember(); openMember(member); }) },
          h('td', { class: 'nowrap' }, dateText(p.date)),
          h('td', null, p.membershipYear != null ? yearText(p.membershipYear) : ''),
          h('td', null, items.filter((i) => p.lines[i.key]).map((i) => `${i.name} ${money(p.lines[i.key])}`).join(', ')),
          h('td', { class: 'num' }, money(C.paymentTotal(p))),
          h('td', null, p.method || ''))))) : h('p', { class: 'muted' }, 'No payments recorded.'),
      h('p', null, h('button', {
        type: 'button', class: 'btn', onclick: () => openPayment(null, member.id, () => { closeMember(); openMember(member); }),
      }, 'Record a payment')));
  }

  // ------------------------------------------------------------ payments

  function yearOptions() {
    const years = new Set(C.knownYears(state.data));
    const cur = C.currentMembershipYear(st());
    for (const y of [cur - 1, cur, cur + 1, state.year]) years.add(y);
    return [...years].sort((a, b) => b - a).map((y) => [y, yearText(y)]);
  }

  function memberSelect(value, onchange) {
    const sel = h('select', { onchange: (e) => onchange(e.target.value) }, option('', '— not linked to a member —', value));
    for (const s of C.MEMBER_STATUSES) {
      const ms = state.data.members.filter((m) => (m.status || 'current') === s.key).sort(C.compareMembers);
      if (!ms.length) continue;
      sel.append(h('optgroup', { label: s.name }, ms.map((m) =>
        option(m.id, memberLabel(m) + (m.bmfaNumber ? ` (${m.bmfaNumber})` : ''), value))));
    }
    sel.value = value || '';
    return sel;
  }

  function openPayment(payment, presetMemberId, after) {
    const isNew = !payment;
    const draft = payment ? JSON.parse(JSON.stringify(payment)) : {
      date: C.todayISO(), membershipYear: state.year, lines: {}, method: (st().paymentMethods || [])[0] || '', confirmed: true,
      memberId: presetMemberId || undefined,
    };
    if (isNew && presetMemberId) {
      const m = memberById(presetMemberId);
      if (m) draft.payer = [((m.firstName || m.initials || '')[0] || ''), m.surname].filter(Boolean).join(' ');
    }
    const items = C.itemList(st());
    const amounts = {};
    for (const it of items) amounts[it.key] = draft.lines[it.key] ? C.moneyToPlain(draft.lines[it.key]) : '';
    openDialog((close) => {
      const err = h('div');
      const totalEl = h('div', { class: 'total-line' });
      const inputs = {};
      const updateTotal = () => {
        let t = 0, bad = false;
        for (const k in amounts) {
          if (!amounts[k].trim()) continue;
          const v = C.parseMoney(amounts[k]);
          if (v == null) bad = true; else t += v;
        }
        totalEl.textContent = bad ? 'Total: check the amounts' : 'Total: ' + money(t);
      };
      const payerInput = h('input', { type: 'text', value: draft.payer || '', placeholder: 'As on the bank statement, e.g. P Ashworth', oninput: (e) => { draft.payer = e.target.value; } });
      const fill = () => {
        const m = memberById(draft.memberId);
        if (!m) { toast('Choose a member first.'); return; }
        const others = state.data.payments.filter((p) => !payment || p.id !== payment.id);
        const d = C.duesFor(m, others, +draft.membershipYear, st());
        const set = (k, v) => { amounts[k] = v > 0 ? C.moneyToPlain(v) : ''; if (inputs[k]) inputs[k].value = amounts[k]; };
        set('club', d.club.due - d.club.paid);
        set('indoor', d.indoor.due - d.indoor.paid);
        updateTotal();
      };
      const methods = st().paymentMethods || [];
      const body = [
        err,
        h('fieldset', null, h('legend', null, 'Payment'), h('div', { class: 'fields' },
          h('label', null, 'Date paid in', h('input', { type: 'date', value: draft.date || '', oninput: (e) => { draft.date = e.target.value; } })),
          h('label', null, 'For membership year', select(yearOptions(), draft.membershipYear, (v) => { draft.membershipYear = +v; })),
          h('label', null, 'From (payer)', payerInput),
          h('label', null, 'Member', memberSelect(draft.memberId, (v) => {
            draft.memberId = v || undefined;
            const m = memberById(v);
            if (m && !payerInput.value) { draft.payer = payerInput.value = [((m.firstName || m.initials || '')[0] || ''), m.surname].filter(Boolean).join(' '); }
          })),
          h('label', null, 'Payment method', h('input', { type: 'text', list: 'methods-list', value: draft.method || '', oninput: (e) => { draft.method = e.target.value; } }),
            h('datalist', { id: 'methods-list' }, methods.map((m) => h('option', { value: m })))))),
        h('fieldset', null, h('legend', null, 'Amounts'),
          h('div', { class: 'items-grid' }, items.map((it) => {
            inputs[it.key] = h('input', { type: 'text', inputmode: 'decimal', placeholder: '0.00', value: amounts[it.key], oninput: (e) => { amounts[it.key] = e.target.value; updateTotal(); } });
            return h('label', { class: 'field' }, it.name + (it.passThrough ? ' (for BMFA)' : ''), inputs[it.key]);
          })),
          h('div', { class: 'toolbar', style: 'margin-top:.6rem' },
            h('button', { type: 'button', class: 'btn', onclick: fill, title: 'Fill club and indoor subs with what this member still owes for the year' }, 'Fill in subs owed'),
            h('span', { class: 'grow' }), totalEl)),
        h('fieldset', null, h('legend', null, 'Checks and notes'),
          h('div', { class: 'checks' }, [['confirmed', 'Payment confirmed'], ['recordsUpdated', 'Membership records updated'], ['bmfaItemsBought', 'BMFA items bought']]
            .map(([k, l]) => h('label', null, h('input', { type: 'checkbox', checked: !!draft[k], onchange: (e) => { draft[k] = e.target.checked; } }), l))),
          h('label', { class: 'field', style: 'margin-top:.6rem' }, 'Notes', h('textarea', { rows: 2, value: draft.notes || '', oninput: (e) => { draft.notes = e.target.value; } }))),
      ];
      updateTotal();

      const done = () => { close(); if (after) after(); else render(); };
      const save = () => {
        clear(err);
        const problems = [];
        const lines = {};
        for (const k in amounts) {
          if (!amounts[k].trim()) continue;
          const v = C.parseMoney(amounts[k]);
          if (v == null) problems.push(`Can’t read the ${items.find((i) => i.key === k).name} amount “${amounts[k]}”.`);
          else if (v) lines[k] = v;
        }
        if (!draft.date) problems.push('Enter the date the payment was made.');
        if (!Object.keys(lines).length && !problems.length) problems.push('Enter at least one amount.');
        if (problems.length) { err.append(h('div', { class: 'error-box' }, problems.join('\n'))); return; }
        const out = { id: payment ? payment.id : C.uid('p'), membershipYear: +draft.membershipYear, date: draft.date, lines };
        if ((draft.payer || '').trim()) out.payer = draft.payer.trim();
        if (draft.memberId) out.memberId = draft.memberId;
        if ((draft.method || '').trim()) {
          out.method = draft.method.trim();
          if (!methods.some((m) => C.norm(m) === C.norm(out.method))) st().paymentMethods = [...methods, out.method];
        }
        for (const k of ['confirmed', 'recordsUpdated', 'bmfaItemsBought']) if (draft[k]) out[k] = true;
        if ((draft.notes || '').trim()) out.notes = draft.notes.trim();
        if (payment) {
          for (const k of Object.keys(payment)) delete payment[k];
          Object.assign(payment, out);
        } else state.data.payments.push(out);
        changed();
        toast(isNew ? 'Payment recorded.' : 'Payment saved.');
        done();
      };
      const del = () => {
        if (!confirm('Delete this payment?')) return;
        state.data.payments = state.data.payments.filter((p) => p !== payment);
        changed();
        toast('Payment deleted.');
        done();
      };
      return dialogFrame(isNew ? 'Record a payment' : 'Payment', body, [
        isNew ? null : h('button', { type: 'button', class: 'btn danger left write', onclick: del }, 'Delete'),
        h('button', { type: 'button', class: 'btn', onclick: close }, 'Cancel'),
        h('button', { type: 'button', class: 'btn primary write', onclick: save }, isNew ? 'Record payment' : 'Save'),
      ], null, true);
    });
  }

  function filteredPayments() {
    const f = state.paymentFilter;
    const q = C.norm(f.q);
    const byId = new Map(state.data.members.map((m) => [m.id, m]));
    return C.paymentsForYear(state.data.payments, state.year, st()).filter((p) => {
      const m = byId.get(p.memberId);
      if (f.method && (p.method || '') !== f.method) return false;
      if (f.unlinked && m) return false;
      if (f.unconfirmed && p.confirmed) return false;
      if (q) {
        const hay = C.norm([p.payer, p.notes, p.reference, m && m.surname, m && m.firstName, m && m.initials].join(' '));
        if (!q.split(' ').every((w) => hay.includes(w))) return false;
      }
      return true;
    }).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  }

  function renderPayments() {
    const f = state.paymentFilter;
    const box = h('div');
    const refresh = () => drawPaymentTable(box);
    const methods = [...new Set(state.data.payments.map((p) => p.method).filter(Boolean))].sort();
    main.append(h('div', { class: 'toolbar' },
      h('input', { type: 'search', placeholder: 'Search payer, member, notes…', value: f.q, oninput: (e) => { f.q = e.target.value; refresh(); } }),
      select([['', 'All methods'], ...methods.map((m) => [m, m])], f.method, (v) => { f.method = v; refresh(); }),
      h('label', null, h('input', { type: 'checkbox', checked: f.unlinked, onchange: (e) => { f.unlinked = e.target.checked; refresh(); } }), ' Not linked to a member'),
      h('label', null, h('input', { type: 'checkbox', checked: f.unconfirmed, onchange: (e) => { f.unconfirmed = e.target.checked; refresh(); } }), ' Not confirmed'),
      h('span', { class: 'grow' }),
      h('button', { class: 'btn', onclick: () => exportCSV(`payments-${safeName(yearText(state.year))}.csv`, C.paymentsCSV(filteredPayments().slice().reverse(), state.data)) }, 'Export CSV'),
      h('button', { class: 'btn primary write', onclick: () => openPayment(null) }, 'Record payment')));
    main.append(box);
    refresh();
  }

  function drawPaymentTable(box) {
    clear(box);
    const byId = new Map(state.data.members.map((m) => [m.id, m]));
    const ps = state.paymentSort;
    const paymentValue = {
      date: (p) => p.date, from: (p) => p.payer,
      member: (p) => { const m = byId.get(p.memberId); return m && C.listName(m); },
      total: (p) => C.paymentTotal(p), method: (p) => p.method,
      conf: (p) => (p.confirmed ? 1 : 0), notes: (p) => p.notes,
    };
    const valueOf = ps.key.startsWith('item:') ? (p) => p.lines[ps.key.slice(5)] || null : paymentValue[ps.key];
    const list = C.sortRows(filteredPayments(), valueOf, ps.dir, (a, b) => (b.date || '').localeCompare(a.date || ''));
    const all = C.itemList(st());
    const yearPayments = C.paymentsForYear(state.data.payments, state.year, st());
    const items = all.filter((i) => i.key === 'club' || i.key === 'indoor' || yearPayments.some((p) => p.lines[i.key]));
    const totals = {};
    let grand = 0;
    const tbody = h('tbody');
    for (const p of list) {
      const m = byId.get(p.memberId);
      const total = C.paymentTotal(p);
      grand += total;
      for (const i of items) totals[i.key] = (totals[i.key] || 0) + (p.lines[i.key] || 0);
      tbody.append(h('tr', { class: 'clickable', onclick: () => openPayment(p) },
        h('td', { class: 'nowrap' }, p.date ? dateText(p.date) : h('span', { class: 'flag-bad' }, 'no date')),
        h('td', null, p.payer || ''),
        h('td', null, m ? memberLabel(m) : h('span', { class: 'flag-warn' }, '⚠ not linked')),
        items.map((i) => h('td', { class: 'num' }, p.lines[i.key] ? money(p.lines[i.key]) : '')),
        h('td', { class: 'num' }, h('strong', null, money(total))),
        h('td', null, p.method || ''),
        h('td', null, p.confirmed ? '✓' : h('span', { class: 'flag-warn' }, 'no')),
        h('td', { class: 'small' }, p.notes || '')));
    }
    box.append(h('p', { class: 'muted small' }, `${list.length} payment${list.length === 1 ? '' : 's'} for membership year ${yearText(state.year)}.`));
    box.append(h('div', { class: 'table-wrap' }, h('table', null,
      h('thead', null, h('tr', null, [
        ['Date', 'date'], ['From', 'from'], ['Member', 'member'],
        ...items.map((i) => [i.name, 'item:' + i.key, 'num']),
        ['Total', 'total', 'num'], ['Method', 'method'], ['Conf.', 'conf'], ['Notes', 'notes'],
      ].map(([t, k, cls]) => sortTh(t, k, ps, () => drawPaymentTable(box), cls)))),
      tbody,
      h('tfoot', null, h('tr', null, h('td', { colspan: 3 }, 'Totals'), items.map((i) => h('td', { class: 'num' }, money(totals[i.key] || 0))),
        h('td', { class: 'num' }, money(grand)), h('td', { colspan: 3 }))))));
  }

  // ------------------------------------------------------------- reports

  function card(label, value, sub) {
    return h('div', { class: 'card' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), sub ? h('div', { class: 'sub' }, sub) : null);
  }

  function simpleTable(headers, rows, foot) {
    return h('table', null,
      h('thead', null, h('tr', null, headers.map(([t, num]) => h('th', { class: num ? 'num' : '' }, t)))),
      h('tbody', null, rows),
      foot ? h('tfoot', null, foot) : null);
  }

  function renderReports() {
    const r = C.yearReport(state.data, state.year);
    const items = C.itemList(st());
    main.append(h('h2', null, `Membership year ${yearText(state.year)}`,
      h('span', { class: 'muted small' }, `  ${dateText(C.yearRange(state.year, st()).from)} to ${dateText(r.yearEnd)}`)));
    main.append(h('div', { class: 'cards' },
      card('Current members', r.currentCount, r.byType.map((t) => `${t.total} ${t.name.toLowerCase()}`).join(', ')),
      card('Subs paid', `${r.paidCount} of ${r.currentCount}`, `${r.partCount} part paid, ${r.unpaidCount} unpaid`),
      card('Subs received', money(r.duesReceived), `of ${money(r.expected)} due`),
      card('Subs outstanding', money(r.outstanding), `${r.owing.length} member${r.owing.length === 1 ? '' : 's'}`),
      card('Club income', money(r.clubIncome), 'all receipts except BMFA items'),
      card('Collected for BMFA', money(r.passThrough), `${r.paymentCount} payments, ${money(r.totalReceived)} in all`)));

    const current = state.data.members.filter((m) => m.status === 'current');
    main.append(h('div', { class: 'toolbar' },
      h('strong', null, 'Email lists:'),
      h('button', { class: 'btn', onclick: () => copyText(emailsOf(current), 'all current members’ emails (and juniors’ parents)') }, 'All current members'),
      h('button', { class: 'btn', onclick: () => copyText(emailsOf(r.owing.map((o) => o.member)), 'emails of members who owe subs') }, 'Members owing subs'),
      h('button', { class: 'btn', onclick: () => copyText(emailsOf(current.filter((m) => ['Y', 'Free'].includes(asOf(m).indoor))), 'indoor flyers’ emails') }, 'Indoor flyers'),
      h('button', { class: 'btn', onclick: () => copyText(current.filter((m) => asOf(m).type === 'J').map((m) => m.parentEmail).filter(Boolean).join('; '), 'juniors’ parents’ emails') }, 'Juniors’ parents'),
      h('button', { class: 'btn', onclick: () => window.print() }, 'Print')));

    const grid = h('div', { class: 'grid2' });
    main.append(grid);

    // Members owing
    grid.append(h('div', { class: 'panel' },
      h('div', { class: 'toolbar' }, h('h3', { class: 'grow' }, `Subs owing (${r.owing.length})`),
        h('button', { class: 'btn', onclick: () => exportCSV(`owing-${safeName(yearText(state.year))}.csv`, C.membersCSV(r.owing.map((o) => o.member), state.data, state.year)) }, 'Export CSV')),
      r.owing.length ? simpleTable([['Member'], ['Type'], ['Due', 1], ['Paid', 1], ['Owes', 1], ['Email']],
        r.owing.map(({ member: m, dues: d }) => h('tr', { class: 'clickable', onclick: () => openMember(m) },
          h('td', null, memberLabel(m)), h('td', null, asOf(m).type || ''), h('td', { class: 'num' }, money(d.due)), h('td', { class: 'num' }, money(d.paid)),
          h('td', { class: 'num flag-bad' }, money(d.outstanding)), h('td', { class: 'small' }, m.email || (asOf(m).type === 'J' ? m.parentEmail || '' : '')))),
        h('tr', null, h('td', { colspan: 4 }, 'Total'), h('td', { class: 'num' }, money(r.outstanding)), h('td')))
        : h('p', { class: 'muted' }, 'Everyone has paid.')));

    // Membership numbers, like the spreadsheet's Report sheet
    const tot = r.byType.reduce((a, t) => ({ total: a.total + t.total, retained: a.retained + t.retained, new: a.new + t.new }), { total: 0, retained: 0, new: 0 });
    grid.append(h('div', { class: 'panel' }, h('h3', null, 'Membership numbers'),
      simpleTable([['Type'], ['Retained', 1], ['New', 1], ['Total', 1]],
        r.byType.map((t) => h('tr', null, h('td', null, t.name), h('td', { class: 'num' }, t.retained), h('td', { class: 'num' }, t.new), h('td', { class: 'num' }, t.total))),
        h('tr', null, h('td', null, 'Totals'), h('td', { class: 'num' }, tot.retained), h('td', { class: 'num' }, tot.new), h('td', { class: 'num' }, tot.total))),
      h('p', { class: 'muted small' }, `New means a joining date within ${yearText(state.year)}. ${r.notRenewed.length} on the not-renewed list.`)));

    // Receipts by item
    const itemRows = items.filter((i) => r.itemTotals[i.key]).map((i) => h('tr', null,
      h('td', null, i.name), h('td', null, i.passThrough ? 'BMFA' : 'Club'), h('td', { class: 'num' }, money(r.itemTotals[i.key]))));
    grid.append(h('div', { class: 'panel' }, h('h3', null, 'Receipts by item'),
      simpleTable([['Item'], ['For'], ['Amount', 1]], itemRows,
        h('tr', null, h('td', { colspan: 2 }, 'Total received'), h('td', { class: 'num' }, money(r.totalReceived)))),
      h('p', { class: 'muted small' }, 'Counts payments recorded against this membership year.')));

    // By month
    const months = Object.keys(r.byMonth).sort();
    grid.append(h('div', { class: 'panel' }, h('h3', null, 'Receipts by month'),
      simpleTable([['Month'], ['Payments', 1], ['Club', 1], ['BMFA', 1]],
        months.map((mo) => {
          const v = r.byMonth[mo];
          const label = mo === 'undated' ? 'No date' : new Date(+mo.slice(0, 4), +mo.slice(5, 7) - 1, 1).toLocaleDateString(st().locale, { month: 'long', year: 'numeric' });
          return h('tr', null, h('td', null, label), h('td', { class: 'num' }, v.count), h('td', { class: 'num' }, money(v.club)), h('td', { class: 'num' }, money(v.passThrough)));
        })),
      h('h3', { style: 'margin-top:1rem' }, 'By payment method'),
      simpleTable([['Method'], ['Amount', 1]], Object.entries(r.byMethod).sort().map(([k, v]) => h('tr', null, h('td', null, k), h('td', { class: 'num' }, money(v)))))));

    // BMFA
    grid.append(h('div', { class: 'panel' }, h('h3', null, `BMFA membership ending before ${dateText(r.yearEnd)} (${r.bmfaIssues.length})`),
      r.bmfaIssues.length ? simpleTable([['Member'], ['BMFA no.'], ['Type'], ['Expires']],
        r.bmfaIssues.map((m) => h('tr', { class: 'clickable', onclick: () => openMember(m) },
          h('td', null, memberLabel(m)), h('td', null, m.bmfaNumber || ''), h('td', null, m.bmfaType || ''),
          h('td', { class: 'nowrap' }, m.bmfaExpires ? dateText(m.bmfaExpires) : h('span', { class: 'flag-bad' }, 'not recorded')))))
        : h('p', { class: 'muted' }, 'All current members have BMFA cover to the end of the year.')));

    // Unlinked payments
    if (r.unlinked.length) {
      grid.append(h('div', { class: 'panel' }, h('h3', null, `Payments not linked to a member (${r.unlinked.length})`),
        h('p', { class: 'muted small' }, 'These don’t count towards anyone’s subs. Open one and choose the member.'),
        simpleTable([['Date'], ['From'], ['Amount', 1], ['Notes']],
          r.unlinked.map((p) => h('tr', { class: 'clickable', onclick: () => openPayment(p) },
            h('td', { class: 'nowrap' }, dateText(p.date)), h('td', null, p.payer || ''), h('td', { class: 'num' }, money(C.paymentTotal(p))), h('td', { class: 'small' }, p.notes || ''))))));
    }
  }

  // -------------------------------------------------------------- import

  async function readSheets(file) {
    if (/\.csv$/i.test(file.name)) return I.sheetsFromCSV(file.name, await file.text());
    if (/\.xlsx$/i.test(file.name)) return X.readXlsx(await file.arrayBuffer());
    throw new Error('Choose an .xlsx (Excel) or .csv file. Older .xls files need saving as .xlsx first.');
  }

  function fileButton(label, accept, onfile) {
    const input = h('input', { type: 'file', accept, hidden: true, onchange: async (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) onfile(f); } });
    return [input, h('button', { class: 'btn primary', onclick: () => input.click() }, label)];
  }

  function listBox(title, lines, max) {
    if (!lines.length) return null;
    const shown = lines.slice(0, max || 30);
    return h('div', null, h('strong', null, title), h('ul', { class: 'compact small' }, shown.map((l) => h('li', null, l)),
      lines.length > shown.length ? h('li', { class: 'muted' }, `…and ${lines.length - shown.length} more`) : null));
  }

  function renderImport() {
    const pi = state.pendingImport;
    main.append(h('h2', null, 'Import from spreadsheets'));
    main.append(h('p', { class: 'muted' },
      'Load your membership list first, then each year’s payments workbook. Excel files (.xlsx) are read directly; CSV works too. ',
      'Nothing changes until you confirm.'));

    // Members
    const mp = h('div', { class: 'panel' }, h('h3', null, '1. Membership list'),
      h('p', { class: 'muted small' }, 'Reads every sheet with “Name” and “First name” columns. The sheet name sets the status: “Not Renewed”, “Left” and “Historical” sheets are marked so; any other sheet is current members. Report and statistics sheets are skipped.'),
      fileButton('Choose membership workbook…', '.xlsx,.csv', async (file) => {
        try {
          const sheets = await readSheets(file);
          pi.members = Object.assign({ file: file.name }, I.importMembership(sheets, st()));
        } catch (e) {
          pi.members = { file: file.name, error: e.message };
        }
        render();
      }));
    main.append(mp);
    if (pi.members) mp.append(memberImportPreview(pi.members));

    // Payments
    const pp = h('div', { class: 'panel' }, h('h3', null, '2. Payments workbook'),
      h('p', { class: 'muted small' }, 'Reads sheets with a “From” column and a date column, one column per item (Club sub., Indoor sub., BMFA sub., …). Payers are matched to members by name, e.g. “P Ashworth”; “For R Baines” in the notes links the payment to that member. The “Payments to BMFA” sheet (money paid out) is skipped.'),
      state.data.members.length ? fileButton('Choose payments workbook…', '.xlsx,.csv', async (file) => {
        try {
          const sheets = await readSheets(file);
          const year = I.detectPaymentsYear(sheets, st()) || state.year;
          pi.payments = { file: file.name, sheets, year };
          computePaymentImport();
        } catch (e) {
          pi.payments = { file: file.name, error: e.message };
        }
        render();
      }) : h('p', { class: 'notice' }, 'Import the membership list first, so payments can be matched to members.'));
    main.append(pp);
    if (pi.payments) pp.append(paymentImportPreview(pi.payments));
  }

  function computePaymentImport() {
    const pp = state.pendingImport.payments;
    pp.result = I.importPayments(pp.sheets, state.data.members, st(), { year: pp.year });
  }

  function memberImportPreview(res) {
    if (res.error) return h('div', { class: 'error-box' }, `${res.file}: ${res.error}`);
    const byType = {};
    for (const m of res.members) {
      const k = C.statusName(m.status);
      byType[k] = byType[k] || {};
      byType[k][m.type || '?'] = (byType[k][m.type || '?'] || 0) + 1;
    }
    const existing = state.data.members.length;
    const mode = existing ? (res.mode || 'merge') : 'replace';
    const merge = mode === 'merge' ? C.mergeMembers(state.data.members, res.members) : null;
    const finish = (msg) => {
      state.pendingImport.members = null;
      changed();
      state.view = 'members';
      render();
      toast(msg);
    };
    const apply = () => {
      if (merge) {
        state.data.members = merge.members;
        finish(`Merged: ${merge.added.length} added, ${merge.updated.length} updated.`);
        return;
      }
      const result = replaceMembers(res.members);
      finish(`Imported ${res.members.length} members.` + (result.relinked || result.lost ? ` Payments re-linked: ${result.relinked}; now unlinked: ${result.lost}.` : ''));
    };
    const modeChoice = existing ? h('div', { class: 'toolbar' },
      h('label', null, h('input', { type: 'radio', name: 'import-mode', checked: mode === 'merge', onchange: () => { res.mode = 'merge'; render(); } }), ' Update existing members (keeps what is not in the file)'),
      h('label', null, h('input', { type: 'radio', name: 'import-mode', checked: mode === 'replace', onchange: () => { res.mode = 'replace'; render(); } }), ' Replace the whole list')) : null;
    const fieldLabel = (f) => f.replace(/([A-Z])/g, ' $1').toLowerCase();
    const mergeSummary = merge ? h('div', null,
      h('p', null, `${merge.added.length} new, ${merge.updated.length} changed, ${merge.members.length - merge.added.length - merge.updated.length - merge.notInImport.length} unchanged, ${merge.notInImport.length} not in the file (kept).`),
      listBox('Changes:', merge.changes.map((c) => `${c.member}: ${fieldLabel(c.field)} ${c.from ? `${c.from} → ` : 'set to '}${c.to}`), 40),
      listBox('New members:', merge.added.map((m) => C.listName(m))),
      listBox('In the app but not in the file (left as they are):', merge.notInImport.map((m) => C.listName(m))),
      listBox('Names matching more than one member, added as new. Check for duplicates:', merge.ambiguous)) : null;
    return h('div', null,
      h('h3', { style: 'margin-top:1rem' }, `Ready to import from ${res.file}`),
      simpleTable([['Sheet'], ['Imported as'], ['Members', 1]],
        res.sheets.map((s) => h('tr', null, h('td', null, s.name), h('td', null, C.statusName(s.status)), h('td', { class: 'num' }, s.count)))),
      res.skipped.length ? h('p', { class: 'muted small' }, 'Skipped sheets: ' + res.skipped.join(', ')) : null,
      h('p', null, Object.entries(byType).map(([k, v]) => `${k}: ` + Object.entries(v).map(([t, n]) => `${n} ${C.typeName(t, st()) || t}`).join(', ')).join(' · ')),
      listBox('Please check:', res.warnings),
      modeChoice,
      mergeSummary,
      existing && !merge ? h('p', { class: 'notice' }, `This replaces the ${existing} members already here. Existing payments are re-linked to the new records by BMFA number or name.`) : null,
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', onclick: apply }, merge ? 'Merge into members' : `Import ${res.members.length} members`),
        h('button', { class: 'btn', onclick: () => { state.pendingImport.members = null; render(); } }, 'Cancel')));
  }

  /** Swap in a new member list and point existing payments at the new records. */
  function replaceMembers(newMembers) {
    const old = new Map(state.data.members.map((m) => [m.id, m]));
    const byBmfa = new Map(newMembers.filter((m) => m.bmfaNumber).map((m) => [m.bmfaNumber, m]));
    const index = C.memberIndex(newMembers);
    let relinked = 0, lost = 0;
    for (const p of state.data.payments) {
      if (!p.memberId) continue;
      const o = old.get(p.memberId);
      let n = o && o.bmfaNumber && byBmfa.get(o.bmfaNumber);
      if (!n && o) n = C.matchMember(`${o.firstName || o.initials || ''} ${o.surname}`, index);
      if (n) { p.memberId = n.id; relinked++; } else { delete p.memberId; lost++; }
    }
    state.data.members = newMembers;
    return { relinked, lost };
  }

  function paymentImportPreview(pp) {
    if (pp.error) return h('div', { class: 'error-box' }, `${pp.file}: ${pp.error}`);
    const res = pp.result;
    const items = C.itemList(st());
    const already = C.paymentsForYear(state.data.payments, pp.year, st()).length;
    const apply = (replace) => {
      if (replace) state.data.payments = state.data.payments.filter((p) => C.paymentYear(p, st()) !== pp.year);
      state.data.payments.push(...res.payments);
      const methods = st().paymentMethods || [];
      for (const p of res.payments) if (p.method && !methods.some((m) => C.norm(m) === C.norm(p.method))) methods.push(p.method);
      st().paymentMethods = methods;
      state.pendingImport.payments = null;
      state.year = pp.year;
      changed();
      state.view = 'payments';
      render();
      toast(`Imported ${res.payments.length} payments for ${yearText(pp.year)}.`);
    };
    const yearSel = select(yearOptions().concat([[pp.year, yearText(pp.year)]]).filter((v, i, a) => a.findIndex((x) => +x[0] === +v[0]) === i),
      pp.year, (v) => { pp.year = +v; computePaymentImport(); render(); });
    const grand = Object.values(res.totals).reduce((a, b) => a + b, 0);
    return h('div', null,
      h('h3', { style: 'margin-top:1rem' }, `Ready to import from ${pp.file}`),
      h('p', null, 'These payments are for membership year ', yearSel, h('span', { class: 'muted small' }, '  (read from the sheet title; change it if wrong)')),
      simpleTable([['Sheet'], ['Payments', 1]], res.sheets.map((s) => h('tr', null, h('td', null, s.name), h('td', { class: 'num' }, s.count)))),
      res.skippedSheets.length ? h('p', { class: 'muted small' }, 'Skipped sheets: ' + res.skippedSheets.join(', ')) : null,
      h('p', { class: 'muted small' }, 'Totals by item. Check these against the column totals in your spreadsheet:'),
      simpleTable([['Item'], ['Total', 1]], items.filter((i) => res.totals[i.key]).map((i) => h('tr', null, h('td', null, i.name), h('td', { class: 'num' }, money(res.totals[i.key])))),
        h('tr', null, h('td', null, 'Total'), h('td', { class: 'num' }, money(grand)))),
      listBox(`Not matched to a member (${res.unlinked.length}). They are imported and you can link them afterwards:`,
        res.unlinked.map((p) => `${p.payer || '(no name)'}, ${money(C.paymentTotal(p))}${p.notes ? ' (' + p.notes + ')' : ''}`)),
      listBox('Rows skipped because they have no amounts:', res.skippedRows.map((r) => `${r.where}: ${r.from}${r.notes ? ' (' + r.notes + ')' : ''}`)),
      listBox('Please check:', res.warnings),
      h('div', { class: 'toolbar' },
        already ? [
          h('button', { class: 'btn primary', onclick: () => apply(true) }, `Replace the ${already} payments already recorded for ${yearText(pp.year)}`),
          h('button', { class: 'btn', onclick: () => apply(false) }, `Add to them (${res.payments.length})`),
        ] : h('button', { class: 'btn primary', onclick: () => apply(false) }, `Import ${res.payments.length} payments`),
        h('button', { class: 'btn', onclick: () => { state.pendingImport.payments = null; render(); } }, 'Cancel')));
  }

  // ------------------------------------------------------------ settings

  const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  /** Encryption is always on for GitHub storage; here you can change the passphrase. */
  function encryptionPanel(refresh) {
    if (!K || !state.store || state.store.kind !== 'github') return null;
    const change = async () => {
      const pass = await askNewPassphrase('Change passphrase', 'Choose a new passphrase. The files are re-encrypted with it the next time they save, and you will need the new one from then on.');
      if (pass == null) return;
      toast('Encrypting…');
      state.cryptor = await K.Cryptor.create(pass);
      changed();
      refresh();
      toast('Passphrase changed. The files are being saved with it.');
    };
    if (state.readOnly) return h('div', { class: 'panel' }, h('h3', null, 'Data encryption'), h('p', null, '🔒 Always on for data kept in GitHub. The passphrase can only be changed with a read and write token.'));
    return h('div', { class: 'panel' }, h('h3', null, 'Data encryption'),
      h('p', null, '🔒 Always on for data kept in GitHub. Members and payments are encrypted with your passphrase before they are saved, and you enter it each time you open the data.'),
      h('div', { class: 'toolbar' }, h('button', { class: 'btn', onclick: change }, 'Change passphrase…')));
  }

  /** Download the three data files as plain, readable JSON (the same files "Open files" reads). */
  function exportPlainPanel() {
    const go = async () => {
      if (!confirm('This downloads members.json, payments.json and settings.json WITHOUT encryption. They hold members\u2019 personal details in readable form, so keep them somewhere safe and delete them when you no longer need them. Download them?')) return;
      const files = C.serialise(state.data);
      for (const name of Object.keys(files)) {
        S.download(name, files[name], 'application/json');
        await new Promise((r) => setTimeout(r, 300)); // browsers drop rapid back-to-back downloads
      }
      toast('Downloaded 3 unencrypted files.');
    };
    return h('div', { class: 'panel' }, h('h3', null, 'Export data'),
      h('p', null, 'Download an unencrypted copy of the data as three JSON files, for a backup or to open in the app from files. Anyone who gets these files can read them, so store them securely.'),
      h('div', { class: 'toolbar' }, h('button', { class: 'btn keep', onclick: go }, 'Export unencrypted JSON…')));
  }

  function renderSettings() {
    const draft = JSON.parse(JSON.stringify(st()));
    const err = h('div');
    const rerender = () => { const y = window.scrollY; clear(main); build(); window.scrollTo(0, y); };

    function build() {
      main.append(h('h2', null, 'Settings'), err);
      main.append(h('div', { class: 'panel' }, h('h3', null, 'Club'),
        h('div', { class: 'fields' },
          h('label', null, 'Club name', h('input', { type: 'text', value: draft.clubName, oninput: (e) => { draft.clubName = e.target.value; } })),
          h('label', null, 'Membership year starts', select(MONTH_NAMES.map((m, i) => [i + 1, m]), draft.yearStartMonth, (v) => { draft.yearStartMonth = +v; })),
          h('label', null, 'Dates in imported files', select([['DMY', 'Day/month/year (UK)'], ['MDY', 'Month/day/year (US)']], draft.dateOrder, (v) => { draft.dateOrder = v; })),
          h('label', { class: 'wide' }, 'Payment methods (one per line)',
            h('textarea', { rows: 3, value: (draft.paymentMethods || []).join('\n'), oninput: (e) => { draft.paymentMethods = e.target.value.split('\n').map((s) => s.trim()).filter(Boolean); } })))));

      main.append(encryptionPanel(rerender));
      main.append(exportPlainPanel());

      // Membership types
      main.append(h('div', { class: 'panel' }, h('h3', null, 'Membership types'),
        h('table', null, h('thead', null, h('tr', null, h('th', null, 'Code (as in the spreadsheet)'), h('th', null, 'Name'), h('th'))),
          h('tbody', null, draft.membershipTypes.map((t, i) => h('tr', null,
            h('td', null, h('input', { type: 'text', value: t.code, size: 4, oninput: (e) => { t.code = e.target.value.trim(); } })),
            h('td', null, h('input', { type: 'text', value: t.name, oninput: (e) => { t.name = e.target.value; } })),
            h('td', null, h('button', { class: 'btn danger', onclick: () => { draft.membershipTypes.splice(i, 1); rerender(); } }, 'Remove')))))),
        h('p', null, h('button', { class: 'btn', onclick: () => { draft.membershipTypes.push({ code: '', name: '' }); rerender(); } }, 'Add type'))));

      // Fees
      const fp = h('div', { class: 'panel' }, h('h3', null, 'Fees'),
        h('p', { class: 'muted small' }, 'Each schedule applies from its year until a later schedule takes over. When fees change, add a schedule for the new year so earlier years still show what was due then.'));
      draft.feeSchedules.sort((a, b) => a.fromYear - b.fromYear).forEach((s, si) => {
        s.club = s.club || {};
        s.indoorByMonth = s.indoorByMonth || [];
        const r = C.yearRange(s.fromYear, draft);
        fp.append(h('fieldset', null, h('legend', null, `From ${C.yearLabel(s.fromYear, draft)}: renewals from ${C.formatDate(r.from, draft)}`),
          h('div', { class: 'fields' },
            h('label', null, 'Applies from membership year', h('input', { type: 'number', value: s.fromYear, oninput: (e) => { s.fromYear = +e.target.value; } })),
            draft.membershipTypes.map((t) => h('label', null, `Club sub: ${t.name || t.code}`, moneyInput(s.club[t.code], (v) => { s.club[t.code] = C.parseMoney(v) || 0; }))),
            h('label', null, 'Indoor flyer sub (full year)', moneyInput(s.indoor, (v) => { s.indoor = C.parseMoney(v) || 0; }))),
          h('div', { class: 'checks' }, h('label', null,
            h('input', { type: 'checkbox', checked: !!s.clubProRata, onchange: (e) => { s.clubProRata = e.target.checked; } }),
            'New members pay a twelfth of the club sub for each remaining month of the year, including the month they join')),
          h('p', { class: 'small muted', style: 'margin-top:.8rem' }, 'Indoor sub for a new member who joins in each month (leave blank for the full fee). Joining in the renewal month is always the full fee:'),
          h('table', { class: 'month-table' }, h('tbody', null,
            [0, 6].map((start) => h('tr', null, MONTH_NAMES.slice(start, start + 6).map((mn, j) => {
              const i = start + j;
              if (i === draft.yearStartMonth - 1) return h('td', null, h('div', { class: 'small muted' }, mn.slice(0, 3)), h('div', { class: 'small' }, 'full fee'));
              return h('td', null, h('div', { class: 'small muted' }, mn.slice(0, 3)),
                moneyInput(s.indoorByMonth[i], (v) => { const p = C.parseMoney(v); s.indoorByMonth[i] = v.trim() === '' || p == null ? null : p; }));
            }))))),
          draft.feeSchedules.length > 1 ? h('p', null, h('button', { class: 'btn danger', onclick: () => { draft.feeSchedules.splice(si, 1); rerender(); } }, 'Remove this schedule')) : null));
      });
      fp.append(h('button', {
        class: 'btn', onclick: () => {
          const last = draft.feeSchedules[draft.feeSchedules.length - 1];
          draft.feeSchedules.push(Object.assign(JSON.parse(JSON.stringify(last)), { fromYear: last.fromYear + 1 }));
          rerender();
        },
      }, 'Add a schedule for a later year'));
      main.append(fp);

      // Items
      const used = new Set();
      for (const p of state.data.payments) for (const k in p.lines) used.add(k);
      main.append(h('div', { class: 'panel' }, h('h3', null, 'Payment items'),
        h('p', { class: 'muted small' }, 'The columns of a payment. Club sub and Indoor sub count towards members’ subs. Items collected for the BMFA are shown separately from club income.'),
        h('table', null, h('thead', null, h('tr', null, h('th', null, 'Name'), h('th', null, 'Collected for BMFA'), h('th'))),
          h('tbody', null, draft.items.map((it, i) => h('tr', null,
            h('td', null, h('input', { type: 'text', value: it.name, oninput: (e) => { it.name = e.target.value; } }),
              it.key === 'club' || it.key === 'indoor' ? h('span', { class: 'muted small' }, ' (counts as subs)') : null),
            h('td', null, h('input', { type: 'checkbox', checked: !!it.passThrough, onchange: (e) => { it.passThrough = e.target.checked; } })),
            h('td', null, it.key === 'club' || it.key === 'indoor' ? null : h('button', {
              class: 'btn danger', disabled: used.has(it.key), title: used.has(it.key) ? 'Some payments use this item' : '',
              onclick: () => { draft.items.splice(i, 1); rerender(); },
            }, 'Remove')))))),
        h('p', null, h('button', {
          class: 'btn', onclick: () => {
            let n = 1;
            while (draft.items.some((i) => i.key === 'item' + n)) n++;
            draft.items.push({ key: 'item' + n, name: 'New item' });
            rerender();
          },
        }, 'Add item'))));

      main.append(h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', onclick: save }, 'Save settings'),
        h('button', { class: 'btn', onclick: () => render() }, 'Discard changes')));
    }

    function save() {
      clear(err);
      const problems = [];
      draft.membershipTypes = draft.membershipTypes.filter((t) => t.code || t.name);
      if (draft.membershipTypes.some((t) => !t.code)) problems.push('Every membership type needs a code.');
      const codes = draft.membershipTypes.map((t) => t.code);
      if (new Set(codes).size !== codes.length) problems.push('Membership type codes must be different.');
      const years = draft.feeSchedules.map((s) => s.fromYear);
      if (years.some((y) => !(y > 1900 && y < 3000))) problems.push('Each fee schedule needs a sensible starting year.');
      if (new Set(years).size !== years.length) problems.push('Two fee schedules start in the same year.');
      if (draft.items.some((i) => !i.name.trim())) problems.push('Every payment item needs a name.');
      if (problems.length) { err.append(h('div', { class: 'error-box' }, problems.join('\n'))); window.scrollTo(0, 0); return; }
      state.data.settings = draft;
      changed();
      render();
      toast('Settings saved.');
    }

    build();
    if (state.readOnly) {
      main.prepend(h('p', { class: 'notice' }, 'Read only: this token cannot save changes, so the settings are shown but locked.'));
      main.querySelectorAll('input, select, textarea, button:not(.keep)').forEach((el) => { el.disabled = true; });
    }
  }

  // ---------------------------------------------------------------- go

  renderStart();
})();
