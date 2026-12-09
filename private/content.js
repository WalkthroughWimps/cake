(() => {
  const form = document.querySelector('#content-form');
  const feedback = document.querySelector('#content-feedback');
  const saveButton = document.querySelector('#save-content');
  const reloadButton = document.querySelector('#reload-content');
  let csrf = '', revision = null, baseline = null, saving = false;

  const fields = [...form.querySelectorAll('[name]')];
  const readForm = () => Object.fromEntries(fields.map(field => [field.name, field.value]));
  const hasChanges = () => baseline !== null && fields.some(field => field.value !== (baseline[field.name] ?? ''));
  const updateDirtyState = () => {
    const dirty = hasChanges();
    form.classList.toggle('is-dirty', dirty);
    if (dirty) feedback.textContent = 'You have unsaved edits.';
    else if (!saving && !reloadButton.hidden) feedback.textContent = 'A newer version is available. Your edits are still here.';
  };

  async function api(url, init = {}) {
    const response = await fetch(url, { cache: 'no-store', ...init });
    if (response.status === 401) {
      location.replace('/admin/login');
      throw new Error('Your studio session ended. Sign in again to continue.');
    }
    let result = {};
    try { result = await response.json(); } catch {}
    return { response, result };
  }

  function populate(result) {
    if (!Number.isInteger(result.revision) || !result.content || typeof result.content !== 'object') {
      throw new Error('The website information response was incomplete.');
    }
    revision = result.revision;
    baseline = { ...result.content };
    fields.forEach(field => { field.value = typeof baseline[field.name] === 'string' ? baseline[field.name] : ''; });
    reloadButton.hidden = true;
    form.hidden = false;
    form.classList.remove('is-dirty');
    feedback.textContent = 'Your current website information is loaded.';
  }

  async function loadLatest() {
    const { response, result } = await api('/api/admin/content');
    if (!response.ok) throw new Error(result.error || 'Unable to load website information.');
    populate(result);
  }

  async function initialize() {
    try {
      const session = await api('/api/admin/session');
      if (!session.response.ok) throw new Error(session.result.error || 'Unable to verify your studio session.');
      csrf = session.result.csrf;
      await loadLatest();
    } catch (error) {
      feedback.textContent = error.message || 'Unable to load website information.';
    }
  }

  fields.forEach(field => field.addEventListener('input', updateDirtyState));
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving || !form.reportValidity()) return;
    saving = true;
    saveButton.disabled = true;
    reloadButton.hidden = true;
    feedback.textContent = 'Saving and publishing your website information…';
    try {
      const { response, result } = await api('/api/admin/content', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify({ revision, content: readForm() })
      });
      if (response.status === 409) {
        reloadButton.hidden = false;
        feedback.textContent = 'Someone saved a newer version. Your edits are preserved. Load the latest version to replace your form, or copy your text before reloading.';
        return;
      }
      if (!response.ok) throw new Error(result.error || 'Unable to save website information.');
      populate(result);
      feedback.textContent = 'Saved and published. The public website now shows these details.';
    } catch (error) {
      feedback.textContent = error.message || 'Unable to save website information. Your edits are still here.';
    } finally {
      saving = false;
      saveButton.disabled = false;
    }
  });

  reloadButton.addEventListener('click', async () => {
    if (hasChanges() && !confirm('Load the latest version and replace your current edits?')) return;
    reloadButton.disabled = true;
    feedback.textContent = 'Loading the latest version…';
    try { await loadLatest(); }
    catch (error) { feedback.textContent = error.message || 'Unable to load the latest version.'; }
    finally { reloadButton.disabled = false; }
  });

  addEventListener('beforeunload', event => {
    if (!hasChanges()) return;
    event.preventDefault();
    event.returnValue = '';
  });

  initialize();
})();
