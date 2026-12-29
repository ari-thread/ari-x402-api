# Ari Refrigerant & Exam Data API

A small pay-per-call HTTP API for AI agents. It sells refrigerant pressure-temperature lookups for $0.005 per call and EPA Section 608, EPA Section 609 (motor vehicle air conditioning) and FAA Part 107 (drone pilot) practice questions for $0.05 per question returned, paid with [x402](https://x402.org) (USDC on Base). No accounts, no API keys.

- **Live:** https://api.608fieldprep.com
- **Docs for agents:** https://api.608fieldprep.com/llms.txt and https://api.608fieldprep.com/openapi.json
- **Payments:** x402 v2, `exact` scheme, USDC on Base (`eip155:8453`), paid to `0xd6B8E80A812C656E80324cE1dEB748BbC6f19704`
- **Facilitator:** [PayAI](https://facilitator.payai.network) (Base mainnet, no API key)
- **Hosting:** Cloudflare Workers

## Endpoints

| Endpoint | Price | What it returns |
| --- | --- | --- |
| `GET /` | free | Index of endpoints and prices |
| `GET /health` | free | Health check |
| `GET /llms.txt` | free | Agent-readable documentation |
| `GET /openapi.json` | free | OpenAPI 3.1 description |
| `GET /v1/refrigerants` | free | All refrigerants with composition, ASHRAE 34 safety class, GWP and valid range |
| `GET /v1/refrigerants/{id}` | free | Metadata for one refrigerant |
| `GET /v1/refrigerants/{id}/sample` | free | Sample PT lookup at 40 °F |
| `GET /v1/epa608/sample` | free | 2 sample questions with answers |
| `GET /v1/epa609/sample` | free | 2 sample EPA 609 questions with answers and section counts |
| `GET /v1/part107/sample` | free | 2 sample FAA Part 107 questions with answers and section counts |
| `GET /v1/sources` | free | Data sources |
| `GET /v1/refrigerants/{id}/pt?temp_f=` | $0.005 | Saturation pressure (psig and psia) at a temperature in °F |
| `GET /v1/refrigerants/{id}/pt?psig=` | $0.005 | Saturation temperature at a gauge pressure |
| `GET /v1/epa608/questions?type=core\|1\|2\|3\|all&n=1..10&seed=&supplemental=` | $0.05 per question | Practice questions with choices, answer, explanation and citation |
| `GET /v1/epa609/questions?type=...&n=1..10&seed=` | $0.05 per question | EPA 609 (MVAC) practice questions with choices, answer, explanation and citation |
| `GET /v1/part107/questions?type=...&n=1..10&seed=` | $0.05 per question | FAA Part 107 practice questions with choices, answer, explanation and citation |

EPA 608, EPA 609 and FAA Part 107 questions cost $0.05 per question returned. `n` must be an integer from 1 to 10: 1 question costs $0.05, the default 5 questions cost $0.25, and the maximum of 10 costs $0.50. The price is calculated for each request and shown in its HTTP 402 response.

All three question endpoints accept an optional `type` filter (default `all`) and an optional `seed` for repeatable selection:

- EPA 608: `core`, `1`, `2`, `3`, `all`
- EPA 609: `cert`, `equipment`, `refrigerants`, `service`, `sales`, `safety`, `all`
- FAA Part 107: `regulations`, `overpeople`, `recurrent`, `remoteid`, `airspace`, `weather`, `loading`, `operations`, `all`

If a filtered section contains fewer questions than requested, only the available questions are returned and charged. The HTTP 402 response shows the actual price.

Give exactly one of `temp_f` or `psig`. Blends (R-410A, R-404A, R-407C, R-454B, R-507A) return bubble (saturated liquid, for subcooling) and dew (saturated vapor, for superheat) values. Refrigerant ids accept aliases such as `R410A`, `propane` or `CO2`.

Refrigerants: R-22, R-12, R-134a, R-32, R-1234yf, R-1234ze(E), R-290, R-600a, R-717, R-744, R-123, R-410A, R-404A, R-507A, R-407C, R-454B.

Bad or out-of-range parameters return HTTP 400 before payment and are not charged.

## Example

```bash
# 1. Unpaid request -> 402 with a PAYMENT-REQUIRED header
curl -i "https://api.608fieldprep.com/v1/refrigerants/R-410A/pt?temp_f=40"

# 2. Pay with any x402 client, e.g. @x402/fetch, and retry with PAYMENT-SIGNATURE
```

Response for R-410A at 40 °F:

```json
{
  "refrigerant": "R-410A",
  "temp_f": 40,
  "bubble_psig": 118.79,
  "dew_psig": 118.36,
  "bubble_psia": 133.49,
  "dew_psia": 133.06
}
```

## Data sources

- **Saturation pressures:** [CoolProp](http://www.coolprop.org/) 8.2.0 (MIT license), reference equations of state. Tables are generated offline at 1 °F steps (`scripts/gen_pt.py`) and linearly interpolated at request time. R-454B is modeled as the CoolProp mixture R-32/R-1234yf 68.9/31.1 wt%; its table stops at 133 °F because the CoolProp mixture solver fails at some higher temperatures.
- **Safety classes:** ASHRAE Standard 34.
- **GWP (100-year):** [EPA Technology Transitions GWP reference table](https://www.epa.gov/hfcs/technology-transitions-gwp-reference-table) (40 CFR 84.64), which uses IPCC AR4 (2007) and WMO 2022 values and calculated blend values. R-22, R-12 and R-123 are ozone-depleting and not in that table; their values are IPCC AR4.
- **EPA 609 questions:** 105 original MVAC practice questions written for [609 Field Prep](https://608fieldprep.com/609/), each with an explanation and citation. Not from an EPA or certification program test bank.
- **FAA Part 107 questions:** 200 original practice questions written for [Part 107 Field Prep](https://part107-prep-28h.pages.dev), each with an explanation and citation. Not from the FAA knowledge test. Not affiliated with the FAA.
- **EPA 608 questions:** 141 original practice questions written for [608 Field Prep](https://608fieldprep.com), each with an explanation and citation. Not from the EPA test bank.

Data is for reference. Check manufacturer PT charts for critical work.

## Develop

```bash
npm install
npx wrangler dev          # local
npx wrangler deploy       # deploy
python scripts/gen_pt.py  # regenerate PT tables (needs CoolProp)
node scripts/gen_questions.mjs  # regenerate EPA 609 and Part 107 questions
npm test                  # type-check and run tests with a mocked facilitator
```

By default, `scripts/gen_questions.mjs` reads the sibling repositories `../epa608_prep/609/questions.js` and `../part107_prep/questions.js`. Use `--epa609 <path>` and `--part107 <path>` to specify other locations. The generated JSON is committed, so the Worker can be deployed without those repositories. Tests use the esbuild installation bundled with local or global Wrangler; set `ESBUILD` to use another esbuild executable.

## Discovery

All paid routes declare the x402 Bazaar discovery extension. They are listed in the PayAI Bazaar (`https://facilitator.payai.network/discovery/resources`).

## License

MIT
