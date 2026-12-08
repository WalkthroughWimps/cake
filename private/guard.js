(() => {
  let csrf, checking = false;
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('cake-admin-auth') : null;
  const conceal = () => { document.documentElement.style.visibility = 'hidden'; };
  const lock = () => { conceal(); location.replace('/admin/login'); };
  async function verify() {
    if (checking) return; checking = true;
    try { const response = await fetch('/api/admin/session', { cache: 'no-store' }); if (!response.ok) return lock(); csrf = (await response.json()).csrf; document.documentElement.style.visibility = ''; }
    catch { lock(); } finally { checking = false; }
  }
  addEventListener('pagehide', conceal);
  addEventListener('pageshow', verify);
  addEventListener('focus', verify);
  document.addEventListener('visibilitychange', () => { if (document.hidden) conceal(); else verify(); });
  if (channel) channel.onmessage = event => { if (event.data === 'logout') lock(); };
  // The appearance editor also has an obvious route back and a sign-out action.
  let button = document.querySelector('#sign-out');
  if (!button) {
    const bar = document.createElement('div'); bar.className = 'admin-design-bar';
    const back = document.createElement('a'); back.href = '/admin'; back.textContent = '← Orders';
    const info = document.createElement('a'); info.href = '/admin/content'; info.textContent = 'Website info';
    button = document.createElement('button'); button.type = 'button'; button.textContent = 'Sign out'; bar.append(back, info, button); document.body.append(bar);
  }
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      if (!csrf) await verify();
      const response = await fetch('/api/admin/logout', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf } });
      if (!response.ok && response.status !== 401) throw new Error();
      channel?.postMessage('logout'); lock();
    } catch { button.disabled = false; button.textContent = 'Retry sign out'; }
  });
  // Check expiry without extending a hidden tab's session.
  setInterval(() => { if (!document.hidden) verify(); }, 60000);
  verify();
})();
