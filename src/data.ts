import refrigerantsJson from "./data/refrigerants.json";
import epa608Json from "./data/epa608.json";

export interface Refrigerant {
  id: string;
  name: string;
  kind: string;
  composition: string;
  safety: string;
  gwp: number;
  gwp_source: string;
  aliases: string[];
  blend: boolean;
  temp_f_min: number;
  temp_f_max: number;
  critical_temp_f: number;
  temp_f: number[];
  bubble_psig: number[];
  dew_psig?: number[];
}

export interface Question {
  id: string;
  section: "core" | "type1" | "type2" | "type3";
  topic: string;
  isA2L: boolean;
  supplemental: boolean;
  question: string;
  choices: string[];
  answerIndex: number;
  explanation: string;
  citation: string;
}

export const refrigerantData = refrigerantsJson as unknown as {
  generated_with: string;
  refrigerants: Refrigerant[];
};
export const questions = epa608Json as unknown as Question[];

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

export function findRefrigerant(id: string): Refrigerant | undefined {
  const n = norm(id);
  return refrigerantData.refrigerants.find(
    (r) => norm(r.id) === n || r.aliases.some((a) => norm(a) === n),
  );
}
