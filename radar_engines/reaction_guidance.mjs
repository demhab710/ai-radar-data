/** V1 offline calculation core, reviewed inputs only. No network, no Sheet writes.
 * Caller verifies calendar, sources, timing, event materiality, adjusted price basis,
 * target fiscal period and guidance definition. News market score requires full universe review.
 * Run node radar_engines/reaction_guidance.mjs to execute the self-tests.
 */
function guidanceRevision(old,current,cutoff){
 const valid=x=>x&&x.verified===true&&typeof x.source==="string"&&x.source.startsWith("https://")&&["ticker","periodEnd","metric","unit","basis","publishedDate"].every(k=>typeof x[k]==="string"&&x[k].length>0)&&/^\d{4}-\d{2}-\d{2}$/.test(x.periodEnd)&&/^\d{4}-\d{2}-\d{2}$/.test(x.publishedDate)&&Number.isFinite(x.low)&&Number.isFinite(x.high)&&x.low<=x.high;
 if(!valid(old)||!valid(current))return {status:"UNVERIFIED",score:null};
 if(["ticker","periodEnd","metric","unit","basis"].some(k=>old[k]!==current[k])||old.publishedDate>=current.publishedDate||current.publishedDate>cutoff||current.periodEnd<cutoff)return {status:"NOT_COMPARABLE",score:null};
 const a=(old.low+old.high)/2,b=(current.low+current.high)/2;
 if(a<=0)return {status:"NONPOSITIVE_BASE",score:null};
 const r=b/a-1;return {status:"VERIFIED",oldMid:a,newMid:b,revision:r,score:r>=.03-1e-12?7.5:r>=-.03-1e-12?4:0};
}

function guidanceScore(first,second,negativeEPS=false){
 const allowed=negativeEPS?["EBITDA","FCF"]:["EPS"];
 if(first?.metric!=="REVENUE"||!allowed.includes(second?.metric)||first?.ticker!==second?.ticker||first?.periodEnd!==second?.periodEnd||first?.currentDate!==second?.currentDate||first?.result?.status!=="VERIFIED"||second?.result?.status!=="VERIFIED")return null;
 return first.result.score+second.result.score;
}

function reaction(event,sessions,stock,benchmark,cutoff){
 // sessions must be the complete, externally verified exchange session calendar in ascending order.
 if(!event||event.timeVerified!==true||event.directionVerified!==true||!["POSITIVE","NEGATIVE"].includes(event.direction)||!event.source?.startsWith("https://")||!event.timeSource?.startsWith("https://")||!event.id||!event.ticker||!event.publishedUTC||!event.firstSession||event.firstSession>cutoff)return {status:"UNVERIFIED",excess3:null};
 const published=Date.parse(event.publishedUTC);if(!Number.isFinite(published)||!/(Z|[+-]\d\d:\d\d)$/.test(event.publishedUTC))return {status:"UNVERIFIED",excess3:null};
 if(!Array.isArray(sessions)||sessions.some((s,i)=>i>0&&s.date<=sessions[i-1].date))return {status:"CALENDAR_UNVERIFIED",excess3:null};
 const eligible=sessions.findIndex(s=>Number.isFinite(Date.parse(s.closeUTC))&&published<Date.parse(s.closeUTC));
 const i=sessions.findIndex(s=>s.date===event.firstSession);if(i<1||eligible!==i)return {status:"SESSION_MISMATCH",excess3:null};
 const prev=sessions[i-1].date,first=sessions[i].date;
 const valid=(v)=>Number.isFinite(v)&&v>0;
 const excess=d=>{const a=stock[prev]?.close,b=benchmark[prev]?.close,c=stock[d]?.close,e=benchmark[d]?.close;return [a,b,c,e].every(valid)?c/a-e/b:null;};
 const e1=excess(first);
 if(e1===null)return {status:"PRICE_MISSING",excess3:null};
 if(!sessions[i+2]||sessions[i+2].date>cutoff)return {status:"PENDING_3D",excess1:e1,excess3:null};
 const dates=sessions.slice(i-20,i).map(s=>s.date),vols=dates.map(d=>stock[d]?.volume),v=stock[first]?.volume;
 const volRatio=dates.length===20&&vols.every(valid)&&valid(v)?v/(vols.reduce((a,b)=>a+b,0)/20):null;
 const third=sessions[i+2].date;
 if(sessions.slice(i,i+3).some(s=>excess(s.date)===null))return {status:"PRICE_MISSING",excess1:e1,excess3:null};
 return {status:"COMPLETE",id:event.id,ticker:event.ticker,direction:event.direction,firstSession:first,thirdSession:third,previousSession:prev,excess1:e1,excess3:excess(third),volumeRatio:volRatio};
}

function newsScore(events,cutoff,market=false){
 const max=market?12.5:10;const unique=new Map();const cutoffMs=Date.parse(cutoff+"T00:00:00Z");
 for(const e of events){if(e.status!=="COMPLETE"||!Number.isFinite(e.excess3)||!e.id||e.thirdSession>cutoff||!["POSITIVE","NEGATIVE"].includes(e.direction))continue;const age=(cutoffMs-Date.parse(e.firstSession+"T00:00:00Z"))/86400000;if(!Number.isFinite(age)||age<0||age>30)continue;if(unique.has(e.id)){const old=unique.get(e.id);if(old.excess3!==e.excess3||old.direction!==e.direction||old.ticker!==e.ticker)return {status:"CONFLICT",score:null};}else unique.set(e.id,e);}
 const all=[...unique.values()];if(!market&&new Set(all.map(e=>e.ticker)).size>1)return {status:"MIXED_TICKERS",score:null};
 const median=a=>{a.sort((x,y)=>x-y);return a.length?(a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2:null;};
 const p=median(all.filter(e=>e.direction==="POSITIVE").map(e=>e.excess3)),n=median(all.filter(e=>e.direction==="NEGATIVE").map(e=>e.excess3));
 const points=x=>x===null?null:x>=.03-1e-12?max:x>=-1e-12?max*.8:x>=-.03-1e-12?max*.4:0;
 return {status:p===null||n===null?"INCOMPLETE":"COMPLETE",positiveMedian:p,negativeMedian:n,positiveCount:all.filter(e=>e.direction==="POSITIVE").length,negativeCount:all.filter(e=>e.direction==="NEGATIVE").length,score:p===null||n===null?null:points(p)+points(n)};
}

function selfTest(){
 const assert=(x,m)=>{if(!x)throw Error(m);};let n=0;const check=(x,m)=>{assert(x,m);n++};
 const a={ticker:"PWR",periodEnd:"2026-12-31",metric:"EPS",unit:"USD/share",basis:"ADJUSTED_DILUTED",publishedDate:"2026-07-30",low:16.45,high:16.95,source:"https://example.org/a",verified:true};
 const b={...a,publishedDate:"2026-10-29",low:17.9,high:18.3,source:"https://example.org/b"};
 const g=guidanceRevision(a,b,"2026-11-24");check(g.score===7.5&&Math.abs(g.revision-.08383233532934153)<1e-12,"PWR midpoint");
 check(guidanceRevision(a,{...b,periodEnd:"2027-12-31"},"2026-11-24").score===null,"period mismatch");
 check(guidanceRevision(a,{...b,basis:"GAAP"},"2026-11-24").score===null,"basis mismatch");
 check(guidanceRevision(a,{...b,publishedDate:"2026-11-25"},"2026-11-24").score===null,"lookahead");
 check(guidanceRevision({...a,low:-2,high:-1},b,"2026-11-24").score===null,"negative base");
 const dates=["2026-10-28","2026-10-29","2026-10-30","2026-11-02"];
 const sessions=dates.map(d=>({date:d,closeUTC:d+"T"+(d<"2026-11-01"?"20":"21")+":00:00Z"}));
 const prices=Object.fromEntries(dates.map((d,i)=>[d,{close:[606.89,635.18,630,621.18][i],volume:1}]));
 const qqq=Object.fromEntries(dates.map((d,i)=>[d,{close:[725.61,715.34,700,681.09][i]}]));
 const event={id:"PWR-20261029",ticker:"PWR",direction:"POSITIVE",directionVerified:true,timeVerified:true,publishedUTC:"2026-10-29T10:55:00Z",firstSession:"2026-10-29",source:"https://example.org/a",timeSource:"https://example.org/b"};
 const r=reaction(event,sessions,prices,qqq,"2026-11-24");check(r.status==="COMPLETE"&&Math.abs(r.excess3-.08490155041406067)<1e-12,"PWR reaction");
 check(reaction(event,sessions,prices,qqq,"2026-10-30").status==="PENDING_3D","pending");
 check(reaction({...event,timeVerified:false},sessions,prices,qqq,"2026-11-24").status==="UNVERIFIED","time");
 check(reaction({...event,publishedUTC:"2026-10-29T21:00:00Z"},sessions,prices,qqq,"2026-11-24").status==="SESSION_MISMATCH","after close");
 check(newsScore([r],"2026-11-24").score===null,"one direction");
 const neg={...r,id:"PWR-NEG",direction:"NEGATIVE",excess3:-.06};
 check(newsScore([r,neg,r],"2026-11-24").score===10,"both classes and dedup");
 check(newsScore([r,{...r,excess3:.1}],"2026-11-24").status==="CONFLICT","duplicate conflict");
 check(newsScore([r,{...neg,ticker:"NVDA"}],"2026-11-24").score===null,"mixed tickers");
 const f={ticker:"PWR",periodEnd:"2026-12-31",currentDate:"2026-10-29",metric:"REVENUE",result:g};
 check(guidanceScore(f,{...f,metric:"EPS"})===15,"two components");
 check(guidanceScore(f,{...f,metric:"OPERATING_INCOME"},true)===null,"EBIT not EBITDA");
 return n;
}

export {guidanceRevision,guidanceScore,reaction,newsScore,selfTest};
console.log('Self-tests passed:',selfTest());
