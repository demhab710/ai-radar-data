/** Manual SEC public API download. Node >=20. No auth token, no Sheets writes.
 * Usage: SEC_USER_AGENT="Your research identity real-contact-email" node radar_engines/sec_fetch.mjs 1596532
 * User supplies a truthful contact in their environment; never commit it.
 * One issuer per invocation; do not launch parallel instances. Respect aggregate SEC fair access.
 */
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
const raw=process.argv[2]??'';
const ua=process.env.SEC_USER_AGENT??'';
if(!/^\d{1,10}$/.test(raw)||Number(raw)===0)throw Error('Supply reviewed numeric CIK');
if(!/^[^\r\n]{3,200}$/.test(ua)||!/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(ua)||/example\.(com|org|net)/i.test(ua))throw Error('Configure truthful SEC_USER_AGENT with real contact email locally; never commit it');
const cik=raw.padStart(10,'0');
const out=resolve(process.argv[3]??'sec_downloads');
await mkdir(out,{recursive:true});
const urls={submissions:'https://data.sec.gov/submissions/CIK'+cik+'.json',companyfacts:'https://data.sec.gov/api/xbrl/companyfacts/CIK'+cik+'.json'};
const manifest={cik,retrievedAt:new Date().toISOString(),files:[],status:'RAW_REVIEW_REQUIRED'};
for(const [key,url] of Object.entries(urls)){
 const res=await fetch(url,{headers:{'User-Agent':ua,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(30000)});
 if(!res.ok)throw Error('SEC '+res.status+'; stop. Do not bypass throttling or retry access denial automatically.');
 const bytes=Buffer.from(await res.arrayBuffer());
 const data=JSON.parse(bytes.toString('utf8'));
 if(Number(data.cik)!==Number(cik))throw Error('Returned CIK mismatch');
 const file=cik+'-'+key+'-'+manifest.retrievedAt.replace(/[:.]/g,'-')+'.json';
 await writeFile(join(out,file),bytes,{flag:'wx'});
 manifest.files.push({url,file,sha256:createHash('sha256').update(bytes).digest('hex')});
 await sleep(1100);
}
const mf=cik+'-manifest-'+manifest.retrievedAt.replace(/[:.]/g,'-')+'.json';
await writeFile(join(out,mf),JSON.stringify(manifest,null,2),{flag:'wx'});
console.log(JSON.stringify({cik,status:manifest.status,manifest:mf}));
