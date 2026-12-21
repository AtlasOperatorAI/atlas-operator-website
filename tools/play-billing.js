/* Google Play Billing via Digital Goods API + Payment Request (for Trusted Web Activities).
   Browser: window.ATLAS_PLAY_BILLING. Node: module.exports (unit tests).
   Only active inside TWA when window.getDigitalGoodsService("https://play.google.com/billing") succeeds.
   Non-consumable product id: pro_lifetime. Never calls consume() so listPurchases() restores on reinstall. */
(function(root){
"use strict";
var BILLING_METHOD="https://play.google.com/billing";
var DEFAULT_SKU="pro_lifetime";
var DEFAULT_PRICE="US$12";

function isTwa(doc,loc,ss){
  try{
    doc=doc||root.document;loc=loc||root.location;ss=ss||root.sessionStorage;
    if(doc&&/^android-app:\/\//.test(doc.referrer||""))return true;
    if(loc&&new URLSearchParams(loc.search||"").get("src")==="twa")return true;
    if(ss&&ss.getItem("atlas_twa")==="1")return true;
  }catch(e){}
  return false;
}

function formatPrice(price,locale){
  if(!price||price.value==null||!price.currency)return DEFAULT_PRICE;
  var n=Number(price.value);
  if(!isFinite(n))return DEFAULT_PRICE;
  try{
    return new Intl.NumberFormat(locale||(root.navigator&&root.navigator.language)||"en-US",{
      style:"currency",currency:price.currency
    }).format(n);
  }catch(e){
    return price.currency+" "+price.value;
  }
}

function safeLs(ls){
  return{
    get:function(k){try{return ls?ls.getItem(k):null}catch(e){return null}},
    set:function(k,v){try{if(ls)ls.setItem(k,v)}catch(e){}}
  };
}

function createClient(opts){
  opts=opts||{};
  var tool=opts.tool||"tool";
  var pkg=opts.packageName||"";
  var sku=opts.sku||DEFAULT_SKU;
  /* Resolved at call time: /t.js is loaded with defer, so window.ATLAS_PLAY_ACK_URL is set after this client is created. */
  function ackUrl(){return opts.ackUrl||(root.ATLAS_PLAY_ACK_URL||"")}
  var win=opts.win||root;
  var store=safeLs(opts.ls||(function(){try{return win.localStorage}catch(e){return null}})());
  var emit=typeof opts.onEvent==="function"?opts.onEvent:function(){};
  var keyPro="atlas_pro_"+tool;
  var keyTok="atlas_play_token_"+tool;
  var service=null;
  var priceText=DEFAULT_PRICE;
  var rawPrice={currency:"USD",value:"12.00"};

  function isUnlocked(){
    return store.get(keyPro)==="1"||store.get("atlas_pro_all")==="1";
  }

  function grant(token){
    store.set(keyPro,"1");
    if(token)store.set(keyTok,String(token));
  }

  function acknowledge(token){
    if(!token)return Promise.resolve({ok:true,state:"none"});
    var url=ackUrl();
    if(url&&typeof win.fetch==="function"){
      return win.fetch(url,{
        method:"POST",
        headers:{"Content-Type":"application/json"},
        body:JSON.stringify({packageName:pkg,productId:sku,purchaseToken:token}),
        credentials:"omit"
      }).then(function(r){
        if(!r||!r.ok)return{ok:false,state:"backend_failed"};
        return{ok:true,state:"backend"};
      }).catch(function(){return{ok:false,state:"backend_failed"}});
    }
    if(service&&typeof service.acknowledge==="function"){
      return Promise.resolve().then(function(){
        return service.acknowledge(token,"onetime");
      }).then(function(){return{ok:true,state:"client"}}).catch(function(){return{ok:false,state:"client_failed"}});
    }
    return Promise.resolve({ok:true,state:"pending_backend"});
  }

  function checkPurchases(){
    if(!service||typeof service.listPurchases!=="function")return Promise.resolve(null);
    return Promise.resolve().then(function(){
      return service.listPurchases();
    }).then(function(list){
      if(!Array.isArray(list))return null;
      for(var i=0;i<list.length;i++){
        if(list[i]&&list[i].itemId===sku)return list[i];
      }
      return null;
    }).catch(function(){return null});
  }

  function init(){
    if(!win||typeof win.getDigitalGoodsService!=="function"){
      return Promise.resolve({available:false,unlocked:isUnlocked(),price:priceText,reason:"no_api"});
    }
    return Promise.resolve().then(function(){
      return win.getDigitalGoodsService(BILLING_METHOD);
    }).then(function(svc){
      if(!svc)return{available:false,unlocked:isUnlocked(),price:priceText,reason:"no_service"};
      service=svc;
      var detailsP=typeof svc.getDetails==="function"
        ? Promise.resolve().then(function(){return svc.getDetails([sku])}).catch(function(){return[]})
        : Promise.resolve([]);
      return Promise.all([detailsP,checkPurchases()]).then(function(res){
        var details=res[0],owned=res[1];
        if(Array.isArray(details)){
          for(var i=0;i<details.length;i++){
            if(details[i]&&details[i].itemId===sku&&details[i].price){
              rawPrice=details[i].price;
              priceText=formatPrice(details[i].price);
              break;
            }
          }
        }
        if(owned){
          return acknowledge(owned.purchaseToken).then(function(ack){
            grant(owned.purchaseToken);
            emit("play_pro_restore",{sku:sku,ack:ack.state});
            return{available:true,unlocked:true,restored:true,price:priceText,purchaseToken:owned.purchaseToken,ackState:ack.state};
          });
        }
        var u=isUnlocked();
        emit("play_pro_view",{sku:sku,unlocked:u});
        return{available:true,unlocked:u,restored:false,price:priceText};
      });
    }).catch(function(){
      return{available:false,unlocked:isUnlocked(),price:priceText,reason:"service_error"};
    });
  }

  function buy(){
    if(!service)return Promise.resolve({ok:false,error:"unavailable",message:"Google Play Billing is not available on this device."});
    if(typeof win.PaymentRequest!=="function")return Promise.resolve({ok:false,error:"no_payment_request",message:"Payment Request is not available on this device."});
    emit("play_pro_click",{sku:sku});
    var methods=[{supportedMethods:BILLING_METHOD,data:{sku:sku}}];
    var details={total:{label:"Pro",amount:{currency:rawPrice.currency||"USD",value:String(rawPrice.value||"12.00")}}};
    var req;
    try{req=new win.PaymentRequest(methods,details)}catch(e){
      return Promise.resolve({ok:false,error:"payment_init",message:"Could not start Google Play checkout."});
    }
    return Promise.resolve().then(function(){return req.show()}).then(function(resp){
      var token=resp&&resp.details&&resp.details.purchaseToken?resp.details.purchaseToken:"";
      return acknowledge(token).then(function(ack){
        if(!ack.ok){
          var failP=resp&&typeof resp.complete==="function"?Promise.resolve(resp.complete("fail")).catch(function(){}):Promise.resolve();
          return failP.then(function(){
            return{ok:false,error:"ack_failed",message:"Could not verify purchase. Tap Restore purchase to retry."};
          });
        }
        grant(token);
        var okP=resp&&typeof resp.complete==="function"?Promise.resolve(resp.complete("success")).catch(function(){}):Promise.resolve();
        return okP.then(function(){
          emit("play_pro_unlock",{sku:sku,ack:ack.state});
          return{ok:true,unlocked:true,purchaseToken:token,ackState:ack.state};
        });
      });
    }).catch(function(err){
      if(err&&err.name==="AbortError")return{ok:false,canceled:true,message:"Purchase canceled."};
      return{ok:false,error:"payment_error",message:"Could not complete purchase. Try again."};
    });
  }

  function restore(){
    if(!service)return Promise.resolve({ok:false,unlocked:isUnlocked(),message:"Google Play Billing is not available on this device."});
    return checkPurchases().then(function(owned){
      if(!owned)return{ok:false,unlocked:isUnlocked(),message:"No previous purchase found on this Google account."};
      return acknowledge(owned.purchaseToken).then(function(ack){
        if(!ack.ok)return{ok:false,unlocked:isUnlocked(),error:"ack_failed",message:"Could not verify your purchase. Try again."};
        grant(owned.purchaseToken);
        emit("play_pro_restore",{sku:sku,ack:ack.state});
        return{ok:true,unlocked:true,purchaseToken:owned.purchaseToken,ackState:ack.state,message:"Pro restored on this device."};
      });
    });
  }

  return{
    sku:sku,
    init:init,
    buy:buy,
    restore:restore,
    isUnlocked:isUnlocked,
    getPrice:function(){return priceText}
  };
}

var api={
  BILLING_METHOD:BILLING_METHOD,
  DEFAULT_SKU:DEFAULT_SKU,
  DEFAULT_PRICE:DEFAULT_PRICE,
  isTwa:isTwa,
  formatPrice:formatPrice,
  createClient:createClient
};
if(typeof module!=="undefined"&&module.exports)module.exports=api;
else root.ATLAS_PLAY_BILLING=api;
})(typeof window!=="undefined"?window:this);
