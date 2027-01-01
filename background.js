const URLS = { chatgpt: 'https://chatgpt.com/', gemini: 'https://gemini.google.com/app', flow: 'https://flow.google.com/' };
const load = async () => (await chrome.storage.local.get({ tasks: [] })).tasks;
const save = tasks => chrome.storage.local.set({ tasks });

async function openSession(task, tool, fresh) {
  const { sessions = {} } = await chrome.storage.local.get('sessions');
  const old = fresh && tool !== 'flow' ? null : sessions[tool];
  let tabId = old?.tabId, state = null;
  if (tabId) {
    try {
      const tab = await chrome.tabs.get(tabId);
      await chrome.tabs.update(tabId, { active: true });
      const left = tool === 'flow' && old.url.includes('/project') && !tab.url?.includes('/project');
      state = left ? null : await chrome.tabs.sendMessage(tabId, { type: 'go', host: new URL(URLS[tool]).hostname }).catch(() => null);
    } catch { tabId = null; }
  }
  if (state === 'busy') throw new Error('That chat is still working on another task. Run this again when it finishes.');
  if (state !== 'ok') {
    const url = old?.url || URLS[tool];
    if (tabId) await chrome.tabs.update(tabId, { url });
    if (tabId) await chrome.tabs.reload(tabId);
    else tabId = (await chrome.tabs.create({ url })).id;
  }
  sessions[tool] = { tabId, url: old?.url || URLS[tool] };
  await chrome.storage.local.set({ sessions });
  return tabId;
}

async function pressEnter(tabId) {
  const target = { tabId };
  await chrome.debugger.attach(target, '1.3');
  try {
    const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
    await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', ...key });
    await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', { type: 'keyUp', ...key });
  } finally {
    await chrome.debugger.detach(target);
  }
}

async function resolveFiles(task, wantedFiles = []) {
  const out = `out:${task.key}`;
  const { [out]: made = [], library = [] } = await chrome.storage.local.get([out, 'library']);
  const found = [];
  for (const entry of [].concat(wantedFiles)) {
    const all = String(entry).match(/^\{\{([^}]+)\.files\}\}$/);
    if (all) {
      const theirs = made.filter(f => f.id === all[1] && f.name !== 'reply.md');
      if (!theirs.length) throw new Error(`No files from "${all[1]}"`);
      found.push(...theirs.map(f => ({ name: clean(`${f.id}-${f.name}`), url: f.url })));
      continue;
    }
    const name = /^https:/.test(entry) ? String(entry) : String(entry).split('/').pop();
    let file = /^https:/.test(name)
      ? { name: clean(new URL(name).pathname.split('/').pop()), url: name }
      : made.findLast(f => f.name === name || clean(`${f.id}-${f.name}`) === name) || library.findLast(f => f.name === name);
    if (!file && task.origin) {
      const answer = await chrome.tabs.sendMessage(task.origin.tabId, { type: 'fetch', path: new URL(task.origin.url).pathname, name }).catch(() => null);
      file = answer?.file;
    }
    if (!file) throw new Error(`Could not find the file "${name}". Add it with "Add files" under Tasks, then Run again.`);
    if (!file.url.startsWith('data:')) file = { name: file.name, url: await asData(file.url) };
    found.push({ name: file.name, url: file.url });
  }
  if (found.reduce((n, f) => n + f.url.length, 0) > 45e6) throw new Error('The files are too large to attach together');
  return found;
}

async function asData(url) {
  const response = await fetch(url, { credentials: 'include' });
  if (!response.ok) throw new Error(`Could not read ${url}: HTTP ${response.status}`);
  const type = response.headers.get('content-type')?.split(';')[0] || 'application/octet-stream';
  const bytes = new Uint8Array(await response.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return `data:${type};base64,${btoa(binary)}`;
}

async function step(task) {
  while (task.results.length < task.calls.length) {
    const call = task.calls[task.results.length];
    if (String(call.tool).toLowerCase() === 'shell') {
      if (!task.origin || typeof call.command !== 'string' || !call.command.trim()) {
        task.results.push({ id: call.id, status: 'error', error: 'A shell call needs a "command" and must come from a Claude chat' });
        continue;
      }
      Object.assign(task, { tabId: null, waiting: true, running: false, token: Date.now(), status: `waiting for your approval: ${call.id}` });
      const { trusted = [] } = await chrome.storage.local.get('trusted');
      if (call.cwd && trusted.includes(call.cwd) && await isSafe(call.command).catch(() => false)) {
        Object.assign(task, { running: true, status: `running ${call.id}` });
        launch(task.key, task.token, call);
        return;
      }
      const win = await chrome.windows.create({ url: `approve.html?key=${task.key}`, type: 'popup', width: 560, height: 520 });
      task.windowId = win.id;
      return;
    }
    try {
      const plain = String(call.tool).toLowerCase().replace(/[^a-z]/g, '').replace(/^google/, '');
      call.tool = { flow: 'flow', gemini: 'gemini', chatgpt: 'chatgpt' }[plain] || call.tool;
      if (!URLS[call.tool]) throw new Error(`Tool not supported: ${call.tool}`);
      task.prompt = String(call.prompt).replace(/\{\{([^}]+)\.text\}\}/g, (_, id) => {
        const r = task.results.find(x => x.id === id && x.status === 'ok');
        if (!r) throw new Error(`No result from "${id}"`);
        return r.text;
      });
      const { count, aspect } = call.options || {};
      if (call.tool === 'flow' && (count || aspect)) {
        task.prompt += `\n\nOutput settings:${count ? ` make exactly ${count} result(s).` : ''}${aspect ? ` Aspect ratio ${aspect}.` : ''} Do not ask questions; if several images are attached, use the first one.`;
      }
      const attach = await resolveFiles(task, call.files);
      await chrome.storage.local.set({ [`attach:${task.key}`]: attach });
      const fresh = String(call['new-session']) === 'true' || (task.newSession && !task.results.length);
      const tabId = await openSession(task, call.tool, fresh);
      Object.assign(task, { tabId, sent: false, status: `running ${call.id}` });
      return;
    } catch (e) {
      task.results.push({ id: call.id, status: 'error', error: e.message });
    }
  }
  task.tabId = null;
  task.status = task.results.every(r => r.status === 'ok') ? 'done' : 'finished with errors';
}

const block = task => `[~NEXUS~]\n${JSON.stringify({ results: task.results }, null, 2).replace(/~\]/g, '\\u007e]')}\n[~/NEXUS~]`;

const clean = s => String(s).replace(/[<>:"/\\|?*~\x00-\x1f]+/g, '_').replace(/^[. ]+|[. ]+$/g, '').slice(0, 80) || 'file';

const wanted = new Map();
chrome.downloads?.onDeterminingFilename.addListener((item, suggest) => {
  const filename = item.byExtensionId === chrome.runtime.id && wanted.get(item.url);
  if (filename) suggest({ filename, conflictAction: 'uniquify' });
  else suggest();
});

async function frameSheet(url) {
  if (!(await chrome.offscreen.hasDocument())) {
    await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['BLOBS'], justification: 'Take still frames from a generated video' });
  }
  const answer = await chrome.runtime.sendMessage({ type: 'frames', url });
  if (!answer?.sheet) throw new Error(answer?.error || 'No frames returned');
  return answer;
}

async function deliver(key) {
  const task = (await load()).find(t => t.key === key);
  if (!task?.origin) return;
  const stored = `files:${key}`;
  const { [stored]: files = [] } = await chrome.storage.local.get(stored);
  const message = { type: 'deliver', path: new URL(task.origin.url).pathname, text: block(task), files };
  const ask = id => chrome.tabs.sendMessage(id, message).catch(() => null);
  let tabId = task.origin.tabId;
  await chrome.tabs.update(tabId, { active: true }).catch(() => {});
  let answer = await ask(tabId);
  if (!answer) {
    tabId = (await chrome.tabs.create({ url: task.origin.url })).id;
    for (let i = 0; i < 30 && !answer; i++) {
      await new Promise(r => setTimeout(r, 1000));
      answer = await ask(tabId);
    }
  }
  queue = queue.then(async () => {
    const tasks = await load();
    const now = tasks.find(t => t.key === key);
    if (!now) return;
    now.delivery = answer?.ok ? answer.ok : answer?.error || 'Could not reach the Claude chat';
    now.origin.tabId = tabId;
    await save(tasks);
  }).catch(console.error);
}

async function download(task, id, list = []) {
  const folder = clean(task.name || 'NEXUS');
  const files = [], failed = [];
  for (const f of list) {
    const path = `${folder}/${clean(`${id}-${f.name}`)}`;
    try {
      if (f.error) throw new Error(f.error);
      wanted.set(f.url, path);
      await chrome.downloads.download({ url: f.url, filename: path, conflictAction: 'uniquify', saveAs: false });
      files.push(path);
    } catch (e) {
      failed.push(`${path}: ${e.message}`);
    }
  }
  return failed.length ? { files, failed } : { files };
}

importScripts('defaults.js');

// Rules are edited on the Rules page and kept in extension storage. Anything that does not match asks first.
const SECRET = /env|key|secret|passw|token|cred|cookie|history|wallet|\.pem|\.pfx/i;
const plainArg = a => /^[A-Za-z0-9_.\/-]+$/.test(a) && (a === '.' || (!a.startsWith('/') && !a.includes('..') && !/(^|\/)\./.test(a)));

async function isSafe(command) {
  const text = command.trim();
  if (/[\r\n]/.test(text)) return false;
  const { rules = DEFAULT_RULES } = await chrome.storage.local.get('rules');
  const lines = rules.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
  if (lines.some(l => l.startsWith('!') && l.length > 1 && text.toLowerCase().includes(l.slice(1).trim().toLowerCase()))) return false;
  return lines.filter(l => !l.startsWith('!')).some(rule => {
    if (!rule.endsWith(' *')) return text === rule;
    const name = rule.slice(0, -2);
    if (text.toLowerCase() === name.toLowerCase()) return true;
    if (!text.toLowerCase().startsWith(`${name.toLowerCase()} `) || SECRET.test(text)) return false;
    return text.slice(name.length).trim().split(/ +/).every(plainArg);
  });
}

const active = new Set();

function launch(key, token, call) {
  active.add(key);
  runNative(call).then(answer => {
    active.delete(key);
    queue = queue.then(() => finishShell(key, token, answer)).catch(console.error);
  });
}

function runNative({ command, cwd, timeout }) {
  return new Promise(resolve => {
    const port = chrome.runtime.connectNative('com.nexus.shell');
    port.onMessage.addListener(answer => { resolve(answer); port.disconnect(); });
    port.onDisconnect.addListener(() => resolve({ error: `Helper not available: ${chrome.runtime.lastError?.message || 'it closed'}` }));
    port.postMessage({ command, cwd, timeout });
  });
}

function skipRest(task, why) {
  for (const c of task.calls.slice(task.results.length)) task.results.push({ id: c.id, status: 'error', error: why });
}

async function advance(tasks, task) {
  Object.assign(task, { waiting: false, running: false });
  await step(task);
  await save(tasks);
  if (!task.tabId && !task.waiting) deliver(task.key);
}

async function finishShell(key, token, answer) {
  const tasks = await load();
  const task = tasks.find(t => t.key === key);
  if (!task || task.token !== token || !task.running) return;
  const { id } = task.calls[task.results.length];
  const ok = answer.code === 0;
  task.results.push(ok
    ? { id, status: 'ok', text: answer.output }
    : { id, status: 'error', error: answer.error || `Exit code ${answer.code}`, text: answer.output });
  if (!ok) skipRest(task, 'Skipped because an earlier command failed');
  await advance(tasks, task);
}

async function approval(msg, sender) {
  if (!sender.url?.startsWith(chrome.runtime.getURL('approve.html'))) return {};
  const tasks = await load();
  const task = tasks.find(t => t.key === msg.key);
  if (!task?.waiting || task.running) return {};
  const call = task.calls[task.results.length];
  if (msg.type === 'pending') return { command: call.command, cwd: call.cwd, timeout: call.timeout, token: task.token };
  if (msg.token !== task.token) return {};
  if (!msg.allow) {
    skipRest(task, 'The user did not allow this command');
    await advance(tasks, task);
    return {};
  }
  Object.assign(task, { running: true, status: `running ${call.id}` });
  await save(tasks);
  const { key, token } = task;
  if (msg.trust && call.cwd) {
    const { trusted = [] } = await chrome.storage.local.get('trusted');
    await chrome.storage.local.set({ trusted: [...new Set([...trusted, call.cwd])] });
  }
  launch(key, token, call);
  return {};
}

chrome.windows.onRemoved.addListener(id => {
  queue = queue.then(async () => {
    const tasks = await load();
    const task = tasks.find(t => t.windowId === id && t.waiting && !t.running);
    if (!task) return;
    skipRest(task, 'The user closed the approval window');
    await advance(tasks, task);
  }).catch(console.error);
});

async function handle(msg, sender) {
  if (msg.type === 'pending' || msg.type === 'decide') return approval(msg, sender);
  const tasks = await load();
  const mine = tasks.find(t => t.tabId === sender.tab.id);
  let reply = {};
  if (msg.type === 'add') {
    tasks.unshift({ key: Date.now(), calls: msg.calls, name: msg.name, newSession: msg.newSession, origin: msg.url && new URL(msg.url).hostname === 'claude.ai' ? { tabId: sender.tab.id, url: msg.url } : null, results: [], status: 'saved' });
    reply = { key: tasks[0].key };
  } else if (msg.type === 'delete') {
    const at = tasks.findIndex(t => t.key === msg.key);
    if (at !== -1) tasks.splice(at, 1);
    await chrome.storage.local.remove([`files:${msg.key}`, `out:${msg.key}`, `attach:${msg.key}`]);
  } else if (msg.type === 'run' && !active.has(msg.key)) {
    const task = tasks.find(t => t.key === msg.key);
    task.results = [];
    delete task.delivery;
    await chrome.storage.local.remove([`files:${task.key}`, `out:${task.key}`, `attach:${task.key}`]);
    Object.assign(task, { tabId: null, waiting: false, running: false });
    await step(task);
    if (!task.tabId && !task.waiting) {
      await save(tasks);
      deliver(task.key);
    }
    for (const t of tasks) if (t !== task && task.tabId && t.tabId === task.tabId) Object.assign(t, { tabId: null, status: 'interrupted' });
  } else if (msg.type === 'job' && mine && !mine.sent) {
    mine.sent = true;
    const attach = `attach:${mine.key}`;
    const { [attach]: files = [] } = await chrome.storage.local.get(attach);
    reply = { prompt: mine.prompt, tool: mine.calls[mine.results.length].tool, files };
  } else if (msg.type === 'finished' && mine) {
    const { id, tool } = mine.calls[mine.results.length];
    const { sessions = {} } = await chrome.storage.local.get('sessions');
    if (sessions[tool]?.tabId === sender.tab.id && msg.url) {
      sessions[tool].url = msg.url;
      await chrome.storage.local.set({ sessions });
    }
    const result = msg.error
      ? { id, status: 'error', error: msg.error }
      : { id, status: 'ok', text: msg.text, ...await download(mine, id, msg.files) };
    mine.results.push(result);
    const sheets = [], videos = [];
    let videoBytes = 0;
    for (const f of msg.files || []) {
      if (!f.url || !(/^data:video/.test(f.url) || /^video-.*\.(mp4|webm)$/.test(f.name))) continue;
      try {
        const name = clean(`${id}-${f.name}-frames.jpg`);
        const { sheet, video } = await frameSheet(f.url);
        sheets.push({ name, url: sheet });
        if (video && videoBytes + video.length < 40e6) {
          videoBytes += video.length;
          videos.push({ name: clean(`${id}-${f.name}`), url: video });
        }
        result.check = 'The video is attached if this chat accepts it. The "frames" image shows stills in time order in case it does not. Audio and motion cannot be judged from stills.';
        (result.frames ||= []).push(name);
      } catch (e) {
        (result.failed ||= []).push(`Frames of ${f.name}: ${e.message}`);
      }
    }
    const stored = `files:${mine.key}`;
    const { [stored]: kept = [] } = await chrome.storage.local.get(stored);
    kept.push(...sheets);
    kept.push(...(msg.files || []).filter(f => f.url?.startsWith('data:') && !/^data:(video|audio)/.test(f.url)).map(f => ({ name: clean(`${id}-${f.name}`), url: f.url })));
    kept.push(...videos);
    await chrome.storage.local.set({ [stored]: kept });
    const out = `out:${mine.key}`;
    const { [out]: made = [] } = await chrome.storage.local.get(out);
    const full = new Map(videos.map(v => [v.name, v.url]));
    made.push(...(msg.files || []).filter(f => f.url).map(f => ({ id, name: f.name, url: full.get(clean(`${id}-${f.name}`)) || f.url })));
    made.push(...sheets.map(s => ({ id, name: s.name, url: s.url })));
    await chrome.storage.local.set({ [out]: made });
    if (msg.error) Object.assign(mine, { tabId: null, status: 'failed' });
    else await step(mine);
    if (!mine.tabId && !mine.waiting) {
      reply = { copy: block(mine) };
      await save(tasks);
      deliver(mine.key);
    }
  } else if (msg.type === 'deliver') {
    deliver(msg.key);
  } else if (msg.type === 'result') {
    reply = { copy: block(tasks.find(t => t.key === msg.key)) };
  }
  await save(tasks);
  return reply;
}

async function start() {
  const { id } = await chrome.tabs.create({ url: 'https://claude.ai/new' });
  const text = await (await fetch(chrome.runtime.getURL('instructions.txt'))).text();
  for (let i = 0; i < 30; i++) {
    await new Promise(r => setTimeout(r, 1000));
    if (await chrome.tabs.sendMessage(id, { type: 'instruct', text }).catch(() => null)) return;
  }
}

let queue = Promise.resolve();
chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (msg.type === 'start') {
    start().catch(console.error);
    respond({});
    return;
  }
  if (msg.type === 'enter') {
    pressEnter(sender.tab.id).then(() => respond({}), e => respond({ error: e.message }));
    return true;
  }
  queue = queue.then(() => handle(msg, sender)).then(respond, e => respond({ error: e.message }));
  return true;
});
