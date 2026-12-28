function next(video, event) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${event}`)), 20000);
    video.addEventListener(event, () => { clearTimeout(timer); resolve(); }, { once: true });
    video.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Could not decode the video')); }, { once: true });
  });
}

async function sheet(url) {
  const response = await fetch(url, url.startsWith('data:') ? {} : { credentials: 'include' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const blob = await response.blob();
  const source = URL.createObjectURL(blob);
  try {
    const video = document.createElement('video');
    video.muted = true;
    video.preload = 'auto';
    const loaded = next(video, 'loadeddata');
    video.src = source;
    await loaded;
    if (!Number.isFinite(video.duration)) {
      const seeked = next(video, 'seeked');
      video.currentTime = 1e9;
      await seeked;
    }
    const { duration, videoWidth, videoHeight } = video;
    const tall = videoHeight > videoWidth;
    const columns = tall ? 4 : 2, count = 8;
    const width = tall ? 360 : 640;
    const height = Math.round(width * videoHeight / videoWidth);
    const canvas = document.createElement('canvas');
    canvas.width = width * columns;
    canvas.height = height * (count / columns);
    const draw = canvas.getContext('2d');
    draw.font = '600 18px system-ui, sans-serif';
    for (let i = 0; i < count; i++) {
      const time = Math.max(0, duration - 0.05) * i / (count - 1);
      const seeked = next(video, 'seeked');
      video.currentTime = time || 0.001;
      await seeked;
      const x = (i % columns) * width, y = Math.floor(i / columns) * height;
      draw.drawImage(video, x, y, width, height);
      draw.fillStyle = '#000';
      draw.fillRect(x, y, 86, 28);
      draw.fillStyle = '#fff';
      draw.fillText(`${i + 1}  ${time.toFixed(1)}s`, x + 8, y + 20);
    }
    const original = blob.size <= 30e6 ? await new Promise(done => {
      const reader = new FileReader();
      reader.onload = () => done(reader.result);
      reader.readAsDataURL(blob);
    }) : null;
    return { sheet: canvas.toDataURL('image/jpeg', 0.85), video: original };
  } finally {
    URL.revokeObjectURL(source);
  }
}

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (msg.type !== 'frames') return;
  sheet(msg.url).then(respond, e => respond({ error: e.message }));
  return true;
});
