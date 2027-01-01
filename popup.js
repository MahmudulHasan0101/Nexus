document.getElementById('start').onclick = async () => {
  await chrome.runtime.sendMessage({ type: 'start' });
  window.close();
};

document.getElementById('forget').onclick = async () => {
  await chrome.storage.local.remove('trusted');
  window.close();
};
document.getElementById('rules').onclick = () => chrome.tabs.create({ url: 'rules.html' });
