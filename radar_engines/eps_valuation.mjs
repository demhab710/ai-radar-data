/** Offline fixed-fiscal-year valuation pilot; source evidence must be independently reviewed. No network, no Sheets writes. Calendar 30/90 day target, at-or-before <=4 days; price close is the anchor. Caller validates actual trading session, price and split adjustment, exact fiscal period, estimate currency and per-share units, contemporaneous enterprise value definition and source rights. Not a production or backtested engine. NTM not implemented; use separately verified fixed FY proxy only. */
function valuationReport(current,history,cutoffUTC){
 const out={status:"INCOMPLETE",epsScore:null,compressionScore:null,expansionScore:null,phase2Gate:null,revisions:{},multiples:{},reasons:[]};
 const dt=x=>typeof x==="string"&&/(Z|[+-]\d\d:\d\d)$/.test(x)?Date.parse(x):NaN, day=86400000, cutoff=dt(cutoffUTC);
 const keys=["ticker","instrumentId","provider","periodEnd","currency","metric","methodology","shareBasis","splitBasis","priceSource","priceBasis","multipleMethod"];
 const str=x=>typeof x==="string"&&x.trim().length>0;
 const valid=x=>x&&keys.every(k=>str(x[k]))&&x.periodType==="ANNUAL_FIXED"&&x.sourceType==="ANALYST_CONSENSUS"&&x.periodVerified===true&&x.rightsApproved===true&&x.priceVerified===true&&str(x.estimateEvidence)&&str(x.rightsEvidence)&&str(x.priceEvidence)&&Number.isInteger(x.analystCount)&&x.analystCount>0&&Number.isFinite(x.estimate)&&Number.isFinite(dt(x.priceAt))&&Number.isFinite(dt(x.estimateAsOf))&&Number.isFinite(dt(x.availableAt))&&dt(x.estimateAsOf)<=dt(x.availableAt)&&dt(x.availableAt)<=dt(x.priceAt)&&dt(x.priceAt)-dt(x.estimateAsOf)<=4*day&&/^\d{4}-\d\d-\d\d$/.test(x.periodEnd)&&Date.parse(x.periodEnd)>dt(x.priceAt)&&x.priceCurrency===x.currency&&x.priceBasis==="SPLIT_ADJUSTED_CLOSE"&&Number.isFinite(x.close)&&x.close>0&&((x.metric==="EPS"&&x.multipleMethod==="FY_PE"&&x.estimate>0)||(x.metric==="REVENUE"&&x.multipleMethod==="FY_EV_SALES"&&x.estimate>0&&x.nonpositiveEPSVerified===true&&x.evVerified===true&&str(x.evEvidence)&&str(x.evMethod)&&Number.isFinite(x.ev)&&x.ev>0&&Number.isFinite(dt(x.evAvailableAt))&&dt(x.evAvailableAt)<=dt(x.priceAt)));
 if(!Number.isFinite(cutoff)||!valid(current)||dt(current.priceAt)>cutoff||cutoff-dt(current.priceAt)>4*day){out.reasons.push("INVALID_CURRENT");return out;}
 const same=x=>keys.every(k=>x[k]===current[k])&&(current.metric!=="REVENUE"||x.evMethod===current.evMethod);
 const multiple=x=>x.metric==="EPS"?x.close/x.estimate:x.ev/x.estimate;
 const m=multiple(current);if(!Number.isFinite(m)||m<=0){out.reasons.push("INVALID_MULTIPLE");return out;}out.multiples.current=m;
 for(const n of [30,90]){
   const target=dt(current.priceAt)-n*day;
   const candidates=history.filter(x=>valid(x)&&same(x)&&dt(x.priceAt)<=target&&dt(x.priceAt)>=target-4*day);
   if(!candidates.length){out.reasons.push("MISSING_"+n+"D");continue;}
   const latest=Math.max(...candidates.map(x=>dt(x.priceAt))), matches=candidates.filter(x=>dt(x.priceAt)===latest);
   if(new Set(matches.map(x=>JSON.stringify([x.estimate,x.close,x.ev??null,x.estimateAsOf,x.availableAt]))).size!==1){out.reasons.push("CONFLICT_"+n+"D");continue;}
   const old=matches[0], om=multiple(old), rev=current.estimate/old.estimate-1, change=m/om-1;
   if(![om,rev,change].every(Number.isFinite)||om<=0){out.reasons.push("INVALID_"+n+"D");continue;}
   out.revisions[n]=rev;out.multiples[n]={priceAt:old.priceAt,value:om,change};
 }
 const r30=out.revisions[30],r90=out.revisions[90],c30=out.multiples[30]?.change,c90=out.multiples[90]?.change;
 const ge=(x,t)=>x>=t-1e-12,le=(x,t)=>x<=t+1e-12;
 if(Number.isFinite(r30)&&Number.isFinite(r90)){out.epsScore=ge(r90,.1)?15:ge(r90,.03)?12:ge(r90,-.03)?8:ge(r90,-.1)?3:0;out.phase2Gate=ge(r30,-.03)&&ge(r90,-.03);}
 if(Number.isFinite(r30)&&Number.isFinite(c90))out.compressionScore=!ge(r30,-.03)?0:le(c90,-.4)?10:le(c90,-.25)?7:le(c90,-.1)?4:0;
 if(Number.isFinite(c30))out.expansionScore=ge(c30,.1)?5:ge(c30,.03)?3:ge(c30,0)?1:0;
 if([out.epsScore,out.compressionScore,out.expansionScore].every(Number.isFinite)){out.status="COMPLETE";out.total=out.epsScore+out.compressionScore+out.expansionScore;}
 return out;
}

function selfTest(){
 let n=0;const check=(v,m)=>{if(!v)throw Error(m);n++};
 const base={ticker:"TEST",instrumentId:"TEST_COMMON",provider:"SYNTH",periodEnd:"2027-12-31",periodType:"ANNUAL_FIXED",sourceType:"ANALYST_CONSENSUS",currency:"USD",priceCurrency:"USD",metric:"EPS",methodology:"ADJUSTED",shareBasis:"DILUTED",splitBasis:"COMMON_V1",priceSource:"SYNTH",priceBasis:"SPLIT_ADJUSTED_CLOSE",multipleMethod:"FY_PE",periodVerified:true,rightsApproved:true,priceVerified:true,estimateEvidence:"synthetic",rightsEvidence:"synthetic",priceEvidence:"synthetic",analystCount:10};
 const row=(d,e,p)=>({...base,priceAt:d+"T21:00:00Z",estimateAsOf:d+"T19:00:00Z",availableAt:d+"T20:00:00Z",estimate:e,close:p});
 const cur=row("2026-11-24",10,150), h=[row("2026-10-23",9,126),row("2026-08-26",8,200)];
 const run=(c=cur,his=h)=>valuationReport(c,his,"2026-11-24T21:00:00Z");
 const a=run();check(a.status==="COMPLETE"&&a.epsScore===15&&a.compressionScore===10&&a.expansionScore===3,"three scores");
 check(run(cur,h.slice(0,1)).epsScore===null&&run(cur,h.slice(0,1)).expansionScore===3,"partial");
 for(const k of ["periodEnd","provider","currency","methodology","shareBasis","splitBasis","instrumentId"]){check(run(cur,[h[0],{...h[1],[k]:"OTHER"}]).epsScore===null,"mismatch "+k);}
 check(run({...cur,sourceType:"COMPANY_GUIDANCE"}).status==="INCOMPLETE","no guidance substitution");
 check(run({...cur,rightsApproved:false}).epsScore===null,"rights");
 check(run({...cur,availableAt:"2026-11-25T00:00:00Z"}).epsScore===null,"future");
 check(run({...cur,estimate:-1}).epsScore===null,"negative EPS");
 check(run(cur,[h[0],{...h[1],priceAt:"2026-08-27T21:00:00Z",estimateAsOf:"2026-08-27T19:00:00Z",availableAt:"2026-08-27T20:00:00Z"}]).epsScore===null,"future target");
 check(run(cur,[...h,{...h[1],estimate:7}]).epsScore===null,"conflict");
 check(run(cur,[{...h[0],estimate:12},h[1]]).compressionScore===0,"fundamental gate");
 check(run({...cur,priceCurrency:"EUR"}).epsScore===null,"currency");
 const sales=x=>({...x,metric:"REVENUE",multipleMethod:"FY_EV_SALES",nonpositiveEPSVerified:true,evVerified:true,evEvidence:"synthetic",evMethod:"MC_PLUS_DEBT_MINUS_CASH",ev:x.close*100,evAvailableAt:x.priceAt,estimate:x.estimate*100});
 check(run(sales(cur),h.map(sales)).total===a.total,"sales branch");
 check(run({...sales(cur),evAvailableAt:"2026-11-25T00:00:00Z"},h.map(sales)).epsScore===null,"EV point in time");
 return n;
}

export {valuationReport,selfTest};
console.log('Self-tests passed:',selfTest());
