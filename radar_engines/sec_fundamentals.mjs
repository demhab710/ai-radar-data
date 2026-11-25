/** SEC fundamentals V2 pilot. No auto scoring or sheet writes. Source acquisition separately guarded; explicit fiscal dates, accessions, tags and accounting/share basis require independent filing review. Same-day facts excluded conservatively using SEC filed date (no inferred release time). Q4 annual-minus-YTD revenue derivation and foreign IFRS adapters not implemented. */
function secExtract(payload,spec){
 const day=86400000, date=d=>typeof d==="string"&&/^\d{4}-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(Date.parse(d)).toISOString().slice(0,10)===d;
 const cutoff=spec?.cutoff, facts=payload?.facts, out={status:"REVIEW_REQUIRED",scoreEligible:false,metrics:{},evidence:{},reasons:[]};
 if(!date(cutoff)||!facts||String(payload.cik).replace(/^0+/,"")!==String(spec.cik).replace(/^0+/,"")||!spec.tags||!spec.periods){out.status="INVALID_INPUT";return out;}
 // Conservative day-only availability: same-day filings excluded. Caller must validate the selected accessions/periods against submissions and filing.
 const forms=new Set(["10-Q","10-K","20-F","40-F","6-K","10-Q/A","10-K/A","20-F/A","40-F/A"]);
 const pick=(key,p,unit="USD",instant=false)=>{
  const tag=spec.tags[key],ns=tag?.namespace||"us-gaap",name=tag?.name;
  if(!name||!p||!date(p.end)||(!instant&&(!date(p.start)||p.start>p.end))||!p.accession)return null;
  const a=facts?.[ns]?.[name]?.units?.[unit]||[];
  const candidates=a.filter(r=>r.accn===p.accession&&forms.has(r.form)&&date(r.filed)&&r.filed<cutoff&&r.end===p.end&&(instant?!r.start:r.start===p.start)&&r.end<=r.filed&&Number.isFinite(r.val));
  if(!candidates.length||new Set(candidates.map(r=>r.val)).size!==1)return null;
  const r=candidates[0];return {value:r.val,tag:ns+":"+name,unit,accession:r.accn,filed:r.filed,start:r.start??null,end:r.end,source:"https://www.sec.gov/Archives/edgar/data/"+Number(payload.cik)+"/"+r.accn.replace(/-/g,"")+"/"+r.accn+"-index.htm"};
 };
 const p=spec.periods,q=p.latest,prev=p.previous,y=p.priorYear,py=p.previousPriorYear;
 const length=r=>date(r?.start)&&date(r?.end)?(Date.parse(r.end)-Date.parse(r.start))/day+1:NaN;
 const adjacent=(a,b)=>date(a?.end)&&date(b?.start)&&Date.parse(b.start)-Date.parse(a.end)===day;
 const quarter=r=>length(r)>=70&&length(r)<=110;
 const comparable=(a,b)=>quarter(a)&&quarter(b)&&Math.abs(length(a)-length(b))<=8&&Math.abs((Date.parse(a.end)-Date.parse(b.end))/day-365)<=10;
 if(![q,prev,y,py].every(quarter)||!adjacent(prev,q)||!adjacent(py,y)||!comparable(q,y)||!comparable(prev,py)||Date.parse(cutoff)-Date.parse(q.end)>150*day){out.status="PERIOD_INVALID";return out;}
 const read=(name,key,period,instant=false,unit="USD")=>{const r=pick(key,period,unit,instant);if(r)out.evidence[name]=r;else out.reasons.push("MISSING_"+name);return r?.value??null;};
 const rev=read("revenue","revenue",q),old=read("revenuePriorYear","revenue",y),pr=read("revenuePrevious","revenue",prev),pry=read("revenuePreviousPriorYear","revenue",py),op=read("operatingIncome","operatingIncome",q),opy=read("operatingIncomePriorYear","operatingIncome",y);
 const n=Number.isFinite,positive=x=>n(x)&&x>0;
 if([rev,old,pr,pry].every(positive)){out.metrics.revGrowth=100*(rev/old-1);out.metrics.revAcceleration=100*(rev/old-pr/pry);}
 if(positive(rev)&&positive(old)&&n(op)&&n(opy))out.metrics.marginChange=100*(op/rev-opy/old);
 const balance=p.balance;
 if(balance?.end===q.end){const ca=read("currentAssets","currentAssets",balance,true),cl=read("currentLiabilities","currentLiabilities",balance,true);if(n(ca)&&ca>=0&&positive(cl))out.metrics.currentRatio=ca/cl;}
 const cash=(key)=>{
  // Exact standalone quarter first; no alternative tag or mixed definition.
  const direct=pick(key,q);
  if(direct){out.evidence[key]=direct;return direct.value;}
  const a=p.ytd,b=p.previousYtd;
  if(spec.ytdBasisReviewed!==true||!a||!b||a.start!==b.start||a.end!==q.end||b.end!==prev.end||!adjacent(prev,q))return null;
  const z=pick(key,a),v=pick(key,b);
  if(!z||!v)return null;
  out.evidence[key+"YTD"]=z;out.evidence[key+"PreviousYTD"]=v;return z.value-v.value;
 };
 const ocf=cash("ocf"),capex=cash("ppeCapex");
 if(n(ocf)&&n(capex)&&capex>=0&&positive(rev))out.metrics.fcfMargin=100*(ocf-capex)/rev;else out.reasons.push("MISSING_GROSS_PPE_OR_OCF");
 // Valuation inputs: four reviewed, adjacent standalone quarter revenues, last actual common shares. Never weighted average shares.
 if(Array.isArray(p.ttm)&&p.ttm.length===4&&p.ttm.every(quarter)&&p.ttm.slice(1).every((v,i)=>adjacent(p.ttm[i],v))&&p.ttm.at(-1).end===q.end){
  const r=p.ttm.map((v,i)=>read("ttm"+i,"revenue",v));if(r.every(positive))out.metrics.ttmRevenue=r.reduce((a,b)=>a+b,0);
 }
 const sh=p.shares;
 if(sh&&date(sh.end)&&sh.end<=cutoff&&Date.parse(cutoff)-Date.parse(sh.end)<=120*day&&spec.shareBasisReviewed===true&&spec.tags.shares?.name==="EntityCommonStockSharesOutstanding"&&spec.tags.shares?.namespace==="dei"){
  const v=read("actualShares","shares",sh,true,"shares");if(positive(v))out.metrics.actualShares=v;
 }
 out.availableMetricCount=Object.keys(out.metrics).length;
 return out;
}

function selfTest(){
 let n=0;const check=(x,m)=>{if(!x)throw Error(m);n++};
 const a="0000000001-26-000001",b="0000000001-26-000002";
 const q={start:"2026-07-01",end:"2026-09-30",accession:a},prev={start:"2026-04-01",end:"2026-06-30",accession:b},y={start:"2025-07-01",end:"2025-09-30",accession:a},py={start:"2025-04-01",end:"2025-06-30",accession:b};
 const tag=name=>({name,namespace:"us-gaap"}),tags={revenue:tag("RevenueFromContractWithCustomerExcludingAssessedTax"),operatingIncome:tag("OperatingIncomeLoss"),currentAssets:tag("AssetsCurrent"),currentLiabilities:tag("LiabilitiesCurrent"),ocf:tag("NetCashProvidedByUsedInOperatingActivities"),ppeCapex:tag("PaymentsToAcquirePropertyPlantAndEquipment"),shares:{name:"EntityCommonStockSharesOutstanding",namespace:"dei"}};
 const spec={cik:"1",cutoff:"2026-11-24",tags,periods:{latest:q,previous:prev,priorYear:y,previousPriorYear:py,balance:{end:q.end,accession:a},ytd:{start:"2026-01-01",end:q.end,accession:a},previousYtd:{start:"2026-01-01",end:prev.end,accession:b},shares:{end:"2026-10-25",accession:a}},ytdBasisReviewed:true,shareBasisReviewed:true};
 const p={cik:1,facts:{"us-gaap":{},dei:{}}};const put=(key,period,val,unit="USD")=>{let t=tags[key],m=p.facts[t.namespace][t.name]??={units:{}};let z=m.units[unit]??=[];z.push({...(period.start?{start:period.start}:{}),end:period.end,accn:period.accession,val,form:"10-Q",filed:period.accession===a?"2026-11-03":"2026-08-03"});};
 for(const [period,v] of [[q,150],[prev,120],[y,100],[py,100]])put("revenue",period,v);
 put("operatingIncome",q,30);put("operatingIncome",y,15);put("currentAssets",spec.periods.balance,200);put("currentLiabilities",spec.periods.balance,100);
 put("ocf",spec.periods.ytd,100);put("ocf",spec.periods.previousYtd,60);put("ppeCapex",spec.periods.ytd,25);put("ppeCapex",spec.periods.previousYtd,15);put("shares",spec.periods.shares,1000,"shares");
 let r=secExtract(p,spec);check(Math.abs(r.metrics.revGrowth-50)<1e-8,"growth");check(Math.abs(r.metrics.revAcceleration-30)<1e-8,"acceleration");check(Math.abs(r.metrics.marginChange-5)<1e-8,"margin");check(r.metrics.fcfMargin===20,"cash delta");check(r.metrics.currentRatio===2,"current ratio");check(r.metrics.actualShares===1000,"actual shares");check(r.scoreEligible===false,"review gate");
 check(secExtract(p,{...spec,cutoff:"2026-11-03"}).metrics.revGrowth===undefined,"same day excluded");check(secExtract(p,{...spec,ytdBasisReviewed:false}).metrics.fcfMargin===undefined,"no ytd without review");check(secExtract(p,{...spec,shareBasisReviewed:false}).metrics.actualShares===undefined,"share basis");check(secExtract(p,{...spec,cik:2}).status==="INVALID_INPUT","CIK mismatch");check(secExtract(p,{...spec,cutoff:"2027-04-01"}).status==="PERIOD_INVALID","stale quarter");
 put("revenue",q,151);check(secExtract(p,spec).metrics.revGrowth===undefined,"conflicting facts");return n;
}

export {secExtract,selfTest};
if (typeof process !== 'undefined' && process.argv[1]?.endsWith('sec_fundamentals.mjs')) console.log('Self-tests passed:',selfTest());
