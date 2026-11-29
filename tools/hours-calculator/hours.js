/* Hours Calculator math (atlasoperator.ai). Pure functions, no DOM. Browser: window.HRS. Node: module.exports (unit tests). All times are minutes after midnight (0..1439). */
(function(root){
"use strict";
var DAY=1440;
function isInt(n){return typeof n==="number"&&isFinite(n)&&Math.floor(n)===n}
/* Keypad digits ("930", "1215") + AM/PM -> minutes. 1-2 digits = hour only; 3 = H:MM; 4 = HH:MM. Hour 1-12, minutes 0-59. */
function parse12(d,ap){d=String(d==null?"":d).replace(/\D/g,"");if(!d||d.length>4)return null;
 var h,m;if(d.length<=2){h=+d;m=0}else{h=+d.slice(0,-2);m=+d.slice(-2)}
 if(h<1||h>12||m>59)return null;ap=String(ap||"").toUpperCase();if(ap!=="AM"&&ap!=="PM")return null;
 return (h%12+(ap==="PM"?12:0))*60+m}
/* "HH:MM" 24-hour (as from <input type=time>) -> minutes. */
function parse24(s){var r=/^(\d{1,2}):(\d{2})$/.exec(String(s==null?"":s).trim());if(!r)return null;var h=+r[1],m=+r[2];if(h>23||m>59)return null;return h*60+m}
/* Minutes after midnight -> keypad digits + AM/PM. 9:00 AM -> {d:"900",ap:"AM"}. */
function to12(min){if(!isInt(min)||min<0||min>=DAY)return null;var h=Math.floor(min/60),n=min%60,ap=h>=12?"PM":"AM",h12=h%12;if(h12===0)h12=12;return{d:String(h12)+((n<10?"0":"")+n),ap:ap}}
/* Keypad digits -> display "9:30" while typing. */
function show(d){d=String(d||"");if(d.length<=2)return d;return d.slice(0,-2)+":"+d.slice(-2)}
/* Break minutes / pay rate: "" means none (0 / no pay). */
function optNum(s){if(s==null||String(s).trim()==="")return {none:true,v:0};s=String(s).replace(/,/g,"").trim();if(!/^(\d+\.?\d*|\.\d+)$/.test(s))return null;return {none:false,v:parseFloat(s)}}
/* One shift. End at or before start = the shift crossed midnight (end is the next day). Equal start and end = 0 hours. */
function shift(start,end,brk){
 if(!isInt(start)||!isInt(end)||start<0||end<0||start>=DAY||end>=DAY)return {ok:false,error:"time",message:"Enter a valid start and end time"};
 var b=optNum(brk);if(!b||!isInt(b.v))return {ok:false,error:"break",message:"Break must be whole minutes (0 or more)"};
 var span=end>=start?end-start:end+DAY-start,overnight=end<start;
 if(b.v>span)return {ok:false,error:"break",message:"Break is longer than the shift"};
 return {ok:true,minutes:span-b.v,span:span,breakMin:b.v,overnight:overnight}}
/* Pay from exact minutes, rounded to cents. rate "" -> null (no pay shown). */
function pay(minutes,rate){var r=optNum(rate);if(r===null)return {ok:false,error:"rate",message:"Pay rate must be a number (0 or more)"};if(r.none)return {ok:true,pay:null};
 return {ok:true,pay:Math.round(minutes*r.v/60*100+1e-9)/100}}
function hm(min){if(!isInt(min))return "–";var neg=min<0;min=Math.abs(min);var h=Math.floor(min/60),m=min%60;return (neg?"−":"")+h+":"+(m<10?"0":"")+m}
function dec(min){if(!isInt(min))return "–";return (Math.round(min/60*100+1e-9)/100).toFixed(2)}
function money(v){if(v==null||!isFinite(v))return "–";return "$"+v.toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})}
/* Week: days = [{start:"HH:MM",end:"HH:MM",brk:"30"}...]. Days with no start and no end are skipped. */
function week(days,rate){var tot=0,bad=[],used=0,rows=[];
 (days||[]).forEach(function(d,i){d=d||{};var s=String(d.start||"").trim(),e=String(d.end||"").trim();
  if(!s&&!e){rows.push(null);return}
  var r=shift(parse24(s),parse24(e),d.brk);rows.push(r);if(r.ok){tot+=r.minutes;used++}else bad.push(i)});
 var p=pay(tot,rate);return {ok:p.ok,minutes:tot,days:used,bad:bad,rows:rows,pay:p.ok?p.pay:null,error:p.ok?null:p.error,message:p.message}}
/* Overtime estimate. dayMinutes: minutes per day in week order (Mon..Sun or as displayed walk order); null/undefined skipped.
   opts.daily / opts.weekly: after 8 h/day and/or 40 h/week (overridable via dailyAfter / weeklyAfter, minutes).
   When both are on, hours already counted as daily OT are not counted again as weekly OT:
   ot = max(sum of daily OT, max(0, total − weeklyAfter)); extra weekly OT (if any) is taken from regular minutes after the weekly threshold.
   opts.multiplier: 1.5 or 2 (anything else -> 1.5). Off when both flags are false. */
function overtime(dayMinutes,opts){
 opts=opts||{};
 var daily=!!opts.daily,weekly=!!opts.weekly;
 var dailyAfter=isInt(opts.dailyAfter)?opts.dailyAfter:480,weeklyAfter=isInt(opts.weeklyAfter)?opts.weeklyAfter:2400;
 var mult=opts.multiplier===2?2:1.5;
 if(dailyAfter<0||weeklyAfter<0)return{ok:false,error:"ot",message:"Overtime thresholds must be 0 minutes or more"};
 var days=[],total=0,bad=false;
 (dayMinutes||[]).forEach(function(m){
  if(m==null||m===""){days.push(null);return}
  if(!isInt(m)||m<0){days.push({error:true});bad=true;return}
  days.push({minutes:m,regular:m,ot:0});total+=m});
 if(bad)return{ok:false,error:"ot",message:"Enter valid hours for each day",days:days,minutes:total,regular:0,ot:0,multiplier:mult};
 if(daily)days.forEach(function(d){if(!d)return;d.ot=Math.max(0,d.minutes-dailyAfter);d.regular=d.minutes-d.ot});
 var dailyOt=0;days.forEach(function(d){if(d)dailyOt+=d.ot});
 var weeklyPot=weekly?Math.max(0,total-weeklyAfter):0;
 var otTot=daily&&weekly?Math.max(dailyOt,weeklyPot):daily?dailyOt:weekly?weeklyPot:0;
 var extra=Math.max(0,otTot-dailyOt);
 if(extra>0){
  var cum=0;
  days.forEach(function(d){
   if(!d)return;
   var regStart=cum,regEnd=cum+d.regular,conv=Math.max(0,regEnd-Math.max(regStart,weeklyAfter));
   if(conv>extra)conv=extra;
   d.regular-=conv;d.ot+=conv;extra-=conv;cum+=d.minutes})}
 var regular=0,ot=0;days.forEach(function(d){if(!d)return;regular+=d.regular;ot+=d.ot});
 return{ok:true,minutes:total,regular:regular,ot:ot,days:days,multiplier:mult,daily:daily,weekly:weekly}}
/* Regular + overtime pay from exact minutes, each rounded to the cent, then added. multiplier 1.5 or 2. rate "" -> pay null. */
function payOt(regular,ot,rate,multiplier){
 var r=optNum(rate);if(r===null)return{ok:false,error:"rate",message:"Pay rate must be a number (0 or more)"};
 var mult=multiplier===2?2:1.5;
 if(!isInt(regular)||regular<0||!isInt(ot)||ot<0)return{ok:false,error:"ot",message:"Enter valid hours"};
 if(r.none)return{ok:true,pay:null,regularPay:null,otPay:null,multiplier:mult};
 var rp=Math.round(regular*r.v/60*100+1e-9)/100,op=Math.round(ot*r.v*mult/60*100+1e-9)/100;
 return{ok:true,pay:Math.round((rp+op)*100+1e-9)/100,regularPay:rp,otPay:op,multiplier:mult}}
/* Display order of storage indices (Mon=0 … Sun=6). weekStart "sun" or anything else (Monday). */
function weekOrder(weekStart){return String(weekStart||"").toLowerCase()==="sun"?[6,0,1,2,3,4,5]:[0,1,2,3,4,5,6]}
/* overtime() in displayed week order, with per-day results mapped back to Mon..Sun storage order. */
function overtimeForWeek(dayMinutes,opts,weekStart){
 var order=weekOrder(weekStart);
 var ot=overtime(order.map(function(i){return (dayMinutes||[])[i]}),opts);
 var days=[null,null,null,null,null,null,null];
 (ot.days||[]).forEach(function(d,j){if(j<order.length)days[order[j]]=d});
 return{ok:ot.ok,minutes:ot.minutes,regular:ot.regular,ot:ot.ot,days:days,multiplier:ot.multiplier,daily:ot.daily,weekly:ot.weekly,error:ot.error,message:ot.message}}
var HRS={parse12:parse12,parse24:parse24,to12:to12,show:show,shift:shift,pay:pay,payOt:payOt,overtime:overtime,overtimeForWeek:overtimeForWeek,weekOrder:weekOrder,hm:hm,dec:dec,money:money,week:week,optNum:optNum};
if(typeof module!=="undefined"&&module.exports)module.exports=HRS;else root.HRS=HRS;
})(this);
