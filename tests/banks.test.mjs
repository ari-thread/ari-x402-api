
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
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


const load = (name) => JSON.parse(fs.readFileSync(fileURLToPath(new URL("../src/data/" + name + ".json", import.meta.url)), "utf8"));
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const cases = [
  { slug:"epa609", size:105, sections:["cert","equipment","refrigerants","service","sales","safety"] },
  { slug:"part107", size:200, sections:["regulations","overpeople","recurrent","remoteid","airspace","weather","loading","operations"] },
];
const allData = Object.fromEntries(cases.map(c => [c.slug, load(c.slug)]));

async function challenge(p, count) {
  const r = await req(p);
  assert.equal(r.status, 402, p + " " + await r.clone().text());
  const pr = dec(r.headers.get("payment-required"));
  assert.equal(pr.x402Version, 2);
  assert.equal(pr.accepts.length, 1);
  const a = pr.accepts[0];
  assert.equal(a.scheme, "exact");
  assert.equal(a.network, "eip155:8453");
  assert.equal(a.asset.toLowerCase(), USDC.toLowerCase());
  assert.equal(a.payTo.toLowerCase(), env.PAY_TO.toLowerCase());
  assert.equal(a.amount, String(count * 50000), p);
  const body = await r.json();
  assert.equal(body.error, "payment_required");
  assert.equal(body.price, "$" + (count * 5 / 100).toFixed(2), p);
  assert.equal(body.price_per_question, "$0.05");
  assert.equal(body.questions, undefined);
  return { pr, body };
}

async function paidCall(c, p, count) {
  const { pr } = await challenge(p, count);
  const before = settlements().length;
  const r = await req(p, pay(pr));
  assert.equal(r.status, 200, p + " " + await r.clone().text());
  const data = await r.json();
  assert.equal(settlements().length, before + 1);
  assert.equal(settlements().at(-1).body.paymentRequirements.amount, String(count * 50000));
  assert.deepEqual(Object.keys(data), ["type","count","pool_size","questions","note"]);
  assert.equal(data.count, count);
  assert.equal(data.questions.length, count);
  assert.equal(new Set(data.questions.map(q => q.id)).size, count, "duplicate questions");
  for (const q of data.questions) {
    const original = allData[c.slug].find(item => item.id === q.id);
    assert.ok(original, "question not in " + c.slug + ": " + q.id);
    assert.deepEqual(q, { ...original, answer: original.choices[original.answerIndex] });
  }
  return data;
}

const samples = load("question-samples");
for (const c of cases) {
  const bank = allData[c.slug];
  const base = "/v1/" + c.slug + "/questions";
  assert.equal(bank.length, c.size);
  assert.equal(new Set(bank.map(q => q.id)).size, c.size);
  assert.deepEqual([...new Set(bank.map(q => q.section))].sort(), [...c.sections].sort());
  for (const q of bank) {
    assert.deepEqual(Object.keys(q), ["id","section","topic","question","choices","answerIndex","explanation","citation"]);
    assert.ok(Number.isInteger(q.answerIndex) && q.choices[q.answerIndex]);
  }

  // Optional comparison when the source study app is checked out beside this repository.
  const { createRequire } = await import("node:module");
  const sibling = fileURLToPath(new URL(c.slug === "epa609" ? "../../epa608_prep/609/questions.js" : "../../part107_prep/questions.js", import.meta.url));
  if (fs.existsSync(sibling)) {
    const source = createRequire(import.meta.url)(sibling);
    assert.deepEqual(bank, source.map(({ free, ...q }) => q));
    for (const id of samples[c.slug]) assert.equal(source.find(q => q.id === id).free, true);
  }

  const initial = await challenge(base, 5);
  assert.equal(initial.body.free_sample, "/v1/" + c.slug + "/sample");
  const discovery = initial.pr.extensions.bazaar;
  assert.ok(discovery, "Bazaar metadata");
  const schema = discovery.schema.properties.input.properties.queryParams.properties;
  assert.deepEqual(schema.type.enum, [...c.sections,"all"]);
  assert.equal(schema.n.minimum, 1);
  assert.equal(schema.n.maximum, 10);
  assert.equal(schema.n.default, 5);
  assert.ok(schema.seed);
  assert.equal(new URL(initial.pr.resource.url).pathname, base);
  assert.ok(initial.pr.resource.serviceName.length <= 32);
  assert.ok(initial.pr.resource.tags.length <= 5);

  await paidCall(c, base, 5);
  for (let n = 1; n <= 10; n++) await paidCall(c, base + "?n=" + n, n);
  await paidCall(c, base + "?type=all&n=3", 3);

  for (const section of c.sections) {
    const pool = bank.filter(q => q.section === section);
    const count = Math.min(10, pool.length);
    const data = await paidCall(c, base + "?type=" + section + "&n=10", count);
    assert.equal(data.type, section);
    assert.equal(data.pool_size, pool.length);
    assert.ok(data.questions.every(q => q.section === section));
  }
  const upper = await paidCall(c, base + "?type=" + c.sections[0].toUpperCase() + "&n=1", 1);
  assert.equal(upper.type, c.sections[0]);

  const seeded = base + "?n=5&seed=repeat";
  assert.deepEqual(await paidCall(c, seeded, 5), await paidCall(c, seeded, 5));

  const one = (await challenge(base + "?n=1", 1)).pr;
  let before = settlements().length;
  assert.equal((await req(base + "?n=10", pay(one))).status, 402);
  assert.equal(settlements().length, before);

  const bad = [
    "11","25","0","-1","abc","1.5","","1&n=10","1&n=1","Infinity","NaN","0x2","1e1","%201","+1"
  ].map(n => base + "?n=" + n);
  for (const type of ["bad","core","constructor","__proto__","toString"]) bad.push(base + "?type=" + type);
  bad.push(base + "/?n=11", "/v1/" + c.slug + "/%71uestions?n=11", base + "?type=bad&n=11");
  before = calls.length;
  for (const p of bad) {
    for (const headers of [{}, pay(one)]) {
      const r = await req(p, headers);
      assert.equal(r.status, 400, p + " " + await r.clone().text());
      assert.equal((await r.json()).error, "bad_request");
    }
  }
  assert.equal(calls.length, before, "invalid requests must not contact the facilitator");

  for (const p of [base + "/?n=10", "/v1/" + c.slug + "/%71uestions?n=10"]) await challenge(p, 10);
  const head = await req(base, {}, "HEAD");
  assert.equal(head.status, 402, "HEAD must require payment");

  const sampleResponse = await req("/v1/" + c.slug + "/sample");
  assert.equal(sampleResponse.status, 200);
  const sample = await sampleResponse.json();
  assert.equal(sample.sample, true);
  assert.equal(sample.bank_size, c.size);
  assert.equal(sample.questions.length, 2);
  assert.deepEqual(sample.questions.map(q => q.id), samples[c.slug]);
  assert.deepEqual(sample.sections, Object.fromEntries(c.sections.map(s => [s, bank.filter(q => q.section === s).length])));
  assert.equal(sample.price, "$0.05");
}

const beforeDocs = settlements().length;
const index = await (await req("/")).json();
const llms = await (await req("/llms.txt")).text();
const openapi = await (await req("/openapi.json")).json();
const sources = await (await req("/v1/sources")).json();
const health = await (await req("/health")).json();
assert.equal(health.questions, 141);
for (const c of cases) {
  const questionsPath = "/v1/" + c.slug + "/questions";
  const samplePath = "/v1/" + c.slug + "/sample";
  assert.ok(Object.keys(index.endpoints.paid).some(k => k.startsWith("GET " + questionsPath + "?")));
  assert.ok(index.endpoints.free["GET " + samplePath]);
  assert.ok(llms.includes("https://api.608fieldprep.com" + questionsPath));
  assert.ok(llms.includes("https://api.608fieldprep.com" + samplePath));
  for (const section of c.sections) assert.ok(llms.includes(section));
  const operation = openapi.paths[questionsPath].get;
  assert.equal(operation["x-payment-info"].price, "$0.05");
  assert.equal(operation["x-payment-info"].defaultPrice, "$0.25");
  assert.equal(operation["x-payment-info"].maxPrice, "$0.50");
  assert.deepEqual(operation.parameters.find(p => p.name === "type").schema.enum, [...c.sections,"all"]);
  assert.ok(openapi.paths[samplePath]);
  assert.equal(health[c.slug], c.size);
}
assert.ok(sources.sources.some(s => s.what === "EPA 609 questions"));
assert.ok(sources.sources.some(s => s.what === "FAA Part 107 questions"));
assert.equal(settlements().length, beforeDocs);
console.log("All EPA 609 and Part 107 tests passed; mocked settlements:", settlements().length);
