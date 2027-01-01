const key = Number(new URLSearchParams(location.search).get('key'));
const $ = id => document.getElementById(id);
let token;

chrome.runtime.sendMessage({ type: 'pending', key }).then(p => {
  if (!p?.command) return ($('info').textContent = 'This request is no longer waiting.');
  token = p.token;
  $('command').textContent = p.command;
  $('info').textContent = `Folder: ${p.cwd || 'home'} · Lines: ${p.command.split('\n').length} · Time limit: ${p.timeout || 120}s`;
  if (/[^\x20-\x7e\r\n\t]/.test(p.command)) $('warn').textContent = 'Contains unusual or hidden characters. Check carefully.';
  $('trustRow').hidden = !p.cwd;
  $('deny').focus();
  setTimeout(() => ($('run').disabled = false), 1500);
});

const decide = async allow => {
  if (token) await chrome.runtime.sendMessage({ type: 'decide', key, token, allow, trust: allow && $('trust').checked });
  window.close();
};
$('run').onclick = () => decide(true);
$('deny').onclick = () => decide(false);
