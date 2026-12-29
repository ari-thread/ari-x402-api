import type { Refrigerant } from "./data";

export const ATM_PSI = 14.695948775513;
const r2 = (x: number) => Math.round(x * 100) / 100;

/** Linear interpolation of ys over xs (xs strictly ascending) at x. */
function interp(xs: number[], ys: number[], x: number): number {
  const n = xs.length;
  if (x <= xs[0]) return ys[0];
  if (x >= xs[n - 1]) return ys[n - 1];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= x) lo = mid; else hi = mid;
  }
  const t = (x - xs[lo]) / (xs[hi] - xs[lo]);
  return ys[lo] + t * (ys[hi] - ys[lo]);
}

export class OutOfRange extends Error {}

const f2c = (f: number) => r2(((f - 32) * 5) / 9);

export function pressureAtTemp(r: Refrigerant, tempF: number) {
  if (!Number.isFinite(tempF)) throw new OutOfRange("temp_f must be a number");
  if (tempF < r.temp_f_min || tempF > r.temp_f_max) {
    throw new OutOfRange(`temp_f out of range for ${r.id}: ${r.temp_f_min} to ${r.temp_f_max} degF`);
  }
  const bubble = interp(r.temp_f, r.bubble_psig, tempF);
  const out: Record<string, unknown> = {
    refrigerant: r.id,
    input: { temp_f: tempF },
    temp_f: tempF,
    temp_c: f2c(tempF),
  };
  if (r.blend && r.dew_psig) {
    const dew = interp(r.temp_f, r.dew_psig, tempF);
    out.bubble_psig = r2(bubble);
    out.dew_psig = r2(dew);
    out.bubble_psia = r2(bubble + ATM_PSI);
    out.dew_psia = r2(dew + ATM_PSI);
    out.note = "Blend: bubble = saturated liquid (use for subcooling), dew = saturated vapor (use for superheat).";
  } else {
    out.psig = r2(bubble);
    out.psia = r2(bubble + ATM_PSI);
  }
  return out;
}

export function tempAtPressure(r: Refrigerant, psig: number) {
  if (!Number.isFinite(psig)) throw new OutOfRange("psig must be a number");
  const check = (arr: number[], label: string) => {
    if (psig < arr[0] || psig > arr[arr.length - 1]) {
      throw new OutOfRange(`psig out of range for ${r.id}${label}: ${r2(arr[0])} to ${r2(arr[arr.length - 1])} psig`);
    }
  };
  check(r.bubble_psig, r.blend ? " (bubble)" : "");
  const bubbleT = interp(r.bubble_psig, r.temp_f, psig);
  const out: Record<string, unknown> = {
    refrigerant: r.id,
    input: { psig },
    psig,
    psia: r2(psig + ATM_PSI),
  };
  if (r.blend && r.dew_psig) {
    check(r.dew_psig, " (dew)");
    const dewT = interp(r.dew_psig, r.temp_f, psig);
    out.bubble_temp_f = r2(bubbleT);
    out.dew_temp_f = r2(dewT);
    out.bubble_temp_c = f2c(bubbleT);
    out.dew_temp_c = f2c(dewT);
    out.glide_f = r2(dewT - bubbleT);
    out.note = "Blend: bubble temperature for subcooling, dew temperature for superheat.";
  } else {
    out.sat_temp_f = r2(bubbleT);
    out.sat_temp_c = f2c(bubbleT);
  }
  return out;
}

export function summary(r: Refrigerant) {
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    composition: r.composition,
    ashrae34_safety_class: r.safety,
    gwp100: r.gwp,
    gwp_source: r.gwp_source,
    blend: r.blend,
    temp_f_range: [r.temp_f_min, r.temp_f_max],
    critical_temp_f: r.critical_temp_f,
    aliases: r.aliases,
    pt_endpoint: `/v1/refrigerants/${encodeURIComponent(r.id)}/pt`,
  };
}
