(() => {
  const SITES = {
    chatgpt: {
      input: '#prompt-textarea, div.ProseMirror[contenteditable="true"]',
      send: '#composer-submit-button, [data-testid="send-button"], button[aria-label="Send prompt"], button[aria-label="Send message"]',
      stop: '[data-testid="stop-button"], button[aria-label^="Stop"]',
      reply: '[data-turn="assistant"], [data-message-author-role="assistant"]',
      turn: '[data-turn="assistant"], [data-testid^="conversation-turn"]'
    },
    gemini: {
      input: '.ql-editor[contenteditable="true"]',
      send: 'button[aria-label="Send message"], button.send-button',
      stop: 'button[aria-label="Stop response"], button.send-button.stop',
      reply: 'model-response',
      turn: 'model-response'
    }
  };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const send = msg => chrome.runtime.sendMessage(msg);

  function copy(text) {
    const area = document.createElement('textarea');
    area.value = text;
    document.documentElement.append(area);
    area.select();
    document.execCommand('copy');
    area.remove();
  }

  async function waitFor(get, seconds, what) {
    for (let i = 0; i < seconds * 2; i++) {
      const value = get();
      if (value) return value;
      await sleep(500);
    }
    throw new Error(`Timed out waiting for ${what}`);
  }

  let banner;
  function note(text) {
    if (!banner) {
      banner = document.createElement('div');
      banner.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;padding:8px 14px;border-radius:6px;background:#12343b;color:#fff;font:13px system-ui,sans-serif';
      document.documentElement.append(banner);
    }
    banner.textContent = `Nexus: ${text}`;
  }

  async function askFlow(prompt, files) {
    const shown = e => e.getClientRects().length;
    const all = css => [...document.querySelectorAll(css)].filter(shown);
    const label = b => `${b.getAttribute('aria-label') || ''} ${b.innerText}`;
    const box = () => all('textarea, [contenteditable="true"], [role="textbox"]').filter(e => !/search/i.test(e.getAttribute('aria-label') || e.placeholder || '')).at(-1);
    const typed = () => (box()?.value || box()?.innerText || '').trim();
    const newProject = () => all('button, a, [role="button"]').find(b => /new project/i.test(label(b)));

    note('Opening a Flow project...');
    await waitFor(() => newProject() || box(), 60, 'Flow (are you signed in?)');
    await sleep(2000);
    if (!location.pathname.includes('/project') && newProject()) {
      newProject().click();
      await sleep(3000);
    }
    await waitFor(box, 60, 'the Flow prompt box');
    await sleep(4000);

    const media = () => all('video, img')
      .map(e => ({ el: e, video: e.tagName === 'VIDEO', src: e.currentSrc || e.src || e.querySelector('source')?.src }))
      .filter(m => m.src && (m.video || (m.el.complete && m.el.naturalWidth > 256)));
    const count = re => (document.body.innerText.match(re) || []).length;
    const busy = () => count(/\b\d{1,3}\s?%/g);
    const failures = () => count(/\bfailed\b|couldn.t generate|unusual activity|not enough credits/gi);

    await attach(files, box);
    const lines = () => document.body.innerText.split('\n').map(l => l.trim()).filter(Boolean);
    const oldLines = new Set(lines());
    const question = () => lines().find(l => l.length > 25 && l.endsWith('?') && !oldLines.has(l) && !prompt.includes(l));
    note('Pasting the prompt...');
    box().focus();
    if (box().select) box().select();
    else document.execCommand('selectAll');
    document.execCommand('insertText', false, prompt);
    await sleep(1000);
    if (!typed()) throw new Error('Could not paste into the Flow prompt box');

    const before = new Set([...media().map(m => m.src), ...[...document.querySelectorAll('video, img, source')].flatMap(e => [e.currentSrc, e.src])]);
    const wantVideo = !/^\s*generate (one |an? )?image/i.test(prompt) && /\banimat(e|ing|ion)\b|\bgenerate (one |a )?video\b/i.test(prompt);
    const fresh = () => media().filter(m => !before.has(m.src));
    const oldBusy = busy(), oldFailures = failures();
    const started = () => !typed() || busy() > oldBusy || fresh().length || failures() > oldFailures;
    const settle = () => waitFor(started, 10, 'Flow').then(() => true, () => false);
    box().focus();
    await send({ type: 'enter' });
    if (!(await settle())) {
      all('button').reverse().find(b => !b.disabled && /arrow_forward|generate|send|submit/i.test(label(b)))?.click();
      if (!(await settle())) throw new Error('Pasted, but could not start Flow. Press the arrow by hand.');
    }

    let last = '', since = Date.now(), videos = [], found;
    const deadline = Date.now() + 900000;
    for (;;) {
      found = await waitFor(() => {
        const items = fresh();
        const state = items.map(m => m.src).join('|');
        if (state !== last || busy() > oldBusy) { last = state; since = Date.now(); }
        note(`Flow is generating (new items: ${items.length}${wantVideo ? ', waiting for the video' : ''}). Approve in Flow if it asks.`);
        const quiet = Date.now() - since;
        if (quiet < 20000) return null;
        const hasVideo = items.some(m => m.video);
        if (hasVideo || (items.length && !wantVideo)) return items;
        if (failures() > oldFailures) return 'failed';
        if (question() && quiet > 90000) return 'asked';
        return items.length && quiet > 45000 ? 'look' : null;
      }, Math.max(1, (deadline - Date.now()) / 1000), wantVideo ? 'a video from Flow. Check the project' : 'Flow to finish');
      if (found !== 'look') break;
      videos = await openTiles(fresh(), () => fresh().filter(m => m.video));
      if (videos.length) break;
      since = Date.now();
    }
    if (found === 'asked') throw new Error(`Flow asked instead of generating: "${question()}"`);
    if (found === 'failed') throw new Error('Flow reported a failure. Check the project.');
    if (!videos.length) videos = found.filter(m => m.video);
    if (!videos.length && !wantVideo) videos = await openTiles(found, () => fresh().filter(m => m.video));
    const chosen = videos.length ? videos : await unique(found);
    const text = videos.length
      ? `Google Flow made ${chosen.length} video(s).`
      : `Google Flow made ${chosen.length} new item(s), but no video file was found. Only still pictures are attached.`;
    const sources = chosen.map((m, i) => ({ src: m.src, name: `${m.video ? 'video' : 'image'}-${i + 1}` }));
    return { text, files: await mediaFiles(text, sources) };
  }

  async function unique(items) {
    const kept = [];
    for (const item of items) {
      let pixels, size = 0;
      try {
        const bitmap = await createImageBitmap(await (await fetch(item.src)).blob());
        const draw = new OffscreenCanvas(64, 64).getContext('2d');
        draw.drawImage(bitmap, 0, 0, 64, 64);
        pixels = draw.getImageData(0, 0, 64, 64).data;
        size = bitmap.width * bitmap.height;
      } catch { }
      const twin = pixels && kept.findIndex(k => k.pixels && k.pixels.reduce((n, v, i) =>
        i % 4 === 0 && [0, 1, 2].some(c => Math.abs(k.pixels[i + c] - pixels[i + c]) > 48) ? n + 1 : n, 0) < 41);
      if (!pixels || twin === -1) kept.push({ item, pixels, size });
      else if (size > kept[twin].size) kept[twin] = { item, pixels, size };
    }
    return kept.map(k => k.item);
  }

  async function openTiles(tiles, videos) {
    const found = new Map();
    const collect = () => videos().forEach(v => found.set(v.src, v));
    for (const { el } of tiles) {
      note('Looking for the video file...');
      for (const type of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'mousemove']) {
        el.dispatchEvent(new MouseEvent(type, { bubbles: true }));
      }
      await sleep(2500);
      const had = found.size;
      collect();
      if (found.size > had) continue;
      el.click();
      await sleep(3500);
      collect();
      document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
      await sleep(1000);
    }
    return [...found.values()];
  }

  async function mediaFiles(text, sources) {
    const files = [{ name: 'reply.md', url: await textUrl(text) }];
    const types = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
    for (const { src, name } of sources) {
      const guess = name.startsWith('video') ? 'mp4' : 'png';
      if (guess === 'mp4' && /^https:/.test(src)) {
        files.push({ name: `${name}.mp4`, url: src });
        continue;
      }
      try {
        const response = await fetch(src);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const blob = await response.blob();
        if (blob.size > 40e6) throw new Error('Too large, download it from Flow by hand');
        files.push({ name: `${name}.${types[blob.type] || guess}`, url: await dataUrl(blob) });
      } catch (e) {
        files.push(src.startsWith('blob:') ? { name, error: e.message } : { name: `${name}.${guess}`, url: src });
      }
    }
    return files;
  }

  const toFile = ({ name, url }) => {
    const [head, body] = url.split(',');
    const bytes = Uint8Array.from(atob(body), c => c.charCodeAt(0));
    return new File([bytes], name, { type: head.slice(5).split(';')[0] });
  };

  async function attach(files, box) {
    if (!files?.length) return;
    const data = new DataTransfer();
    for (const f of files) data.items.add(toFile(f));
    const signs = () => document.querySelectorAll('img, video').length +
      files.reduce((n, f) => n + document.body.innerText.split(f.name.replace(/\.\w+$/, '')).length - 1, 0);
    const before = signs();
    const ways = [
      () => box().dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })),
      () => {
        const input = [...document.querySelectorAll('input[type="file"]')].sort((a, b) => a.accept.length - b.accept.length)[0];
        if (!input) return;
        input.files = data.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      },
      () => ['dragenter', 'dragover', 'drop'].forEach(type =>
        box().dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true })))
    ];
    for (const way of ways) {
      note(`Attaching ${files.length} file(s)...`);
      box().focus();
      way();
      if (await waitFor(() => signs() > before, 8, 'files').catch(() => false)) {
        await sleep(5000 + files.length * 2000);
        return;
      }
    }
    throw new Error('Could not attach the files, so nothing was sent');
  }

  async function ask({ tool, prompt, files }) {
    if (tool === 'flow') return askFlow(prompt, files);
    const site = SITES[tool];
    const box = () => [...document.querySelectorAll(site.input)].find(e => e.getClientRects().length);
    const typed = () => (box()?.value || box()?.innerText || '').trim();
    note('Waiting for the message box...');
    await waitFor(box, 60, 'the message box (are you signed in?)');
    await sleep(2500);
    for (let n = -1, i = 0; i < 10 && n !== document.querySelectorAll(site.reply).length; i++) {
      n = document.querySelectorAll(site.reply).length;
      await sleep(1000);
    }
    await attach(files, box);
    for (let attempt = 1; attempt <= 3 && !typed(); attempt++) {
      note(`Pasting the prompt (try ${attempt})...`);
      box().focus();
      document.execCommand('insertText', false, prompt);
      await sleep(800);
      if (!typed()) {
        const data = new DataTransfer();
        data.setData('text/plain', prompt);
        box().dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
        await sleep(800);
      }
    }
    if (!typed()) throw new Error('Could not paste into the message box');
    note('Sending, then waiting for the reply...');
    const pictures = () => [...(document.querySelector('main') || document.body).querySelectorAll('img')].filter(i =>
      i.complete && i.naturalWidth > 256 && !i.closest('[data-message-author-role="user"], [data-turn="user"], user-query, form'));
    const before = new Set(pictures().map(i => i.src));
    const earlier = new Set(document.querySelectorAll(site.reply));
    const visible = css => [...document.querySelectorAll(css)].find(e => e.getClientRects().length);
    const sent = () => !typed() || visible(site.stop);
    const settle = () => waitFor(sent, 5, 'sending').then(() => true, () => false);
    if (files?.length) await waitFor(() => !visible(site.send)?.disabled, 90, 'the upload to finish');
    box().focus();
    const pressed = await send({ type: 'enter' });
    if (!(await settle())) {
      const button = visible(site.send);
      if (button && !button.disabled) button.click();
      if (!(await settle())) throw new Error(`Pasted, but could not send${pressed?.error ? ` (${pressed.error})` : ''}. Press Send by hand.`);
    }
    let last = '', since = Date.now();
    const { node, images } = await waitFor(() => {
      const el = [...document.querySelectorAll(site.reply)].filter(e => !earlier.has(e)).at(-1);
      const node = el?.closest(site.turn) || el;
      const images = pictures().filter(i => !before.has(i.src));
      const state = [node?.innerText.trim() || '', ...images.map(i => i.src)].join('|');
      const busy = visible(site.stop);
      if (state !== last) { last = state; since = Date.now(); }
      const quiet = Date.now() - since;
      note(`Waiting for the reply (pictures: ${images.length}, stop button: ${busy ? 'yes' : 'no'})`);
      const done = (node || images.length) && state && (busy ? images.length && quiet > 45000 : quiet > 8000);
      return done ? { node, images } : null;
    }, 600, 'the reply to finish');
    const body = node?.querySelector('message-content, [data-message-author-role="assistant"]') || node;
    const text = body?.innerText.trim() || '';
    return { text, files: await artifacts(node, images, text) };
  }

  const dataUrl = blob => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  const textUrl = text => dataUrl(new Blob([text], { type: 'text/plain;charset=utf-8' }));

  async function artifacts(turn, images, text) {
    const files = [{ name: 'reply.md', url: await textUrl(text) }];
    const types = { python: 'py', javascript: 'js', typescript: 'ts', html: 'html', css: 'css', json: 'json', markdown: 'md', bash: 'sh', csv: 'csv', svg: 'svg', sql: 'sql', java: 'java', cpp: 'cpp' };
    let n = 0;
    for (const pre of turn?.querySelectorAll('pre') || []) {
      const code = pre.querySelector('code, .cm-content') || pre;
      const lang = code.className.match(/language-(\w+)/)?.[1]?.toLowerCase();
      if (code.innerText.trim()) files.push({ name: `code-${++n}.${types[lang] || 'txt'}`, url: await textUrl(code.innerText) });
    }
    const found = new Map();
    for (const img of images) {
      const src = img.currentSrc || img.src;
      if (!found.has(src)) found.set(src, `image-${found.size + 1}.png`);
    }
    for (const a of turn?.querySelectorAll('a[href]') || []) {
      if (a.hasAttribute('download') || /^(blob|data):/.test(a.href) || /\/files\/|\/backend-api\//.test(a.href)) {
        found.set(a.href, a.getAttribute('download') || a.innerText.trim() || `file-${found.size + 1}`);
      }
    }
    for (const [src, name] of found) {
      try {
        const response = await fetch(src);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        files.push({ name, url: await dataUrl(await response.blob()) });
      } catch (e) {
        files.push(src.startsWith('blob:') ? { name, error: e.message } : { name, url: src });
      }
    }
    return files;
  }

  let running = false;
  async function runJob() {
    if (running) return;
    running = true;
    const job = await send({ type: 'job' });
    if (!job?.prompt) return (running = false);
    let outcome;
    try { outcome = await ask(job); }
    catch (e) { outcome = { error: e.message }; }
    note(outcome.error || 'Reply captured.');
    running = false;
    const reply = await send({ type: 'finished', url: location.href, ...outcome });
    if (reply?.copy) copy(reply.copy);
  }

  async function receive({ text, files }) {
    const editor = () => [...document.querySelectorAll('div.ProseMirror[contenteditable="true"]')].find(e => e.getClientRects().length);
    await waitFor(editor, 60, 'the Claude message box');
    await sleep(1500);
    const replaceWith = value => {
      editor().focus();
      document.execCommand('selectAll');
      if (value) document.execCommand('insertText', false, value);
      else document.execCommand('delete');
    };
    const draft = editor().innerText.trim();
    if (draft) replaceWith('');
    const upload = list => {
      if (!list.length) return;
      const data = new DataTransfer();
      for (const f of list) data.items.add(toFile(f));
      const input = document.querySelector('input[data-testid="file-upload"], input[type="file"]');
      if (input) {
        input.files = data.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      } else editor().dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    };
    const some = files.slice(0, 20);
    const isVideo = f => /^data:video/.test(f.url);
    upload(some.filter(f => !isVideo(f)));
    await sleep(1000);
    upload(some.filter(isVideo));
    editor().focus();
    document.execCommand('insertText', false, text);
    await sleep(3000 + some.length * 1000);
    const sent = () => !editor().innerText.trim();
    for (let i = 0; i < 40 && !sent(); i++) {
      if (!document.querySelector('button[aria-label^="Stop"]')) {
        editor().focus();
        await send({ type: 'enter' });
        await waitFor(sent, 3, 'Claude').catch(() => {});
        if (!sent()) document.querySelector('button[aria-label^="Send"]:not([disabled])')?.click();
      }
      await waitFor(sent, 3, 'Claude').catch(() => {});
    }
    if (sent() && draft) replaceWith(draft);
    else if (draft) { editor().focus(); document.execCommand('insertText', false, `\n\n${draft}`); }
    return sent() ? 'Sent to Claude' : 'Attached to Claude, but it would not send';
  }

  async function instruct(text) {
    const editor = () => [...document.querySelectorAll('div.ProseMirror[contenteditable="true"]')].find(e => e.getClientRects().length);
    await waitFor(editor, 60, 'the Claude message box (are you signed in?)');
    await sleep(1500);
    const data = new DataTransfer();
    data.items.add(new File([text], 'instructions.txt', { type: 'text/plain' }));
    const input = document.querySelector('input[data-testid="file-upload"], input[type="file"]');
    if (input) {
      input.files = data.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    } else editor().dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    editor().focus();
    note('Instructions added. Type your task and press Send.');
    setTimeout(() => { banner?.remove(); banner = null; }, 6000);
  }

  async function chatFile(name) {
    const org = document.cookie.match(/lastActiveOrg=([^;]+)/)?.[1];
    const chat = location.pathname.match(/\/chat\/([\w-]+)/)?.[1];
    if (!org || !chat) return null;
    const api = `/api/organizations/${org}`;
    const response = await fetch(`${api}/chat_conversations/${chat}?tree=True&rendering_mode=messages&render_all_tools=true`);
    if (!response.ok) return null;
    const { chat_messages: messages = [] } = await response.json();
    const read = async url => {
      const r = await fetch(url);
      if (!r.ok || r.headers.get('content-type')?.includes('text/html') && !/\.html?$/i.test(name)) return null;
      return { name, url: await dataUrl(await r.blob()) };
    };
    for (const m of [...messages].reverse()) {
      for (const f of [...(m.files_v2 || []), ...(m.files || [])]) {
        if (f.file_name !== name) continue;
        const url = f.document_asset?.url || f.preview_asset?.url || f.preview_url;
        const file = url && await read(url);
        if (file) return file;
      }
      const text = (m.attachments || []).find(a => a.file_name === name)?.extracted_content;
      if (text) return { name, url: await textUrl(text) };
    }
    for (const folder of ['outputs', 'uploads']) {
      const file = await read(`${api}/conversations/${chat}/wiggle/download-file?path=${encodeURIComponent(`/mnt/user-data/${folder}/${name}`)}`);
      if (file) return file;
    }
    return null;
  }

  chrome.runtime.onMessage.addListener((msg, sender, respond) => {
    if (msg.type === 'deliver' && location.hostname === 'claude.ai' && location.pathname === msg.path) {
      receive(msg).then(ok => respond({ ok }), e => respond({ error: e.message }));
      return true;
    }
    if (msg.type === 'instruct' && location.hostname === 'claude.ai') {
      instruct(msg.text).catch(e => note(e.message));
      respond({ ok: true });
      return;
    }
    if (msg.type === 'fetch' && location.hostname === 'claude.ai' && location.pathname === msg.path) {
      chatFile(msg.name).then(file => respond({ file }), () => respond({}));
      return true;
    }
    if (msg.type !== 'go' || msg.host !== location.hostname) return;
    respond(running ? 'busy' : 'ok');
    runJob();
  });

  const taskName = name => name || document.title.replace(/\s*[-–—|]\s*(Claude|ChatGPT|Google Gemini|Gemini)$/, '').replace(/^(Claude|ChatGPT|Google Gemini|Gemini)$/, '');

  const style = 'font:600 13px system-ui,sans-serif;padding:8px 12px;border:1px solid #7fe0d0;border-radius:6px;background:#12343b;color:#fff;cursor:pointer;margin:0 6px 0 0';
  function button(parent, label, onclick) {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = style;
    b.onclick = onclick;
    parent.append(b);
    return b;
  }
  const box = css => {
    const d = document.createElement('div');
    d.style.cssText = 'position:fixed;left:16px;z-index:2147483647;' + css;
    document.documentElement.append(d);
    return d;
  };
  const panel = box('bottom:144px;display:none;width:min(360px,calc(100vw - 32px));max-height:50vh;overflow:auto;padding:12px;border-radius:8px;background:#0f2529;color:#e8f5f3;font:13px system-ui,sans-serif');
  const bar = box('bottom:96px');

  async function render() {
    const { tasks } = await chrome.storage.local.get({ tasks: [] });
    panel.replaceChildren(tasks.length ? '' : 'No saved tasks yet.');
    for (const t of tasks) {
      const row = document.createElement('div');
      row.style.cssText = 'margin-bottom:12px';
      const title = document.createElement('div');
      title.textContent = `${t.name ? `${t.name}: ` : ''}${t.calls.map(c => `${c.id} (${c.tool})`).join(', ')}: ${t.status}${t.delivery ? `. ${t.delivery}` : ''}`;
      title.style.marginBottom = '4px';
      row.append(title);
      for (const r of t.results.filter(r => r.error)) {
        const line = document.createElement('div');
        line.textContent = `${r.id}: ${r.error}`;
        row.append(line);
      }
      button(row, 'Run', () => send({ type: 'run', key: t.key }));
      if (t.results.length) button(row, 'Copy result', async () => copy((await send({ type: 'result', key: t.key })).copy));
      if (t.origin && t.results.length && !t.tabId) button(row, 'Send to Claude', () => send({ type: 'deliver', key: t.key }));
      button(row, 'Delete', () => send({ type: 'delete', key: t.key }));
      panel.append(row);
    }
    const { library = [] } = await chrome.storage.local.get('library');
    const files = document.createElement('div');
    files.textContent = `Files a request can attach by name: ${library.map(f => f.name).join(', ') || 'none added'}`;
    files.style.margin = '8px 0 4px';
    panel.append(files);
    button(panel, 'Add files', () => {
      const input = document.createElement('input');
      input.type = 'file';
      input.multiple = true;
      input.onchange = async () => {
        const added = await Promise.all([...input.files].map(async f => ({ name: f.name, url: await dataUrl(f) })));
        const { library = [] } = await chrome.storage.local.get('library');
        await chrome.storage.local.set({ library: [...library.filter(f => !added.some(a => a.name === f.name)), ...added] });
      };
      input.click();
    });
    if (library.length) button(panel, 'Clear files', () => chrome.storage.local.remove('library'));
  }

  const saveButton = button(bar, 'Save as task', async () => {
    const found = globalThis.nexusLatest();
    const { calls, name, 'new-session': newSession } = found ? JSON.parse(found.replace(/^\[~NEXUS~\]|\[~\/NEXUS~\]$/g, '')) : {};
    saveButton.textContent = calls?.length ? 'Saved' : 'No request found';
    if (calls?.length) await send({ type: 'add', calls, url: location.href, name: taskName(name), newSession: String(newSession) === 'true' });
    setTimeout(() => (saveButton.textContent = 'Save as task'), 1500);
  });
  button(bar, 'Tasks', () => {
    panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
    render();
  });
  chrome.storage.onChanged.addListener(render);

  if (location.hostname === 'claude.ai') {
    let auto = true, path = location.pathname, quietUntil = Date.now() + 8000;
    const seen = new Set();
    let replied = 0;
    const toggle = button(bar, 'Auto: on', () => {
      auto = !auto;
      toggle.textContent = `Auto: ${auto ? 'on' : 'off'}`;
      chrome.storage.local.set({ auto });
    });
    toggle.title = 'Save and run new requests automatically';
    chrome.storage.local.get({ auto: true }).then(v => {
      auto = v.auto;
      toggle.textContent = `Auto: ${auto ? 'on' : 'off'}`;
    });
    setInterval(async () => {
      if (document.querySelector('button[aria-label^="Stop"]')) replied = Date.now();
      if (location.pathname !== path) {
        if (path !== '/new') quietUntil = Date.now() + 8000;
        path = location.pathname;
      }
      for (const found of globalThis.nexusBlocks()) {
        if (seen.has(found)) continue;
        seen.add(found);
        if (!auto || Date.now() < quietUntil) continue;
        const { calls, name, 'new-session': fresh } = JSON.parse(found.replace(/^\[~NEXUS~\]|\[~\/NEXUS~\]$/g, ''));
        if (!calls?.length) continue;
        const focused = document.activeElement;
        copy(found);
        focused?.focus();
        const added = await send({ type: 'add', calls, url: location.href, name: taskName(name), newSession: String(fresh) === 'true' });
        const live = Date.now() - replied < 30000;
        if (live) await send({ type: 'run', key: added.key });
        note(live ? 'Request saved and started.' : 'Request saved. Press Run under Tasks to start it.');
        setTimeout(() => { banner?.remove(); banner = null; }, 3000);
      }
    }, 2000);
  }
  runJob();
})();
