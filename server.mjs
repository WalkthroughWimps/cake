import http from 'node:http';
import { readFile, mkdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes, timingSafeEqual, scrypt as derive } from 'node:crypto';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { createMenuStore } from './menu.mjs';
import { createContentStore } from './site-content.mjs';
import { createOrderEmail } from './order-email.mjs';
import { cakeThumbnail } from './cake-thumbnail.mjs';
import { createOrderResponses } from './order-responses.mjs';
import { validateItems } from './order-items.mjs';
import { createRequire } from 'node:module';
import { publicPageLayout } from './page-layout.mjs';
const orderModel=createRequire(import.meta.url)('./order-model.js');
const allergyRules=createRequire(import.meta.url)('./allergy-rules.js');

const root = path.dirname(fileURLToPath(import.meta.url));
const scrypt = promisify(derive);
const hash = value => createHash('sha256').update(value).digest('hex');
const token = () => randomBytes(32).toString('base64url');
const safeEqual = (a, b) => typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const scryptOptions = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const publicFiles = new Set(['index.html', 'custom.html', 'flavors.html', 'gallery.html', 'about.html', 'order.html', 'order-status.html', 'navigation.js', 'pages.css', 'styles.css', 'script.js', 'cake-presets.js', 'cake-contact.js', 'cake-garnish.js', 'cake-material-catalog.js', 'cake-materials.js', 'order-options.js', 'orders.css', 'order.js', 'order-status.js', 'scene-mode.css', 'scene.js']);
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const stableRequest = (value,depth=0) => {
  if(depth>32)throw new RequestError(400,'Request nesting is too deep.');
  if(Array.isArray(value))return value.map(item=>stableRequest(item,depth+1));
  if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(key=>[key,stableRequest(value[key],depth+1)]));
  return value;
};
for(const file of ['order-model.js','order-sheet.js','order-sheet.css','order-builder.js','cake-composition.js','cake-toppings.js','site-content.js'])publicFiles.add(file);
for(const file of ['page-carousel.js','appearance-settings.js','page-background.js','allergy-rules.js','order-flow.js','order-flow.css','option-visuals.js','flavor-motion.js','flavor-explorer.js','flavor-explorer.css'])publicFiles.add(file);
for(const file of ['option-huddle.js','option-huddle.css','cake-scene.js','cake-scene.css'])publicFiles.add(file);
class RequestError extends Error { constructor(status, message) { super(message); this.status = status; } }
const fail = (status, message) => { throw new RequestError(status, message); };

export async function createCakeServer(config = {}) {
  const production = config.production ?? process.env.NODE_ENV === 'production';
  const origin = config.origin ?? process.env.PUBLIC_ORIGIN;
  if (origin && new URL(origin).origin !== origin) throw new Error('PUBLIC_ORIGIN must be an exact origin without a trailing slash or path.');
  if (production && (!origin || new URL(origin).protocol !== 'https:')) throw new Error('Production requires PUBLIC_ORIGIN=https://your-domain (HTTPS reverse proxy required).');
  const dataDir = path.resolve(config.dataDir ?? process.env.DATA_DIR ?? path.join(root, '.data'));
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  let passwordRecord = config.passwordRecord;
  if (!passwordRecord) {
    try { passwordRecord = JSON.parse(await readFile(path.join(dataDir, 'admin-password.json'), 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  if (passwordRecord && (!/^[a-f0-9]{32}$/.test(passwordRecord.salt) || !/^[a-f0-9]{128}$/.test(passwordRecord.hash))) throw new Error('Invalid administrator password record.');
  if (production && !passwordRecord) throw new Error('Set an administrator password before starting production.');
  const db = new DatabaseSync(path.join(dataDir, 'orders.sqlite'));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, status TEXT NOT NULL, payload TEXT NOT NULL, reply TEXT NOT NULL DEFAULT '', revision INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, csrf TEXT NOT NULL, created INTEGER NOT NULL, seen INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL, until INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id), created_at TEXT NOT NULL, status TEXT NOT NULL, reply TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS submissions (key TEXT PRIMARY KEY, payload_hash TEXT NOT NULL, receipt TEXT NOT NULL, until INTEGER NOT NULL);`);
  // A restart or password change invalidates all existing sessions.
  db.exec('DELETE FROM sessions');
  const menu = createMenuStore(db, fail);
  const content = createContentStore(db, fail);
  const emails = createOrderEmail(db, fail, config.email);
  const responses = createOrderResponses(db, emails, fail, {...config.responses,origin});
  const cookieName = production ? '__Host-cake_admin' : 'cake_admin';
  const cookie = (value, maxAge) => `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${production ? '; Secure' : ''}`;
  let activeLogins = 0;
  function limited(key, max, seconds) {
    const now = Date.now();
    db.prepare('DELETE FROM limits WHERE until < ?').run(now);
    const row = db.prepare('SELECT * FROM limits WHERE key = ?').get(key);
    if (row && row.count >= max) fail(429, 'Too many attempts. Please try again later.');
    db.prepare('INSERT INTO limits VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count=count+1').run(key, now + seconds * 1000);
  }
  function session(req, touch = true) {
    const value = req.headers.cookie?.split(';').map(item => item.trim()).find(item => item.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
    if (!value || !/^[\w-]{43}$/.test(value)) return null;
    const id = hash(value), row = db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(id), now = Date.now();
    if (!row) return null;
    if (now - row.seen > 15 * 60e3 || now - row.created > 8 * 3600e3) { db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(id); return null; }
    if (touch) db.prepare('UPDATE sessions SET seen=? WHERE token_hash=?').run(now, id);
    return { ...row, id };
  }
  async function rawBody(req,max=16*1024) {
    if (req.headers['content-type']?.split(';')[0] !== 'application/json') fail(415, 'Use application/json.');
    let bytes = 0, chunks = [];
    for await (const chunk of req) { bytes += chunk.length; if (bytes > max) fail(413, 'Request is too large.'); chunks.push(chunk); }
    return Buffer.concat(chunks).toString();
  }
  async function body(req,max) {
    const raw=await rawBody(req,max);
    try { const value = JSON.parse(raw); if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(); return value; }
    catch { fail(400, 'Invalid request.'); }
  }
  const json = (res, status, value) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(value)); };
  const adminOrder = row => ({ id: row.id, createdAt: row.created_at, updatedAt: row.updated_at, status: row.status, revision: row.revision, ...JSON.parse(row.payload), reply: row.reply, history: db.prepare('SELECT created_at AS createdAt,status,reply FROM history WHERE order_id=? ORDER BY id').all(row.id) });
  async function serve(res, filename, transform, req) {
    let content = await readFile(path.join(root, filename));
    if (transform) content = transform(content.toString());
    // Mutable public asset URLs must revalidate; private pages and APIs remain no-store.
    if (req && path.extname(filename) !== '.html') {
      const etag='"'+hash(content)+'"';
      res.setHeader('Cache-Control','public, max-age=0, must-revalidate');
      res.setHeader('ETag',etag);
      if(req.headers['if-none-match']?.split(',').some(value=>value.trim().replace(/^W\//,'')===etag||value.trim()==='*')) {
        res.writeHead(304);return res.end();
      }
    }
    res.writeHead(200, { 'Content-Type': types[path.extname(filename)] || 'application/octet-stream' }); res.end(req?.method==='HEAD'?undefined:content);
  }
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' blob: data:; connect-src 'self'; worker-src 'self' blob:; frame-src 'self'; frame-ancestors 'self'; base-uri 'self'; form-action 'self'; object-src 'none'");
    if (production) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    try {
      const requestOrigin = origin ?? `http://${req.headers.host}`;
      // In development accept only loopback hosts; never derive a production origin from Host.
      if (!origin && !/^localhost(?::\d+)?$|^127\.0\.0\.1(?::\d+)?$|^\[::1\](?::\d+)?$/.test(req.headers.host || '')) fail(403, 'Host is not allowed. Configure PUBLIC_ORIGIN for your domain.');
      const url = new URL(req.url, requestOrigin), route = decodeURIComponent(url.pathname);
      responses.setOrigin(requestOrigin);
      if (!['GET', 'HEAD', 'POST', 'PATCH'].includes(req.method)) fail(405, 'Method not allowed.');
      if(route==='/api/webhooks/resend'&&req.method==='POST') {
        limited('inbound-webhook:'+(req.socket.remoteAddress||'unknown'),240,60);
        return json(res,202,responses.webhook(await rawBody(req,64*1024),req.headers));
      }
      if (req.method === 'POST' || req.method === 'PATCH') {
        if (req.headers.origin !== requestOrigin || req.headers['sec-fetch-site'] === 'cross-site') fail(403, 'Request origin is not allowed.');
      }
      const address = req.socket.remoteAddress || 'unknown'; // Never trust forwarded client-IP headers.
      if (route === '/api/menu' && req.method === 'GET') return json(res, 200, menu.publicMenu());
      if (route === '/api/admin/login' && req.method === 'POST') {
        limited('login:' + address, 8, 15 * 60); limited('login:global', 40, 15 * 60);
        if (!passwordRecord) fail(503, 'Admin access is not configured. Run npm run admin:password on the server.');
        const input = await body(req);
        if (typeof input.password !== 'string' || input.password.length > 128 || activeLogins >= 2) fail(401, 'Unable to sign in. Check your password or try again later.');
        activeLogins++;
        let actual;
        try { actual = await scrypt(input.password, passwordRecord.salt, 64, scryptOptions); } finally { activeLogins--; }
        if (!timingSafeEqual(actual, Buffer.from(passwordRecord.hash, 'hex'))) fail(401, 'Unable to sign in. Check your password or try again later.');
        const old = session(req); if (old) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(old.id);
        db.prepare('DELETE FROM sessions WHERE seen < ? OR created < ?').run(Date.now() - 15 * 60e3, Date.now() - 8 * 3600e3);
        const value = token(), csrf = token(), now = Date.now();
        db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').run(hash(value), csrf, now, now);
        res.setHeader('Set-Cookie', cookie(value, 8 * 3600));
        return json(res, 200, { csrf });
      }
      if (route.startsWith('/api/admin/')) {
        const auth = session(req, !(req.method==='GET' && ['/api/admin/session','/api/admin/email'].includes(route))); if (!auth) fail(401, 'Please sign in again.');
        if (['POST', 'PATCH'].includes(req.method) && !safeEqual(req.headers['x-csrf-token'], auth.csrf)) fail(403, 'Refresh the page and try again.');
        if (route === '/api/admin/session' && req.method === 'GET') return json(res, 200, { csrf: auth.csrf });
        if (route === '/api/admin/content' && req.method === 'GET') return json(res, 200, content.read());
        if (route === '/api/admin/content' && req.method === 'POST') return json(res, 200, content.save(await body(req,64*1024)));
        if (route === '/api/admin/email' && req.method === 'GET') return json(res, 200, { ...emails.read(), jobs:emails.jobs() });
        if (route === '/api/admin/email-jobs' && req.method === 'GET') return json(res,200,emails.jobPage({filter:url.searchParams.get('filter')||'unresolved',page:Number(url.searchParams.get('page')||0)}));
        if (route === '/api/admin/email-acknowledge' && req.method === 'POST') return json(res,200,emails.acknowledge((await body(req)).id));
        if (route === '/api/admin/email' && req.method === 'POST') return json(res, 200, emails.save(await body(req)));
        if (route === '/api/admin/email-days' && req.method === 'POST') return json(res, 200, emails.saveDay(await body(req)));
        if (route === '/api/admin/email-send' && req.method === 'POST') { limited('email-send:'+auth.id,20,3600); return json(res, 202, emails.manual(await body(req))); }
        if (route === '/api/admin/email-retry' && req.method === 'POST') { limited('email-retry:'+auth.id,20,3600); return json(res, 200, emails.retry((await body(req)).id)); }
        if(route==='/api/admin/responses'&&req.method==='GET')return json(res,200,responses.read());
        if(route==='/api/admin/response-inbound'&&req.method==='GET')return json(res,200,responses.inboundPage({filter:url.searchParams.get('filter')||'unresolved',page:Number(url.searchParams.get('page')||0)}));
        if(route==='/api/admin/response-inbound-retry'&&req.method==='POST')return json(res,200,responses.retryInbound((await body(req)).id));
        if(route==='/api/admin/response-inbound-acknowledge'&&req.method==='POST')return json(res,200,responses.acknowledgeInbound((await body(req)).id));
        if(route==='/api/admin/responses'&&req.method==='POST')return json(res,200,responses.save(await body(req,64*1024)));
        const draftLink=route.match(/^\/api\/admin\/response-drafts\/([a-f0-9-]{36})$/);
        if(draftLink&&req.method==='GET')return json(res,200,responses.getDraft(draftLink[1]));
        if(route==='/api/admin/response-preview'&&req.method==='POST')return json(res,201,responses.preview(await body(req)));
        if(route==='/api/admin/response-edit'&&req.method==='POST')return json(res,200,responses.edit(await body(req)));
        if(route==='/api/admin/response-discard'&&req.method==='POST')return json(res,200,responses.discard(await body(req)));
        if(route==='/api/admin/response-review'&&req.method==='POST'){limited('response-review:'+auth.id,30,3600);return json(res,202,responses.review(await body(req)));}
        if(route==='/api/admin/response-send'&&req.method==='POST'){limited('response-send:'+auth.id,50,3600);return json(res,202,await responses.commit(await body(req)));}
        const thumbnail = route.match(/^\/api\/admin\/orders\/([\w-]{22})\/thumbnail\.png$/);
        if (thumbnail && req.method === 'GET') {
          const row = db.prepare('SELECT * FROM orders WHERE id=?').get(thumbnail[1]); if(!row)fail(404,'Order not found.');
          const itemIndex=Number(url.searchParams.get('item')||0);if(!Number.isInteger(itemIndex)||itemIndex<0||itemIndex>=orderModel.items(JSON.parse(row.payload)).length)fail(404,'Item not found.');
          const image = await cakeThumbnail(adminOrder(row),itemIndex); res.writeHead(200,{'Content-Type':'image/png'}); return res.end(image);
        }
        if (route === '/api/admin/menu' && req.method === 'GET') return json(res, 200, menu.read());
        if (route === '/api/admin/menu' && req.method === 'POST') return json(res, 200, menu.save(await body(req)));
        if (route === '/api/admin/logout' && req.method === 'POST') { db.prepare('DELETE FROM sessions WHERE token_hash=?').run(auth.id); res.setHeader('Set-Cookie', cookie('', 0)); return json(res, 200, { ok: true }); }
        if (route === '/api/admin/orders' && req.method === 'GET') {
          const page = Math.max(0, Math.min(100000, Number(url.searchParams.get('page')) || 0));
          const filter = url.searchParams.get('status') || 'all';
          if (!['all', 'pending', 'accepted', 'replied', 'rejected'].includes(filter)) fail(400, 'Invalid status.');
          const cakeDate=url.searchParams.get('date') || '';
          if(cakeDate&&!/^\d{4}-\d{2}-\d{2}$/.test(cakeDate))fail(400,'Choose a valid cake date.');
          const rows = db.prepare('SELECT * FROM orders WHERE (? = \'all\' OR status = ?) AND (? = \'\' OR json_extract(payload,\'$.date\')=?) ORDER BY created_at DESC LIMIT 31 OFFSET ?').all(filter, filter, cakeDate, cakeDate, Math.floor(page) * 30);
          return json(res, 200, { orders: rows.slice(0, 30).map(adminOrder), more: rows.length > 30 });
        }
        const match = route.match(/^\/api\/admin\/orders\/([\w-]{22})$/);
        if(match&&req.method==='GET')return json(res,200,adminOrder(db.prepare('SELECT * FROM orders WHERE id=?').get(match[1])||fail(404,'Order not found.')));
        if (match && req.method === 'PATCH') {
          const input = await body(req);
          if (!['accepted', 'replied', 'rejected'].includes(input.status)) fail(400, 'Choose accept, reply, or reject.');
          const reply = text(input.reply, 'Reply or reason', 1, 3000);
          if (!Number.isInteger(input.revision)) fail(400, 'Refresh this order before saving.');
          const now = new Date().toISOString();
          db.exec('BEGIN IMMEDIATE');
          try {
            const result = db.prepare('UPDATE orders SET status=?,reply=?,updated_at=?,revision=revision+1 WHERE id=? AND revision=?').run(input.status, reply, now, match[1], input.revision);
            if (!result.changes) fail(409, 'This order changed. Refresh before replying again.');
            db.prepare('INSERT INTO history (order_id,created_at,status,reply) VALUES (?,?,?,?)').run(match[1], now, input.status, reply);
            db.exec('COMMIT');
          } catch (error) { db.exec('ROLLBACK'); throw error; }
          return json(res, 200, adminOrder(db.prepare('SELECT * FROM orders WHERE id=?').get(match[1])));
        }
        fail(404, 'Not found.');
      }
      if (route === '/api/orders' && req.method === 'POST') {
        // Bound all attempts, then charge the stricter order budget only for a new order.
        limited('order-attempt:' + address, 120, 3600); limited('order-attempt:global', 3000, 3600);
        const input = await body(req,64*1024);
        if (input.website) fail(400, 'Unable to submit this request.');
        const key = req.headers['idempotency-key'];
        if (typeof key !== 'string' || !/^[\w-]{20,80}$/.test(key)) fail(400, 'Refresh the form and try again.');
        const payloadHash=hash(JSON.stringify(stableRequest(input))),keyHash=hash(key);
        db.prepare('DELETE FROM submissions WHERE until < ?').run(Date.now());
        const previous = db.prepare('SELECT * FROM submissions WHERE key=?').get(keyHash);
        if (previous) {
          // A committed request remains retrievable if the menu changes before a lost-response retry.
          if(safeEqual(previous.payload_hash,payloadHash))return json(res,200,JSON.parse(previous.receipt));
          // Compatibility for the earlier normalized fingerprints during their 24-hour lifetime.
          try {
            const old=validateOrder(input,menu.publicMenu());
            const plainItems=old.items?.map(item=>({productType:item.productType,quantity:item.quantity,size:item.size,notes:item.notes,mixFillings:item.mixFillings,tiers:item.tiers.map(t=>({flavor:t.flavor,icing:t.icing,notes:t.notes,fillings:t.fillings.map(f=>({id:f.id,amount:f.amount})),toppers:t.toppers.map(v=>({id:v.id,quantity:v.quantity}))}))}));
            const legacyHash=hash(JSON.stringify({...old,items:plainItems,quantity:old.quantity===1?undefined:old.quantity,cakeLabels:undefined,cakeVisuals:undefined}));
            if(safeEqual(previous.payload_hash,legacyHash))return json(res,200,JSON.parse(previous.receipt));
          } catch {}
          fail(409,'This submission changed. Retry the original request or start a new request after checking with the studio.');
        }
        const payload = validateOrder(input, menu.publicMenu());
        limited('order:' + address, 12, 3600); limited('order:global', 500, 3600);
        const id = randomBytes(16).toString('base64url'), secret = token(), now = new Date().toISOString();
        const receipt = { id, token: secret, status: 'pending' };
        db.exec('BEGIN IMMEDIATE');
        try {
          db.prepare('INSERT INTO orders (id,token_hash,created_at,updated_at,status,payload) VALUES (?,?,?,?,?,?)').run(id, hash(secret), now, now, 'pending', JSON.stringify(payload));
          db.prepare('INSERT INTO submissions VALUES (?,?,?,?)').run(keyHash, payloadHash, JSON.stringify(receipt), Date.now() + 86400e3);
          emails.onOrder({id,status:'pending',createdAt:now,...payload});
          db.exec('COMMIT');
        } catch (error) { db.exec('ROLLBACK'); throw error; }
        return json(res, 201, receipt);
      }
      if (route === '/api/order-status' && req.method === 'POST') {
        limited('status:' + address, 120, 3600);
        const input = await body(req);
        if (typeof input.token !== 'string' || !/^[\w-]{43}$/.test(input.token)) fail(404, 'Order link not found.');
        const row = db.prepare('SELECT * FROM orders WHERE token_hash=?').get(hash(input.token));
        if (!row) fail(404, 'Order link not found.');
        const order = JSON.parse(row.payload);
        const own={id:row.id,status:row.status,createdAt:row.created_at,updatedAt:row.updated_at,reply:row.reply,name:order.name,cake:order.cake,cakeLabels:order.cakeLabels,cakeVisuals:order.cakeVisuals,menuSettings:order.menuSettings,date:order.date,quantity:order.quantity,items:order.items,fulfillment:order.fulfillment,allergies:order.allergies,details:order.details};
        const images=await Promise.all(orderModel.items(own).map(async(_,i)=>'data:image/png;base64,'+(await cakeThumbnail(own,i)).toString('base64')));
        return json(res, 200, {...own,images});
      }
      if (route.startsWith('/api/')) fail(404, 'Not found.');
      if (!['GET', 'HEAD'].includes(req.method)) fail(405, 'Method not allowed.');
      if (route === '/admin/login' || route === '/admin/login.js') return serve(res, route.endsWith('.js') ? 'private/login.js' : 'private/login.html');
      if (route === '/admin' || route.startsWith('/admin/')) {
        if (!session(req)) { res.writeHead(303, { Location: '/admin/login' }); return res.end(); }
        if (route === '/admin' || route === '/admin/') return serve(res, 'private/admin.html');
        if (route === '/admin/app.js') return serve(res, 'private/admin.js');
        if (route === '/admin/sheet.js') return serve(res, 'order-sheet.js');
        if (route === '/admin/sheet.css') return serve(res, 'order-sheet.css');
        if (route === '/admin/email.js') return serve(res, 'private/email.js');
        if (route === '/admin/responses' || route === '/admin/respond') return serve(res, 'private/responses.html');
        if (route === '/admin/responses.js') return serve(res, 'private/responses.js');
        if (route === '/admin/response-rules.js') return serve(res, 'response-rules.js');
        if (route === '/admin/content') return serve(res,'private/content.html');
        if (route === '/admin/content.js') return serve(res,'private/content.js');
        if (route === '/admin/content.css') return serve(res,'private/content.css');
        if (route === '/admin/design') return serve(res, 'index.html', html => content.render(html,'index.html').replace('data-mode="public"', 'data-mode="admin"').replace('<head>', '<head><base href="/"><link rel="stylesheet" href="/admin/menu.css"><link rel="stylesheet" href="/admin/backgrounds.css"><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,400;0,500;1,400&amp;family=Dancing+Script:wght@500;600&amp;display=swap">').replace('</body>', '<script src="appearance-settings.js"></script><script src="/admin/guard.js"></script><script src="/admin/menu.js"></script><script src="/admin/backgrounds.js"></script></body>'));
        if (route === '/admin/menu.js') return serve(res, 'private/menu.js');
        if (route === '/admin/menu.css') return serve(res, 'private/menu.css');
        if (route === '/admin/backgrounds.js') return serve(res, 'private/backgrounds.js');
        if (route === '/admin/backgrounds.css') return serve(res, 'private/backgrounds.css');
        if (route === '/admin/guard.js') return serve(res, 'private/guard.js');
        fail(404, 'Not found.');
      }
      if (route === '/cake-preview') return serve(res, 'index.html', html => content.render(html,'index.html').replace('data-mode="public"', 'data-mode="preview"'));
      const filename = route === '/' ? 'index.html' : route.slice(1);
      if (publicFiles.has(filename)) return serve(res, filename, path.extname(filename)==='.html'?html=>publicPageLayout(content.render(html,filename)):undefined,req);
      if (/^assets\/images\/[a-zA-Z0-9_./-]+\.(?:png|jpe?g|webp|svg|ico)$/.test(filename)) {
        const resolved = await realpath(path.join(root, filename));
        if (!resolved.startsWith(path.join(root, 'assets', 'images') + path.sep)) fail(404, 'Not found.');
        return serve(res, path.relative(root, resolved),undefined,req);
      }
      fail(404, 'Not found.');
    } catch (error) {
      const status = error.status || (error.code === 'ENOENT' ? 404 : 500);
      // Deliberately omit request bodies, tokens, contact details, and URLs from logs.
      if (status === 500) console.error('Request failed:', error.code || error.name);
      if (!res.headersSent) json(res, status, { error: status === 500 ? 'Something went wrong. Please try again.' : status === 404 ? 'Not found.' : error.message });
      else res.end();
    }
  });
  server.requestTimeout = 15000; server.headersTimeout = 10000;
  server.emailTick = emails.tick;
  const closeHTTP=server.close.bind(server);
  let shutdown;
  server.shutdown=()=>shutdown??=(async()=>{
    try { await new Promise((resolve,reject)=>closeHTTP(error=>error?reject(error):resolve())); }
    finally { try { await emails.close(); } finally { db.close(); } }
  })();
  server.close=callback=>{
    server.shutdown().then(()=>callback?.(),error=>{
      if(callback)callback(error);else console.error('Server shutdown failed:',error.code||error.name);
    });return server;
  };
  return server;
}

function text(value, label, min, max) {
  if (typeof value !== 'string') fail(400, `${label} is required.`);
  const result = value.trim();
  if (result.length < min || result.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(result)) fail(400, `Check ${label.toLowerCase()} (${min}–${max} characters).`);
  return result;
}
function selected(value, list, label) { if (!list.some(([id]) => id === value)) fail(400, `Choose a valid ${label}.`); return value; }
function validateOrder(input, choices) {
  const items=input.items===undefined?undefined:validateItems(input.items,choices,fail);
  if(items)input={...input,cake:orderModel.cakeOf(items[0]),quantity:items[0].quantity};
  const name = text(input.name, 'Name', 1, 100), email = text(input.email ?? '', 'Email', 0, 254), phone = text(input.phone ?? '', 'Phone', 0, 40);
  if (!email && !phone) fail(400, 'Leave an email address or phone number so we can contact you.');
  if (email && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) fail(400, 'Check your email address.');
  if (phone && (!/^[+()\d .-]+$/.test(phone) || phone.replace(/\D/g, '').length < 7 || phone.replace(/\D/g, '').length > 15)) fail(400, 'Check your phone number.');
  const date = text(input.date, 'Event date', 10, 10);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date || date < today || date > `${Number(today.slice(0, 4)) + 2}${today.slice(4)}`) fail(400, 'Choose an event date from today through the next two years.');
  const cake = input.cake; if (!cake || typeof cake !== 'object') fail(400, 'Choose your cake.');
  selected(cake.size,choices.sizes,'size');
  const quantity=input.quantity ?? 1;
  if(!Number.isInteger(quantity)||quantity<1||quantity>99)fail(400,'Choose a cake quantity from 1 to 99.');
  if (!Object.hasOwn(choices.amounts, cake.amount)) fail(400, 'Choose a filling amount.');
  if (input.consent !== true) fail(400, 'Please allow us to contact you about this request.');
  const allergies = input.allergies ?? [];
  if (!Array.isArray(allergies) || allergies.length > 17) fail(400, 'Check the allergy list (up to 17 items).');
  const names = new Set(); let customCount = 0;
  const validatedAllergies = allergies.map(allergy => {
    if (!allergy || typeof allergy !== 'object') fail(400, 'Check the allergy list.');
    const name = text(allergy.name, 'Allergen name', 1, 80).replace(/\s+/g, ' ');
    const normalized = name.toLocaleLowerCase();
    if (names.has(normalized)) fail(400, 'Each allergen should appear only once.');
    names.add(normalized);
    const known = choices.allergens.find(item => item.toLocaleLowerCase() === normalized);
    if (!known && ++customCount > 8) fail(400, 'Add up to eight other allergens.');
    return { name: known || name, severity: selected(allergy.severity, choices.severities, 'allergy severity') };
  });
  const allergyCheck=allergyRules.inspectItems(items||[{cake}],choices,validatedAllergies);
  if(!allergyCheck.allowed)fail(400,'An ingredient is unavailable, conflicts with a reported allergy, or has unverified allergy information. Review the allergy-filtered menu with the studio.');
  let fulfillment;
  if(input.fulfillment!==undefined){const f=input.fulfillment;if(!f||!['pickup','delivery'].includes(f.method))fail(400,'Choose pickup or delivery.');if(f.method==='delivery'&&choices.settings?.deliveryEnabled!==true)fail(400,'Delivery is not enabled for this menu.');const time=text(f.time??'','Requested time',0,5);if(time&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))fail(400,'Choose a valid requested time.');const address=text(f.address??'','Address',f.method==='delivery'?5:0,400),timezone=text(f.timezone??'America/Chicago','Time zone',1,80);try{new Intl.DateTimeFormat('en',{timeZone:timezone}).format();}catch{fail(400,'Choose a valid time zone.');}fulfillment={method:f.method,time,address,timezone};}
  return { name, email, phone, date, quantity, menuSettings:{maxFillings:choices.settings?.maxFillings??2,deliveryEnabled:choices.settings?.deliveryEnabled===true,sizeEnabled:choices.settings?.sizeEnabled===true}, ...(items?{items}:{}), ...(fulfillment?{fulfillment}:{}), details: text(input.details ?? '', 'Celebration notes', 0, 2000), consent: true,
    allergies: validatedAllergies,
    cakeVisuals: Object.fromEntries([['cakes',cake.flavor],['icings',cake.icing],['fillings',cake.filling],['topperA',cake.topperA],['topperB',cake.topperB]].map(([group,id])=>[group,choices.visuals?.[group.startsWith('topper')?'toppers':group]?.[id] || {base:id}])),
    cakeLabels: { flavor:choices.cakes.find(([id])=>id===cake.flavor)?.[1], size:choices.sizes.find(([id])=>id===cake.size)?.[1], icing:choices.icings.find(([id])=>id===cake.icing)?.[1], filling:choices.fillings.find(([id])=>id===cake.filling)?.[1], topperA:choices.toppers.find(([id])=>id===cake.topperA)?.[1], topperB:choices.toppers.find(([id])=>id===cake.topperB)?.[1] },
    cake: { flavor: selected(cake.flavor, choices.cakes, 'cake flavor'), size:selected(cake.size,choices.sizes,'size'), filling: selected(cake.filling, choices.fillings, 'filling'), amount: cake.amount, icing: selected(cake.icing, choices.icings, 'icing flavor'), topperA: selected(cake.topperA, choices.toppers, 'first topper'), topperB: selected(cake.topperB, choices.toppers, 'second topper') } };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = await createCakeServer();
  const port = Number(process.env.PORT || 3000), host = process.env.HOST || '127.0.0.1';
  server.listen(port, host, () => console.log(`Bougie Cakes: http://${host}:${port}\nAdmin: /admin (run npm run admin:password to configure access)`));
  const stop=()=>{server.shutdown().catch(error=>{console.error('Server shutdown failed:',error.code||error.name);process.exitCode=1;});};
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
}
