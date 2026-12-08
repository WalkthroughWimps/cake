// Static preview only: never starts the Node application or opens a database.
import http from 'node:http';
import {readFile, realpath, stat} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mime = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg','.jpeg':'image/jpeg','.svg':'image/svg+xml','.ico':'image/x-icon'};
export async function createLabsPreview(directory = path.join(root, 'dist-labs')) {
  const resolved = await realpath(directory);
  const cakeHeaders={};
  try {
    let cakeRule=false;
    for(const line of (await readFile(path.join(resolved,'_headers'),'utf8')).split(/\r?\n/)) {
      if(!line.trim() || line.trim().startsWith('#'))continue;
      if(!/^\s/.test(line)) {cakeRule=line.trim()==='/cake/*';continue;}
      if(cakeRule) {
        const match=line.trim().match(/^([\w-]+):\s*(.+)$/);
        if(match)cakeHeaders[match[1]]=match[2];
      }
    }
  } catch(error) {if(error.code!=='ENOENT')throw error;}
  return http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    try {
      if (!['GET','HEAD'].includes(req.method)) {res.writeHead(405); res.end(); return;}
      const url = new URL(req.url, 'http://localhost');
      if(url.pathname.startsWith('/cake/'))for(const [name,value] of Object.entries(cakeHeaders))res.setHeader(name,value);
      if (url.pathname === '/cake') {res.writeHead(308, {Location:'/cake/'+url.search}); res.end(); return;}
      const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '');
      if (relative.split(/[\\/]/).some(p=>p.startsWith('.') || p.startsWith('_')) || /(?:^|\/)(?:api|admin)(?:\/|$)/.test(relative)) throw Error('Not public');
      let target = path.resolve(resolved, relative || 'index.html');
      if (target !== resolved && !target.startsWith(resolved+path.sep)) throw Error('Outside preview');
      try {if ((await stat(target)).isDirectory()) target = path.join(target,'index.html');}
      catch {if (!path.extname(target)) target += '.html';}
      const canonical = await realpath(target);
      if (!canonical.startsWith(resolved+path.sep)) throw Error('Outside preview');
      const body = await readFile(canonical);
      res.writeHead(200, {'Content-Type':mime[path.extname(canonical)] || 'application/octet-stream'});
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch {res.writeHead(404, {'Content-Type':'text/plain; charset=utf-8'}); res.end('Not found');}
  });
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const directory = process.argv[2] || path.join(root,'dist-labs');
  const server = await createLabsPreview(directory);
  const port = Number(process.env.PORT || 4173);
  server.listen(port,'127.0.0.1',()=>console.log(`Static Labs preview: http://127.0.0.1:${port}/cake/`));
  for (const signal of ['SIGINT','SIGTERM']) process.on(signal,()=>server.close());
}
