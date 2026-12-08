import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
const defaults = createRequire(import.meta.url)('./order-options.js');
export const menuGroups = ['cakes', 'icings', 'fillings', 'toppers', 'sizes'];
const cakeColors = { redVelvet:'#710706', vanilla:'#e7c17e', lemon:'#ebbd53', white:'#e2dfd3', chocolate:'#4e200f', carrot:'#b7621b', pistachio:'#beb060' };
const cakeIds = Object.keys(cakeColors);
const pages = ['home','flavors','gallery','about','order','custom'];
const appearanceDefault = () => ({ random:true, defaultCake:'redVelvet', pages:Object.fromEntries(pages.map(page => [page,''])) });
const emptyAllergens = verified => ({ verified, contains:[], mayContain:[] });
const defaultSettings = () => ({ maxFillings:defaults.settings?.maxFillings ?? 2, deliveryEnabled:defaults.settings?.deliveryEnabled ?? false, sizeEnabled:defaults.settings?.sizeEnabled ?? false });

export function createMenuStore(db, fail) {
  db.exec(`CREATE TABLE IF NOT EXISTS menu_entries (id TEXT NOT NULL, group_name TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(id,group_name));
    CREATE TABLE IF NOT EXISTS menu_version (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL);
    INSERT OR IGNORE INTO menu_version VALUES (1,0);`);
  const stored = db.prepare('SELECT * FROM menu_entries ORDER BY rowid');
  const revision = () => db.prepare('SELECT revision FROM menu_version WHERE id=1').get().revision;
  function normalizeAppearance(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.random !== 'boolean' || !cakeIds.includes(value.defaultCake) || !value.pages || typeof value.pages !== 'object' || Array.isArray(value.pages)) fail(400, 'Choose valid appearance settings.');
    const normalized = appearanceDefault();
    normalized.random = value.random;
    normalized.defaultCake = value.defaultCake;
    for (const page of pages) {
      const id = value.pages[page] ?? '';
      if (id !== '' && !cakeIds.includes(id)) fail(400, 'Choose an existing cake for each page.');
      normalized.pages[page] = id;
    }
    return normalized;
  }
  function normalizeSettings(value = {}, fallback = defaultSettings()) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, 'Choose valid ordering settings.');
    const maxFillings = Object.hasOwn(value,'maxFillings') ? value.maxFillings : fallback.maxFillings;
    if (!Number.isInteger(maxFillings) || maxFillings < 1 || maxFillings > 4) fail(400, 'Choose a maximum of one to four fillings per tier.');
    const deliveryEnabled=Object.hasOwn(value,'deliveryEnabled')?value.deliveryEnabled:fallback.deliveryEnabled;
    const sizeEnabled=Object.hasOwn(value,'sizeEnabled')?value.sizeEnabled:fallback.sizeEnabled;
    if(typeof deliveryEnabled!=='boolean'||typeof sizeEnabled!=='boolean')fail(400,'Choose whether delivery and size options are enabled.');
    return { maxFillings, deliveryEnabled, sizeEnabled };
  }
  function validAllergenInfo(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.verified !== 'boolean') fail(400, 'Choose valid allergen details.');
    const parse = name => {
      if (!Array.isArray(value[name]) || value[name].some(item => !defaults.allergens.includes(item)) || new Set(value[name]).size !== value[name].length) fail(400, 'Choose known allergens without duplicates.');
      return defaults.allergens.filter(item => value[name].includes(item));
    };
    const contains = parse('contains'), mayContain = parse('mayContain');
    if (contains.some(item => mayContain.includes(item))) fail(400, 'List each allergen only once.');
    return { verified:value.verified, contains, mayContain };
  }
  function read() {
    const groups = Object.fromEntries(menuGroups.map(group => [group, defaults[group].map(([id,label,color],sortOrder) => ({ id, label, base:id, color:color || cakeColors[id] || '#fff4df', available:true, sortOrder, allergenInfo:emptyAllergens(['fillings','toppers'].includes(group) && id === 'none') }))]));
    let appearance = appearanceDefault(), settings = defaultSettings();
    for (const row of stored.all()) {
      const entry = JSON.parse(row.payload);
      if (row.group_name === '__appearance' && row.id === 'site') { appearance = normalizeAppearance(entry); continue; }
      if (row.group_name === '__settings' && row.id === 'ordering') { settings = normalizeSettings(entry); continue; }
      const group = groups[row.group_name]; if (!group) continue;
      const index = group.findIndex(item => item.id === entry.id);
      const normalized = { ...entry, sortOrder:Number.isInteger(entry.sortOrder) && entry.sortOrder >= 0 ? entry.sortOrder : index >= 0 ? index : group.length, allergenInfo:entry.allergenInfo || emptyAllergens(['fillings','toppers'].includes(row.group_name) && entry.id === 'none') };
      if (index < 0) group.push(normalized); else group[index] = normalized;
    }
    for (const group of menuGroups) groups[group] = groups[group].map((item,index) => ({ item,index })).sort((a,b) => Number(b.item.available) - Number(a.item.available) || a.item.sortOrder - b.item.sortOrder || a.index - b.index).map(({item}) => item);
    return { groups, revision:revision(), appearance, settings };
  }
  function publicMenu() {
    const { groups, revision:version, appearance, settings } = read(), result = structuredClone(defaults);
    result.revision = version; result.appearance = appearance; result.settings = settings; result.visuals = {}; result.allergenInfo = {};
    for (const group of menuGroups) {
      const active = groups[group].filter(item => item.available);
      result[group] = active.map(item => group === 'icings' ? [item.id,item.label,item.color] : [item.id,item.label]);
      result.visuals[group] = Object.fromEntries(active.map(item => [item.id,{ base:item.base,color:item.color }]));
      result.allergenInfo[group] = Object.fromEntries(active.map(item => [item.id,item.allergenInfo]));
    }
    // Explicit topper entries, including disabled ones, own their ID.
    const topperIds = new Set(groups.toppers.map(item => item.id));
    for (const [id,label] of result.fillings) {
      if(id==='none'||result.visuals.fillings[id]?.base==='none'||topperIds.has(id))continue;
      result.toppers.push([id,label]);
      result.visuals.toppers[id]={...result.visuals.fillings[id]};
      result.allergenInfo.toppers[id]=structuredClone(result.allergenInfo.fillings[id]);
    }
    return result;
  }
  function transact(expected, writes) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const update = db.prepare('UPDATE menu_version SET revision=revision+1 WHERE id=1 AND revision=?').run(expected);
      if (!update.changes) fail(409, 'The menu changed. Reload before saving.');
      const write = db.prepare('INSERT INTO menu_entries VALUES (?,?,?) ON CONFLICT(id,group_name) DO UPDATE SET payload=excluded.payload');
      for (const [group,entry] of writes) write.run(entry.id,group,JSON.stringify(entry));
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function save(input) {
    if (!input || typeof input !== 'object') fail(400, 'Choose valid menu settings.');
    const catalog = read();
    if (!Number.isInteger(input.revision) || input.revision !== catalog.revision) fail(409, 'The menu changed in another window. Reload it before saving.');
    if (input.action === 'appearance') {
      const appearance = normalizeAppearance(input.appearance);
      transact(input.revision, [['__appearance',{ id:'site',...appearance }]]);
      return read();
    }
    if (input.action === 'settings') {
      const settings = normalizeSettings(input.settings,catalog.settings);
      transact(input.revision, [['__settings',{id:'ordering',...settings}]]);
      return read();
    }
    if (!menuGroups.includes(input.group)) fail(400, 'Choose a valid menu category.');
    const entries = catalog.groups[input.group];
    if (input.action === 'reorder') {
      if (!Array.isArray(input.ids) || input.ids.length !== entries.length || new Set(input.ids).size !== entries.length || !input.ids.every(id => entries.some(item => item.id === id))) fail(400, 'Include every menu choice exactly once.');
      const byId = new Map(entries.map(item => [item.id,item]));
      transact(input.revision, input.ids.map((id,sortOrder) => [input.group,{ ...byId.get(id),sortOrder }]));
      return read();
    }
    if (input.action === 'toggle') {
      const entry = entries.find(item => item.id === input.id);
      if (!entry) fail(404, 'Menu choice not found.');
      if (typeof input.available !== 'boolean') fail(400, 'Choose whether this option is available.');
      if (!input.available && ((['fillings','toppers'].includes(input.group) && entry.id === 'none') || entries.filter(item => item.available && item.id !== entry.id).length === 0)) fail(400, 'Keep this required menu choice available.');
      const updated = { ...entry,available:input.available };
      transact(input.revision, [[input.group,updated]]);
      return { entry:updated,...read() };
    }
    const existing = input.id ? entries.find(item => item.id === input.id) : null;
    if (input.id && !existing) fail(404, 'Menu choice not found.');
    const label = typeof input.label === 'string' ? input.label.trim().replace(/\s+/g,' ') : '';
    if (!label || label.length > 80 || /[\u0000-\u001f\u007f]/.test(label)) fail(400, 'Use a choice name of 1–80 characters.');
    if (entries.some(item => item.id !== existing?.id && item.label.toLowerCase() === label.toLowerCase())) fail(400, 'That name already exists in this category.');
    if (!existing && entries.length >= 100) fail(400, 'This category already has 100 choices.');
    if (typeof input.available !== 'boolean') fail(400, 'Choose whether this option is available.');
    if (existing && !input.available && entries.filter(item => item.available && item.id !== existing.id).length === 0) fail(400, 'Keep at least one available choice in each category.');
    // Renderers accept only known visual bases. An admin label never becomes a URL or CSS string.
    const bases = defaults[input.group];
    const base = input.group === 'sizes' ? (existing?.base || defaults.sizes[0][0]) : input.base;
    if (!bases.some(([id]) => id === base)) fail(400, 'Choose an existing preview style.');
    if (['fillings','toppers'].includes(input.group) && existing?.id === 'none' && base !== 'none') fail(400, 'The no-filling and no-topper choices must keep their empty preview.');
    const color = ['cakes','icings'].includes(input.group) ? input.color : existing?.color || '#fff4df';
    if (typeof color !== 'string' || !/^#[a-f\d]{6}$/i.test(color)) fail(400, 'Choose a valid preview color.');
    if (['fillings','toppers'].includes(input.group) && existing?.id === 'none' && !input.available) fail(400, 'Keep the no-filling and no-topper options available.');
    const changedIngredient = !!existing && (label !== existing.label || base !== existing.base);
    let allergenInfo = existing?.allergenInfo || emptyAllergens(['fillings','toppers'].includes(input.group) && existing?.id === 'none');
    if (Object.hasOwn(input,'allergenInfo')) allergenInfo = validAllergenInfo(input.allergenInfo);
    else if (changedIngredient) allergenInfo = { ...allergenInfo,verified:false };
    if (['fillings','toppers'].includes(input.group) && existing?.id === 'none') allergenInfo = emptyAllergens(true);
    const entry = { id:existing?.id || `custom_${randomBytes(8).toString('hex')}`, label, base, color, available:input.available, sortOrder:existing?.sortOrder ?? entries.length, allergenInfo };
    transact(input.revision, [[input.group,entry]]);
    return { entry, ...read() };
  }
  return { read, publicMenu, save };
}
