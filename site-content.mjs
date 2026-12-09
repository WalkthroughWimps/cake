// Public website copy is separate from device-local appearance previews.
// Only these named plain-text fields can be published through the studio.
export const contentFields = Object.freeze({
  businessName: { max:80, required:true, value:'Bougie Cakes' },
  tagline: { max:160, value:'Cakes made to celebrate' },
  intro: { max:600, value:'A considered little home for beautiful, custom cakes.' },
  location: { max:160, value:'OKC' },
  email: { max:254, value:'' }, phone: { max:40, value:'' },
  aboutHeading: { max:100, required:true, value:'About' },
  customHeading: { max:100, required:true, value:'Custom cakes' },
  flavorsHeading: { max:100, required:true, value:'Flavors' },
  galleryHeading: { max:100, required:true, value:'Gallery' },
  aboutText: { max:3000, value:'A small cake studio for big little moments. Thoughtful flavors, soft finishes, and custom details made by hand.' },
  customText: { max:3000, value:'Every celebration begins with a flavor, a feeling, and a few lovely details. Tell us your occasion and we’ll shape the rest together.' },
  flavorsText: { max:1500, value:'Explore the current cake flavors below, then build a request that feels like yours.' },
  galleryText: { max:1000, value:'A few sweet details from the studio.' },
  serviceArea: { max:1000, value:'' }, leadTime: { max:1000, value:'' },
  pricing: { max:1500, value:'' }, servings: { max:1500, value:'' },
  pickupDelivery: { max:1500, value:'' }, allergyInfo: { max:1500, value:'' },
  hours: { max:1000, value:'' }, responseTime: { max:1000, value:'' },
  requestButtonLabel: { max:80, required:true, value:'Start a cake request' },
});
export const defaultSiteContent = () => Object.fromEntries(Object.entries(contentFields).map(([key,field])=>[key,field.value]));
const escape = value => String(value).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const hidden = (attrs,hide) => attrs.replace(/\s+hidden(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?(?=\s|$)/gi,'')+(hide?' hidden':'');

export function renderSiteContent(html, content, filename='index.html') {
  let result = html.replace(/<([a-z][\w-]*)([^>]*\bdata-site-content="([\w]+)"[^>]*)>[\s\S]*?<\/\1>/gi,(all,tag,attrs,key)=>
    Object.hasOwn(contentFields,key)?`<${tag}${attrs}>${escape(content[key]??'')}</${tag}>`:all);
  result = result.replace(/<([a-z][\w-]*)([^>]*\bdata-site-section="([\w]+)"[^>]*)>/gi,(all,tag,attrs,key)=>
    Object.hasOwn(contentFields,key)?`<${tag}${hidden(attrs,!content[key])}>`:all);
  result = result.replace(/<a([^>]*\bdata-site-link="(email|phone)"[^>]*)>[\s\S]*?<\/a>/gi,(_all,attrs,key)=>{
    const value=content[key]||'';
    const [number,extension]=value.split(/\s*(?:ext\.?|x)\s*/i);
    const href=key==='email'?`mailto:${value}`:`tel:${number.replace(/[^+\d]/g,'')}${extension?';ext='+extension.replace(/\D/g,''):''}`;
    return `<a${hidden(attrs.replace(/\s+href="[^"]*"/gi,''),!value)} href="${escape(href)}">${escape(value)}</a>`;
  });
  const heading={ 'custom.html':'customHeading','flavors.html':'flavorsHeading','gallery.html':'galleryHeading','about.html':'aboutHeading' }[filename];
  const title=heading?`${content[heading]||contentFields[heading].value} · ${content.businessName}`:
    filename==='order.html'?`Order a cake · ${content.businessName}`:
    filename==='order-status.html'?`Your cake request · ${content.businessName}`:content.businessName;
  result=result.replace(/<title>[\s\S]*?<\/title>/i,`<title>${escape(title)}</title>`);
  // Long, valid future copy uses an expanding layout rather than the fixed art bands.
  if(filename==='index.html'&&(content.businessName.length>22||content.intro.length>160||content.tagline.length>60||content.requestButtonLabel.length>40||[content.location,content.email,content.phone].join(' ').length>95))result=result.replace(/<body\b/i,'<body data-long-site-copy="true"');
  return result;
}

export function createContentStore(db, fail) {
  db.exec(`CREATE TABLE IF NOT EXISTS site_content (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, payload TEXT NOT NULL);
    INSERT OR IGNORE INTO site_content VALUES(1,0,'{}');`);
  function read() {
    const row=db.prepare('SELECT revision,payload FROM site_content WHERE id=1').get();
    return {revision:row.revision,content:{...defaultSiteContent(),...JSON.parse(row.payload)}};
  }
  function save(input) {
    if(!Number.isInteger(input.revision)||input.revision<0)fail(400,'Reload website information before saving.');
    if(!input.content||typeof input.content!=='object'||Array.isArray(input.content))fail(400,'Check the website information fields.');
    if(Object.keys(input.content).some(key=>!Object.hasOwn(contentFields,key)))fail(400,'Website information contains an unknown field.');
    const content={};
    for(const [key,field] of Object.entries(contentFields)) {
      const raw=input.content[key];
      if(typeof raw!=='string')fail(400,`Check the ${key} field.`);
      const value=raw.replace(/\r\n?/g,'\n').trim();
      if(value.length>field.max||(field.required&&!value)||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))fail(400,`Use ${field.required?'1':'0'}–${field.max} characters for ${key}.`);
      if(key==='email'&&value&&!/^[^\s@?<>"'&]+@[^\s@?<>"'&]+\.[^\s@?<>"'&]+$/.test(value))fail(400,'Use a valid public contact email, or leave it empty.');
      if(key==='phone'&&value){const [number]=value.split(/\s*(?:ext\.?|x)\s*/i);const digits=number.replace(/\D/g,'').length;if(!/^\+?[\d().\s-]+(?:\s*(?:x|ext\.?)\s*\d{1,8})?$/i.test(value)||digits<6||digits>15)fail(400,'Use a public phone number, or leave it empty.');}
      content[key]=value;
    }
    const updated=db.prepare('UPDATE site_content SET payload=?,revision=revision+1 WHERE id=1 AND revision=?').run(JSON.stringify(content),input.revision);
    if(!updated.changes)fail(409,'Website information changed in another window. Reload the saved version before saving again.');
    return read();
  }
  return {read,save,render:(html,filename)=>renderSiteContent(html,read().content,filename)};
}
