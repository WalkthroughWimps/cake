import {createRequire} from 'node:module';
import {productTypes} from './product-types.mjs';
const model=createRequire(import.meta.url)('./order-model.js');
export function validateItems(input,choices,fail){
  if(!Array.isArray(input)||!input.length||input.length>8)fail(400,'Add between one and eight items to this order.');
  const maxFillings=choices.settings?.maxFillings??2;
  if(!Number.isInteger(maxFillings)||maxFillings<1||maxFillings>4)fail(400,'The filling limit is not configured.');
  const pick=(value,group)=>{if(!choices[group].some(([id])=>id===value))fail(400,`Choose an available ${group} option.`);return value;};
  const notes=value=>{if(value===undefined)return '';if(typeof value!=='string'||value.length>500||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))fail(400,'Keep item and tier notes to 500 characters.');return value.trim();};
  const label=(group,id)=>choices[group].find(v=>v[0]===id)?.[1];const visual=(group,id)=>choices.visuals?.[group]?.[id]||{base:id};
  return input.map(item=>{
    const product=item&&productTypes[item.productType];
    if(!product?.enabled||!product.groups||!product.previewAdapter)fail(400,'This product needs an enabled menu and preview before it can be ordered.');
    if(!Number.isInteger(item.quantity)||item.quantity<1||item.quantity>99)fail(400,'Choose 1–99 of each item.');
    if(!Array.isArray(item.tiers)||!item.tiers.length||item.tiers.length>product.maxTiers)fail(400,`Use one to ${product.maxTiers} tiers, listed from top to bottom.`);
    if(typeof item.mixFillings!=='boolean')fail(400,'Choose whether fillings are mixed across tiers.');
    const group=product.groups;for(const name of Object.values(group))if(!Array.isArray(choices[name]))fail(400,'The menu for this product is not configured.');
    const size=pick(item.size,group.size);
    const result={productType:item.productType,quantity:item.quantity,size,...(choices.settings?.sizeEnabled===true?{sizeLabel:label(group.size,item.size)}:{}),notes:notes(item.notes),mixFillings:item.mixFillings,tiers:item.tiers.map(t=>{
      if(!t||!Array.isArray(t.fillings)||t.fillings.length>maxFillings||!Array.isArray(t.toppers)||t.toppers.length>6)fail(400,`Use up to ${maxFillings} fillings and six topper choices per tier.`);
      const fillingIds=new Set(),topperIds=new Set();
      const fillings=t.fillings.map(f=>{if(!f||f.id==='none'||fillingIds.has(f.id)||!Object.hasOwn(choices.amounts,f.amount))fail(400,'Choose each filling once, with a valid amount.');fillingIds.add(f.id);return {id:pick(f.id,group.filling),amount:f.amount,label:label(group.filling,f.id),visual:visual(group.filling,f.id)};});
      const toppers=t.toppers.map(v=>{if(!v||v.id==='none'||topperIds.has(v.id)||!Number.isInteger(v.quantity)||v.quantity<1||v.quantity>20)fail(400,'Choose each topper once and a quantity from 1–20.');topperIds.add(v.id);return {id:pick(v.id,group.topper),quantity:v.quantity,label:label(group.topper,v.id),visual:visual(group.topper,v.id)};});
      return {flavor:pick(t.flavor,group.flavor),icing:pick(t.icing,group.icing),fillings,toppers,notes:notes(t.notes),labels:{flavor:label(group.flavor,t.flavor),icing:label(group.icing,t.icing)},visuals:{cakes:visual(group.flavor,t.flavor),icings:visual(group.icing,t.icing)}};
    })};
    if(result.mixFillings&&result.tiers.length<2)fail(400,'Mix across tiers needs two tiers.');
    try{
      for(const tier of result.tiers){
        const effective=model.effectiveFillings(result,tier);
        if(effective.length>maxFillings)fail(400,`Choose up to ${maxFillings} different fillings per tier${result.mixFillings?' when mixing tiers':''}.`);
      }
    }catch(e){if(e.status===400)throw e;fail(400,e.message);}
    return result;
  });
}
