// Apply browser-local appearance before the first paint.
try {
  const root = document.documentElement.dataset;
  root.theme = localStorage.getItem('theme') || 'system';
  root.color = localStorage.getItem('color') || 'amber';
  root.skin = localStorage.getItem('skin') || '';
} catch {}
