// Remove transparent margins from existing interior photographs so DOM and canvas baselines agree.
const path=require('node:path'),sharp=require('sharp'),profiles=require('../cake-toppings.js');
const sources={chocolateChips:'phase12-chocolate-chip-cut-a.webp',candyCoatedChocolate:'phase11-candy-cut-a.webp',almondPieces:'phase11-almond-cut-a.webp',walnutPieces:'phase11-walnut-cut-a.webp',caramelNutChocolate:'phase11-caramel-peanut-cut-a.webp',peanutButterCup:'phase11-peanut-butter-cut-a.webp'};
(async()=>{
  const root=path.resolve(__dirname,'../assets/images');
  for(const [id,source] of Object.entries(sources)){
    await sharp(path.join(root,source)).trim().webp({quality:95,alphaQuality:100}).toFile(path.join(root,profiles[id].image));
    console.log(id,'trimmed for the icing baseline');
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
