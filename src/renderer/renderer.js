const versionsEl = document.getElementById('versions');

if (window.echo) {
  const items = [
    ['Electron', window.echo.versions.electron],
    ['Chromium', window.echo.versions.chrome],
    ['Node.js', window.echo.versions.node],
  ];

  for (const [label, value] of items) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    const version = document.createElement('span');
    name.textContent = label;
    version.textContent = value;
    version.className = 'text-[#59636e] dark:text-[#9198a1]';
    li.className = 'flex justify-between gap-8';
    li.append(name, version);
    versionsEl.append(li);
  }
}
