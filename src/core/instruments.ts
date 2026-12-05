import type { Instrument, InstrumentFamily } from "./types";

/**
 * Colours are the validated 8-slot categorical order (colour-blind separation
 * checked in light and dark mode) assigned in catalogue order.
 *
 * Built-in instrument catalogue and how each maps onto YAMNet's AudioSet
 * ontology. YAMNet scores 521 classes per 0.975 s window; an instrument's
 * evidence is the strongest of its labels (see audio/instrument-scoring.ts).
 *
 * Labels are AudioSet display names exactly as YAMNet's class map spells them.
 * Generic labels ("Plucked string instrument", "Bowed string instrument", …)
 * are listed with a weight < 1 so they can support, but never by themselves
 * dominate, a specific instrument.
 */
export interface LabelWeight {
  label: string;
  weight: number;
}

export interface BuiltinInstrumentDef {
  id: string;
  name: string;
  family: InstrumentFamily;
  color: string;
  labels: LabelWeight[];
  /**
   * Lowest fundamental the instrument can physically produce (Hz), with a
   * little tolerance. Used as a prior: a confident pitch below this rules the
   * instrument out for that frame. Omitted for unpitched/very wide instruments.
   */
  minPitchHz?: number;
}

export const BUILTIN_INSTRUMENTS: BuiltinInstrumentDef[] = [
  {
    id: "flute",
    name: "Flute",
    family: "woodwind",
    color: "#338ced",
    minPitchHz: 240,
    labels: [
      { label: "Flute", weight: 1 },
      { label: "Wind instrument, woodwind instrument", weight: 0.5 },
    ],
  },
  {
    id: "piano",
    name: "Piano",
    family: "keyboard",
    color: "#e76624",
    labels: [
      { label: "Piano", weight: 1 },
      { label: "Electric piano", weight: 0.9 },
      { label: "Keyboard (musical)", weight: 0.7 },
      { label: "Harpsichord", weight: 0.5 },
    ],
  },
  {
    id: "violin",
    name: "Violin",
    family: "strings",
    color: "#00a888",
    minPitchHz: 188,
    labels: [
      { label: "Violin, fiddle", weight: 1 },
      { label: "Bowed string instrument", weight: 0.45 },
      { label: "String section", weight: 0.35 },
      { label: "Pizzicato", weight: 0.35 },
    ],
  },
  {
    id: "guitar",
    name: "Guitar",
    family: "strings",
    color: "#d28e05",
    minPitchHz: 78,
    labels: [
      { label: "Guitar", weight: 1 },
      { label: "Acoustic guitar", weight: 1 },
      { label: "Electric guitar", weight: 1 },
      { label: "Bass guitar", weight: 0.8 },
      { label: "Steel guitar, slide guitar", weight: 0.9 },
      { label: "Strum", weight: 0.9 },
      { label: "Tapping (guitar technique)", weight: 0.8 },
      { label: "Plucked string instrument", weight: 0.6 },
    ],
  },
  {
    id: "drums",
    name: "Drums",
    family: "percussion",
    color: "#e24d8b",
    labels: [
      { label: "Drum kit", weight: 1 },
      { label: "Drum", weight: 1 },
      { label: "Snare drum", weight: 1 },
      { label: "Bass drum", weight: 0.9 },
      { label: "Drum roll", weight: 0.9 },
      { label: "Rimshot", weight: 0.9 },
      { label: "Hi-hat", weight: 0.9 },
      { label: "Drum machine", weight: 0.9 },
      { label: "Cymbal", weight: 0.8 },
      { label: "Percussion", weight: 0.4 },
    ],
  },
  {
    id: "saxophone",
    name: "Saxophone",
    family: "woodwind",
    color: "#0aac23",
    minPitchHz: 100,
    labels: [
      { label: "Saxophone", weight: 1 },
      { label: "Wind instrument, woodwind instrument", weight: 0.4 },
    ],
  },
  {
    id: "trumpet",
    name: "Trumpet",
    family: "brass",
    color: "#9887ef",
    minPitchHz: 160,
    labels: [
      { label: "Trumpet", weight: 1 },
      { label: "Brass instrument", weight: 0.6 },
    ],
  },
  {
    id: "cello",
    name: "Cello",
    family: "strings",
    color: "#eb6263",
    minPitchHz: 62,
    labels: [
      { label: "Cello", weight: 1 },
      { label: "Double bass", weight: 0.5 },
      { label: "Bowed string instrument", weight: 0.45 },
      { label: "String section", weight: 0.35 },
    ],
  },
];

/** Labels that indicate musical sound in general (used for activity gating). */
export const MUSIC_LABELS = ["Music", "Musical instrument"];

/** Labels that indicate the sound is speech rather than practice. */
export const SPEECH_LABELS = [
  "Speech",
  "Child speech, kid speaking",
  "Conversation",
  "Narration, monologue",
  "Male speech, man speaking",
  "Female speech, woman speaking",
];

/**
 * Labels that suggest produced/recorded music (genres, ensembles, vocals)
 * rather than a single instrument being practised. Used as a soft signal for
 * "probably background music".
 */
export const RECORDED_MUSIC_LABELS = [
  "Pop music",
  "Hip hop music",
  "Rock music",
  "Electronic music",
  "Dance music",
  "Techno",
  "House music",
  "Drum and bass",
  "Electronica",
  "Electronic dance music",
  "Soundtrack music",
  "Background music",
  "Song",
  "Singing",
  "Vocal music",
  "Orchestra",
  "Funk",
  "Disco",
  "Reggae",
];

export function builtinInstrumentRecords(now: number): Instrument[] {
  return BUILTIN_INSTRUMENTS.map((d) => ({
    id: d.id,
    name: d.name,
    family: d.family,
    color: d.color,
    modelLabels: d.labels.map((l) => l.label),
    enabled: true,
    minConfidence: null,
    isBuiltin: true,
    createdAt: now,
    updatedAt: now,
  }));
}

/** Label weights for an instrument; custom instruments weigh every label equally. */
export function labelWeightsFor(instrument: Pick<Instrument, "id" | "modelLabels">): LabelWeight[] {
  const builtin = BUILTIN_INSTRUMENTS.find((b) => b.id === instrument.id);
  return instrument.modelLabels.map((label) => ({
    label,
    weight: builtin?.labels.find((l) => l.label === label)?.weight ?? 1,
  }));
}

export const UNKNOWN_INSTRUMENT_COLOR = "#8a8178";

/** Default colours for custom instruments (cycled only beyond the 8 built-ins). */
export const CUSTOM_COLORS = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"];

export function minPitchFor(id: string): number | undefined {
  return BUILTIN_INSTRUMENTS.find((b) => b.id === id)?.minPitchHz;
}

/** YAMNet/AudioSet instrument classes a custom instrument can be mapped to. */
export const MODEL_INSTRUMENT_LABELS: string[] = [
  "Musical instrument",
  "Plucked string instrument",
  "Guitar",
  "Electric guitar",
  "Bass guitar",
  "Acoustic guitar",
  "Steel guitar, slide guitar",
  "Tapping (guitar technique)",
  "Strum",
  "Banjo",
  "Sitar",
  "Mandolin",
  "Zither",
  "Ukulele",
  "Keyboard (musical)",
  "Piano",
  "Electric piano",
  "Organ",
  "Electronic organ",
  "Hammond organ",
  "Synthesizer",
  "Sampler",
  "Harpsichord",
  "Percussion",
  "Drum kit",
  "Drum machine",
  "Drum",
  "Snare drum",
  "Rimshot",
  "Drum roll",
  "Bass drum",
  "Timpani",
  "Tabla",
  "Cymbal",
  "Hi-hat",
  "Wood block",
  "Tambourine",
  "Rattle (instrument)",
  "Maraca",
  "Gong",
  "Tubular bells",
  "Mallet percussion",
  "Marimba, xylophone",
  "Glockenspiel",
  "Vibraphone",
  "Steelpan",
  "Orchestra",
  "Brass instrument",
  "French horn",
  "Trumpet",
  "Trombone",
  "Bowed string instrument",
  "String section",
  "Violin, fiddle",
  "Pizzicato",
  "Cello",
  "Double bass",
  "Wind instrument, woodwind instrument",
  "Flute",
  "Saxophone",
  "Clarinet",
  "Harp",
  "Bell",
  "Church bell",
  "Jingle bell",
  "Bicycle bell",
  "Tuning fork",
  "Chime",
  "Wind chime",
  "Change ringing (campanology)",
  "Harmonica",
  "Accordion",
  "Bagpipes",
  "Didgeridoo",
  "Shofar",
  "Theremin",
  "Singing bowl"
];
