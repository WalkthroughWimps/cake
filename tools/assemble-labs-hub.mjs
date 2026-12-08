// Merge prebuilt static packages into a NEW directory. Never deploy cake alone
// over an existing Pages project: a Pages upload replaces its complete site.
import {cp, mkdir, readFile, readdir, realpath, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const inside = (parent, child) => child.startsWith(parent+path.sep);
async function inspect(directory) {
  for (const entry of await readdir(directory,{withFileTypes:true})) {
    if (entry.isSymbolicLink()) throw Error('Static package must not contain symlinks.');
    if (/^(?:\.env(?:\..*)?|\.git|\.data|node_modules|functions|_worker\.js|wrangler\..*)$/i.test(entry.name)) throw Error(`Private/server file in static package: ${entry.name}`);
    if (entry.isDirectory()) await inspect(path.join(directory,entry.name));
  }
}
async function optional(file) {try{return await readFile(file,'utf8');} catch(error){if(error.code==='ENOENT')return '';throw error;}}
export async function assembleLabsHub({hubOutput, cakeOutput=path.join(root,'dist-labs'), output=path.join(root,'dist-labs-hub')}={}) {
  if (!hubOutput) throw Error('Pass --hub-output with the existing Labs build. This avoids replacing other demos.');
  const workspace = await realpath(root), hub = await realpath(hubOutput), cake = await realpath(cakeOutput);
  output = path.resolve(output);
  if (path.dirname(output) !== workspace || !/^dist-labs-hub(?:-[\w-]+)?$/.test(path.basename(output))) throw Error('Output must be a new dist-labs-hub directory inside the cake workspace.');
  if (inside(hub,output) || inside(cake,output) || output===hub || output===cake) throw Error('Output cannot overwrite either source package.');
  // Require non-overwriting output: preserve any previous release for review.
  try {await realpath(output);throw Error('Output already exists; choose a fresh --output name.');} catch(error){if(error.code!=='ENOENT')throw error;}
  await inspect(hub); await inspect(cake);
  await readFile(path.join(hub,'index.html'));
  await readFile(path.join(cake,'cake','index.html'));
  const hubHeaders=await optional(path.join(hub,'_headers')), hubRedirects=await optional(path.join(hub,'_redirects'));
  if (/^\s*\/cake(?:[\s/*]|$)/m.test(hubHeaders+'\n'+hubRedirects)) throw Error('Existing hub already configures /cake; review its rules before merging.');
  try {await realpath(path.join(hub,'cake'));throw Error('Existing hub already has a cake directory; review before replacing.');} catch(error){if(error.code!=='ENOENT')throw error;}
  // Reserve a new destination exclusively. Writing it directly avoids directory
  // rename failures in synced Windows workspaces; a failed build removes it.
  const stage=output;
  await mkdir(stage,{recursive:false});
  try {
    await cp(hub,stage,{recursive:true});
    await cp(path.join(cake,'cake'),path.join(stage,'cake'),{recursive:true});
    for(const file of ['_headers','_redirects']) {
      const existing=file==='_headers'?hubHeaders:hubRedirects;
      const added=await optional(path.join(cake,file));
      await writeFile(path.join(stage,file),existing.trimEnd()+'\n\n'+added.trim()+'\n');
    }
    // A top-level 404 prevents Pages treating unknown API/admin URLs as an SPA.
    if (!(await optional(path.join(stage,'404.html')))) await writeFile(path.join(stage,'404.html'),'<html lang="en"><meta charset="utf-8"><title>Not found</title><h1>Page not found</h1><a href="/">Return to Labs</a></html>');
    const index=await readFile(path.join(stage,'index.html'),'utf8');
    if (!/href=["']\/cake\/?["']/.test(index)) {
      const card='<a class="project-card" href="/cake/"><span>Cake studio</span><small>Sample cake requests saved only in this browser</small></a>';
      if (!index.includes('</section>')) throw Error('Hub has no project section; add its cake link manually before assembly.');
      await writeFile(path.join(stage,'index.html'),index.replace('</section>',card+'\n</section>'));
    }
    return {output,basePath:'/cake/',preservedHub:true};
  } catch(error) {
    if (inside(workspace,stage) && /^dist-labs-hub(?:-[\w-]+)?$/.test(path.basename(stage))) await rm(stage,{recursive:true,force:true,maxRetries:10,retryDelay:100});
    throw error;
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args=process.argv.slice(2), options={};
  for(let i=0;i<args.length;i+=2) {
    const key={'--hub-output':'hubOutput','--cake-output':'cakeOutput','--output':'output'}[args[i]];
    if(!key || !args[i+1]) throw Error('Usage: node tools/assemble-labs-hub.mjs --hub-output PATH [--output PATH]');
    options[key]=args[i+1];
  }
  console.log(JSON.stringify(await assembleLabsHub(options),null,2));
}
