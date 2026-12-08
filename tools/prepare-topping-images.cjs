// Compress generated transparent sprites for the live preview; preserve source images.
const fs=require('node:fs/promises'),path=require('node:path'),sharp=require('sharp');
(async()=>{
  const prompts=require(process.argv[2]?path.resolve(process.argv[2]):'./topping-image-prompts.json');
  const names={blueberries:'blueberries',raspberries:'raspberries',chocolateCurls:'chocolate-curls',rainbowSprinkles:'rainbow-sprinkles'};
  for(const [id,entry] of Object.entries(prompts)){
    const destination=path.resolve(__dirname,'../assets/images/toppers',entry.destination||names[id]+'-resting-v1.webp');
    await sharp(entry.file).trim().resize({width:640,withoutEnlargement:true}).webp({quality:92,alphaQuality:100}).toFile(destination);
    const metadata=await sharp(destination).metadata();
    if(!metadata.hasAlpha)throw new Error('Topping sprite lost transparency: '+id);
    console.log(id,metadata.width,metadata.height,(await fs.stat(destination)).size);
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
