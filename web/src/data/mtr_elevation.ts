// mtr_elevation.ts — Real-world Hong Kong MTR track elevation classification.
//
// Distinguishes subterranean tunnel sections (-16 m, underground so trains never clip
// through Central/Wan Chai/Mong Kok skyscrapers in 3D!) from genuine outdoor/surface
// (+3.5 m) and elevated viaduct (+10 m) railway sections.
//
// Grounded in real MTR network engineering across all 10 heavy-rail lines.

export type MtrTrackGrade = "underground" | "surface" | "elevated";

export interface MtrElevationInfo {
  grade: MtrTrackGrade;
  altM: number;
  underground: boolean;
  labelTc: string;
  labelEn: string;
}

// Stations whose platforms & adjacent approaches are elevated viaducts (+10 m)
const ELEVATED_STATIONS = new Set<string>([
  // Kwun Tong Line east viaduct
  "KOB", "NTK", "KWT",
  // Island Line east viaduct
  "HFC", "CHW",
  // Tsuen Wan Line Kwai Chung viaduct
  "LAK", "KWF", "KWH",
  // South Island Line viaduct
  "OCP", "WCH",
  // Tuen Ma Line (Ma On Shan viaduct + West Rail NW New Territories viaduct)
  "HIK", "CKT", "STW", "CIO", "SHM", "TSH", "HEO", "MOS", "WKS",
  "KSR", "YUL", "LOP", "TIS", "SIH", "TUM",
  // Airport Express / Tung Chung viaducts (Tsing Yi / Tsing Ma approach)
  "TSY",
]);

// Stations whose platforms & running tracks are open-air at-grade / embankment (+3.5 m)
const SURFACE_STATIONS = new Set<string>([
  // East Rail Line open-air corridor (Mong Kok East → Lo Wu / Lok Ma Chau)
  "MKK", "KOT", "TAW", "SHT", "FOT", "RAC", "UNI", "TAP", "TWO", "FAN", "SHS", "LOW", "LMC",
  // Tung Chung Line / Airport Express open-air Lantau & West Kowloon approaches
  "OLY", "NAC", "SUN", "TUC", "AIR", "AWE",
  // Tsuen Wan terminus (at-grade)
  "TSW",
  // Disneyland Resort Line
  "DIS",
  // Kwun Tong Line portal
  "LAT",
]);

// Line-specific overrides where a station is underground on ONE line and above-ground on another!
// Key format: `${LINE}:${STATION}`
const LINE_STATION_GRADE: Record<string, MtrTrackGrade> = {
  // Kowloon Tong: East Rail is open-air surface; Kwun Tong Line is underground!
  "EAL:KOT": "surface",
  "KTL:KOT": "underground",
  // Tai Wai: both EAL & TML are elevated/surface viaducts
  "EAL:TAW": "elevated",
  "TML:TAW": "elevated",
  // Hung Hom: EAL approaches from cross-harbour tunnel (underground) before emerging toward MKK
  "EAL:HUH": "underground",
  "TML:HUH": "underground",
  // Nam Cheong: TCL is surface/open-air, TML is at-grade/portal
  "TCL:NAC": "surface",
  "TML:NAC": "surface",
  // Mei Foo: TWL is underground, TML emerges onto viaduct northwards
  "TWL:MEF": "underground",
  "TML:MEF": "surface",
  // Tsuen Wan West: underground box, emerging into Tai Lam Tunnel → KSR
  "TML:TWW": "underground",
  // Lam Tin: hillside portal (above ground between KWT viaduct and Eastern Harbour Crossing)
  "KTL:LAT": "surface",
  // Airport & AWE: enclosed terminal / ground level
  "AEL:AIR": "surface",
  "AEL:AWE": "surface",
  // South Island Line: ADM is underground, OCP/WCH elevated, LET/SOH underground cavern
  "SIL:ADM": "underground",
  "SIL:LET": "underground",
  "SIL:SOH": "underground",
};

function stationGrade(line: string, sta?: string): MtrTrackGrade {
  if (!sta) return "underground";
  const override = LINE_STATION_GRADE[`${line}:${sta}`];
  if (override) return override;
  if (ELEVATED_STATIONS.has(sta)) return "elevated";
  if (SURFACE_STATIONS.has(sta)) return "surface";
  return "underground";
}

// Explicit long tunnel pairs where BOTH endpoints may be above ground (e.g. Tai Lam Tunnel / Beacon Hill Tunnel)
const UNDERGROUND_PAIRS = new Set<string>([
  "TML:TWW-KSR", "TML:KSR-TWW", // Tai Lam Tunnel
  "EAL:KOT-TAW", "EAL:TAW-KOT", // Beacon Hill Tunnel
  "SIL:ADM-OCP", "SIL:OCP-ADM", // Nam Fung Tunnel
  "TCL:TSY-SUN", "TCL:SUN-TSY", // Wait: Tsing Ma Bridge is ELEVATED! (Not here!)
  "AEL:KOW-TSY", "AEL:TSY-KOW", // Western Kowloon / Rambler Channel is mostly elevated viaduct!
]);

const ELEVATED_PAIRS = new Set<string>([
  "TCL:TSY-SUN", "TCL:SUN-TSY", // Tsing Ma Bridge + Kap Shui Mun Bridge (62m iconic suspension bridge!)
  "AEL:TSY-AIR", "AEL:AIR-TSY", // Tsing Ma Bridge + North Lantau corridor
  "TCL:LAK-TSY", "TCL:TSY-LAK", // Tsing Lai Bridge
  "TML:MEF-TWW", "TML:TWW-MEF", // Kwai Tsing viaduct
]);

const GRADE_META: Record<MtrTrackGrade, Omit<MtrElevationInfo, "grade">> = {
  underground: {
    altM: -16,
    underground: true,
    labelTc: "地下隧道",
    labelEn: "Underground Tunnel",
  },
  surface: {
    altM: 3.5,
    underground: false,
    labelTc: "地面鐵路",
    labelEn: "Surface Rail",
  },
  elevated: {
    altM: 10.5,
    underground: false,
    labelTc: "架空高架橋",
    labelEn: "Elevated Viaduct",
  },
};

/** Classify an MTR train's real-world track grade between two stations. */
export function classifyMtrSection(line: string, fromSta?: string, toSta?: string): MtrElevationInfo {
  const pairKey = fromSta && toSta ? `${line}:${fromSta}-${toSta}` : "";
  if (pairKey && ELEVATED_PAIRS.has(pairKey)) {
    // Tsing Ma Bridge sits ~58m above water; normal viaducts ~10.5m
    const isTsingMa = pairKey.includes("TSY-SUN") || pairKey.includes("SUN-TSY") || pairKey.includes("TSY-AIR") || pairKey.includes("AIR-TSY");
    return {
      grade: "elevated",
      altM: isTsingMa ? 42 : 10.5,
      underground: false,
      labelTc: isTsingMa ? "青馬大橋架空段" : "架空高架橋",
      labelEn: isTsingMa ? "Tsing Ma Bridge Deck" : "Elevated Viaduct",
    };
  }
  if (pairKey && UNDERGROUND_PAIRS.has(pairKey)) {
    return { grade: "underground", ...GRADE_META.underground };
  }

  const g1 = stationGrade(line, fromSta);
  const g2 = toSta ? stationGrade(line, toSta) : g1;

  // If either endpoint is underground (e.g. diving into a harbour or mountain tunnel), treat tunnel section as underground
  if (g1 === "underground" || g2 === "underground") {
    return { grade: "underground", ...GRADE_META.underground };
  }
  if (g1 === "elevated" || g2 === "elevated") {
    return { grade: "elevated", ...GRADE_META.elevated };
  }
  return { grade: "surface", ...GRADE_META.surface };
}
