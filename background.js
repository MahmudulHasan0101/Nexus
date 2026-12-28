const URLS = { chatgpt: 'https://chatgpt.com/', gemini: 'https://gemini.google.com/app', flow: 'https://flow.google.com/' };
const load = async () => (await chrome.storage.local.get({ tasks: [] })).tasks;
const save = tasks => chrome.storage.local.set({ tasks });

async function openSession(task, tool, fresh) {
  const { sessions = {} } = await chrome.storage.local.get('sessions');
  const old = fresh ? null : sessions[tool];
  let tabId = old?.tabId, state = null;
  if (tabId) {
    try {
      await chrome.tabs.get(tabId);
      await chrome.tabs.update(tabId, { active: true });
      state = await chrome.tabs.sendMessage(tabId, { type: 'go', host: new URL(URLS[tool]).hostname }).catch(() => null);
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

const block = task => `[~NEXUS~]\n${JSON.stringify({ results: task.results }, null, 2)}\n[~/NEXUS~]`;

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

async function handle(msg, sender) {
  const tasks = await load();
  const mine = tasks.find(t => t.tabId === sender.tab.id);
  let reply = {};
  if (msg.type === 'add') {
    tasks.unshift({ key: Date.now(), calls: msg.calls, name: msg.name, newSession: msg.newSession, origin: msg.url && new URL(msg.url).hostname === 'claude.ai' ? { tabId: sender.tab.id, url: msg.url } : null, results: [], status: 'saved' });
    reply = { key: tasks[0].key };
  } else if (msg.type === 'delete') {
    tasks.splice(tasks.findIndex(t => t.key === msg.key), 1);
    await chrome.storage.local.remove([`files:${msg.key}`, `out:${msg.key}`, `attach:${msg.key}`]);
  } else if (msg.type === 'run') {
    const task = tasks.find(t => t.key === msg.key);
    task.results = [];
    delete task.delivery;
    await chrome.storage.local.remove([`files:${task.key}`, `out:${task.key}`, `attach:${task.key}`]);
    task.tabId = null;
    await step(task);
    if (!task.tabId) {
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
    if (!mine.tabId) {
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
