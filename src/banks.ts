import epa609Json from "./data/epa609.json";
import part107Json from "./data/part107.json";
import samples from "./data/question-samples.json";

export interface PracticeQuestion {
  id: string;
  section: string;
  topic: string;
  question: string;
  choices: string[];
  answerIndex: number;
  explanation: string;
  citation: string;
}

export interface Bank {
  slug: "epa609" | "part107";
  name: string;
  summary: string;
  sections: Record<string, string>;
  tags: string[];
  questions: PracticeQuestion[];
  sampleIds: string[];
  note: string;
}

export const banks: Bank[] = [
  {
    slug: "epa609",
    name: "EPA Section 609",
    summary: "EPA Section 609 motor vehicle air conditioning (MVAC) practice questions",
    sections: {
      cert: "Certification & scope",
      equipment: "Approved equipment",
      refrigerants: "Refrigerants & SNAP",
      service: "Recovery & handling",
      sales: "Sales & records",
      safety: "Safety",
    },
    tags: ["epa-609", "mvac", "automotive", "certification", "practice-questions"],
    questions: epa609Json,
    sampleIds: samples.epa609,
    note: "Original practice questions, not from an EPA or certification program test bank.",
  },
  {
    slug: "part107",
    name: "FAA Part 107",
    summary: "FAA Part 107 remote pilot (drone) practice questions",
    sections: {
      regulations: "Regulations",
      overpeople: "Operations over people and moving vehicles",
      recurrent: "Recurrent training",
      remoteid: "Remote ID",
      airspace: "Airspace & charts",
      weather: "Weather",
      loading: "Loading & performance",
      operations: "Operations & human factors",
    },
    tags: ["faa-part-107", "drones", "uas", "certification", "practice-questions"],
    questions: part107Json,
    sampleIds: samples.part107,
    note: "Original practice questions, not from the FAA knowledge test.",
  },
];

export function bankTypes(bank: Bank): string[] {
  return [...Object.keys(bank.sections), "all"];
}

export function bankSamples(bank: Bank): PracticeQuestion[] {
  return bank.sampleIds.map((id) => {
    const q = bank.questions.find((item) => item.id === id);
    if (!q) throw new Error(`Missing sample ${id} in ${bank.slug}`);
    return q;
  });
}
