import sharp from 'sharp';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const model=createRequire(import.meta.url)('./order-model.js');
const root = path.dirname(fileURLToPath(import.meta.url));
const textures = { redVelvet:'red-velvet-cake-crumb-v2.webp', vanilla:'vanilla-cake-crumb-v2.webp', lemon:'lemon-cake-crumb-v2.webp', white:'white-cake-crumb-clean.webp', chocolate:'chocolate-cake-crumb-v1.webp', carrot:'carrot-cake-crumb-v1.webp', pistachio:'pistachio-cake-crumb-v1.webp' };
const colors = { buttercream:'#fff4df', vanillaButtercream:'#fff0cd', strawberryButtercream:'#edb5bc', chocolateButtercream:'#583025', creamCheese:'#fff8e8', whippedCream:'#fffdf5', cream:'#fff4df', chocolate:'#583025', blush:'#edb5bc', lavender:'#c8b4df' };
const toppers = createRequire(import.meta.url)('./cake-toppings.js');
const fillings = { almondPieces:'materials/almond-cut-a-v1.webp', walnutPieces:'materials/walnut-cut-a-v1.webp', candyCoatedChocolate:'materials/candy-coated-cut-red-v1.webp', caramelNutChocolate:'materials/caramel-nut-chocolate-cut-v1.webp', peanutButterCup:'materials/peanut-butter-cup-half-v1.webp' };
const cache = new Map();
const svg = text => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="192" height="144">${text}</svg>`);
export async function cakeThumbnail(order,itemIndex=0) {
  if(order.items?.length){
    const item=order.items[itemIndex];if(!item)throw new Error('Item not found.');
    const composites=[],height=Math.floor(192/item.tiers.length);
    for(const [i,tier]of item.tiers.entries()){
      const image=await cakeThumbnail({cake:model.cakeOf(item,tier),cakeVisuals:{...tier.visuals,topperA:tier.toppers[0]?.visual,topperB:tier.toppers[1]?.visual},thumbnailFillings:model.effectiveFillings(item,tier),thumbnailToppers:tier.toppers});
      composites.push({input:await sharp(image).resize(192,height,{fit:'fill'}).toBuffer(),left:0,top:i*height});
    }
    return sharp({create:{width:192,height:192,channels:4,background:'#fffaf2'}}).composite(composites).png({palette:true}).toBuffer();
  }
  const cake = order.cake, v = order.cakeVisuals || {};
  const key = JSON.stringify([cake,v,order.thumbnailFillings,order.thumbnailToppers]);
  if (cache.has(key)) return cache.get(key);
  const base = v.cakes?.base || cake.flavor, icing = v.icings?.color || colors[cake.icing] || '#fff4df';
  const color = /^#[a-f0-9]{6}$/i.test(icing) ? icing : '#fff4df';
  let texture = sharp(path.join(root,'assets/images/backgrounds',textures[base] || textures.redVelvet)).resize(192,192);
  if (v.cakes?.color && /^#[a-f0-9]{6}$/i.test(v.cakes.color)) texture = texture.tint(v.cakes.color);
  const composites = [
    { input:await texture.extract({left:0,top:0,width:192,height:102}).png().toBuffer(),left:0,top:42 },
    { input:svg(`<path d="M0 44 Q30 39 60 44 T120 44 T192 44 V54 Q160 50 130 54 T60 54 T0 54 Z" fill="${color}"/>`),left:0,top:0 }
  ];
  for(const [fi,entry]of (order.thumbnailFillings||[{id:cake.filling,amount:cake.amount,visual:v.fillings}]).entries()){
  const filling = entry.visual?.base || entry.id;
  const n = {light:8,normal:14,extra:21}[entry.amount] || 14;
  if (fillings[filling]) {
    const piece = await sharp(path.join(root,'assets/images',fillings[filling])).trim().resize(12,10,{fit:'inside'}).png().toBuffer();
    for(let i=0;i<n;i++) composites.push({input:piece,left:5+(i*47+fi*19)%173,top:58+(i*29+fi*13)%65});
  } else if(filling === 'chocolateChips') {
    composites.push({input:svg(Array.from({length:n},(_,i)=>`<ellipse cx="${8+(i*47)%175}" cy="${62+(i*29)%29}" rx="3" ry="2" fill="#41251b"/>`).join('')),left:0,top:0});
  }
  }
  const topperList=order.thumbnailToppers?order.thumbnailToppers.flatMap(t=>Array.from({length:t.quantity},()=>t.visual?.base||t.id)):['topperA','topperB'].map(slot=>v[slot]?.base||cake[slot]).filter(id=>id!=='none');
  for(const [i,name] of topperList.entries()) {
    if(!toppers[name]) continue;
    const profile=toppers[name];
    let piece = sharp(path.join(root,'assets/images',profile.image)).trim();
    if(profile.icing) piece=piece.tint(color);
    const source=await piece.png().toBuffer(),dimensions=await sharp(source).metadata();
    const ratio=dimensions.height/dimensions.width*profile.heightScale;
    const width=Math.max(2,Math.min(profile.width,Math.floor(180/Math.max(1,topperList.length)),Math.floor(46/ratio)));
    const height=Math.max(1,Math.round(width*ratio));
    const image = await sharp(source).resize(width,height,{fit:'fill'}).png().toBuffer();
    const m=await sharp(image).metadata();
    composites.push({input:image,left:Math.max(0,Math.min(192-m.width,Math.round((i+.5)/topperList.length*180+6-m.width/2))),top:Math.max(0,46-m.height)});
  }
  const result = await sharp({create:{width:192,height:144,channels:4,background:'#fffaf2'}}).composite(composites).png({palette:true}).toBuffer();
  if(cache.size>=64)cache.delete(cache.keys().next().value);cache.set(key,result);return result;
}
