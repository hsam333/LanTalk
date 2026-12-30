// Built-in full-color profile avatars packed into 4 offline WebP sprite atlases
// (4 art styles x 52 subjects = 208 avatars, 8x7 grid of 128x128 tiles each).
// The canonical IDs match server/avatar_presets.go; avatarPresets.test.mjs holds them in sync.
import React from "react";
import flatSheet from "./avatars/flat.webp";
import claySheet from "./avatars/clay.webp";
import pixelSheet from "./avatars/pixel.webp";
import animeSheet from "./avatars/anime.webp";

export const presetStyles = {
  flat: "플랫 일러스트",
  clay: "3D 클레이",
  pixel: "레트로 픽셀",
  anime: "애니·웹툰",
} as const;
export type PresetStyle = keyof typeof presetStyles;

export const presetStylePrefix: Record<PresetStyle, string> = {
  flat: "",
  clay: "clay_",
  pixel: "pixel_",
  anime: "anime_",
};

const sheets: Record<PresetStyle, string> = {
  flat: flatSheet,
  clay: claySheet,
  pixel: pixelSheet,
  anime: animeSheet,
};

export const presetGroups = {
  animal: "동물",
  character: "캐릭터",
  food: "음식·식물",
  symbol: "심볼",
} as const;
type Group = keyof typeof presetGroups;

// Exact order matches the 8x7 tile atlas (indices 0..51).
export const presets: readonly (readonly [string, string, string, Group])[] = [
  ["cat", "고양이", "냥 야옹 동물", "animal"],
  ["dog", "강아지", "개 멍멍 동물", "animal"],
  ["shiba", "시바견", "개 강아지 일본", "animal"],
  ["fox", "여우", "주황 동물", "animal"],
  ["bear", "곰", "갈색 동물", "animal"],
  ["panda", "판다", "곰 흑백", "animal"],
  ["rabbit", "토끼", "당근 동물", "animal"],
  ["penguin", "펭귄", "남극 새", "animal"],
  ["owl", "부엉이", "올빼미 새 밤", "animal"],
  ["koala", "코알라", "호주 동물", "animal"],
  ["tiger", "호랑이", "범 줄무늬", "animal"],
  ["lion", "사자", "갈기 동물", "animal"],
  ["otter", "수달", "해달 물", "animal"],
  ["squirrel", "다람쥐", "도토리 동물", "animal"],
  ["chick", "병아리", "닭 새 노랑", "animal"],
  ["whale", "고래", "바다 파랑", "animal"],
  ["dev", "개발자", "코드 프로그래머 노트북", "character"],
  ["designer", "디자이너", "그림 미술 베레모", "character"],
  ["astronaut", "우주인", "우주비행사 헬멧", "character"],
  ["chef", "요리사", "셰프 모자", "character"],
  ["detective", "탐정", "돋보기 추리", "character"],
  ["wizard", "마법사", "마술 모자 별", "character"],
  ["doctor", "의사", "병원 청진기", "character"],
  ["pilot", "조종사", "파일럿 비행", "character"],
  ["robot", "로봇", "기계 인공지능", "character"],
  ["ninja", "닌자", "검정 복면", "character"],
  ["crown", "왕관", "왕 여왕 대장", "character"],
  ["gamer", "게이머", "게임 헤드폰", "character"],
  ["coffee", "커피", "카페 음료 컵", "food"],
  ["strawberry", "딸기", "과일 빨강", "food"],
  ["avocado", "아보카도", "과일 초록", "food"],
  ["peach", "복숭아", "과일 분홍", "food"],
  ["watermelon", "수박", "과일 여름", "food"],
  ["donut", "도넛", "간식 빵", "food"],
  ["cupcake", "컵케이크", "간식 케이크 디저트", "food"],
  ["cactus", "선인장", "식물 사막 화분", "food"],
  ["sunflower", "해바라기", "꽃 식물 여름", "food"],
  ["clover", "네잎클로버", "행운 식물", "food"],
  ["cherry", "체리", "과일 앵두", "food"],
  ["tangerine", "귤", "감귤 오렌지 제주", "food"],
  ["rocket", "로켓", "우주 발사", "symbol"],
  ["rainbow", "무지개", "하늘 색", "symbol"],
  ["star", "별", "반짝 스타", "symbol"],
  ["moon", "달", "밤 초승달", "symbol"],
  ["bolt", "번개", "전기 에너지", "symbol"],
  ["flame", "불꽃", "불 열정", "symbol"],
  ["gem", "보석", "다이아몬드", "symbol"],
  ["trophy", "트로피", "우승 상", "symbol"],
  ["globe", "지구", "세계 지구본", "symbol"],
  ["guitar", "기타", "음악 악기", "symbol"],
  ["camera", "카메라", "사진 촬영", "symbol"],
  ["plane", "비행기", "여행 출장", "symbol"],
];

const ATLAS_COLS = 8;
const ATLAS_ROWS = 7;

export type PresetEntry = {
  id: string;
  base: string;
  style: PresetStyle;
  styleLabel: string;
  label: string;
  words: string;
  group: Group;
  col: number;
  row: number;
};

const byId = new Map<string, PresetEntry>();
export const allPresets: readonly PresetEntry[] = (
  Object.keys(presetStyles) as PresetStyle[]
).flatMap((style) =>
  presets.map(([base, label, words, group], index) => {
    const entry: PresetEntry = {
      id: presetStylePrefix[style] + base,
      base,
      style,
      styleLabel: presetStyles[style],
      label,
      words,
      group,
      col: index % ATLAS_COLS,
      row: Math.floor(index / ATLAS_COLS),
    };
    byId.set(entry.id, entry);
    return entry;
  }),
);

export const isPreset = (id?: string) => !!id && byId.has(id);
export const presetInfo = (id?: string) => (id ? byId.get(id) : undefined);
export const presetStyleOf = (id?: string): PresetStyle =>
  byId.get(id ?? "")?.style ?? "flat";

export function PresetAvatar({
  id,
  decorative = false,
}: {
  id: string;
  decorative?: boolean;
}) {
  const item = byId.get(id);
  if (!item) return null;
  return (
    <span className="presetBox">
      <img
        alt={decorative ? "" : "프로필 캐릭터"}
        data-preset={id}
        data-style={item.style}
        src={sheets[item.style]}
        draggable={false}
        style={{
          width: ATLAS_COLS * 100 + "%",
          height: ATLAS_ROWS * 100 + "%",
          transform: `translate(${-(item.col * 100) / ATLAS_COLS}%, ${-(item.row * 100) / ATLAS_ROWS}%)`,
        }}
      />
    </span>
  );
}
