import sharp from 'sharp';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const report=[];
for(let n=1;n<=5;n++) {
  const name=`cake-${String(n).padStart(2,'0')}`,source=path.join(root,'assets/images/cakes',name+'.jpg');
  const before=await readFile(source),meta=await sharp(before).metadata();
  for(const width of [480,960]) {
    const target=path.join(root,'assets/images/cakes',`${name}-${width}.webp`);
    const result=await sharp(before).rotate().resize({width,withoutEnlargement:true}).webp({quality:82,effort:6}).toBuffer({resolveWithObject:true});
    await writeFile(target,result.data);
    report.push({source:path.relative(root,source),target:path.relative(root,target),before:before.length,after:result.data.length,width:result.info.width,height:result.info.height,originalWidth:meta.width,originalHeight:meta.height});
  }
}
for(const name of ['sliced-strawberry-v1','sliced-rosette-v1']) {
  const source=path.join(root,'assets/images/toppers',name+'.png'),target=path.join(root,'assets/images/toppers',name+'.webp');
  const before=await readFile(source),after=await sharp(before).webp({lossless:true,effort:6}).toBuffer();
  // Lossless WebP can clear hidden RGB under fully transparent pixels. Visible pixels and alpha must be exact.
  const a=await sharp(before).ensureAlpha().raw().toBuffer(),b=await sharp(after).ensureAlpha().raw().toBuffer();
  let visiblePixelDifferences=0;
  if(a.length!==b.length)throw new Error('Asset dimensions changed');
  for(let i=0;i<a.length;i+=4)if(a[i+3]!==b[i+3]||(a[i+3]&&[0,1,2].some(c=>a[i+c]!==b[i+c])))visiblePixelDifferences++;
  if(visiblePixelDifferences)throw new Error('Lossless visible-pixel check failed');
  await writeFile(target,after);
  report.push({source:path.relative(root,source),target:path.relative(root,target),before:before.length,after:after.length,visiblePixelDifferences});
}
console.log(JSON.stringify(report,null,2));
