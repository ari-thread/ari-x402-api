# Field Data API (x402)

Pay-per-request public data and technical reference API on Cloudflare Workers, using **x402 v2** (`exact` scheme, USDC on Base `eip155:8453`). No accounts or API keys required.

Live endpoint: `https://api.608fieldprep.com`

## Discovery & Documentation

- `GET /` — Service index and endpoint directory
- `GET /health` — Health check and dataset counts
- `GET /llms.txt` — Agent-readable documentation
- `GET /openapi.json` — OpenAPI 3.1 specification with structured `x-payment-info`
- `GET /v1/sources` — Data sources, licenses, and disclaimers

## Paid Endpoints

All paid endpoints return HTTP `402 Payment Required` with a `PAYMENT-REQUIRED` header when called without payment. Free `/sample` endpoints exist for every dataset. Bad parameters or upstream failures on paid requests return `400` / `404` / `503` without settlement.

### General Public Data

| Endpoint | Price | Notes |
|---|---:|---|
| `GET /v1/tfr/active?state=&type=` | $0.003 | Active FAA Temporary Flight Restrictions from hourly D1 snapshots. Not for flight planning. |
| `GET /v1/tfr/{notam_id}` | $0.003 | Single FAA TFR and observed version history (use `-` or `_`, e.g. `6-5418`). |
| `GET /v1/tfr/history?state=&type=&from=&to=&limit=` | $0.005 | Observed FAA TFR history (including expired TFRs) since snapshot collection began. |
| `GET /v1/tides?station=\|lat=&lon=&date=&days=1..7` | $0.002 | NOAA CO-OPS high/low tide predictions (feet, MLLW, local time; 3,502 US stations). Not for navigation. |
| `GET /v1/us/business-days?op=count\|add\|check\|holidays` | $0.002 | US federal holidays & business days (OPM rules, weekend-observed dates, 2021–2030). |
| `GET /v1/aviation/metar?ids=KDEN,KJFK&taf=false` | $0.002 | Decoded METAR & optional TAF for 1–10 ICAO IDs (10-min cache). Not for flight planning. |

### Technical Reference & Study Datasets

| Endpoint | Price | Notes |
|---|---:|---|
| `GET /v1/refrigerants/{id}/pt?temp_f=\|psig=` | $0.005 | Saturation PT lookup for 16 refrigerants (CoolProp HEOS). |
| `GET /v1/epa608/questions?type=&n=1..10` | $0.05/q | EPA Section 608 practice questions (141). |
| `GET /v1/epa609/questions?type=&n=1..10` | $0.05/q | EPA Section 609 MVAC practice questions (105). |
| `GET /v1/part107/questions?type=&n=1..10` | $0.05/q | FAA Part 107 remote pilot practice questions (200). |
| `GET /v1/civics128/questions?section=&star=&n=1..10` | $0.05/q | Official USCIS 2025 Civics questions (128, spoken open-ended, no multiple choice). |
| `GET /v1/civics128/question?number=1..128` | $0.005 | Single official USCIS 2025 Civics question. |
| `GET /v1/civics128/answer-check?number=&answer=` | $0.005 | Normalized text comparison against official listed answers (not grading; officer decides). |
| `GET /v1/civics128/rules?topic=&filing_date=` | $0.005 | Quoted USCIS Policy Manual rules (not legal advice; does not decide eligibility). |
| `GET /v1/radiotech/questions?subelement=&group=&n=1..10` | $0.05/q | Official NCVEC 2026–2030 Technician Class ham radio pool (409). |
| `GET /v1/radiotech/band-privileges?freq_mhz=` | $0.005 | FCC Technician Class band privileges (47 CFR Part 97, Region 2). |
| `GET /v1/radiotech/rf-calc?op=wavelength\|dipole\|ohms\|db` | $0.005 | Amateur radio RF calculator. |
| `GET /v1/navrules/questions?section=&waters=&origin=&n=1..10` | $0.05/q | USCG Navigation Rules questions (209). Exam study only, never for navigation. |
| `GET /v1/navrules/reference?topic=` | $0.005 | USCG Navigation Rules study tables. Exam study only, never for navigation. |
| `GET /v1/grol/questions?element=&section=&n=1..10` | $0.05/q | Official FCC GROL Element 1 & 3 pools (744). |
| `GET /v1/grol/question?id=` | $0.005 | Single official FCC GROL question by ID. |
| `GET /v1/grol/structure` | $0.005 | FCC GROL & MROP exam structure and pass marks. |
| `GET /v1/grol/formula?id=xl\|xc\|resonance\|db-power\|db-voltage\|swr\|ohm` | $0.005 | FCC GROL electronics formula calculator. |

## Development & Testing

```bash
npm test
npm run deploy
```
