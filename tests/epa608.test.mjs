
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
const { default: app } = await import(pathToFileURL(process.env.X402_TEST_BUNDLE).href);

const calls = [];
globalThis.fetch = async (input, init) => {
  const url = String(input instanceof Request ? input.url : input);
  const body = init?.body ? JSON.parse(init.body) : null;
  calls.push({url, body});
  let data;
  if (url.endsWith("/supported")) data = {kinds:[{x402Version:2,scheme:"exact",network:"eip155:8453",extra:{name:"USD Coin",version:"2"}}],extensions:["bazaar"],signers:{}};
  else if (url.endsWith("/verify")) data = {isValid:true,payer:"0x1111111111111111111111111111111111111111"};
  else if (url.endsWith("/settle")) {
    assert.equal(body.paymentPayload.payload.authorization.value, body.paymentRequirements.amount);
    data = {success:true,transaction:"0xmock",network:"eip155:8453",payer:"0x1111111111111111111111111111111111111111"};
  } else throw new Error("unexpected fetch "+url);
  return new Response(JSON.stringify(data),{headers:{"content-type":"application/json"}});
};
const env = {PAY_TO:"0xd6B8E80A812C656E80324cE1dEB748BbC6f19704",FACILITATOR_URL:"https://facilitator.test",NETWORK:"eip155:8453"};
const req = (p, headers={}, method="GET") => app.fetch(new Request("https://api.608fieldprep.com"+p,{method,headers}),env);
const dec = h => JSON.parse(Buffer.from(h,"base64").toString());
const pay = pr => ({"PAYMENT-SIGNATURE":Buffer.from(JSON.stringify({
 x402Version:2,resource:pr.resource,accepted:pr.accepts[0],extensions:pr.extensions,
 payload:{signature:"0x00",authorization:{from:"0x1111111111111111111111111111111111111111",to:env.PAY_TO,value:pr.accepts[0].amount,validAfter:"0",validBefore:String(Math.floor(Date.now()/1000)+300),nonce:"0x"+"11".repeat(32)}}
})).toString("base64")});
const settlements=()=>calls.filter(c=>c.url.endsWith("/settle"));

let one;
for (const n of [undefined,1,2,3,4,5,6,7,8,9,10]) {
 const count=n??5;
 const p="/v1/epa608/questions"+(n===undefined?"":"?n="+n);
 const r=await req(p);
 assert.equal(r.status,402,await r.clone().text());
 const pr=dec(r.headers.get("payment-required"));
 assert.equal(pr.accepts[0].amount,String(count*50000));
 const b=await r.json();
 assert.equal(b.price,"$"+(count*5/100).toFixed(2));
 assert.equal(pr.extensions.bazaar.schema.properties.input.properties.queryParams.properties.n.maximum,10);
 if(n===1) one=pr;
 const before=settlements().length;
 const paid=await req(p,pay(pr));
 assert.equal(paid.status,200,await paid.clone().text());
 const data=await paid.json();
 assert.equal(data.count,count);
 assert.equal(data.questions.length,count);
 assert.equal(settlements().length,before+1);
 assert.equal(settlements().at(-1).body.paymentRequirements.amount,String(count*50000));
}
let before=settlements().length;
const mismatch=await req("/v1/epa608/questions?n=10",pay(one));
assert.equal(mismatch.status,402);
const old=structuredClone(one); old.accepts[0].amount="10000";
assert.equal((await req("/v1/epa608/questions?n=1",pay(old))).status,402);

const bad=[
 "11","25","0","-1","abc","1.5","","1&n=10","1&n=1","Infinity","NaN","0x2","1e1","%201","+1"
].map(n=>"/v1/epa608/questions?n="+n);
bad.push("/v1/epa608/questions?type=bad","/v1/epa608/questions?type=constructor","/v1/epa608/questions?type=__proto__",
"/v1/epa608/questions/?n=11","/v1/epa608/%71uestions?n=11",
"/v1/refrigerants/R-410A/pt","/v1/refrigerants/R-410A/pt?temp_f=9999","/v1/refrigerants/R-410A/pt?temp_f=40&psig=1");
for(const p of bad){
 const a=await req(p);
 const b=await req(p,pay(one));
 assert.equal(a.status,402,p+" unpaid should challenge 402: "+await a.clone().text());
 assert.equal(b.status,400,p+" paid should reject 400 without charge: "+await b.clone().text());
}
assert.equal(settlements().length,before);
for(const p of ["/v1/epa608/questions/?n=10","/v1/epa608/%71uestions?n=10"]){
 const r=await req(p);
 assert.equal(r.status,402,p);
 assert.equal(dec(r.headers.get("payment-required")).accepts[0].amount,"500000");
}
const pt=await req("/v1/refrigerants/R-410A/pt?temp_f=40");
assert.equal(pt.status,402);
assert.equal(dec(pt.headers.get("payment-required")).accepts[0].amount,"5000");
for(const p of ["/","/health","/llms.txt","/openapi.json","/v1/refrigerants","/v1/refrigerants/R-410A","/v1/refrigerants/R-410A/sample","/v1/epa608/sample","/v1/sources"]){
 const r=await req(p); assert.equal(r.status,200,p);
}
console.log("All local tests passed; mocked settlements:",settlements().length);
