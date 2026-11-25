/** AI RE-RATING RADAR V2 FREE DATA OPTIMIZED v2.0. Offline scoring only. All numeric inputs must be independently verified against cutoff, source rights, comparable periods and instrument/currency/share basis. Percent changes are in percent units, not decimals; pp and bp as named. Null means unavailable. No network, no live signals, not backtested. */
function scoreV2(kind,x){
 const num=Number.isFinite,band=(v,fn)=>num(v)?fn(v):null,flag=(v,w)=>typeof v==="boolean"?(v?w:0):null;
 const all=(a)=>a.every(num)?a.reduce((s,v)=>s+v,0):null;
 let items;
 if(kind==="MARKET"){
  const br=v=>band(v,z=>z>=60?12.5:z>=40?7.5:0);
  const leader=band(x.leaderMedian,z=>z>=5?20:z>=0?13:z>=-5?7:0);
  const hy=band(x.hyDelta,z=>z<=-20?15:z<=0?10:z<=20?5:0);
  const r=band(x.realDelta,z=>z<=-25?5:z<=0?3:0),d=band(x.dxyChange,z=>z<=-2?5:z<=0?3:0);
  const four=(a,f)=>Array.isArray(a)&&a.length===4?all(a.map(v=>band(v,f))):null;
  items=[["Breadth",25,x.breadthCount>=36?all([br(x.above50Pct),br(x.outperformPct)]):null],["Leadership",20,x.leaderCount>=5?leader:null],["HY",15,hy],["Rates",10,all([r,d])],["CAPEX",10,four(x.capexRevisions,z=>z>3+1e-9?2.5:z<-3-1e-9?0:1.25)],["Monetization proxy",10,four(x.proxyAcceleration,z=>z>=2-1e-9?2.5:z<=-2+1e-9?0:1.25)],["FCF trend",10,four(x.fcfChange,z=>z>0?2.5:z===0?1.25:0)]];
 }else if(kind==="STOCK"){
  const rs=all([band(x.rs20,z=>z>=5?8:z>=0?5:0),band(x.rsSector,z=>z>=5?6:z>=0?4:0),band(x.rsAcceleration,z=>z>=3?6:z>0?3:0)]);
  const tech=all([flag(x.above21,3),flag(x.above50,5),flag(x.above200,4),flag(x.higherLow,3)]);
  const volume=band(x.volRatio,z=>z>=1.5?10:z>=1.2?8:z>=1?5:z>=.8?2:0);
  const growth=all([band(x.revGrowth,z=>z>=30?10:z>=15?7:z>=0?4:0),band(x.revAcceleration,z=>z>=5?10:z>=0?6:z>=-5?3:0)]);
  const margin=band(x.marginChange,z=>z>=2?10:z>=0?6:z>=-2?3:0);
  const cash=all([band(x.fcfMargin,z=>z>=5?5:z>=0?3:0),band(x.currentRatio,z=>z>=1.5?10:z>=1?6:z>=.75?3:0)]);
  const val=[x.psChange90,x.psChange30,x.revGrowth,x.marginChange].every(num)?(x.revGrowth<0||x.marginChange<=-3?0:x.psChange90<=-25?5:x.psChange90<=-10?3:0)+(x.psChange30>=3?5:x.psChange30>=0?2:0):null;
  items=[["RS",20,rs],["Technical",15,tech],["Volume",10,volume],["Revenue",20,growth],["Margin",10,margin],["Cash and liquidity",15,cash],["TTM P/S change",10,val]];
 }else throw Error("Unknown model kind");
 const valid=items.filter(a=>num(a[2])&&a[2]>=0&&a[2]<=a[1]),coverage=valid.reduce((s,a)=>s+a[1],0),observed=valid.reduce((s,a)=>s+a[2],0),score=coverage===100?observed:null;
 let label=score===null?"INCOMPLETE":kind==="MARKET"?(score<30?"DE_RATING_PRESSURE":score<45?"STABILIZATION":score<60?"EARLY_RECOVERY":score<75?"RECOVERY":"STRONG_RECOVERY"):(score<40?"WEAK":score<60?"MONITOR":score<75?"WATCH":"PRIORITY_RESEARCH");
 if(kind==="STOCK"){if(x.risk==="FAIL")label="RISK_BLOCK";else if(score!==null&&(x.risk!=="PASS"||x.above50!==true||!num(x.rs20)||x.rs20<0||!num(x.marketScore)||x.marketScore<45)&&label==="PRIORITY_RESEARCH")label="WATCH_GATES_PENDING";}
 return {kind,items,observed,coverage,score,lower:observed,upper:observed+100-coverage,label};
}

function selfTest(){
 let n=0;const check=(x,m)=>{if(!x)throw Error(m);n++};
 const m={breadthCount:39,above50Pct:0,outperformPct:7/39*100,leaderCount:6,leaderMedian:-6.8,hyDelta:33,realDelta:13,dxyChange:1.495,capexRevisions:[-2.86,0,0,1.82],proxyAcceleration:[6,2.6,21,-1],fcfChange:[-1,-34.753,-3.2,-2.904]};
 const a=scoreV2("MARKET",m);check(a.score===13.75&&a.coverage===100,"baseline market");
 check(scoreV2("MARKET",{...m,hyDelta:null}).coverage===85,"missing credit");
 check(scoreV2("MARKET",{...m,breadthCount:35}).score===null,"breadth min");
 check(scoreV2("MARKET",{...m,capexRevisions:[0,0,0,null]}).coverage===90,"missing capex");
 const s={rs20:8,rsSector:6,rsAcceleration:4,above21:true,above50:true,above200:true,higherLow:true,volRatio:1.5,revGrowth:35,revAcceleration:6,marginChange:3,fcfMargin:7,currentRatio:2,psChange90:-30,psChange30:4,risk:"PASS",marketScore:60};
 check(scoreV2("STOCK",s).score===100,"max stock");
 check(scoreV2("STOCK",{...s,psChange90:null}).coverage===90,"missing multiple");
 check(scoreV2("STOCK",{...s,risk:"FAIL"}).label==="RISK_BLOCK","risk");
 check(scoreV2("STOCK",{...s,risk:"UNKNOWN"}).label==="WATCH_GATES_PENDING","unknown risk");
 check(scoreV2("STOCK",{...s,marketScore:13.75}).label==="WATCH_GATES_PENDING","market gate");
 check(scoreV2("STOCK",{...s,higherLow:null}).coverage===85,"missing technical");
 check(scoreV2("STOCK",{...s,revGrowth:-1}).items[6][2]===5,"no compression for deteriorating revenue");
 check(scoreV2("STOCK",{}).coverage===0&&scoreV2("STOCK",{}).upper===100,"missing not zero");
 return n;
}

export {scoreV2,selfTest};
if (typeof process !== 'undefined' && process.argv[1]?.endsWith('free_data_v2.mjs')) console.log('Self-tests passed:',selfTest());
