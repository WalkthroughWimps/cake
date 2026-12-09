/* Explicit extension point. A type stays unavailable until its menu and preview adapter exist. */
export const productTypes=Object.freeze({
  cake:Object.freeze({id:'cake',label:'Cake',enabled:true,maxTiers:2,previewAdapter:'cake',groups:{flavor:'cakes',icing:'icings',filling:'fillings',topper:'toppers',size:'sizes'}}),
  brownie:Object.freeze({id:'brownie',label:'Brownies',enabled:false,maxTiers:1,previewAdapter:null,groups:null}),
  cookie:Object.freeze({id:'cookie',label:'Cookies',enabled:false,maxTiers:1,previewAdapter:null,groups:null})
});
