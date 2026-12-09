import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {Webhook} from 'svix';
import EmailReplyParser from 'email-reply-parser';
import {convert} from 'html-to-text';
import {readFile} from 'node:fs/promises';
import {cakeThumbnail} from './cake-thumbnail.mjs';
const require=createRequire(import.meta.url),grammar=require('./response-rules.js'),sheet=require('./order-sheet.js');
const hash=s=>createHash('sha256').update(s).digest('hex'),DAY=86400e3;
const escape=sheet.escape;
const model=require('./order-model.js'),sheetCss=await readFile(new URL('./order-sheet.css',import.meta.url),'utf8');
const headerStyle='padding:8px;background:#f9e3d7;border:1px solid #d8c5c1;text-align:left;';
const cellStyle='padding:8px;border:1px solid #d8c5c1;text-align:left;';
const wrap=(title,html)=>`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${sheetCss}</style></head><body style="margin:0;padding:16px;background:#f6eee7;color:#42262c;font:15px/1.6 Arial,Helvetica,sans-serif;"><div style="max-width:720px;margin:auto;padding:16px;background:#fffaf2;"><h1 style="font:italic 25px Georgia,serif;color:#741e35;">${escape(title)}</h1>${html}</div></body></html>`;
const letter=text=>`<div style="white-space:pre-wrap;padding:16px;border:1px solid #d8c5c1;background:white;overflow-wrap:anywhere;">${escape(text)}</div>`;
export function address(value){if(typeof value!=='string')return '';const match=value.trim().match(/^(?:[^<>\r\n]*<([^<>\s]+@[^<>\s]+)>|([^<>\s]+@[^<>\s]+))$/);return (match?.[1]||match?.[2]||'').toLowerCase();}
export function newReply(email){
  const source=email.text||convert(email.html||'',{wordwrap:false,selectors:[{selector:'blockquote',format:'skip'},{selector:'.gmail_quote',format:'skip'},{selector:'.yahoo_quoted',format:'skip'},{selector:'img',format:'skip'},{selector:'a',options:{ignoreHref:true}}]});
  if(typeof source!=='string'||source.length>100000)throw new Error('Email reply is too large. Use the site to review it.');
  return new EmailReplyParser().parseReply(source).split(/\n\s*(?:-{2,}\s*Original Message\s*-{2,}|Begin forwarded message:|BOUGIE STUDIO REPLY GUIDE)/i)[0].trim();
}
export function createOrderResponses(db,emails,fail,config={}){
  const now=()=>config.now?.()??Date.now(),apiKey=config.apiKey??process.env.RESEND_API_KEY;
  const inboundDomain=(config.inboundDomain??process.env.ORDER_REPLY_DOMAIN??'').toLowerCase();
  const secret=config.webhookSecret??process.env.RESEND_WEBHOOK_SECRET;
  const verifier=secret?new Webhook(secret):null;
  const inboundConfigured=Boolean(verifier&&/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/i.test(inboundDomain)&&(apiKey||config.fetchReceived));
  let publicOrigin=config.origin||'';
  db.exec(`CREATE TABLE IF NOT EXISTS response_settings(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS response_drafts(id TEXT PRIMARY KEY,order_id TEXT NOT NULL REFERENCES orders(id),order_revision INTEGER NOT NULL,revision INTEGER NOT NULL,state TEXT NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL,payload TEXT NOT NULL,job_id TEXT);
    CREATE TABLE IF NOT EXISTS response_routes(token_hash TEXT PRIMARY KEY,kind TEXT NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL,payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS response_inbound(id TEXT PRIMARY KEY,created INTEGER NOT NULL,state TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,next_attempt INTEGER NOT NULL,message TEXT NOT NULL DEFAULT '');
    CREATE TABLE IF NOT EXISTS response_conversation(id TEXT PRIMARY KEY,order_id TEXT NOT NULL REFERENCES orders(id),created INTEGER NOT NULL,sender TEXT NOT NULL,body TEXT NOT NULL);`);
  db.prepare('INSERT OR IGNORE INTO response_settings VALUES(1,0,?)').run(JSON.stringify(grammar.defaults()));
  db.prepare("UPDATE response_inbound SET state='pending' WHERE state='processing'").run();
  const settings=()=>{const row=db.prepare('SELECT * FROM response_settings WHERE id=1').get();return {revision:row.revision,rules:JSON.parse(row.payload)};};
  function getOrder(id){const row=db.prepare('SELECT * FROM orders WHERE id=?').get(id);if(!row)fail(404,'Order not found.');return {id:row.id,revision:row.revision??0,status:row.status,createdAt:row.created_at,...JSON.parse(row.payload)};}
  function clean(value,label,max=3000){if(typeof value!=='string'||value.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))fail(400,`Check ${label}.`);return value.trim();}
  function save(input){
    if(input.revision!==settings().revision)fail(409,'Reply settings changed. Reload before saving.');
    const r=input.rules;if(!r||typeof r.reviewByDefault!=='boolean'||typeof r.customNeedsReview!=='boolean'||!['auto','email','sms','status'].includes(r.defaultChannel))fail(400,'Check the reply settings.');
    const all=new Set(),words={};
    function aliases(values){if(!Array.isArray(values)||!values.length||values.length>6)fail(400,'Use one to six reply words per action or reason.');return values.map(v=>{if(typeof v!=='string'||!/^[-a-z][a-z0-9-]{0,23}$/.test(v)||all.has(v))fail(400,'Reply words must be unique lowercase words, up to 24 letters/numbers/hyphens.');all.add(v);return v;});}
    for(const key of Object.keys(grammar.defaults().words))words[key]=aliases(r.words?.[key]);
    if(!Array.isArray(r.reasons)||r.reasons.length>20)fail(400,'Use up to 20 saved reasons.');const keys=new Set();
    const reasons=r.reasons.map(reason=>{const key=clean(reason.key,'reason keyword',24);if(!/^[a-z][a-z0-9-]*$/.test(key)||keys.has(key))fail(400,'Use a different lowercase key for each reason.');keys.add(key);return {key,aliases:aliases(reason.aliases),text:clean(reason.text,'reason text',500)};});
    const templates={};for(const key of ['accept','reject','unavailable','question']){const text=clean(r.templates?.[key],'letter template');if(!text)fail(400,'Letter templates cannot be empty.');for(const m of text.matchAll(/\{([^{}]+)\}/g))if(!grammar.placeholders.includes(m[1]))fail(400,`Unknown template field: ${m[1]}`);templates[key]=text;}
    const rules={reviewByDefault:r.reviewByDefault,customNeedsReview:r.customNeedsReview,defaultChannel:r.defaultChannel,signature:clean(r.signature,'signature',300),words,reasons,templates};
    db.prepare('UPDATE response_settings SET revision=revision+1,payload=? WHERE id=1').run(JSON.stringify(rules));return read();
  }
  function draftView(row){const p=JSON.parse(row.payload);const delivery=row.job_id?db.prepare('SELECT state,message FROM order_email_jobs WHERE id=?').get(row.job_id):null;return {id:row.id,orderId:row.order_id,orderRevision:row.order_revision,revision:row.revision,state:row.state,created:row.created,expires:row.expires,...p,delivery};}
  function read(){return {...settings(),lookup:guide(settings().rules),inboundConfigured,emailConfigured:emails.read().configured,smsConfigured:emails.read().smsConfigured,drafts:db.prepare('SELECT * FROM response_drafts ORDER BY created DESC LIMIT 50').all().map(draftView),inbound:db.prepare('SELECT id,created,state,message FROM response_inbound ORDER BY created DESC LIMIT 30').all(),conversation:db.prepare('SELECT * FROM response_conversation ORDER BY created DESC LIMIT 30').all()};}
  function inboundPage({filter='unresolved',page=0}={}){
    if(!['unresolved','recent'].includes(filter)||!Number.isInteger(page)||page<0||page>10000)fail(400,'Choose a valid incoming email page.');
    const where=filter==='unresolved'?"WHERE state IN ('pending','processing','failed')":'';
    const count=db.prepare(`SELECT count(*) AS n FROM response_inbound ${where}`).get().n;
    const events=db.prepare(`SELECT id,created,state,attempts,message FROM response_inbound ${where} ORDER BY created DESC,id DESC LIMIT 30 OFFSET ?`).all(page*30);
    return {events,count,page,more:(page+1)*30<count};
  }
  function inputFields(input,rules){
    if(!Object.hasOwn(grammar.actionStatus,input.action))fail(400,'Choose an accept, reject, availability, question, or custom reply.');
    const fields={action:input.action,channel:input.channel||rules.defaultChannel};if(!['auto','email','sms','status'].includes(fields.channel))fail(400,'Choose email, text, automatic contact, or status only.');
    for(const [key,max]of Object.entries({reason:24,nextDate:10,price:80,pickup:160,unavailable:250,alternative:250,note:2000,body:3000}))fields[key]=clean(input[key]??'',key,max);
    if(fields.reason&&!rules.reasons.some(r=>r.key===fields.reason))fail(400,'Choose an existing reason.');
    if(fields.nextDate){const date=fields.nextDate,today=new Intl.DateTimeFormat('en-CA',{timeZone:emails.read().settings.timezone}).format(new Date(now()));if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date||date<today||date>`${Number(today.slice(0,4))+2}${today.slice(4)}`)fail(400,'Use a next available date from today through the next two years.');}
    return fields;
  }
  function preview(input,rules=settings().rules){
    const order=getOrder(input.orderId);if(input.orderRevision!==order.revision)fail(409,'This order changed. Reload it before preparing a response.');
    const fields=inputFields(input,rules);let body;try{body=grammar.render(order,fields,rules);}catch(e){fail(400,e.message);}if(!body||body.length>3000)fail(400,'Keep the completed customer message between 1 and 3000 characters.');
    const id=randomUUID(),payload={fields,body,name:order.name,reference:order.id.slice(0,8),status:grammar.actionStatus[fields.action]};
    db.prepare("INSERT INTO response_drafts VALUES(?,?,?,1,'draft',?,?,?,NULL)").run(id,order.id,order.revision,now(),now()+7*DAY,JSON.stringify(payload));return draftView(db.prepare('SELECT * FROM response_drafts WHERE id=?').get(id));
  }
  function draft(id,revision){const row=db.prepare('SELECT * FROM response_drafts WHERE id=?').get(id);if(!row)fail(404,'Reply draft not found.');if(row.state!=='draft'||row.revision!==revision)fail(409,'This draft changed or was already used. Reload before continuing.');if(row.expires<now())fail(409,'This reply draft expired. Create a new preview.');return row;}
  function edit(input){const row=draft(input.id,input.revision),payload=JSON.parse(row.payload);const body=clean(input.body,'customer message');if(!body)fail(400,'Write a customer message.');if(input.channel&&!['auto','email','sms','status'].includes(input.channel))fail(400,'Choose a valid reply channel.');payload.body=body;if(input.channel)payload.fields.channel=input.channel;db.prepare('UPDATE response_drafts SET payload=?,revision=revision+1 WHERE id=?').run(JSON.stringify(payload),row.id);return draftView(db.prepare('SELECT * FROM response_drafts WHERE id=?').get(row.id));}
  function discard(input){const row=draft(input.id,input.revision);db.prepare("UPDATE response_drafts SET state='discarded',revision=revision+1 WHERE id=?").run(row.id);return {ok:true};}
  function route(kind,payload,days=30){if(!inboundConfigured)return '';const token=randomBytes(20).toString('hex');db.prepare('INSERT INTO response_routes VALUES(?,?,?,?,?)').run(hash(token),kind,now(),now()+days*DAY,JSON.stringify(payload));return `r+${token}@${inboundDomain}`;}
  function guide(rules,review=false){
    const w=k=>rules.words[k][0];const rows=review?[[w('send'),'Send this exact reviewed draft to the customer.'],[`${w('edit')} Your replacement letter`,'Replace just this draft and receive another preview.'],[w('discard'),'Discard the draft; leave the order unchanged.'],[w('help'),'Show these instructions again.']]:[[w('accept'),'Accept the order.'],[`${w('reject')} ${rules.reasons[0]?.aliases[0]||''} next=2027-07-02 ${w('review')}`,'Draft a rejection with a reason and next date; review it first.'],[`${w('unavailable')} unavailable="strawberries" alternative="raspberries" ${w('review')}`,'Ask about an unavailable item; do not reject the order.'],[`${w('question')} -- Please confirm collection time.`,'Ask a question.'],[`${w('custom')}: Your complete customer message`,'Use your own wording.'],[w('help'),'Show the reply guide.']];
    const html=`<table role="table" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font:13px/1.5 Arial,sans-serif;color:#42262c;"><caption style="text-align:left;font:bold 16px Georgia,serif;margin-bottom:8px;">${review?'Review this draft':'Quick reply lookup'}</caption><thead><tr><th style="${headerStyle}">Reply</th><th style="${headerStyle}">Result</th></tr></thead><tbody>${rows.map(([a,b])=>`<tr><td style="${cellStyle}word-break:break-word;">${escape(a)}</td><td style="${cellStyle}">${escape(b)}</td></tr>`).join('')}</tbody></table>`;
    const reasons=review?'':`\nReasons: ${rules.reasons.map(r=>`${r.aliases.join('/')} = ${r.text}`).join('; ')}\nFields: next=YYYY-MM-DD, price="$45", pickup="2 pm", unavailable="item", alternative="item", via=email|sms|status. Add review to preview first. Put extra wording after -- or on a new line.`;
    return {html:html+(review?'':`<p style="font:12px/1.6 Arial,sans-serif;">${escape(reasons).replace(/\n/g,'<br>')}</p>`),text:rows.map(r=>r.join(' — ')).join('\n')+reasons};
  }
  function noAutoReply(outbound){return {...outbound,headers:{'Auto-Submitted':'auto-generated','X-Auto-Response-Suppress':'All',...outbound.headers}};}
  function notify(to,key,title,body,replyTo,htmlExtra='',order){return emails.direct(`notice:${key}`,noAutoReply({to:[to],subject:`Bougie Cakes · ${title}`,text:(order?sheet.toText(order)+'\n\n':'')+body,html:wrap(title,(order?sheet.header(order):'')+letter(body)+(order?sheet.render([order],{hideHeader:true}):'')+htmlExtra),...(replyTo?{reply_to:replyTo}:{})}),{title});}
  async function commit(input){
    const initial=draft(input.id,input.revision),p=JSON.parse(initial.payload),order=getOrder(initial.order_id);let channel=p.fields.channel;if(channel==='auto')channel=order.email?'email':order.phone?'sms':'status';
    const contact=emails.read();if(channel==='email'&&(!order.email||!contact.configured))fail(400,'Email needs a customer address and connected email service. The draft is saved.');
    const phone=order.phone?.replace(/[() .-]/g,'');if(channel==='sms'&&(!contact.smsConfigured||!/^\+[1-9]\d{7,14}$/.test(phone||'')))fail(400,'SMS needs a connected sender and a customer phone number with + country code. The draft is saved.');
    if(channel==='sms'&&(sheet.toText({...order,status:p.status})+'\n\nSTUDIO RESPONSE\n'+p.body).length>1500)fail(400,'The complete order and allergy summary plus this reply exceed 1500 SMS characters. Choose email or private status; no safety information will be truncated.');
    const pictures=[];if(channel==='email')for(const [i]of model.items(order).entries())pictures.push({filename:`your-cake-${i+1}.png`,content:(await cakeThumbnail(order,i)).toString('base64'),content_id:`your-cake-${i}`});
    db.exec('SAVEPOINT response_commit');try{
      const row=draft(input.id,input.revision),current=getOrder(row.order_id);if(current.revision!==row.order_revision)fail(409,'The order changed after this preview. Create a new draft before sending.');
      const message=JSON.parse(row.payload),responseOrder={...order,status:message.status};let jobId=null;
      if(channel==='email'){
        const replyTo=route('customer',{orderId:order.id,allowed:[address(order.email)]},90);
        jobId=emails.direct(`customer:${row.id}`,noAutoReply({to:[order.email],subject:`Bougie Cakes · Your cake request ${order.id.slice(0,8)}`,text:sheet.toText(responseOrder)+'\n\nSTUDIO RESPONSE\n'+message.body,html:wrap('Your cake request',sheet.header(responseOrder)+letter(message.body)+sheet.render([responseOrder],{hideHeader:true,imageUrl:(_,i)=>`cid:your-cake-${i}`})),attachments:pictures,...(replyTo?{reply_to:replyTo}:{})}),{orderIds:[order.id],title:`Customer email · ${order.id.slice(0,8)}`});
      }else if(channel==='sms')jobId=emails.direct(`customer:${row.id}`,{to:phone,text:sheet.toText(responseOrder)+'\n\nSTUDIO RESPONSE\n'+message.body},{orderIds:[order.id],transport:'sms',title:`Customer SMS · ${order.id.slice(0,8)}`});
      const at=new Date(now()).toISOString();db.prepare('UPDATE orders SET status=?,reply=?,updated_at=?,revision=revision+1 WHERE id=? AND revision=?').run(message.status,message.body,at,order.id,row.order_revision);
      db.prepare('INSERT INTO history(order_id,created_at,status,reply)VALUES(?,?,?,?)').run(order.id,at,message.status,message.body);
      db.prepare("UPDATE response_drafts SET state='queued',revision=revision+1,job_id=? WHERE id=?").run(jobId,row.id);db.exec('RELEASE response_commit');return {draft:draftView(db.prepare('SELECT * FROM response_drafts WHERE id=?').get(row.id)),channel,order:getOrder(order.id)};
    }catch(e){db.exec('ROLLBACK TO response_commit');db.exec('RELEASE response_commit');throw e;}
  }
  function reviewMail(d,to,key,rules=settings().rules){const g=guide(rules,true),replyTo=route('draft',{draftId:d.id,draftRevision:d.revision,allowed:[to],rules},7);
    const order=getOrder(d.orderId),text=`DRAFT — NOT SENT\n${sheet.toText(order)}\nChannel: ${d.fields.channel}\n\n${g.text}\n\nPROPOSED CUSTOMER MESSAGE\n${d.body}\n\n${inboundConfigured?'Reply above the quote. Send means send this draft; discard does not reject the customer order.':'Inbound email is not connected. Open the site response form to edit or send this draft.'}`;
    const links=publicOrigin?`<p><a href="${escape(publicOrigin+'/admin/respond?order='+d.orderId+'&draft='+d.id)}">Edit this response on the site</a></p>`:'';
    return emails.direct(`review:${key}`,noAutoReply({to:[to],subject:`Bougie Cakes · Review draft ${d.reference}`,text,html:wrap('Draft · not sent',sheet.header(order)+g.html+`<p>Channel: ${escape(d.fields.channel)}</p>`+letter(d.body)+sheet.render([order],{hideHeader:true})+links+g.html),...(replyTo?{reply_to:replyTo}:{})}),{orderIds:[d.orderId],title:`Review draft · ${d.reference}`});
  }
  function review(input){const d=draftView(draft(input.id,input.revision)),to=address(input.to);if(!emails.read().settings.recipients.map(address).includes(to))fail(400,'Choose a saved studio email address for the review.');reviewMail(d,to,`${d.id}:${d.revision}:${to}`);return {ok:true};}
  async function decorate(payload,outbound){
    const rules=settings().rules,g=guide(rules),orders=payload.orders.map(o=>({...o,revision:o.revision??0}));
    const replyTo=route('orders',{orders:orders.map(o=>({id:o.id,revision:o.revision})),allowed:payload.recipients.map(address),rules},90);
    const instruction=inboundConfigured?'Reply above the quoted email. Individual emails and each order’s reply button identify the order automatically. For a normal reply to a whole batch, start with # plus one order reference.':'Email replies are not connected yet. Use the site response form; the lookup becomes active after inbound email setup.';
    const links=orders.map(o=>{const itemReply=route('orders',{orders:[{id:o.id,revision:o.revision}],allowed:payload.recipients.map(address),rules},90);return `<li>Ref <strong>${escape(o.id.slice(0,8))}</strong>${publicOrigin?` · <a href="${escape(publicOrigin+'/admin/respond?order='+o.id)}">Respond on site</a>`:''}${replyTo?` · <a href="${escape('mailto:'+itemReply+'?subject='+encodeURIComponent('Order '+o.id.slice(0,8))+'&body='+encodeURIComponent(rules.words.accept[0]+' '+rules.words.review[0]))}">Start an email reply</a>`:''}</li>`;}).join('');
    const help=`<section style="padding:12px 0;"><p style="font:13px Arial,sans-serif;">${escape(instruction)}</p>${g.html}<ul style="padding-left:18px;font:13px/1.7 Arial,sans-serif;">${links}</ul></section>`;
    const notice=payload.notice?`<h2 style="font:20px Georgia,serif;">Customer reply</h2>${letter(payload.notice)}`:'';
    let html=outbound.html.replace(/(<h1[^>]*>[\s\S]*?<\/h1>)/,match=>match+notice+help);html=html.replace('Replying to this email does not update the order status.','Use the reply guide above to prepare a response.').replace('</body>',`${g.html}</body>`);
    return noAutoReply({...outbound,subject:outbound.subject+(orders.length===1?' · #'+orders[0].id.slice(0,8):''),html,text:`${instruction}\n\n${g.text}\n\nReferences: ${orders.map(o=>'#'+o.id.slice(0,8)).join(', ')}\n${payload.notice?'\nCUSTOMER REPLY\n'+payload.notice+'\n':''}\n${outbound.text}\n\n${g.text}`,...(replyTo?{reply_to:replyTo}:{})});
  }
  function webhook(raw,headers){
    if(!inboundConfigured)fail(503,'Inbound email is not configured.');let event;try{verifier.verify(raw,headers);event=JSON.parse(raw);}catch{fail(400,'Invalid webhook signature.');}
    if(event.type!=='email.received')return {ok:true};const id=event.data?.email_id;if(typeof id!=='string'||!/^[-a-zA-Z0-9]{10,100}$/.test(id))fail(400,'Invalid received email identifier.');
    db.prepare("INSERT OR IGNORE INTO response_inbound(id,created,state,next_attempt)VALUES(?,?,'pending',?)").run(id,now(),now());return {ok:true};
  }
  async function fetchReceived(id){if(config.fetchReceived)return config.fetchReceived(id);const response=await fetch(`https://api.resend.com/emails/receiving/${encodeURIComponent(id)}?html_format=cid`,{headers:{Authorization:`Bearer ${apiKey}`},signal:AbortSignal.timeout(12000)});if(!response.ok)throw new Error('Received email could not be retrieved.');let bytes=0,chunks=[];for await(const chunk of response.body){bytes+=chunk.length;if(bytes>512*1024)throw new Error('Received email is too large.');chunks.push(chunk);}return JSON.parse(Buffer.concat(chunks).toString());}
  async function handleIncoming(record,email){
    const sender=address(email.from),headers=Object.fromEntries(Object.entries(email.headers||{}).map(([k,v])=>[k.toLowerCase(),v]));
    if(!sender||((headers['auto-submitted']||'no').toLowerCase()!=='no')||/bulk|junk|list/i.test(headers.precedence||''))return 'Ignored an automatic message.';
    const auth=email.authentication;if(!auth||(auth.dmarc!=='pass'&&(auth.dkim!=='pass'||auth.dmarc==='fail')))return 'Ignored email without authenticated sender alignment.';
    const routes=(email.to||[]).map(address).filter(a=>a.endsWith('@'+inboundDomain)).map(a=>a.match(/^r\+([a-f0-9]{40})@/)?.[1]).filter(Boolean).map(token=>db.prepare('SELECT * FROM response_routes WHERE token_hash=?').get(hash(token))).filter(Boolean);
    if(routes.length!==1||routes[0].expires<now())return 'Ignored missing, ambiguous, or expired reply address.';const rt=routes[0],context=JSON.parse(rt.payload);
    if(!context.allowed.includes(sender))return 'Ignored a sender not authorized for this reply.';
    if(rt.kind!=='customer'&&!emails.read().settings.recipients.map(address).includes(sender))return 'Ignored a removed studio sender.';
    const text=newReply(email);if(!text||text.length>3000)throw new Error('Reply must contain 1–3000 characters of new text.');
    if(rt.kind==='customer'){
      const order=getOrder(context.orderId);db.prepare('INSERT OR IGNORE INTO response_conversation VALUES(?,?,?,?,?)').run(record.id,order.id,now(),sender,text);emails.studio([order],`incoming:${record.id}`,`Customer reply · ${order.id.slice(0,8)}`,text);return 'Customer reply added to the studio conversation.';
    }
    const rules=context.rules||settings().rules;
    try{
      if(rt.kind==='draft'){
        const row=draft(context.draftId,context.draftRevision),d=draftView(row);const parsed=grammar.parse(text,rules);
        if(parsed.action==='help'){reviewMail(d,sender,`help:${record.id}`,rules);return 'Review instructions queued.';}
        if(parsed.action==='discard'){discard({id:d.id,revision:d.revision});notify(sender,record.id,'Draft discarded','The draft was discarded. The customer order is unchanged.',undefined,'',getOrder(d.orderId));return 'Draft discarded; order unchanged.';}
        if(parsed.action==='edit'||parsed.action==='custom'){const updated=edit({id:d.id,revision:d.revision,body:parsed.body});reviewMail(updated,sender,record.id,rules);return 'Edited draft queued for review.';}
        if(parsed.action!=='send')throw new Error(`Use ${rules.words.send[0]}, ${rules.words.edit[0]}, or ${rules.words.discard[0]} for this review.`);
        const result=await commit({id:d.id,revision:d.revision});notify(sender,record.id,'Response queued',`Order ${d.reference}: ${result.channel==='status'?'private status updated':result.channel+' queued'}. Check Email activity on the site for delivery progress.`,undefined,'',result.order);return 'Reviewed response queued.';
      }
      const today=new Intl.DateTimeFormat('en-CA',{timeZone:emails.read().settings.timezone}).format(new Date(now()));const parsed=grammar.parse(text,rules,{today});
      if(parsed.action==='help'){const g=guide(rules);notify(sender,record.id,'Reply guide',g.text,route('orders',context,90),g.html);return 'Reply guide queued.';}
      const allowed=context.orders||[];const matches=parsed.reference?allowed.filter(o=>o.id.toLowerCase().startsWith(parsed.reference.toLowerCase())):allowed;
      if(matches.length!==1)throw new Error('Start with # and one order reference from this email. A reply never applies to the whole batch.');
      const selected=matches[0],order=getOrder(selected.id);if(order.revision!==selected.revision)throw new Error('This order changed since the email was made. Open its current response form on the site.');
      const d=preview({...parsed,orderId:order.id,orderRevision:order.revision},rules);
      if(parsed.review){reviewMail(d,sender,record.id,rules);return 'Customer letter queued for review; nothing sent to customer.';}
      const result=await commit({id:d.id,revision:d.revision});notify(sender,record.id,'Response queued',`Order ${d.reference}: ${result.channel==='status'?'private status updated':result.channel+' queued'}. Check Email activity on the site for delivery progress.`,undefined,'',result.order);return 'Customer response queued.';
    }catch(e){if(e.status>=500)throw e;const g=guide(rules,rt.kind==='draft');notify(sender,`error:${record.id}`,'Reply needs attention',`${e.message}\n\nNothing was sent to the customer by this command.\n\n${g.text}`,route(rt.kind,context,7),g.html);return 'Reply needs attention: '+e.message;}
  }
  let active=null;
  async function tick(){if(active)return active;active=(async()=>{const rows=db.prepare("SELECT * FROM response_inbound WHERE state='pending' AND next_attempt<=? ORDER BY created LIMIT 3").all(now());for(const r of rows){db.prepare("UPDATE response_inbound SET state='processing',attempts=attempts+1 WHERE id=?").run(r.id);try{const email=await fetchReceived(r.id);const result=await handleIncoming(r,email);db.prepare("UPDATE response_inbound SET state='processed',message=? WHERE id=?").run(result,r.id);}catch(e){db.prepare('UPDATE response_inbound SET state=?,next_attempt=?,message=? WHERE id=?').run(r.attempts>=4?'failed':'pending',now()+300000,'Incoming reply could not be processed; review on the site.',r.id);}}})().finally(()=>{active=null;});return active;}
  function retryInbound(id){
    if(typeof id!=='string'||!/^[-a-zA-Z0-9]{10,100}$/.test(id))fail(400,'Choose an incoming email to retry.');
    const event=db.prepare('SELECT state FROM response_inbound WHERE id=?').get(id);
    if(!event)fail(404,'Incoming email not found.');
    if(event.state!=='failed')fail(409,'Only failed incoming emails can be retried.');
    db.prepare("UPDATE response_inbound SET state='pending',attempts=0,next_attempt=?,message='Retry requested by studio.' WHERE id=?").run(now(),id);
    return {ok:true};
  }
  function acknowledgeInbound(id){
    if(typeof id!=='string'||!/^[-a-zA-Z0-9]{10,100}$/.test(id))fail(400,'Choose an incoming email to review.');
    const event=db.prepare('SELECT state FROM response_inbound WHERE id=?').get(id);
    if(!event)fail(404,'Incoming email not found.');
    if(event.state!=='failed')fail(409,'Only failed incoming emails can be marked reviewed.');
    db.prepare("UPDATE response_inbound SET state='acknowledged',message='Reviewed by studio. No automatic processing.' WHERE id=?").run(id);
    return {ok:true};
  }
  emails.setStudioDecorator(decorate);emails.setBeforeTick(tick);
  function getDraft(id){const row=db.prepare('SELECT * FROM response_drafts WHERE id=?').get(id);if(!row)fail(404,'Reply draft not found.');return draftView(row);}
  return {read,inboundPage,retryInbound,acknowledgeInbound,save,preview,edit,discard,commit,review,webhook,tick,getOrder,getDraft,guide,setOrigin(origin){if(!publicOrigin)publicOrigin=origin;}};
}
