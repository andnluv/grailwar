// 약점 데이터: FGO 특성 태그 기반 자동 후보만 사용한다. (원작 서사 기반 수동 큐레이션은 제외)

export const TAG_WEAK = {
    dragon: '용 속성 — 대룡 효과에 취약',
    riding: '기승 속성 — 대기승 효과에 취약',
    divine: '신성 — 대신 효과에 취약',
    king: '왕 속성 — 대왕 효과에 취약',
    demonic: '마성 — 대마 효과에 취약',
    brynhild: '브륀힐데의 연인 — 지크프리트 계열 특효 대상',
    enuma: '천지승천 특효 대상',
};

export function weaknessFor(entry) {
    return (entry.tags || []).filter(t => TAG_WEAK[t]).map(t => ({ t: TAG_WEAK[t], src: 'trait' }));
}
