#!/usr/bin/env python3
"""Generate saturation pressure-temperature tables with CoolProp 8.x.

Output: src/data/refrigerants.json (bundled into the Worker).
Pressures are stored as psig (gauge, relative to standard atmosphere 14.6959 psi),
temperatures in degrees F. Step: 1 degF. Values rounded to 0.01 psi.
"""
import json, math
import CoolProp
from CoolProp.CoolProp import PropsSI

PSI = 6894.757293168  # Pa per psi
ATM_PSI = 14.695948775513  # standard atmosphere in psi

def f2k(f): return (f - 32.0) / 1.8 + 273.15
def k2f(k): return (k - 273.15) * 1.8 + 32.0
def pa2psig(p): return p / PSI - ATM_PSI

EPA_GWP = "EPA Technology Transitions GWP reference table (40 CFR 84.64), https://www.epa.gov/hfcs/technology-transitions-gwp-reference-table"

# Safety classes: ASHRAE Standard 34.
REFS = [
  # id, name, coolprop fluid, kind, composition, safety, gwp, gwp_source, aliases
  dict(id="R-22", name="Chlorodifluoromethane", fluid="R22", kind="pure", composition="CHClF2 (HCFC)", safety="A1", gwp=1810, gwp_source="IPCC AR4 (2007) 100-yr; ozone-depleting HCFC, not in the EPA HFC table", aliases=["R22","HCFC-22"]),
  dict(id="R-12", name="Dichlorodifluoromethane", fluid="R12", kind="pure", composition="CCl2F2 (CFC)", safety="A1", gwp=10900, gwp_source="IPCC AR4 (2007) 100-yr; ozone-depleting CFC", aliases=["R12","CFC-12"]),
  dict(id="R-134a", name="1,1,1,2-Tetrafluoroethane", fluid="R134a", kind="pure", composition="CH2FCF3 (HFC)", safety="A1", gwp=1430, gwp_source=EPA_GWP + " (HFC-134a, IPCC 2007)", aliases=["R134a","HFC-134a"]),
  dict(id="R-32", name="Difluoromethane", fluid="R32", kind="pure", composition="CH2F2 (HFC)", safety="A2L", gwp=675, gwp_source=EPA_GWP + " (HFC-32, IPCC 2007)", aliases=["R32","HFC-32"]),
  dict(id="R-1234yf", name="2,3,3,3-Tetrafluoropropene", fluid="R1234yf", kind="pure", composition="CF3CF=CH2 (HFO)", safety="A2L", gwp=1, gwp_source=EPA_GWP + " (HFO-1234yf, WMO 2022)", aliases=["R1234yf","HFO-1234yf"]),
  dict(id="R-1234ze(E)", name="trans-1,3,3,3-Tetrafluoropropene", fluid="R1234ze(E)", kind="pure", composition="trans-CHF=CHCF3 (HFO)", safety="A2L", gwp=1, gwp_source=EPA_GWP + " (HFO-1234ze(E), WMO 2022)", aliases=["R1234ze","R-1234ze","R1234ze(E)"]),
  dict(id="R-290", name="Propane", fluid="n-Propane", kind="pure", composition="C3H8 (HC)", safety="A3", gwp=3.3, gwp_source=EPA_GWP + " (R-290, IPCC 2007)", aliases=["R290","propane"]),
  dict(id="R-600a", name="Isobutane", fluid="IsoButane", kind="pure", composition="C4H10 (HC)", safety="A3", gwp=1, gwp_source=EPA_GWP + " (R-600a, WMO 2022)", aliases=["R600a","isobutane"]),
  dict(id="R-717", name="Ammonia", fluid="Ammonia", kind="pure", composition="NH3", safety="B2L", gwp=1, gwp_source=EPA_GWP + " (R-717, WMO 2022)", aliases=["R717","ammonia"]),
  dict(id="R-744", name="Carbon dioxide", fluid="CarbonDioxide", kind="pure", composition="CO2", safety="A1", gwp=1, gwp_source=EPA_GWP + " (R-744, IPCC 2007)", aliases=["R744","CO2","carbon-dioxide"]),
  dict(id="R-123", name="2,2-Dichloro-1,1,1-trifluoroethane", fluid="R123", kind="pure", composition="CHCl2CF3 (HCFC)", safety="B1", gwp=77, gwp_source="IPCC AR4 (2007) 100-yr; ozone-depleting HCFC", aliases=["R123","HCFC-123"]),
  dict(id="R-410A", name="R-410A", fluid="R410A", kind="near-azeotropic blend", composition="R-32/R-125 (50/50 wt%)", safety="A1", gwp=2088, gwp_source=EPA_GWP + " (R-410A, calculated)", aliases=["R410A"]),
  dict(id="R-404A", name="R-404A", fluid="R404A", kind="near-azeotropic blend", composition="R-125/R-143a/R-134a (44/52/4 wt%)", safety="A1", gwp=3922, gwp_source=EPA_GWP + " (R-404A, calculated)", aliases=["R404A"]),
  dict(id="R-507A", name="R-507A", fluid="R507A", kind="azeotropic blend", composition="R-125/R-143a (50/50 wt%)", safety="A1", gwp=3985, gwp_source=EPA_GWP + " (R-507A, calculated)", aliases=["R507A","R-507"]),
  dict(id="R-407C", name="R-407C", fluid="R407C", kind="zeotropic blend", composition="R-32/R-125/R-134a (23/25/52 wt%)", safety="A1", gwp=1774, gwp_source=EPA_GWP + " (R-407C, calculated)", aliases=["R407C"]),
  dict(id="R-454B", name="R-454B", fluid=None, kind="zeotropic blend", composition="R-32/R-1234yf (68.9/31.1 wt%)", safety="A2L", gwp=465, gwp_source=EPA_GWP + " (R-454B, calculated)", aliases=["R454B"]),
]

def r454b_state():
    AS = CoolProp.AbstractState("HEOS", "R32&R1234yf")
    m32, myf = 0.689, 0.311
    M32 = PropsSI("M", "R32"); Myf = PropsSI("M", "R1234yf")
    x32 = (m32 / M32) / (m32 / M32 + myf / Myf)
    AS.set_mole_fractions([x32, 1 - x32])
    return AS

def build(r):
    blend = r["fluid"] is None or r["kind"] != "pure"
    if r["fluid"] is None:
        AS = r454b_state()
        def sat(T, q):
            # Fresh state per call: reusing one AbstractState makes the solver fail at some temperatures.
            S = r454b_state()
            S.update(CoolProp.QT_INPUTS, q, T)
            return S.p()
        # critical point of a mixture is not a single CoolProp Tcrit here; find max T where saturation exists
        tcrit = None
        T = f2k(100.0)
        while True:
            try:
                sat(T + 0.5, 0); T += 0.5
            except Exception:
                break
        tcrit = AS.T_critical()
        tmin = f2k(-60)
    else:
        fl = r["fluid"]
        def sat(T, q):
            return PropsSI("P", "T", T, "Q", q, fl)
        tcrit = PropsSI("Tcrit", fl)
        tmin = PropsSI("Tmin", fl)
        if fl == "CarbonDioxide":
            tmin = max(tmin, PropsSI("Ttriple", fl))
    t_lo = max(-60.0, math.ceil(k2f(tmin)) + 1)
    if r["id"] == "R-744":
        t_lo = -69.0  # just above the triple point (-69.8 F)
    t_hi = min(150.0, math.floor(k2f(tcrit)) - 2)
    if r["id"] == "R-454B":
        t_hi = 133.0  # CoolProp mixture solver fails at some points above ~133 F
    temps = []
    t = float(t_lo)
    while t <= t_hi + 1e-9:
        temps.append(round(t, 1)); t += 1.0
    bubble, dew = [], []
    for tf in temps:
        T = f2k(tf)
        bubble.append(round(pa2psig(sat(T, 0)), 2))
        dew.append(round(pa2psig(sat(T, 1)), 2))
    out = {k: r[k] for k in ("id", "name", "kind", "composition", "safety", "gwp", "gwp_source", "aliases")}
    out["blend"] = blend and r["kind"] != "pure"
    out["temp_f_min"] = temps[0]
    out["temp_f_max"] = temps[-1]
    out["critical_temp_f"] = round(k2f(tcrit), 1)
    out["temp_f"] = temps
    out["bubble_psig"] = bubble
    if out["blend"]:
        out["dew_psig"] = dew
    return out

data = {
  "generated_with": f"CoolProp {CoolProp.__version__}",
  "pressure_unit": "psig (gauge; psia = psig + 14.6959)",
  "temperature_unit": "degF",
  "step_f": 1.0,
  "refrigerants": [build(r) for r in REFS],
}
import os
os.makedirs("src/data", exist_ok=True)
with open("src/data/refrigerants.json", "w") as fh:
    json.dump(data, fh, separators=(",", ":"))
for r in data["refrigerants"]:
    i = r["temp_f"].index(40.0) if 40.0 in r["temp_f"] else None
    print(r["id"], r["temp_f_min"], r["temp_f_max"], "crit", r["critical_temp_f"], "blend", r["blend"],
          "@40F", r["bubble_psig"][i] if i is not None else None, (r.get("dew_psig") or [None]*(i or 0)+[None])[i] if i is not None else None)
print(os.path.getsize("src/data/refrigerants.json"))
