(() => {
  const form = document.querySelector('#admin-login');
  form.addEventListener('submit', async event => {
    event.preventDefault(); const button = form.querySelector('button'), feedback = document.querySelector('#login-feedback');
    button.disabled = true; feedback.textContent = 'Signing in…';
    try {
      const response = await fetch('/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: new FormData(form).get('password') }) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error || 'Unable to sign in.');
      form.reset(); location.replace('/admin');
    } catch (error) { feedback.textContent = error.message; }
    finally { button.disabled = false; }
  });
})();
