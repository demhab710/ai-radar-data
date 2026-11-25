/** AI Credit V1 offline scoring core. No network or writes. Caller must independently verify bond terms, data rights, complete market calendar, actual publication times and common measurement basis; status labels alone are not proof. Pilot requires six active comparable issues; not backtested. HY input must be complete ordered published FRED observations, with explicit availability. Synthetic tests only. */
function creditScore(rows,basket,sessions,currentDate,cutoffUTC){
 const validDate=d=>typeof d==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(Date.parse(d)).toISOString().slice(0,10)===d;
 const time=x=>typeof x==="string"&&/(Z|[+-]\d\d:\d\d)$/.test(x)?Date.parse(x):NaN;
 const cutoff=time(cutoffUTC);
 const fail=(reason,details=[])=>({status:"INCOMPLETE",score:null,reason,details});
 if(!Number.isFinite(cutoff)||!validDate(currentDate)||!Array.isArray(sessions)||sessions.some((d,i)=>!validDate(d)||(i&&d<=sessions[i-1]))||sessions.indexOf(currentDate)<20)return fail("CALENDAR_OR_CUTOFF");
 const prior=sessions[sessions.indexOf(currentDate)-20];
 if(!Array.isArray(basket)||basket.length!==6||new Set(basket.map(x=>x.ticker)).size!==6||new Set(basket.map(x=>x.cusip)).size!==6||basket.some(x=>x.status!=="ACTIVE_VERIFIED"||!validDate(x.maturity)||x.maturity<=currentDate||!x.cusip||!x.ticker||x.currency!=="USD"||x.version!==basket[0].version))return fail("BASKET_NOT_ACTIVATED");
 const fields=["provider","spreadBasis","benchmarkDefinition","priceYieldBasis","currency","termsVersion"];
 const usable=(r,b,d)=>r.version===b.version&&r.ticker===b.ticker&&r.cusip===b.cusip&&r.date===d&&r.status==="VERIFIED"&&r.rightsApproved===true&&r.currency==="USD"&&r.maturity===b.maturity&&r.termsVersion===b.termsVersion&&fields.every(k=>typeof r[k]==="string"&&r[k].trim())&&Number.isFinite(r.spreadBp)&&Number.isFinite(time(r.availableUTC))&&time(r.availableUTC)<=cutoff&&time(r.availableUTC)>=Date.parse(d+"T00:00:00Z")&&typeof r.sourceURL==="string"&&r.sourceURL.startsWith("https://")&&typeof r.rightsEvidence==="string"&&r.rightsEvidence.trim();
 const canonical=r=>JSON.stringify([r.spreadBp,...fields.map(k=>r[k])]);
 const details=[];let common=null;
 for(const b of basket){
  const select=d=>{let a=rows.filter(r=>usable(r,b,d));return a.length&&new Set(a.map(canonical)).size===1?a[0]:null;};
  const a=select(prior),z=select(currentDate);
  if(!a||!z||fields.some(k=>a[k]!==z[k])){details.push({ticker:b.ticker,status:"MISSING_OR_MISMATCH"});continue;}
  const schema=[z.provider,z.spreadBasis,z.benchmarkDefinition,z.priceYieldBasis,z.currency].join("|");
  if(common!==null&&common!==schema)return fail("MIXED_BASKET_METHOD",details);
  common=schema;
  details.push({ticker:b.ticker,status:"VERIFIED",prior,currentDate,oldBp:a.spreadBp,newBp:z.spreadBp,deltaBp:z.spreadBp-a.spreadBp});
 }
 if(details.filter(x=>x.status==="VERIFIED").length!==6)return fail("MISSING_PAIRED_OBSERVATIONS",details);
 const ds=details.map(x=>x.deltaBp).sort((a,b)=>a-b),median=(ds[2]+ds[3])/2;
 return {status:"COMPLETE",score:median<=-25?10:median<=0?7:median<=25?3:0,medianBp:median,prior,currentDate,details};
}

function hyScore(observations,cutoffUTC){
 const cutoff=Date.parse(cutoffUTC);if(!Number.isFinite(cutoff))return {status:"INCOMPLETE",score:null};
 const a=observations.filter(x=>x.verified===true&&Number.isFinite(x.oasPercent)&&typeof x.availableUTC==="string"&&/(Z|[+-]\d\d:\d\d)$/.test(x.availableUTC)&&Date.parse(x.availableUTC)<=cutoff&&typeof x.date==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(x.date)&&Date.parse(x.date)<=Date.parse(x.availableUTC)).sort((a,b)=>a.date.localeCompare(b.date));
 if(new Set(a.map(x=>x.date)).size!==a.length||a.length<21)return {status:"INCOMPLETE",score:null};
 const z=a.at(-1),old=a.at(-21),delta= Math.round((z.oasPercent-old.oasPercent)*100*1e8)/1e8;
 return {status:"COMPLETE",score:delta<=-20?10:delta<=0?7:delta<=20?3:0,deltaBp:delta,oldDate:old.date,currentDate:z.date};
}

function creditTotal(ai,hy){return ai?.status==="COMPLETE"&&hy?.status==="COMPLETE"&&Number.isFinite(ai.score)&&Number.isFinite(hy.score)?{status:"COMPLETE",score:ai.score+hy.score}:{status:"INCOMPLETE",score:null};}

function selfTest(){
 const assert=(x,m)=>{if(!x)throw Error(m);};let n=0;const check=(x,m)=>{assert(x,m);n++};
 const dates=Array.from({length:21},(_,i)=>`2026-11-${String(i+1).padStart(2,"0")}`);
 const basket=Array.from({length:6},(_,i)=>({version:"SYNTH",ticker:"T"+i,cusip:"SYNTH"+i,maturity:"2031-01-01",currency:"USD",termsVersion:"1",status:"ACTIVE_VERIFIED"}));
 const row=(b,d,v)=>({...b,date:d,status:"VERIFIED",rightsApproved:true,provider:"SYNTH",spreadBasis:"G_SPREAD",benchmarkDefinition:"MATCHED_TENOR",priceYieldBasis:"CLOSE",spreadBp:v,availableUTC:d+"T22:00:00Z",sourceURL:"https://example.org/synthetic",rightsEvidence:"synthetic test"});
 const input=basket.flatMap((b,i)=>[row(b,dates[0],100),row(b,dates[20],100+[-45,-30,-25,-25,5,10][i])]);
 const run=(r=input,b=basket,s=dates,c="2026-11-21T23:00:00Z")=>creditScore(r,b,s,dates[20],c);
 check(run().score===10&&run().medianBp===-25,"median threshold");
 check(run(input.slice(1)).score===null,"missing pair");
 check(run(input,basket.map((x,i)=>i?x:{...x,status:"TERMS_IDENTIFIED"})).score===null,"inactive basket");
 check(run(input.map((x,i)=>i?x:{...x,rightsApproved:false})).score===null,"rights");
 check(run(input.map((x,i)=>i?x:{...x,cusip:"OTHER"})).score===null,"same CUSIP");
 check(run(input.map((x,i)=>i?x:{...x,spreadBasis:"OAS"})).score===null,"same method");
 check(run(input.map((x,i)=>i>1?x:{...x,provider:"OTHER"})).score===null,"common provider");
 check(run([...input,{...input[0],spreadBp:99}]).score===null,"conflict");
 check(run(input,basket,dates,"2026-11-21T20:00:00Z").score===null,"lookahead");
 check(run(input,basket,dates.slice(1)).score===null,"20 observations");
 const h=dates.map((date,i)=>({date,oasPercent:i===20?3.63:3.30,availableUTC:date+"T22:00:00Z",verified:true}));
 const hy=hyScore(h,"2026-11-21T23:00:00Z");
 check(hy.deltaBp===33&&hy.score===0,"HY widening");
 check(hyScore(h.slice(1),"2026-11-21T23:00:00Z").score===null,"HY history");
 check(creditTotal(run(),hy).score===10,"complete");
 check(creditTotal(run(input.slice(1)),hy).score===null,"no incomplete composite");
 return n;
}

export {creditScore,hyScore,creditTotal,selfTest};
console.log('Self-tests passed:',selfTest());
