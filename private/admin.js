(() => {
  const list = document.querySelector('#order-list'), feedback = document.querySelector('#admin-feedback');
  const labels = { pending: 'Awaiting review', accepted: 'Accepted', replied: 'Replied', rejected: 'Rejected' };
  let csrf, page = 0, loading = false;
  function showSheet(orders) {
    window.CakeStudioOrders = orders;
    document.querySelector('#order-sheet').innerHTML = CakeOrderSheet.render(orders, {selectable:true,imageUrl:(o,i)=>`/api/admin/orders/${o.id}/thumbnail.png?item=${i}`});
    document.querySelector('#select-all-orders').checked=false;
    document.dispatchEvent(new Event('cake-orders-loaded'));
  }
  const node = (tag, content, className) => { const element = document.createElement(tag); if (content !== undefined) element.textContent = content; if (className) element.className = className; return element; };
  const choice = (group, value) => CakeOrderOptions[group].find(([id]) => id === value)?.[1] || (group === 'icings' ? CakeOrderOptions.legacyIcings.find(([id]) => id === value)?.[1] : null) || value;
  async function api(url, init) {
    const response = await fetch(url, { cache: 'no-store', ...init });
    if (response.status === 401) { list.replaceChildren(); location.replace('/admin/login'); throw new Error('Please sign in again.'); }
    const result = await response.json(); if (!response.ok) throw new Error(result.error || 'Unable to complete this action.'); return result;
  }
  function card(order) {
    const article = node('article', undefined, 'card order-card'), meta = node('div', undefined, 'order-meta');
    meta.append(node('h2', order.name), node('span', labels[order.status], `badge ${order.status}`)); article.append(meta);
    const responseLink=node('a','Prepare customer response','button secondary');responseLink.href=`/admin/respond?order=${order.id}`;article.append(responseLink);
    const summary=node('div');summary.className='sheet-scroll';summary.innerHTML=CakeOrderSheet.renderCompact([order],{imageUrl:(o,i)=>`/api/admin/orders/${o.id}/thumbnail.png?item=${i}`});article.append(summary);
    article.append(node('p', `Received ${new Date(order.createdAt).toLocaleString()} · Ref ${order.id.slice(0, 8)}`, 'hint'));
    if (order.history.length) {
      const history = node('details'); history.append(node('summary', 'Response history'));
      order.history.forEach(entry => { history.append(node('p', `${labels[entry.status]} · ${new Date(entry.createdAt).toLocaleString()}`, 'hint'), node('p', entry.reply, 'response')); }); article.append(history);
    }
    const form = node('form'), label = node('label', 'Reply or reason'), reply = node('textarea'); reply.rows = 3; reply.maxLength = 3000; reply.required = true; reply.value = order.reply; label.append(reply);
    const actions = node('div', undefined, 'actions');
    [['accepted', 'Accept'], ['replied', 'Save reply'], ['rejected', 'Reject']].forEach(([status, title]) => { const button = node('button', title, status === 'rejected' ? 'danger' : status === 'replied' ? 'secondary' : ''); button.type = 'submit'; button.value = status; actions.append(button); });
    const message = node('p', undefined, 'feedback'); message.setAttribute('role', 'status');
    form.append(label, node('p', 'A reply is required for every update, including a reason for rejection. It is visible to the customer on their private link.', 'hint'), actions, message);
    form.addEventListener('submit', async event => {
      event.preventDefault(); const status = event.submitter?.value; if (!status) return;
      actions.querySelectorAll('button').forEach(button => { button.disabled = true; });
      try {
        const result = await api(`/api/admin/orders/${order.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: JSON.stringify({ status, reply: reply.value, revision: order.revision }) });
        const updated = card(result); article.replaceWith(updated); showSheet(window.CakeStudioOrders.map(o=>o.id===result.id?result:o)); const confirmation = updated.querySelector('[role=status]'); confirmation.textContent = 'Saved. The customer can see your response on their private link.';
      } catch (error) { message.textContent = error.message; actions.querySelectorAll('button').forEach(button => { button.disabled = false; }); }
    }); article.append(form);
    const emailButton=node('button','Email this order','secondary');emailButton.type='button';emailButton.addEventListener('click',()=>document.dispatchEvent(new CustomEvent('cake-email-send',{detail:{ids:[order.id]}})));article.append(emailButton);return article;
  }
  async function load() {
    if (loading) return; loading = true; document.querySelector('#refresh-orders').disabled = true; feedback.textContent = 'Loading requests…';
    try {
      csrf = (await api('/api/admin/session')).csrf;
      window.CakeOrderOptions = await api('/api/menu');
      const result = await api(`/api/admin/orders?page=${page}&status=${encodeURIComponent(document.querySelector('#status-filter').value)}&date=${encodeURIComponent(document.querySelector('#cake-date-filter').value)}`);
      list.replaceChildren(...result.orders.map(card)); feedback.textContent = result.orders.length ? '' : 'No requests in this view yet.';
      showSheet(result.orders);
      document.querySelector('#pagination').hidden = page === 0 && !result.more;
      document.querySelector('#previous-page').disabled = page === 0; document.querySelector('#next-page').disabled = !result.more;
    } catch (error) { feedback.textContent = error.message; }
    finally { loading = false; document.querySelector('#refresh-orders').disabled = false; }
  }
  document.querySelector('#status-filter').addEventListener('change', () => { page = 0; load(); });
  document.querySelector('#cake-date-filter').addEventListener('change', () => { page = 0; load(); });
  document.querySelector('#refresh-orders').addEventListener('click', load);
  document.querySelector('#previous-page').addEventListener('click', () => { if (page > 0) page--; load(); });
  document.querySelector('#next-page').addEventListener('click', () => { page++; load(); }); load();
})();
