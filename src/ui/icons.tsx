import type { SVGProps } from "react";

type P = SVGProps<SVGSVGElement> & { size?: number };
const base = ({ size = 20, ...p }: P) => ({
  width: size,
  height: size,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.7,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
  ...p,
});

/* ----------------------------------------------------------- instruments */

export const PianoIcon = (p: P) => (
  <svg {...base(p)}>
    <rect x="3" y="5" width="18" height="14" rx="2" />
    <path d="M7.5 5v9M12 5v9M16.5 5v9M5.3 14V19M9.8 14V19M14.3 14V19M18.8 14V19" />
    <path d="M6.5 5h2v9h-2zM11 5h2v9h-2zM15.5 5h2v9h-2z" fill="currentColor" stroke="none" />
  </svg>
);
export const FluteIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M3 16.5 20 7.5" strokeWidth={3.2} />
    <circle cx="9" cy="13.3" r=".7" fill="currentColor" />
    <circle cx="12" cy="11.7" r=".7" fill="currentColor" />
    <circle cx="15" cy="10.1" r=".7" fill="currentColor" />
    <path d="M18.5 5.5 21 10" />
  </svg>
);
export const ViolinIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 9c-2.5 0-3.5 1.4-3.2 3 .2.9-1.3 1.3-1.3 3 0 2.5 2 4.5 4.5 4.5s4.5-2 4.5-4.5c0-1.7-1.5-2.1-1.3-3 .3-1.6-.7-3-3.2-3Z" />
    <path d="M12 9V2.5M10.5 3h3M10.7 14.5c.3-.6.3-1.2 0-1.8M13.3 14.5c-.3-.6-.3-1.2 0-1.8M12 19.5v2" />
  </svg>
);
export const CelloIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 8c-3 0-4.2 1.6-3.8 3.6.2 1-1.7 1.6-1.7 3.6 0 3 2.5 5 5.5 5s5.5-2 5.5-5c0-2-1.9-2.6-1.7-3.6.4-2-.8-3.6-3.8-3.6Z" />
    <path d="M12 8V1.8M10.5 2.3h3M10.4 15c.4-.8.4-1.6 0-2.3M13.6 15c-.4-.8-.4-1.6 0-2.3M12 20.2V23" />
  </svg>
);
export const GuitarIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="m13.5 10.5 6-6M18 3l3 3" />
    <path d="M11.8 9.4c-1.3-.6-2.9-.3-3.8.8l-.5.6c-.5.6-1.3.8-2 .7-1.4-.2-2.7 1-2.7 2.5 0 1 .5 2.4 2 3.9s2.9 2 3.9 2c1.5 0 2.7-1.3 2.5-2.7-.1-.7.1-1.5.7-2l.6-.5c1.1-.9 1.4-2.5.8-3.8Z" />
    <circle cx="9.2" cy="14.8" r="1.3" />
  </svg>
);
export const DrumsIcon = (p: P) => (
  <svg {...base(p)}>
    <ellipse cx="12" cy="10" rx="8" ry="3" />
    <path d="M4 10v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6M7 12.5v5.6M12 13v6M17 12.5v5.6" />
    <path d="m5 3 6 6M19 3l-6 6" />
  </svg>
);
export const SaxIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M9 2.5 13 4v9.5a3.5 3.5 0 0 1-7 0V12" />
    <path d="M5 12h4l-.5 2.5" />
    <path d="M13 4c1.5 0 2-1 2-1" />
    <circle cx="13" cy="7.5" r=".6" fill="currentColor" />
    <circle cx="13" cy="10" r=".6" fill="currentColor" />
  </svg>
);
export const TrumpetIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M2.5 10h13M15.5 7.5l6-2.5v10l-6-2.5Z" />
    <path d="M6 10v4.5c0 .8.7 1.5 1.5 1.5h6c.8 0 1.5-.7 1.5-1.5V10M8.5 10V7M10.5 10V7M12.5 10V7" />
  </svg>
);
export const NoteIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M9 18V5l11-2v13" />
    <circle cx="6.5" cy="18" r="2.5" />
    <circle cx="17.5" cy="16" r="2.5" />
  </svg>
);

const BY_ID: Record<string, (p: P) => React.JSX.Element> = {
  piano: PianoIcon,
  flute: FluteIcon,
  violin: ViolinIcon,
  cello: CelloIcon,
  guitar: GuitarIcon,
  drums: DrumsIcon,
  saxophone: SaxIcon,
  trumpet: TrumpetIcon,
};
const BY_FAMILY: Record<string, (p: P) => React.JSX.Element> = {
  keyboard: PianoIcon,
  woodwind: FluteIcon,
  brass: TrumpetIcon,
  strings: ViolinIcon,
  percussion: DrumsIcon,
};

export function InstrumentGlyph({ id, family, ...p }: Omit<P, "id"> & { id: string | null; family?: string }) {
  const C = (id && BY_ID[id]) || (family && BY_FAMILY[family]) || NoteIcon;
  return <C {...p} />;
}

/* ------------------------------------------------------------------- ui */

export const HomeIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1Z" />
  </svg>
);
export const LiveIcon = (p: P) => (
  <svg {...base(p)}>
    <rect x="9" y="2.5" width="6" height="12" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v3.5" />
  </svg>
);
export const MicOffIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M15 9.3V5.5a3 3 0 0 0-5.7-1.3M9 9v2.5a3 3 0 0 0 4.9 2.3M5 11a7 7 0 0 0 11.2 5.6M19 11c0 .9-.2 1.8-.5 2.6M12 18v3.5M3 3l18 18" />
  </svg>
);
export const HistoryIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
    <path d="M3 3v5h5M12 7v5l3.5 2" />
  </svg>
);
export const ChartIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M3 21h18M6 17V11M11 17V5M16 17v-8M21 17v-3" />
  </svg>
);
export const GuitarNavIcon = GuitarIcon;
export const SettingsIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0" />
    <circle cx="16" cy="6" r="2" />
    <circle cx="10" cy="12" r="2" />
    <circle cx="18" cy="18" r="2" />
  </svg>
);
export const PlusIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 5v14M5 12h14" />
  </svg>
);
export const XIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M6 6l12 12M18 6 6 18" />
  </svg>
);
export const FlameIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 21c4 0 7-2.7 7-6.5 0-4-3.5-6-4-10-2.5 1.5-4 4-4 6-1-1-1.5-2-1.5-3C7 9.5 5 12 5 14.5 5 18.3 8 21 12 21Z" />
  </svg>
);
export const LockIcon = (p: P) => (
  <svg {...base(p)}>
    <rect x="5" y="11" width="14" height="10" rx="2" />
    <path d="M8 11V7a4 4 0 0 1 8 0v4" />
  </svg>
);
export const ShieldIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.4 7.5 9.5 4.3-1.1 7.5-4.9 7.5-9.5V6Z" />
    <path d="m9 12 2 2 4-4" />
  </svg>
);
export const TargetIcon = (p: P) => (
  <svg {...base(p)}>
    <circle cx="12" cy="12" r="9" />
    <circle cx="12" cy="12" r="5" />
    <circle cx="12" cy="12" r="1" fill="currentColor" />
  </svg>
);
export const SunIcon = (p: P) => (
  <svg {...base(p)}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
  </svg>
);
export const MoonIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5Z" />
  </svg>
);
export const TrophyIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M8 4h8v5a4 4 0 0 1-8 0V4Z" />
    <path d="M8 6H5a2.5 2.5 0 0 0 3 4M16 6h3a2.5 2.5 0 0 1-3 4M12 13v3.5M8.5 20h7M9.5 20l.8-3.5h3.4l.8 3.5" />
  </svg>
);
export const UserIcon = (p: P) => (
  <svg {...base(p)}>
    <circle cx="12" cy="8.5" r="3.8" />
    <path d="M4.5 20c1.2-3.6 4-5.3 7.5-5.3s6.3 1.7 7.5 5.3" />
  </svg>
);
export const CloudIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M7 18h10.5a3.8 3.8 0 0 0 .4-7.6A5.5 5.5 0 0 0 7.4 9.2 4.4 4.4 0 0 0 7 18Z" />
  </svg>
);
export const AlertIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 3.8 2.8 19.5h18.4L12 3.8Z" />
    <path d="M12 10v4.2M12 17h.01" />
  </svg>
);
export const InfoIcon = (p: P) => (
  <svg {...base(p)}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 11v5M12 8h.01" />
  </svg>
);
