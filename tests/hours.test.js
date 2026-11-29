// Unit tests for tools/hours-calculator/hours.js. Run: node --test
const test=require("node:test"),assert=require("node:assert/strict");
const H=require(process.env.HRS_JS||require("path").join(__dirname,"../tools/hours-calculator/hours.js"));
const T=(d,ap)=>H.parse12(d,ap);
test("parse 12-hour keypad times",()=>{
  assert.equal(T("9","AM"),540);assert.equal(T("930","AM"),570);assert.equal(T("1215","PM"),735);
  assert.equal(T("12","AM"),0);assert.equal(T("12","PM"),720);assert.equal(T("1159","PM"),1439);assert.equal(T("0530","PM"),1050);
  for(const [d,ap] of [["","AM"],["0","AM"],["13","PM"],["960","AM"],["12345","AM"],["9",""],["9","XM"],[null,"AM"]])assert.equal(T(d,ap),null,d+ap);
});
test("parse 24-hour",()=>{
  assert.equal(H.parse24("00:00"),0);assert.equal(H.parse24("23:59"),1439);assert.equal(H.parse24("7:05"),425);
  for(const s of ["24:00","12:60","","abc","9","9:5",null])assert.equal(H.parse24(s),null);
});
test("day shift with and without break",()=>{
  let r=H.shift(T("9","AM"),T("530","PM"),"30");assert.equal(r.ok,true);assert.equal(r.minutes,480);assert.equal(H.hm(r.minutes),"8:00");assert.equal(H.dec(r.minutes),"8.00");assert.equal(r.overnight,false);
  r=H.shift(T("8","AM"),T("420","PM"),"");assert.equal(r.minutes,500);assert.equal(H.hm(500),"8:20");assert.equal(H.dec(500),"8.33");
});
test("overnight shifts crossing midnight",()=>{
  let r=H.shift(T("10","PM"),T("6","AM"),"30");assert.equal(r.ok,true);assert.equal(r.overnight,true);assert.equal(r.minutes,450);assert.equal(H.hm(450),"7:30");assert.equal(H.dec(450),"7.50");
  r=H.shift(T("1130","PM"),T("1230","AM"),"0");assert.equal(r.minutes,60);
  r=H.shift(T("6","PM"),T("12","AM"),"");assert.equal(r.minutes,360);assert.equal(r.overnight,true); // ends exactly at midnight
  r=H.shift(T("12","AM"),T("8","AM"),"");assert.equal(r.minutes,480);assert.equal(r.overnight,false);
  r=H.shift(T("9","AM"),T("845","AM"),"");assert.equal(r.minutes,1425); // almost 24h
});
test("zero",()=>{
  let r=H.shift(T("9","AM"),T("9","AM"),"");assert.equal(r.ok,true);assert.equal(r.minutes,0);assert.equal(H.hm(0),"0:00");assert.equal(H.dec(0),"0.00");
  r=H.shift(T("9","AM"),T("10","AM"),"60");assert.equal(r.minutes,0);
  assert.equal(H.pay(480,"0").pay,0);assert.equal(H.pay(0,"20").pay,0);
});
test("invalid input",()=>{
  assert.equal(H.shift(null,540,"").error,"time");assert.equal(H.shift(540,1440,"").error,"time");assert.equal(H.shift(-1,540,"").error,"time");
  assert.equal(H.shift(540,600,"61").error,"break");assert.equal(H.shift(540,600,"-5").error,"break");assert.equal(H.shift(540,600,"abc").error,"break");assert.equal(H.shift(540,600,"7.5").error,"break");
  assert.equal(H.pay(480,"-3").ok,false);assert.equal(H.pay(480,"x").ok,false);assert.equal(H.pay(480,"").pay,null);
});
test("pay",()=>{
  assert.equal(H.pay(480,"20").pay,160);assert.equal(H.pay(450,"18.50").pay,138.75);
  assert.equal(H.pay(440,"15").pay,110);           // 7:20 × $15 from exact minutes, not rounded hours
  assert.equal(H.pay(500,"17.25").pay,143.75);
  assert.equal(H.money(1234.5),"$1,234.50");assert.equal(H.money(null),"–");
});
test("week total",()=>{
  const d=[{start:"09:00",end:"17:30",brk:"30"},{start:"22:00",end:"06:00",brk:"30"},{},{start:"",end:""},{start:"25:00",end:"06:00"},{start:"08:00",end:"12:15",brk:""},{start:"09:00",end:"09:00"}];
  const w=H.week(d,"20");assert.equal(w.minutes,480+450+255+0);assert.equal(w.days,4);assert.deepEqual(w.bad,[4]);assert.equal(H.hm(w.minutes),"19:45");assert.equal(H.dec(w.minutes),"19.75");assert.equal(w.pay,395);
  assert.equal(H.week([],"").minutes,0);assert.equal(H.week([],"").pay,null);assert.equal(H.week(d,"-1").ok,false);
});
test("display helpers",()=>{
  assert.equal(H.show("9"),"9");assert.equal(H.show("930"),"9:30");assert.equal(H.show("1215"),"12:15");
  assert.equal(H.hm(65),"1:05");assert.equal(H.hm(3000),"50:00");assert.equal(H.hm(NaN),"–");assert.equal(H.dec(1),"0.02");assert.equal(H.dec(20),"0.33");
});

test("to12 keypad form round-trips with parse12",()=>{
  const r=H.to12(540);assert.deepEqual(r,{d:"900",ap:"AM"});assert.equal(H.parse12(r.d,r.ap),540);
  assert.deepEqual(H.to12(0),{d:"1200",ap:"AM"});assert.equal(H.parse12("1200","AM"),0);
  assert.deepEqual(H.to12(720),{d:"1200",ap:"PM"});assert.equal(H.parse12("1200","PM"),720);
  assert.deepEqual(H.to12(1050),{d:"530",ap:"PM"});assert.equal(H.parse12("530","PM"),1050);
  assert.deepEqual(H.to12(1439),{d:"1159",ap:"PM"});assert.equal(H.to12(-1),null);assert.equal(H.to12(1440),null);
});

test("overtime off or empty is all regular",()=>{
  const z=H.overtime([480,480,480,480,480],{});assert.equal(z.ok,true);assert.equal(z.regular,2400);assert.equal(z.ot,0);assert.equal(z.multiplier,1.5);
  assert.equal(H.overtime([],{weekly:true}).ot,0);assert.equal(H.overtime([null,null],{daily:true,weekly:true}).ot,0);
});

test("daily overtime after 8 hours",()=>{
  const a=H.overtime([540],{daily:true});assert.equal(a.regular,480);assert.equal(a.ot,60); // 9h
  const b=H.overtime([480],{daily:true});assert.equal(b.regular,480);assert.equal(b.ot,0);
  const c=H.overtime([420],{daily:true});assert.equal(c.regular,420);assert.equal(c.ot,0);
  const d=H.overtime([481],{daily:true});assert.equal(d.regular,480);assert.equal(d.ot,1);
  const e=H.overtime([540,540],{daily:true});assert.equal(e.regular,960);assert.equal(e.ot,120);
});

test("weekly overtime after 40 hours, assigned in day order",()=>{
  const five8=H.overtime([480,480,480,480,480],{weekly:true});assert.equal(five8.regular,2400);assert.equal(five8.ot,0);
  const five9=H.overtime([540,540,540,540,540],{weekly:true});assert.equal(five9.regular,2400);assert.equal(five9.ot,300);
  assert.equal(five9.days[0].ot,0);assert.equal(five9.days[3].ot,0);assert.equal(five9.days[4].regular,240);assert.equal(five9.days[4].ot,300); // Fri: 4h regular + 5h OT
  const six7=H.overtime([420,420,420,420,420,420],{weekly:true});assert.equal(six7.regular,2400);assert.equal(six7.ot,120);
  assert.equal(six7.days[5].regular,300);assert.equal(six7.days[5].ot,120); // Sat: 5h + 2h OT
});

test("daily and weekly together do not double-count OT hours",()=>{
  // 5×9h = 45h: 5h daily OT equals 5h over 40, no extra weekly
  const five9=H.overtime([540,540,540,540,540],{daily:true,weekly:true});assert.equal(five9.regular,2400);assert.equal(five9.ot,300);
  five9.days.forEach(function(d){assert.equal(d.regular,480);assert.equal(d.ot,60)});
  // 4×10h + 6h = 46h: 8h daily OT > 6h over 40, no extra weekly (38 regular)
  const mix=H.overtime([600,600,600,600,360],{daily:true,weekly:true});assert.equal(mix.ot,480);assert.equal(mix.regular,2280);
  assert.equal(mix.days[0].ot,120);assert.equal(mix.days[4].ot,0);assert.equal(mix.days[4].regular,360);
  // 6×7h = 42h: no daily OT, 2h weekly on last day
  const six7=H.overtime([420,420,420,420,420,420],{daily:true,weekly:true});assert.equal(six7.ot,120);assert.equal(six7.regular,2400);
  assert.equal(six7.days[0].ot,0);assert.equal(six7.days[5].ot,120);
  // Mon 3h + four 10h days = 43h: 8h daily, 3h over 40, no extra
  const mid=H.overtime([180,600,600,600,600],{daily:true,weekly:true});assert.equal(mid.ot,480);assert.equal(mid.regular,2100);
  // skipped days do not break the weekly walk
  const skip=H.overtime([480,null,480,480,480,null,480],{weekly:true});assert.equal(skip.regular,2400);assert.equal(skip.ot,0);
});

test("overtime pay at 1.5× and 2×, rounded per part",()=>{
  const a=H.payOt(2400,300,"20",1.5);assert.equal(a.regularPay,800);assert.equal(a.otPay,150);assert.equal(a.pay,950);assert.equal(a.multiplier,1.5);
  const b=H.payOt(2400,300,"20",2);assert.equal(b.regularPay,800);assert.equal(b.otPay,200);assert.equal(b.pay,1000);assert.equal(b.multiplier,2);
  const c=H.payOt(0,10,"18.50",1.5);assert.equal(c.otPay,4.63); // 10/60 × 18.50 × 1.5 = 4.625 → 4.63
  assert.equal(H.payOt(480,0,"",1.5).pay,null);
  assert.equal(H.payOt(480,0,"-1",1.5).ok,false);
  assert.equal(H.payOt(440,0,"15",1.5).pay,110); // unchanged regular pay
  const d=H.overtime([540],{daily:true,multiplier:2});assert.equal(d.multiplier,2);assert.equal(H.payOt(d.regular,d.ot,"20",d.multiplier).pay,200); // 8h×$20 + 1h×$40
});

test("weekly OT uses displayed week order (Sunday start)",()=>{
  // Storage Mon..Sun: Mon–Fri 8 h, Sat empty, Sun 8 h. Sunday-start display is Sun–Fri, then Sat: 48 h.
  // Weekly OT after 40 h must land on Fri (last worked day in display order), not on Sun.
  const mins=[480,480,480,480,480,null,480];
  const sun=H.overtimeForWeek(mins,{weekly:true},"sun");
  assert.equal(sun.ok,true);assert.equal(sun.minutes,2880);assert.equal(sun.regular,2400);assert.equal(sun.ot,480);
  assert.equal(sun.days[6].ot,0);assert.equal(sun.days[6].regular,480); // Sun is first
  assert.equal(sun.days[0].ot,0);assert.equal(sun.days[3].ot,0);
  assert.equal(sun.days[4].ot,480);assert.equal(sun.days[4].regular,0); // Fri
  assert.equal(sun.days[5],null); // Sat empty
  const mon=H.overtimeForWeek(mins,{weekly:true},"mon");
  assert.equal(mon.ot,480);assert.equal(mon.days[6].ot,480);assert.equal(mon.days[4].ot,0); // Monday start: OT on Sun
  assert.deepEqual(H.weekOrder("sun"),[6,0,1,2,3,4,5]);assert.deepEqual(H.weekOrder("mon"),[0,1,2,3,4,5,6]);
});
