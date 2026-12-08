/* Shared deterministic reply grammar and editable letter templates. No model calls. */
(function(scope){
  const actionStatus={accept:'accepted',reject:'rejected',unavailable:'replied',question:'replied',custom:'replied'};
  const placeholders=['name','date','reference','cake','quantity','reason','nextDateLine','priceLine','pickupLine','availabilityLine','alternativeLine','note','signature'];
  const defaults=()=>({reviewByDefault:false,customNeedsReview:true,defaultChannel:'auto',signature:'With care,\nBougie Cakes',
    words:{accept:['accept','yes','ok'],reject:['reject','no'],unavailable:['unavailable','stock'],question:['question','info'],custom:['reply','custom'],review:['review','preview'],send:['send','confirm'],edit:['edit','replace'],discard:['discard','cancel'],help:['help','guide']},
    reasons:[{key:'busy',aliases:['busy','booked'],text:'Our orders are backed up and we do not have availability for that date.'},{key:'stock',aliases:['outofstock'],text:'An ingredient or decoration needed for this cake is currently out of stock.'},{key:'allergy',aliases:['allergy'],text:'We cannot safely accommodate the reported allergy requirements for this request.'}],
    templates:{accept:'Hello {name},\n\nWe can accept your request for {quantity} {cake} cake(s) on {date}.\n{priceLine}\n{pickupLine}\n\n{note}\n\n{signature}',reject:'Hello {name},\n\nWe’re sorry, but we cannot fulfill your cake request for {date}.\n{reason}\n{nextDateLine}\n{alternativeLine}\n\n{note}\n\n{signature}',unavailable:'Hello {name},\n\nThank you for your cake request for {date}. Before we can confirm it, we need to discuss availability.\n{reason}\n{availabilityLine}\n{alternativeLine}\n{nextDateLine}\n\n{note}\n\n{signature}',question:'Hello {name},\n\nThank you for your cake request for {date}. Could you confirm the details below so we can review your request?\n\n{note}\n\n{signature}'}});
  function render(order,input,rules){
    if(input.body?.trim())return input.body.trim();
    if(input.action==='custom')throw new Error('Write the custom message before creating a draft.');
    const values={name:order.name,date:order.date,reference:order.id.slice(0,8),cake:order.cakeLabels?.flavor||order.cake.flavor,quantity:order.quantity||1,reason:rules.reasons.find(r=>r.key===input.reason)?.text||'',nextDateLine:input.nextDate?`The next available date we can offer is ${input.nextDate}.`:'',priceLine:input.price?`Quoted price: ${input.price}`:'',pickupLine:input.pickup?`Collection / delivery: ${input.pickup}`:'',availabilityLine:input.unavailable?`Currently unavailable: ${input.unavailable}`:'',alternativeLine:input.alternative?`An alternative we can offer: ${input.alternative}`:'',note:input.note||'',signature:rules.signature};
    return rules.templates[input.action].replace(/\{([a-zA-Z]+)\}/g,(_,k)=>String(values[k]??'')).replace(/\n[ \t]+\n/g,'\n\n').replace(/\n{3,}/g,'\n\n').trim();
  }
  function parse(text,rules,{today='2026-01-01'}={}){
    let source=text.trim();if(!source)throw new Error('Write your reply above the quoted email.');
    let reference='';source=source.replace(/^#([a-zA-Z0-9_-]{8,22})\s+(?=\S)/,(_,ref)=>{reference=ref;return '';});
    const line=source.split('\n')[0].trim(),body=source.slice(source.indexOf('\n')+1).trim();
    const first=line.match(/^([a-zA-Z-]+)\b[:]?\s*/);const word=first?.[1].toLowerCase();const action=Object.keys(rules.words).find(k=>rules.words[k].includes(word));
    if(!action)return {reference,action:'custom',body:source,review:rules.customNeedsReview,channel:rules.defaultChannel};
    let rest=line.slice(first[0].length).trim();
    if(['send','discard','help'].includes(action)){if(rest||(source.includes('\n')&&body))throw new Error(`Use ${word} by itself. Put changes in a separate edit reply.`);return {reference,action};}
    if(action==='edit')return {reference,action,body:[rest,source.includes('\n')?body:''].filter(Boolean).join('\n')};
    if(action==='custom')return {reference,action,body:[rest,source.includes('\n')?body:''].filter(Boolean).join('\n'),review:rules.reviewByDefault,channel:rules.defaultChannel};
    if(action==='review')throw new Error('Add review after an action, for example: reject busy review.');
    const input={reference,action,review:rules.reviewByDefault,channel:rules.defaultChannel,note:source.includes('\n')?body:''};
    const divider=rest.indexOf(' -- ');if(divider>=0){input.note=[rest.slice(divider+4),input.note].filter(Boolean).join('\n');rest=rest.slice(0,divider);}
    rest=rest.replace(/\b(next|price|pickup|unavailable|alternative|via)=(?:"([^"\n]*)"|([^\s]+))/gi,(_,key,quoted,plain)=>{const map={next:'nextDate',via:'channel'};input[map[key.toLowerCase()]||key.toLowerCase()]=quoted??plain;return '';}).trim();
    let tokens=rest.split(/\s+/).filter(Boolean),unmatched=[];
    for(const token of tokens){const lower=token.toLowerCase();if(rules.words.review.includes(lower)){input.review=true;continue;}const reason=rules.reasons.find(r=>r.aliases.includes(lower));if(reason){if(input.reason)throw new Error('Choose one reason keyword.');input.reason=reason.key;continue;}unmatched.push(token);}
    if(unmatched.length){
      const monthNames=['january','february','march','april','may','june','july','august','september','october','november','december'];
      const m=unmatched.join(' ').match(/^([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?$/i);
      const month=m?monthNames.findIndex(name=>name===m[1].toLowerCase()||name.slice(0,3)===m[1].toLowerCase()):-1;
      if(month<0||input.nextDate)throw new Error('Unrecognized command words. Use next=YYYY-MM-DD and put extra message text after --.');
      let year=Number(m[3]||today.slice(0,4)),date=`${year}-${String(month+1).padStart(2,'0')}-${m[2].padStart(2,'0')}`;
      if(!m[3]&&date<today)date=`${year+1}${date.slice(4)}`;input.nextDate=date;
    }
    return input;
  }
  const api={defaults,parse,render,actionStatus,placeholders};if(typeof module!=='undefined')module.exports=api;else scope.CakeResponseRules=api;
})(typeof window==='undefined'?globalThis:window);
