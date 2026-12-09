import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {createCakeServer} from '../server.mjs';

const migrationPath=fileURLToPath(new URL('./migrations/0001_schema.sql',import.meta.url));
const header=`-- Generated from a fresh local SQLite schema by cloudflare/generate-schema.mjs.
-- Schema only: no customer records, sessions, credentials, or provider state.
-- This is D1 port preparation, not a deployable Worker or a data migration.
`;

export async function currentSchema(){
  const dataDir=await mkdtemp(path.join(tmpdir(),'cake-d1-schema-'));
  let server;
  try{
    server=await createCakeServer({dataDir,production:false,origin:'http://localhost:3000',email:{startWorker:false,send:async()=>({id:'fake-schema-provider'})}});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const db=new DatabaseSync(path.join(dataDir,'orders.sqlite'));
    try{
      return db.prepare("SELECT type,name,sql FROM sqlite_master WHERE type IN ('table','index','trigger') AND name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY rowid").all();
    }finally{db.close();}
  }finally{
    if(server)await server.shutdown();
    await rm(dataDir,{recursive:true,force:true});
  }
}

export function renderSchema(rows){
  if(!Array.isArray(rows)||!rows.length)throw new Error('No schema objects found.');
  const names=new Set();
  for(const row of rows){
    if(!['table','index','trigger'].includes(row.type)||typeof row.name!=='string'||typeof row.sql!=='string'||names.has(`${row.type}:${row.name}`))throw new Error('Unexpected schema object.');
    names.add(`${row.type}:${row.name}`);
  }
  return header+'\n'+rows.map(row=>row.sql.trim().replace(/;\s*$/,'')+';').join('\n\n')+'\n';
}

export async function generateSchema(){return renderSchema(await currentSchema());}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const flag=process.argv[2];
  if(flag&&flag!=='--write')throw new Error('Usage: node cloudflare/generate-schema.mjs [--write]');
  const sql=await generateSchema();
  if(flag==='--write'){
    const previous=await readFile(migrationPath,'utf8').catch(error=>error.code==='ENOENT'?'':Promise.reject(error));
    if(previous!==sql)await writeFile(migrationPath,sql);
    console.log(`Wrote schema snapshot: ${migrationPath}`);
  }else process.stdout.write(sql);
}
