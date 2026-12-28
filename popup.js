document.getElementById('start').onclick = async () => {
  await chrome.runtime.sendMessage({ type: 'start' });
  window.close();
};
