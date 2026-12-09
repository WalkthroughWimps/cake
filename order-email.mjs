import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { cakeThumbnail } from './cake-thumbnail.mjs';
const { render, fields, toText } = createRequire(import.meta.url)('./order-sheet.js');
const model=createRequire(import.meta.url)('./order-model.js');
const sheetCss=await readFile(new URL('./order-sheet.css',import.meta.url),'utf8');
const emailPattern = /^[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9.-]*[A-Z0-9])?\.[A-Z]{2,}$/i;
const DAY = 86400e3;
export const defaultEmailSettings = () => ({ mode:'off', recipients:[], timezone:'America/Chicago', week:Array.from({length:7},(_,day)=>({day,enabled:day>0&&day<6,times:['08:00']})) });
export function localSlot(now, timezone) {
  const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(now)).map(p=>[p.type,p.value]));
  const date=`${p.year}-${p.month}-${p.day}`;
  return {date,time:`${p.hour}:${p.minute}`,day:new Date(date+'T12:00:00Z').getUTCDay()};
}
export function createOrderEmail(db, fail, config={}) {
  const now=()=>config.now?.() ?? Date.now();
  const apiKey=config.apiKey ?? process.env.RESEND_API_KEY;
  const from=config.from ?? process.env.ORDER_EMAIL_FROM;
  const configured=Boolean(config.send || (apiKey && from && !/[\r\n]/.test(from)));
  const smsSid=config.smsSid ?? process.env.TWILIO_ACCOUNT_SID, smsToken=config.smsToken ?? process.env.TWILIO_AUTH_TOKEN, smsFrom=config.smsFrom ?? process.env.TWILIO_FROM;
  const smsConfigured=Boolean(config.sendSms||(smsSid&&/^AC[a-f0-9]{32}$/i.test(smsSid)&&smsToken&&/^\+[1-9]\d{7,14}$/.test(smsFrom||'')));
  let decorateStudio,beforeTick;
  db.exec(`CREATE TABLE IF NOT EXISTS order_email_config(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,payload TEXT NOT NULL,checked_until INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS order_email_days(date TEXT PRIMARY KEY,payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS order_email_jobs(id TEXT PRIMARY KEY,dedupe TEXT UNIQUE,created INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,next_attempt INTEGER NOT NULL,state TEXT NOT NULL,payload TEXT NOT NULL,message TEXT NOT NULL DEFAULT '',provider_id TEXT);
    CREATE TABLE IF NOT EXISTS order_email_job_orders(job_id TEXT NOT NULL REFERENCES order_email_jobs(id),order_id TEXT NOT NULL REFERENCES orders(id),PRIMARY KEY(job_id,order_id));
    CREATE TABLE IF NOT EXISTS order_email_sent(order_id TEXT PRIMARY KEY REFERENCES orders(id),sent_at INTEGER NOT NULL);`);
  db.prepare('INSERT OR IGNORE INTO order_email_config VALUES(1,0,?,?)').run(JSON.stringify(defaultEmailSettings()),now());
  // A killed process can leave an in-flight request with an unknown outcome. Retry the same immutable payload/key within the provider window.
  db.prepare("UPDATE order_email_jobs SET state=CASE WHEN json_extract(payload,'$.transport')='sms' THEN 'review' ELSE 'pending' END,message=CASE WHEN json_extract(payload,'$.transport')='sms' THEN 'SMS outcome unknown after restart. Check the provider before resending.' ELSE message END WHERE state='sending'").run();
  function read() {
    const row=db.prepare('SELECT * FROM order_email_config WHERE id=1').get();
    return {revision:row.revision,settings:JSON.parse(row.payload),overrides:db.prepare('SELECT payload FROM order_email_days ORDER BY date').all().map(r=>JSON.parse(r.payload)),configured,smsConfigured};
  }
  function times(value,enabled) {
    if(!Array.isArray(value)||value.length>4||value.some(t=>typeof t!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(t))||new Set(value).size!==value.length||(enabled&&!value.length))fail(400,'Choose one to four different times for each enabled day.');
    return [...value].sort();
  }
  function date(value) {
    if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(Date.parse(value))||new Date(value).toISOString().slice(0,10)!==value)fail(400,'Choose a valid calendar date.');return value;
  }
  function revision(input) {if(input.revision!==read().revision)fail(409,'Email settings changed in another window. Reload before saving.');}
  function save(input) {
    revision(input);const s=input.settings;
    if(!s||!['off','individual','batch'].includes(s.mode))fail(400,'Choose an email delivery mode.');
    if(!Array.isArray(s.recipients)||s.recipients.length>5||s.recipients.some(v=>typeof v!=='string'||v.length>254||!emailPattern.test(v))||new Set(s.recipients.map(v=>v.toLowerCase())).size!==s.recipients.length)fail(400,'Use up to five different studio email addresses.');
    if(s.mode!=='off'&&(!configured||!s.recipients.length))fail(400,'Configure the email provider and at least one studio recipient before enabling delivery.');
    try{new Intl.DateTimeFormat('en',{timeZone:s.timezone}).format();}catch{fail(400,'Choose a valid time zone.');}
    if(typeof s.timezone!=='string'||s.timezone.length>80)fail(400,'Choose a valid time zone.');
    if(!Array.isArray(s.week)||s.week.length!==7||s.week.some((d,i)=>!d||d.day!==i||typeof d.enabled!=='boolean'))fail(400,'Set all seven weekdays.');
    const settings={mode:s.mode,recipients:s.recipients,timezone:s.timezone,week:s.week.map(d=>({day:d.day,enabled:d.enabled,times:times(d.times,d.enabled)}))};
    db.prepare('UPDATE order_email_config SET payload=?,revision=revision+1,checked_until=? WHERE id=1').run(JSON.stringify(settings),now());
    // Turning automatic delivery off also stops queued automatic jobs. Explicit manual jobs remain queued.
    if(settings.mode==='off')db.prepare("UPDATE order_email_jobs SET state='cancelled',message='Automatic delivery turned off.' WHERE state='pending' AND (dedupe LIKE 'individual:%' OR dedupe LIKE 'batch:%')").run();
    return read();
  }
  function saveDay(input) {
    revision(input);const day=date(input.date), today=localSlot(now(),read().settings.timezone).date;
    if(!input.remove&&(day<today||day>`${Number(today.slice(0,4))+2}${today.slice(4)}`))fail(400,'Choose an override date from today through the next two years.');
    if(input.remove)db.prepare('DELETE FROM order_email_days WHERE date=?').run(day);
    else {
      if(typeof input.enabled!=='boolean')fail(400,'Choose whether to send on this date.');
      const cakeDate=input.cakeDate?date(input.cakeDate):'';
      const payload={date:day,enabled:input.enabled,times:times(input.times,input.enabled),cakeDate};
      if(!db.prepare('SELECT date FROM order_email_days WHERE date=?').get(day)&&db.prepare('SELECT count(*) AS n FROM order_email_days').get().n>=100)fail(400,'Remove an old date override before adding another.');
      db.prepare('INSERT INTO order_email_days VALUES(?,?) ON CONFLICT(date) DO UPDATE SET payload=excluded.payload').run(day,JSON.stringify(payload));
    }
    db.prepare('UPDATE order_email_config SET revision=revision+1 WHERE id=1').run();return read();
  }
  const asOrder=row=>({id:row.id,revision:row.revision??0,status:row.status,createdAt:row.created_at,...JSON.parse(row.payload)});
  function unsent(cutoff) {
    return db.prepare(`SELECT * FROM orders o WHERE status!='rejected' AND created_at<=? AND NOT EXISTS(SELECT 1 FROM order_email_sent s WHERE s.order_id=o.id)
      AND NOT EXISTS(SELECT 1 FROM order_email_job_orders jo JOIN order_email_jobs j ON j.id=jo.job_id WHERE jo.order_id=o.id AND j.dedupe NOT LIKE 'response:%' AND j.state IN ('pending','sending','failed','review','acknowledged')) ORDER BY json_extract(payload,'$.date'),created_at LIMIT 1000`).all(new Date(cutoff).toISOString()).map(asOrder);
  }
  function queue(orders,dedupe,settings,title) {
    if(!orders.length)return [];
    const ids=[];
    db.exec('SAVEPOINT email_queue');
    try {
    // Bound both image count and HTML size so normal digest emails stay below common clipping thresholds.
    const parts=[];let part=[],size=0,pictures=0;
    for(const order of orders){const bytes=Buffer.byteLength(render([order],{imageUrl:()=>`cid:cake-${order.id}-7`})) ,count=model.items(order).length;if(part.length&&(part.length>=12||size+bytes>52000||pictures+count>12)){parts.push(part);part=[];size=0;pictures=0;}part.push(order);size+=bytes;pictures+=count;}
    if(part.length)parts.push(part);
    for(const [index,part]of parts.entries()) {
      const key=`${dedupe}:${index}`;
      const existing=db.prepare('SELECT id FROM order_email_jobs WHERE dedupe=?').get(key);if(existing){ids.push(existing.id);continue;}
      const id=randomUUID();const payload={orders:part,requestIds:orders.map(o=>o.id),recipients:settings.recipients,title:title+(parts.length>1?` · Sheet ${index+1} of ${parts.length}`:''),from:from||'test@example.com'};
      db.prepare("INSERT INTO order_email_jobs(id,dedupe,created,next_attempt,state,payload) VALUES(?,?,?,?,'pending',?)").run(id,key,now(),now(),JSON.stringify(payload));
      for(const order of part)db.prepare('INSERT INTO order_email_job_orders VALUES(?,?)').run(id,order.id);ids.push(id);
    }
    db.exec('RELEASE email_queue');return ids;
    }catch(error){db.exec('ROLLBACK TO email_queue');db.exec('RELEASE email_queue');throw error;}
  }
  function onOrder(order) {
    const {settings}=read();if(settings.mode==='individual'&&configured)queue([order],`individual:${order.id}`,settings,'New cake request');
  }
  function direct(key,outbound,{orderIds=[],title='Customer response',transport='email'}={}) {
    if(transport==='email'&&!configured)fail(400,'Connect email sending before sending this response.');
    if(transport==='sms'&&!smsConfigured)fail(400,'Connect SMS sending before sending this response.');
    const dedupe=`response:${key}`,existing=db.prepare('SELECT id FROM order_email_jobs WHERE dedupe=?').get(dedupe);if(existing)return existing.id;
    const id=randomUUID(),payload={direct:true,transport,orders:[],orderIds,title,outbound:{from:from||'test@example.com',...outbound}};
    db.prepare("INSERT INTO order_email_jobs(id,dedupe,created,next_attempt,state,payload) VALUES(?,?,?,?,'pending',?)").run(id,dedupe,now(),now(),JSON.stringify(payload));
    for(const orderId of orderIds)db.prepare('INSERT INTO order_email_job_orders VALUES(?,?)').run(id,orderId);return id;
  }
  function studio(orders,key,title,notice='') {
    const {settings}=read();if(!configured||!settings.recipients.length)return [];
    const ids=queue(orders,`response:studio:${key}`,settings,title);
    for(const id of ids){const row=db.prepare('SELECT payload FROM order_email_jobs WHERE id=?').get(id),payload=JSON.parse(row.payload);if(!payload.outbound)db.prepare('UPDATE order_email_jobs SET payload=? WHERE id=?').run(JSON.stringify({...payload,notice}),id);}
    return ids;
  }
  function manual(input) {
    const {settings}=read();if(!configured||!settings.recipients.length)fail(400,'Configure the email provider and save studio recipients first.');
    if(typeof input.key!=='string'||!/^[-\w]{20,80}$/.test(input.key))fail(400,'Refresh before sending this sheet.');
    if(!Array.isArray(input.ids)||!input.ids.length||input.ids.length>100||new Set(input.ids).size!==input.ids.length||input.ids.some(id=>typeof id!=='string'||!/^[-\w]{22}$/.test(id)))fail(400,'Choose between 1 and 100 orders.');
    const orders=input.ids.map(id=>{const row=db.prepare('SELECT * FROM orders WHERE id=?').get(id);if(!row)fail(404,'Order not found.');return asOrder(row);});
    const dedupe=`manual:${input.key}`;
    const existing=db.prepare('SELECT payload FROM order_email_jobs WHERE dedupe=?').get(dedupe+':0');
    if(existing&&JSON.stringify(JSON.parse(existing.payload).requestIds)!==JSON.stringify(input.ids))fail(409,'This send changed. Refresh before sending again.');
    if(existing){const prefix=dedupe+':';return {jobs:db.prepare('SELECT id FROM order_email_jobs WHERE substr(dedupe,1,?)=? ORDER BY created,rowid').all(prefix.length,prefix).map(r=>r.id)};}
    return {jobs:queue(orders,dedupe,settings,'Cake order sheet')};
  }
  function schedule(at) {
    const state=db.prepare('SELECT * FROM order_email_config WHERE id=1').get(),{settings,overrides}=read();
    if(settings.mode==='batch'&&configured&&settings.recipients.length) {
      const end=Math.floor(at/60000)*60000,start=Math.max(Math.floor(state.checked_until/60000)*60000+60000,end-DAY);
      for(let t=start;t<=end;t+=60000){const s=localSlot(t,settings.timezone),override=overrides.find(o=>o.date===s.date),day=override||settings.week[s.day];
        if(!day.enabled||!day.times.includes(s.time))continue;
        const key=`batch:${s.date}:${s.time}`;
        if(db.prepare('SELECT id FROM order_email_jobs WHERE dedupe=?').get(key+':0'))continue;
        const orders=override?.cakeDate?db.prepare("SELECT * FROM orders WHERE json_extract(payload,'$.date')=? AND status!='rejected' AND created_at<=? ORDER BY created_at LIMIT 1000").all(override.cakeDate,new Date(t).toISOString()).map(asOrder):unsent(t);
        queue(orders,key,settings,override?.cakeDate?`Cakes needed ${override.cakeDate}`:'New cake requests');
      }
    }
    db.prepare('UPDATE order_email_config SET checked_until=? WHERE id=1').run(at);
  }
  async function message(payload) {
    const attachments=[];
    for(const order of payload.orders)for(const [i]of model.items(order).entries())attachments.push({filename:`cake-${order.id}-${i}.png`,content:(await cakeThumbnail(order,i)).toString('base64'),content_id:`cake-${order.id}${i?'-'+i:''}`});
    const html=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${sheetCss}</style></head><body style="margin:0;padding:16px;background:#f6eee7;"><table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr><td style="padding:16px;background:#fffaf2;"><h1 style="font:italic 26px Georgia,serif;color:#741e35;margin:0 0 16px;">Bougie Cakes · Studio</h1>${render(payload.orders,{title:payload.title,imageUrl:(o,i)=>`cid:cake-${o.id}${i?'-'+i:''}`})}<p style="font:12px Arial,sans-serif;color:#715c5f;">Illustrative cake previews. Contains private customer information for the studio. Replying to this email does not update the order status.</p></td></tr></table></body></html>`;
    const text=payload.orders.map(toText).join('\n\n');
    const outbound={from:payload.from,to:payload.recipients,subject:`Bougie Cakes · ${payload.title} (${payload.orders.length})`,html,text,attachments};
    return decorateStudio?decorateStudio(payload,outbound):outbound;
  }
  async function send(body,key) {
    if(config.send)return config.send(body,key);
    const response=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:`Bearer ${apiKey}`,'Content-Type':'application/json','Idempotency-Key':key},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
    if(!response.ok){const error=new Error(`Email provider returned HTTP ${response.status}.`);error.retryable=response.status===429||response.status>=500;throw error;}
    const result=await response.json();if(typeof result.id!=='string')throw new Error('Email provider response could not be confirmed.');return result;
  }
  let active=null,stopped=false,timer;
  async function processJobs(at) {
    if(beforeTick)await beforeTick(at);
    at=Math.max(at,now());
    schedule(at);if(!configured&&!smsConfigured)return;
    const jobs=db.prepare("SELECT * FROM order_email_jobs WHERE state='pending' AND next_attempt<=? ORDER BY created LIMIT 3").all(at);
    for(const job of jobs) {
      if(stopped)break;
      const transport=JSON.parse(job.payload).transport;if(transport==='sms'?!smsConfigured:!configured)continue;
      if(job.attempts&&at-job.created>23*3600e3){db.prepare("UPDATE order_email_jobs SET state='review',message='Delivery outcome needs review; automatic retry window expired.' WHERE id=?").run(job.id);continue;}
      db.prepare("UPDATE order_email_jobs SET state='sending',attempts=attempts+1 WHERE id=?").run(job.id);
      try {
        const payload=JSON.parse(job.payload);
        // Persist the exact outbound body before the first request, including image bytes.
        const outbound=payload.outbound||await message(payload);
        if(!payload.outbound)db.prepare('UPDATE order_email_jobs SET payload=? WHERE id=?').run(JSON.stringify({...payload,outbound}),job.id);
        let result;
        if(payload.transport==='sms'){
          if(config.sendSms)result=await config.sendSms(outbound);
          else {
            const response=await fetch(`https://api.twilio.com/2010-04-01/Accounts/${smsSid}/Messages.json`,{method:'POST',headers:{Authorization:'Basic '+Buffer.from(`${smsSid}:${smsToken}`).toString('base64'),'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({To:outbound.to,From:smsFrom,Body:outbound.text}),signal:AbortSignal.timeout(15000)});
            if(!response.ok)throw new Error('SMS could not be confirmed.');const body=await response.json();if(!body.sid)throw new Error('SMS outcome unknown.');result={id:body.sid};
          }
        }else result=await send(outbound,`cake-order/${job.id}`);
        db.exec('BEGIN IMMEDIATE');try{
          db.prepare('UPDATE order_email_jobs SET state=\'sent\',message=?,provider_id=? WHERE id=?').run(payload.transport==='sms'?'Accepted by SMS provider.':'Accepted by email provider.',result.id||'accepted',job.id);
          if(!payload.direct&&!job.dedupe.startsWith('response:'))for(const order of payload.orders)db.prepare('INSERT OR IGNORE INTO order_email_sent VALUES(?,?)').run(order.id,at);
          db.exec('COMMIT');
        }catch(error){db.exec('ROLLBACK');throw error;}
      }catch(error){
        const isSms=JSON.parse(job.payload).transport==='sms',attempts=job.attempts+1,retry=!isSms&&error.retryable!==false&&attempts<5;
        db.prepare('UPDATE order_email_jobs SET state=?,next_attempt=?,message=? WHERE id=?').run(isSms?'review':retry?'pending':'failed',at+[60000,300000,900000,3600000][Math.min(attempts-1,3)],isSms?'SMS outcome uncertain. Check the provider before creating another send.':error.retryable===false?error.message:'Delivery could not be confirmed. Retry uses the same message key.',job.id);
      }
    }
  }
  function tick(at=now()) {if(stopped)return Promise.resolve();if(active)return active;active=processJobs(at).finally(()=>{active=null;});return active;}
  function retry(id) {
    const job=db.prepare('SELECT * FROM order_email_jobs WHERE id=?').get(id);
    if(!job||!['failed','pending'].includes(job.state))fail(400,'This delivery cannot be retried.');
    if(now()-job.created>23*3600e3)fail(409,'The safe retry window expired. Check the provider before deliberately sending another copy.');
    if(JSON.parse(job.payload).transport==='sms'&&job.attempts)fail(409,'An attempted SMS must be checked with the provider before creating another send.');
    db.prepare("UPDATE order_email_jobs SET state='pending',attempts=0,next_attempt=? WHERE id=?").run(now(),id);return {ok:true};
  }
  const summarize=({payload,...job})=>{const p=JSON.parse(payload);return {...job,orderCount:p.orderIds?.length??p.orders.length,title:p.title,transport:p.transport||'email'};};
  function jobs(){return db.prepare('SELECT id,created,state,message,attempts,provider_id AS providerId,payload FROM order_email_jobs ORDER BY created DESC,id DESC LIMIT 30').all().map(summarize);}
  function jobPage({filter='unresolved',page=0}={}){
    if(!['unresolved','recent'].includes(filter)||!Number.isInteger(page)||page<0||page>10000)fail(400,'Choose a valid delivery activity page.');
    const where=filter==='unresolved'?"WHERE state IN ('pending','sending','failed','review')":'';
    const count=db.prepare(`SELECT count(*) AS n FROM order_email_jobs ${where}`).get().n;
    const rows=db.prepare(`SELECT id,created,state,message,attempts,provider_id AS providerId,payload FROM order_email_jobs ${where} ORDER BY created DESC,id DESC LIMIT 30 OFFSET ?`).all(page*30);
    return {jobs:rows.map(summarize),count,page,more:(page+1)*30<count};
  }
  function acknowledge(id){
    if(typeof id!=='string'||!/^[-a-f0-9]{36}$/i.test(id))fail(400,'Choose a delivery to review.');
    const job=db.prepare('SELECT state FROM order_email_jobs WHERE id=?').get(id);
    if(!job)fail(404,'Delivery not found.');
    if(!['failed','review'].includes(job.state))fail(409,'Only deliveries needing attention can be marked reviewed.');
    db.prepare("UPDATE order_email_jobs SET state='acknowledged',message='Reviewed by studio. No automatic resend; create a new manual send if needed.' WHERE id=?").run(id);
    return {ok:true};
  }
  if(config.startWorker!==false){timer=setInterval(()=>{tick().catch(()=>console.error('Order email worker failed.'));},15000);timer.unref();}
  return {read,save,saveDay,onOrder,manual,tick,retry,acknowledge,jobs,jobPage,direct,studio,setStudioDecorator(fn){decorateStudio=fn;},setBeforeTick(fn){beforeTick=fn;},async close(){stopped=true;clearInterval(timer);if(active)await active;}};
}
