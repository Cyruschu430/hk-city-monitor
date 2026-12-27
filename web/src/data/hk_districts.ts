// hk_districts.ts — Official 18 Hong Kong Districts (bilingual + approximate centroids for fly-to).
export interface HkDistrict {
  tc: string;
  en: string;
  lat: number;
  lon: number;
}

export const HK_DISTRICTS: HkDistrict[] = [
  { tc: "中西區", en: "Central and Western", lat: 22.2819, lon: 114.155 },
  { tc: "灣仔區", en: "Wan Chai", lat: 22.2775, lon: 114.178 },
  { tc: "東區", en: "Eastern", lat: 22.2825, lon: 114.222 },
  { tc: "南區", en: "Southern", lat: 22.2473, lon: 114.165 },
  { tc: "油尖旺區", en: "Yau Tsim Mong", lat: 22.314, lon: 114.169 },
  { tc: "深水埗區", en: "Sham Shui Po", lat: 22.3307, lon: 114.159 },
  { tc: "九龍城區", en: "Kowloon City", lat: 22.3282, lon: 114.1915 },
  { tc: "黃大仙區", en: "Wong Tai Sin", lat: 22.342, lon: 114.195 },
  { tc: "觀塘區", en: "Kwun Tong", lat: 22.3133, lon: 114.2258 },
  { tc: "葵青區", en: "Kwai Tsing", lat: 22.356, lon: 114.119 },
  { tc: "荃灣區", en: "Tsuen Wan", lat: 22.3713, lon: 114.114 },
  { tc: "屯門區", en: "Tuen Mun", lat: 22.3916, lon: 113.977 },
  { tc: "元朗區", en: "Yuen Long", lat: 22.4445, lon: 114.022 },
  { tc: "北區", en: "North", lat: 22.496, lon: 114.138 },
  { tc: "大埔區", en: "Tai Po", lat: 22.45, lon: 114.168 },
  { tc: "沙田區", en: "Sha Tin", lat: 22.383, lon: 114.195 },
  { tc: "西貢區", en: "Sai Kung", lat: 22.381, lon: 114.2705 },
  { tc: "離島區", en: "Islands", lat: 22.262, lon: 113.96 },
];
