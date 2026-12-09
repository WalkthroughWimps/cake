import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { defaultSiteContent, renderSiteContent } from '../site-content.mjs';
import { publicPageLayout } from '../page-layout.mjs';

const require = createRequire(import.meta.url);
const menuDefaults = require('../order-options.js');
const here = path.dirname(fileURLToPath(import.meta.url));
const sourceRoot = path.resolve(here, '..');
const defaultOutput = path.join(sourceRoot, 'dist-labs', 'cake');

// Mirrors server.mjs's publicFiles set and its public assets/images route.
export const PUBLIC_FILES = Object.freeze([
  'index.html', 'custom.html', 'flavors.html', 'gallery.html', 'about.html', 'order.html', 'order-status.html',
  'navigation.js', 'page-carousel.js', 'pages.css', 'styles.css', 'script.js', 'cake-presets.js', 'cake-contact.js', 'cake-garnish.js',
  'cake-material-catalog.js', 'cake-materials.js', 'order-options.js', 'orders.css', 'order.js', 'order-status.js',
  'scene-mode.css', 'scene.js', 'order-model.js', 'order-sheet.js', 'order-sheet.css', 'order-builder.js',
  'cake-composition.js', 'cake-toppings.js', 'site-content.js',
  'appearance-settings.js','page-background.js','allergy-rules.js','order-flow.js','order-flow.css','option-visuals.js','flavor-motion.js','flavor-explorer.js','flavor-explorer.css',
  'option-huddle.js','option-huddle.css','cake-scene.js','cake-scene.css',
  'labs-menu-data.js','labs-admin.html','labs-admin.js','labs-admin.css',
]);
const publicImageExtensions = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg', '.ico']);
const sampleContent = Object.freeze({ ...defaultSiteContent(), businessName:'Sample Cake Studio', email:'', phone:'', location:'' });
const inlineJson = value => JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const escapeHtml = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

async function publicImages(source) {
  const referenced = new Set();
  for (const file of PUBLIC_FILES) {
    const text = await readFile(path.join(source, file), 'utf8');
    for (const match of text.matchAll(/assets\/images\/([A-Za-z0-9_./-]+\.(?:png|jpe?g|webp|svg|ico))/gi)) referenced.add(match[1]);
  }
  const toppingSource = await readFile(path.join(source, 'cake-toppings.js'), 'utf8');
  for (const match of toppingSource.matchAll(/image\s*:\s*'([^']+\.(?:png|jpe?g|webp|svg|ico))'/gi)) referenced.add(match[1]);
  const composition = await readFile(path.join(source, 'cake-composition.js'), 'utf8');
  for (const [expression, prefix] of [[/const textures=\{([^}]+)\}/, 'backgrounds/'], [/const fills=\{([^}]+)\}/, '']]) {
    const body = composition.match(expression)?.[1] || '';
    for (const match of body.matchAll(/'([^']+\.(?:png|jpe?g|webp|svg|ico))'/gi)) referenced.add(path.posix.join(prefix, match[1]));
  }
  // The appearance editor can select its five included cake photos even though Labs disables editor persistence.
  for (let index=1; index<=5; index++) referenced.add(`cakes/cake-${String(index).padStart(2,'0')}.jpg`);
  const imagesRoot = path.join(source, 'assets', 'images');
  const files = [...referenced].filter(file => publicImageExtensions.has(path.extname(file).toLowerCase())).sort();
  for (const file of files) await readFile(path.join(imagesRoot, file));
  return files;
}

function rewriteHtml(source, filename, brandName, menu, { longSiteCopy = false } = {}) {
  const safeBrand = escapeHtml(brandName);
  let html = publicPageLayout(renderSiteContent(source, { ...sampleContent, businessName:brandName }, filename)).replaceAll('Bougie Cakes', safeBrand);
  html = html.replace(/<html\b/i, '<html data-labs-preview');
  if (longSiteCopy && filename === 'index.html') html = html.replace('<body data-mode="public">', '<body data-mode="public" data-long-site-copy>');
  html = html
    .replace(/src="\/cake-preview"/g, 'src="/cake/cake-preview/"')
    .replace(/href="\/(?!cake\/)/g, 'href="/cake/')
    .replace(/(src|poster)="\/(?!cake\/)/g, '$1="/cake/');
  const boot = `<base href="/cake/"><script>window.CAKE_LABS_MENU=${inlineJson(menu)};</script><script src="/cake/order-options.js"></script><script src="/cake/appearance-settings.js"></script><script src="/cake/allergy-rules.js"></script><script src="/cake/labs-menu-data.js"></script><script src="/cake/labs-runtime.js"></script><script src="/cake/labs-gallery.js" defer></script>`;
  html = html.replace(/<head\b[^>]*>/i, match => `${match}${boot}`);
  html = html.replace(/<\/head>/i, '<link rel="stylesheet" href="/cake/labs.css"></head>');
  return html;
}

function rewriteAssetRoots(source) {
  return source
    .replace(/(["'`(])\/assets\//g, '$1/cake/assets/')
    .replace(/(["'`])\/(order-status\.html|order\.html|flavors\.html)\b/g, '$1/cake/$2');
}

export async function buildLabs({ sourceDir = sourceRoot, outputDir = defaultOutput, brandName = sampleContent.businessName } = {}) {
  const source = path.resolve(sourceDir), target = path.resolve(outputDir);
  if (!brandName || typeof brandName !== 'string' || brandName.length > 80 || /[\u0000-\u001f\u007f]/.test(brandName)) throw new Error('Provide a sample brand name of 1–80 characters.');
  const generatedTarget = path.join(source, 'dist-labs', 'cake');
  const tempRoot = path.resolve(tmpdir());
  const inTemp = target.toLowerCase().startsWith(`${tempRoot}${path.sep}`.toLowerCase());
  if (target.toLowerCase() !== generatedTarget.toLowerCase() && !(inTemp && path.basename(target).toLowerCase() === 'cake')) throw new Error('The Labs output must be <source>/dist-labs/cake or a cake folder inside the OS temporary directory.');
  if (source.startsWith(`${target}${path.sep}`) || target === path.parse(target).root) throw new Error('The Labs output directory cannot contain the source tree.');
  const files = [...PUBLIC_FILES, 'labs-runtime.js', 'labs-gallery.js', 'labs.css'];
  for (const file of files) await readFile(path.join(source, file));
  const imagesRoot = path.join(source, 'assets', 'images');
  const imageFiles = await publicImages(source);
  await rm(target, { recursive:true, force:true, maxRetries:10, retryDelay:100 });
  await mkdir(target, { recursive:true });

  for (const file of PUBLIC_FILES) {
    const destination = path.join(target, file);
    await mkdir(path.dirname(destination), { recursive:true });
    const contents = await readFile(path.join(source, file), 'utf8');
    const output = file.endsWith('.html')
      ? rewriteHtml(contents, file, brandName, menuDefaults, { longSiteCopy:file === 'index.html' })
      : rewriteAssetRoots(contents);
    await writeFile(destination, output, 'utf8');
  }
  for (const file of [...imageFiles, 'labs-runtime.js', 'labs-gallery.js', 'labs.css']) {
    const isRuntime = file === 'labs-runtime.js' || file === 'labs-gallery.js' || file === 'labs.css';
    const from = isRuntime ? path.join(source, file) : path.join(imagesRoot, file);
    const to = isRuntime ? path.join(target, file) : path.join(target, 'assets', 'images', file);
    await mkdir(path.dirname(to), { recursive:true });
    if (file === 'labs-runtime.js') await writeFile(to, rewriteAssetRoots(await readFile(from, 'utf8')), 'utf8');
    else await cp(from, to);
  }
  // Browser-only sample controls reuse the real menu UI without exposing authenticated routes or credentials.
  for(const [from,to]of [['private/menu.js','labs-menu.js'],['private/menu.css','labs-menu.css'],['private/backgrounds.js','labs-backgrounds.js'],['private/backgrounds.css','labs-backgrounds.css']]){
    await writeFile(path.join(target,to),rewriteAssetRoots(await readFile(path.join(source,from),'utf8')),'utf8');
  }

  const previewSource = await readFile(path.join(source, 'index.html'), 'utf8');
  const previewHtml = rewriteHtml(previewSource.replace('data-mode="public"', 'data-mode="preview"'), 'index.html', brandName, menuDefaults);
  await mkdir(path.join(target, 'cake-preview'), { recursive:true });
  await writeFile(path.join(target, 'cake-preview', 'index.html'), previewHtml, 'utf8');
  const siteRoot = path.dirname(target);
  await mkdir(siteRoot, { recursive:true });
  await writeFile(path.join(siteRoot, '_redirects'), '/cake /cake/ 301\n/cake/cake-preview /cake/cake-preview/ 301\n', 'utf8');
  await writeFile(path.join(siteRoot, '_headers'), "/cake/*\n  Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; worker-src 'self' blob:; frame-src 'self'; frame-ancestors 'self'; object-src 'none'; base-uri 'self'; form-action 'none'\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n  X-Robots-Tag: noindex, nofollow\n  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()\n", 'utf8');
  await writeFile(path.join(siteRoot, '404.html'), `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex,nofollow"><base href="/cake/"><title>Page not found · ${escapeHtml(brandName)}</title></head><body><main><h1>Page not found</h1><p>This Labs preview has no page at that address.</p><a href="/cake/">Return to ${escapeHtml(brandName)}</a></main></body></html>`, 'utf8');
  return { outputDir:target, packageFiles:PUBLIC_FILES.length + imageFiles.length + 7, imageFiles:imageFiles.length, brandName, controlsDir:siteRoot };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await buildLabs();
  console.log(JSON.stringify(result, null, 2));
}
