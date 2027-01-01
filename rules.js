const $ = id => document.getElementById(id);
chrome.storage.local.get({ rules: DEFAULT_RULES }).then(v => ($('text').value = v.rules));
$('save').onclick = async () => {
  await chrome.storage.local.set({ rules: $('text').value });
  $('status').textContent = 'Saved';
};
$('reset').onclick = () => {
  $('text').value = DEFAULT_RULES;
  $('status').textContent = 'Defaults restored. Press Save to keep them.';
};
