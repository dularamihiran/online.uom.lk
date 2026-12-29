import { Engine } from './engine.js';
import { parseMcq } from './mcq.js';
import { tryEvaluateMathInput } from './math.js';
import { parseKnowledgeBase } from './kb-format.js';
import { el, renderAnswers, renderMath, renderMcq } from './results.js';
import * as db from './db.js';

const $ = (id) => document.getElementById(id);
const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
let engine = new Engine([]);
let documents = [];

/* ---------- Messages ---------- */

const notices = [];
let unread = 0;
let toastTimer;
function notify(text, bad = false) {
  notices.unshift({ text, at: new Date() });
  notices.length = Math.min(notices.length, 20);
  unread++;
  drawBell();
  const t = $('toast');
  t.textContent = text;
  t.classList.toggle('bad', bad);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), bad ? 8000 : 4000);
}
function drawBell() {
  $('bell-count').textContent = unread;
  $('bell-count').hidden = !unread;
  $('bell-menu').replaceChildren(...(notices.length
    ? notices.map((n) => el('p', {}, n.text, el('br'), el('span', { class: 'small' }, n.at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))))
    : [el('p', {}, 'No notifications yet.')]));
}

/* ---------- Knowledge base ---------- */

async function refresh() {
  const [docs, chunks] = await Promise.all([db.allDocuments(), db.allChunks()]);
  documents = docs;
  engine = new Engine(chunks);
}

async function fetchBundle() {
  try {
    const res = await fetch('./data/knowledge_base.json');
    return res.ok ? parseKnowledgeBase(await res.json()) : null;
  } catch {
    return null; // not included, or offline before the first visit finished
  }
}

/** Loads data/knowledge_base.json on the first run, and again when a newer one is published. */
async function loadBundle() {
  const kb = await fetchBundle();
  if (!kb || (await db.getMeta('included')) === kb.createdAt) return;
  await db.replaceAll(kb.documents, kb.chunks);
  await db.setMeta('included', kb.createdAt);
  await refresh();
  notify(`Loaded ${plural(kb.documents.length, 'included file')}.`);
}

/* ---------- Questions ---------- */

// The box starts small and grows with the text.
function showMode() {
  const box = $('question');
  box.style.height = 'auto';
  if (box.value) box.style.height = `${Math.min(box.scrollHeight + 2, 320)}px`;
  const text = box.value.trim();
  const mcq = text && parseMcq(text);
  const math = !mcq && text && tryEvaluateMathInput(text);
  $('mode').textContent = mcq ? `MCQ, ${mcq.options.length} options` : math ? 'Calculation' : '';
}

function ask(text) {
  text = text.trim();
  if (!text) {
    $('question').focus();
    return;
  }
  const box = $('results');
  const math = !parseMcq(text) && tryEvaluateMathInput(text);
  if (math) {
    box.replaceChildren(...renderMath(math));
    return;
  }
  if (!documents.length) {
    box.replaceChildren(el('p', { class: 'note warn' }, 'No files are loaded yet. Connect to the internet and reload the page.'));
    return;
  }
  const mcq = parseMcq(text);
  box.replaceChildren(...(mcq ? renderMcq(mcq, engine.scoreMcq(mcq)) : renderAnswers(engine.search(text))));
}

/* ---------- Page controls ---------- */

function setOpen(toggle, open) {
  toggle.setAttribute('aria-expanded', String(open));
  const body = $(toggle.getAttribute('aria-controls'));
  if (body) body.hidden = !open;
  const anyOpen = [...document.querySelectorAll('.section-toggle')].some(
    (t) => t.getAttribute('aria-expanded') === 'true' && !$(t.getAttribute('aria-controls'))?.classList.contains('empty')
  );
  $('collapse-all').textContent = anyOpen ? 'Collapse all' : 'Expand all';
}
$('collapse-all').addEventListener('click', () => {
  const open = $('collapse-all').textContent === 'Expand all';
  for (const t of document.querySelectorAll('.section-toggle')) setOpen(t, open);
});
for (const t of document.querySelectorAll('.section-toggle')) {
  t.addEventListener('click', () => setOpen(t, t.getAttribute('aria-expanded') !== 'true'));
}

function go(id) {
  if (id === 'dummy') return;
  if (id === 'status') {
    // Offline status lives in the course index drawer.
    openDrawer(true);
    $('status').focus({ preventScroll: true });
    return;
  }
  showTab('course');
  const target = $(id);
  if (!target) return;
  const card = target.closest('.card');
  const toggle = card && card.querySelector('.section-toggle');
  if (toggle) setOpen(toggle, true);
  target.scrollIntoView();
  if (id === 'qa') $('question').focus({ preventScroll: true });
  else (toggle || target).focus({ preventScroll: true });
}
document.addEventListener('click', (e) => {
  const link = e.target.closest('a[href^="#"]:not(.skip)');
  if (link) {
    e.preventDefault();
    const id = link.getAttribute('href').slice(1);
    if (id !== 'status') openDrawer(false);
    go(id);
  }
  const sidebar = e.target.closest('[data-action="sidebar"]');
  if (sidebar) $('layout').classList.toggle('no-side');
  for (const [b, m] of menus) if (!b.contains(e.target) && (sidebar || !m.contains(e.target))) showMenu(b, m, false);
});

const tabs = [...document.querySelectorAll('[role=tab]')];
function showTab(name) {
  for (const t of tabs) {
    const on = t.id === `tab-${name}`;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
  }
  $('view-course').hidden = name !== 'course';
  $('view-other').hidden = name === 'course';
  $('view-other').setAttribute('aria-labelledby', `tab-${name}`);
}
tabs.forEach((t, i) => {
  t.addEventListener('click', () => showTab(t.id.slice(4)));
  t.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    const next = tabs[(i + step + tabs.length) % tabs.length];
    showTab(next.id.slice(4));
    next.focus();
  });
});
$('back').addEventListener('click', () => go('qa'));

const menus = [[$('bell'), $('bell-menu')], [$('user'), $('user-menu')]];
function showMenu(button, menu, open) {
  menu.hidden = !open;
  button.setAttribute('aria-expanded', String(open));
}
for (const [b, m] of menus) {
  b.addEventListener('click', () => {
    showMenu(b, m, m.hidden);
    if (m.id === 'bell-menu') { unread = 0; $('bell-count').hidden = true; }
  });
}

// Back-to-top button appears once the page has scrolled.
const toTop = $('to-top');
addEventListener('scroll', () => { toTop.hidden = scrollY < 300; }, { passive: true });
toTop.addEventListener('click', () => { scrollTo({ top: 0 }); $('main').focus({ preventScroll: true }); });

function openDrawer(open) {
  if ($('drawer').hidden === !open) return;
  $('drawer').hidden = !open;
  $('drawer-toggle').setAttribute('aria-expanded', String(open));
  (open ? $('drawer-close') : $('drawer-toggle')).focus();
}
$('drawer-toggle').addEventListener('click', () => openDrawer(true));
$('drawer-close').addEventListener('click', () => openDrawer(false));
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  openDrawer(false);
  for (const [b, m] of menus) showMenu(b, m, false);
});

$('ask').addEventListener('submit', (e) => { e.preventDefault(); ask($('question').value); });
$('question').addEventListener('input', showMode);
$('question').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.shiftKey) return;
  const text = $('question').value.trim();
  if (e.ctrlKey || e.metaKey || (!parseMcq(text) && tryEvaluateMathInput(text))) {
    e.preventDefault();
    ask($('question').value);
  }
});
$('clear').addEventListener('click', () => {
  $('question').value = '';
  $('results').replaceChildren();
  showMode();
  $('question').focus();
});

/* ---------- Offline ---------- */

function drawNet() {
  $('net').textContent = navigator.onLine ? 'Online' : 'Offline';
  $('net').classList.toggle('off', !navigator.onLine);
}
addEventListener('online', drawNet);
addEventListener('offline', drawNet);
drawNet();

async function setUpOffline() {
  const ready = $('ready');
  if (!('serviceWorker' in navigator)) {
    ready.textContent = isSecureContext ? 'This browser can’t save the app for offline use.' : 'Offline use needs https:// or localhost.';
    return;
  }
  try {
    await navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' });
    await navigator.serviceWorker.ready;
    ready.textContent = 'Saved on this device. It will open without internet.';
  } catch (err) {
    console.error(err);
    ready.textContent = navigator.onLine ? 'The offline copy could not be saved. Reload to try again.' : 'Connect once so the offline copy can be saved.';
  }
}

/* ---------- Start ---------- */

drawBell();
setUpOffline();
try {
  await refresh();
  await loadBundle();
} catch (err) {
  console.error(err);
  notify(`Storage could not be opened. ${err?.message ?? ''} Private browsing can cause this.`, true);
}
