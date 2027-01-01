(() => {
  // The body may not contain another opening tag, so a stray mention cannot swallow the next request.
  const BLOCK = /\[~?NEXUS~?\]((?:(?!\[~?NEXUS~?\])[\s\S])*?)\[~?\/NEXUS~?\]/g;
  const MINE = '[data-testid="user-message"], [data-message-author-role="user"], user-query, textarea, [contenteditable="true"]';

  function repair(json) {
    let out = '', inside = false;
    for (let i = 0; i < json.length; i++) {
      const c = json[i];
      if (c === '\\') out += c + (/[“”]/.test(json[i + 1]) ? (i++, '"') : (json[++i] ?? ''));
      else if (/["“”]/.test(c)) {
        const closes = inside && (c === '"' || /^\s*([,:}\]]|$)/.test(json.slice(i + 1)));
        out += !inside || closes ? '"' : c;
        inside = !closes;
      } else out += inside && c === '\n' ? ' ' : c;
    }
    return out;
  }

  function parse(text, errors = []) {
    const found = [];
    for (const m of text.matchAll(BLOCK)) {
      try {
        const data = JSON.parse(repair(m[1].replace(/\u00a0/g, ' ').replace(/^\s*(json|JSON)?\s*(Copy( code)?)?\s*(?=\{)/, ''))); 
        if (Array.isArray(data.calls) || Array.isArray(data.results)) {
          found.push(`[~NEXUS~]\n${JSON.stringify(data, null, 2)}\n[~/NEXUS~]`);
        } else errors.push('Valid JSON, but no "calls" or "results" list');
      } catch (e) { errors.push(`Invalid JSON: ${e.message}`); }
    }
    return found;
  }

  function generatedBlocks(errors) {
    const blocks = parse(document.body.innerText, errors);
    const outer = [...document.querySelectorAll(MINE)].filter(el => !el.parentElement.closest(MINE));
    for (const el of outer) {
      for (const b of parse(el.innerText || el.value || '')) {
        const i = blocks.indexOf(b);
        if (i !== -1) blocks.splice(i, 1);
      }
    }
    return blocks;
  }

  const bar = document.createElement('div');
  bar.style.cssText = 'position:fixed;right:16px;bottom:96px;z-index:2147483647;display:none;gap:6px';
  const style = 'font:600 13px system-ui,sans-serif;padding:9px 14px;border:1px solid #7fe0d0;border-radius:6px;background:#12343b;color:#fff;cursor:pointer';

  const panel = document.createElement('div');
  panel.style.cssText = 'position:fixed;right:16px;bottom:144px;z-index:2147483647;display:none;width:min(420px,calc(100vw - 32px));max-height:50vh;overflow:auto;padding:12px;border-radius:8px;border:1px solid #7fe0d0;background:#0f2529;color:#e8f5f3;font:12px/1.5 ui-monospace,monospace';
  const status = document.createElement('div');
  const output = document.createElement('pre');
  output.style.cssText = 'white-space:pre-wrap;word-break:break-word;margin:8px 0 0;font:inherit;color:inherit';
  output.textContent = 'Nothing copied yet.';
  panel.append(status, output);

  function refresh() {
    const errors = [];
    const n = generatedBlocks(errors).length;
    status.textContent = [`Blocks ready to copy: ${n}`, ...errors.map(e => `Skipped on page. ${e}`)].join('\n');
    status.style.whiteSpace = 'pre-wrap';
    return n;
  }

  function button(label, pick) {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = style;
    b.onclick = async () => {
      const blocks = generatedBlocks();
      if (!blocks.length) return;
      try {
        const text = pick(blocks);
        await navigator.clipboard.writeText(text);
        output.textContent = `Copied at ${new Date().toLocaleTimeString()} (${text.length} characters)\n\n${text}`;
        b.textContent = 'Copied';
      } catch (e) {
        output.textContent = `Copy failed: ${e.message}`;
        b.textContent = 'Copy failed, click again';
      }
      setTimeout(() => (b.textContent = label), 1500);
    };
    bar.append(b);
    return b;
  }

  const latest = button('Copy latest Nexus', blocks => blocks.at(-1));
  const all = button('Copy all', blocks => blocks.join('\n\n'));
  const debug = document.createElement('button');
  debug.textContent = 'Debug';
  debug.style.cssText = style;
  debug.onclick = () => {
    panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
    refresh();
  };
  bar.append(debug);
  bar.style.display = 'flex';
  document.documentElement.append(bar, panel);

  setInterval(() => {
    const n = refresh();
    latest.style.display = n ? '' : 'none';
    all.style.display = n > 1 ? '' : 'none';
  }, 2000);
  globalThis.nexusBlocks = () => generatedBlocks([]);
  globalThis.nexusLatest = () => generatedBlocks([]).at(-1);
})();
