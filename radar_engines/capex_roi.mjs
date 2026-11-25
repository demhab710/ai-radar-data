/** V1 CAPEX and monetization score. Offline, independently reviewed inputs only. Exact reported YoY growth for the same AI metric; bounded or broad proxy figures cannot supply direct score. Caller verifies sources, report availability, definition and period comparability; status labels alone are not proof. Company FCF is context only, not AI ROI. No network, writes or live integration. */
function capexReport(records,cutoff){
 const required=["MSFT","AMZN","GOOGL","META"];
 const validDate=d=>typeof d==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(Date.parse(d)).toISOString().slice(0,10)===d;
 const source=s=>typeof s==="string"&&s.startsWith("https://");
 const str=s=>typeof s==="string"&&s.trim().length>0;
 const verified=x=>x?.verified===true&&validDate(x.oldReport)&&validDate(x.newReport)&&x.oldReport<x.newReport&&x.newReport<=cutoff&&source(x.oldSource)&&source(x.newSource)&&str(x.definition)&&x.definition===x.oldDefinition;
 const cap=x=>{if(!verified(x)||x.currency!=="USD"||x.oldCurrency!==x.currency||!str(x.targetPeriod)||x.oldTargetPeriod!==x.targetPeriod||!Array.isArray(x.oldRange)||!Array.isArray(x.newRange)||x.oldRange.length!==2||x.newRange.length!==2||![...x.oldRange,...x.newRange].every(y=>Number.isFinite(y)&&y>0)||x.oldRange[0]>x.oldRange[1]||x.newRange[0]>x.newRange[1])return null;const a=(x.oldRange[0]+x.oldRange[1])/2,b=(x.newRange[0]+x.newRange[1])/2,d=b/a-1;return {old:a,current:b,change:d,score:d>.03+1e-12?2.5:d<-.03-1e-12?0:1.25};};
 const kpi=(x,type)=>{if(!verified(x)||x.type!==type||x.oldType!==type||x.measure!=="YOY_GROWTH_PERCENT"||x.oldMeasure!==x.measure||x.precision!=="EXACT_REPORTED"||x.oldPrecision!==x.precision||!str(x.oldPeriodEnd)||!str(x.periodEnd)||!validDate(x.oldPeriodEnd)||!validDate(x.periodEnd)||x.oldPeriodEnd>=x.periodEnd||x.periodEnd>x.newReport||x.oldPeriodEnd>x.oldReport||x.consecutiveQuartersVerified!==true||!Number.isFinite(x.oldGrowth)||!Number.isFinite(x.newGrowth))return null;const d=x.newGrowth-x.oldGrowth;return {changePP:d,score:d>=2-1e-12?2.5:d<=-2+1e-12?0:1.25};};
 const fcf=x=>verified(x)&&x.currency==="USD"&&x.currency===x.oldCurrency&&["QUARTER","TTM"].includes(x.basis)&&x.oldBasis===x.basis&&Number.isFinite(x.oldValue)&&Number.isFinite(x.newValue)?{basis:x.basis,old:x.oldValue,current:x.newValue,change:x.newValue-x.oldValue}:null;
 if(!validDate(cutoff)||!Array.isArray(records))return {status:"INCOMPLETE",score:null,reason:"INVALID_INPUT"};
 const detail=required.map(ticker=>{const match=records.filter(x=>x.ticker===ticker);if(match.length!==1)return {ticker,capex:null,direct:null,proxy:null,fcf:null,reason:match.length?"DUPLICATE":"MISSING"};const r=match[0];return {ticker,capex:cap(r.capex),direct:kpi(r.direct,"DIRECT_AI_MONETIZATION"),proxy:kpi(r.proxy,"BROAD_PROXY"),fcf:fcf(r.fcf)};});
 const items=detail.flatMap(x=>[x.capex,x.direct]).filter(x=>x!==null);
 const diagnostic=detail.flatMap(x=>[x.capex,x.proxy]).filter(x=>x!==null);
 const sum=items.reduce((s,x)=>s+x.score,0);
 return {status:items.length===8?"COMPLETE":"INCOMPLETE",score:items.length===8?sum:null,observedScore:sum,observedMax:items.length*2.5,coverage:items.length/8,proxyDiagnostic:diagnostic.length===8?diagnostic.reduce((s,x)=>s+x.score,0):null,proxyCoverage:diagnostic.length/8,detail};
}

function selfTest(){
 let n=0;const check=(x,m)=>{if(!x)throw Error(m);n++};
 const ev={verified:true,oldReport:"2026-07-29",newReport:"2026-10-28",oldSource:"https://example.org/a",newSource:"https://example.org/b",definition:"SAME",oldDefinition:"SAME"};
 const k={...ev,type:"DIRECT_AI_MONETIZATION",oldType:"DIRECT_AI_MONETIZATION",measure:"YOY_GROWTH_PERCENT",oldMeasure:"YOY_GROWTH_PERCENT",precision:"EXACT_REPORTED",oldPrecision:"EXACT_REPORTED",oldPeriodEnd:"2026-06-30",periodEnd:"2026-09-30",consecutiveQuartersVerified:true,oldGrowth:30,newGrowth:32};
 const c={...ev,currency:"USD",oldCurrency:"USD",targetPeriod:"CY2026",oldTargetPeriod:"CY2026",oldRange:[100,100],newRange:[103,103]};
 const rows=["MSFT","AMZN","GOOGL","META"].map(ticker=>({ticker,capex:c,direct:k,proxy:{...k,type:"BROAD_PROXY",oldType:"BROAD_PROXY"},fcf:{...ev,currency:"USD",oldCurrency:"USD",basis:"TTM",oldBasis:"TTM",oldValue:1,newValue:-2}}));
 const run=r=>capexReport(r,"2026-11-24");let a=run(rows);check(a.score===15&&a.coverage===1,"complete / boundary +3% neutral");check(a.detail[0].fcf.change===-3,"fcf");const change=(field,patch)=>rows.map((r,i)=>i?r:{...r,[field]:{...r[field],...patch}});
 check(run(change("direct",{precision:"LOWER_BOUND"})).score===null,"bounds");check(run(change("direct",{type:"BROAD_PROXY"})).score===null,"no proxy substitution");check(run(change("capex",{oldTargetPeriod:"FY2027"})).score===null,"period");check(run(change("capex",{oldDefinition:"DIFFERENT"})).score===null,"capex basis");check(run(change("direct",{newReport:"2026-11-25"})).score===null,"lookahead");check(run(change("direct",{oldGrowth:NaN})).score===null,"invalid growth");check(run(change("direct",{consecutiveQuartersVerified:false})).score===null,"consecutive");check(run(change("fcf",{oldBasis:"QUARTER"})).detail[0].fcf===null,"FCF no mixed basis");check(run([...rows,rows[0]]).score===null,"duplicate");check(run(rows.slice(0,3)).score===null,"missing issuer");const p=run(rows.map(r=>({...r,direct:null})));check(p.score===null&&p.coverage===.5&&p.observedScore===5&&p.proxyDiagnostic===15,"partial and proxy");check(run(change("capex",{newRange:[110,105]})).score===null,"reversed range");check(run(change("direct",{newGrowth:28})).detail[0].direct.score===0,"negative acceleration boundary");return n;
}

export {capexReport,selfTest};
if (process.argv[1]?.endsWith('capex_roi.mjs')) console.log('Self-tests passed:',selfTest());
