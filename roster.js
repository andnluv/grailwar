// 로스터 생성·프롬프트 빌드 (순수 로직)
import { REGULAR } from './pool.js';
import { weaknessFor } from './weakness.js';

const STAT_LABEL = [['strength', '근력'], ['endurance', '내구'], ['agility', '민첩'], ['magic', '마력'], ['luck', '행운'], ['np', '보구']];
function detailText(s, known) {
    const d = s.detail;
    const lines = [];
    if (d?.passives?.length) lines.push(`    클래스 스킬: ${d.passives.join(', ')}`);
    if (d?.skills?.length) lines.push(`    스킬: ${d.skills.map(k => k.n + (k.d ? ` (${k.d})` : '')).join(' / ')}`);
    if (d?.npDetail) lines.push(`    보구 효과: ${d.npDetail}`);
    if (d?.origin) lines.push(`    출전: ${d.origin}${d.region ? ' / ' + d.region : ''}`);
    const w = known ? weaknessFor(s) : [];
    if (w.length) lines.push(`    약점: ${w.map(x => x.t).join(' ; ')}`);
    return lines.length ? '\n' + lines.join('\n') : '';
}
const statText = st => (st ? STAT_LABEL.map(([k, l]) => `${l} ${st[k] ?? '?'}`).join(' / ') : null);

const CLASS_KO = {
    saber: '세이버', archer: '아처', lancer: '랜서', rider: '라이더', caster: '캐스터',
    assassin: '어새신', berserker: '버서커', ruler: '룰러', avenger: '어벤저',
};
const RANGE_KO = { person: '대인', army: '대군', fortress: '대성', nation: '대국', world: '대계', other: '특수' };
export const className = c => CLASS_KO[c] ?? c;

// 고정 구성 프리셋 (이름 일부 일치, 클래스별 1기). 일치 항목이 없으면 해당 클래스는 랜덤으로 대체한다.
export const PRESETS = {
    fuyuki5: { label: '후유키 5차 구성', war: 'fuyuki5', picks: { saber: /^(?:Altria|Artoria) Pendragon$/, archer: /^Emiya$/i, lancer: /^Cu Chulainn$/, rider: /^Medusa$/, caster: /^Medea$/, assassin: /^Sasaki Kojirou?$/, berserker: /^Heracles$/ } },
    fuyuki4: { label: '후유키 4차 구성', war: 'fuyuki4', picks: { saber: /^(?:Altria|Artoria) Pendragon$/, archer: /^Gilgamesh$/, lancer: /^Diarmuid/, rider: /^Iskandar$/, caster: /^Gilles de Rais$/, assassin: /^Hassan of the Hundred/, berserker: /^Lancelot/ } },
};

const norm = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '');

function rand(arr, rng) { return arr[Math.floor(rng() * arr.length)]; }

/**
 * @param {Array} servants 풀 전체
 * @param {{mode:'fixed'|'random'|'select', size:number, preset?:string, picks?:Object, scope?:'core'|'all', rng?:Function}} o
 */
export function generateRoster(servants, o) {
    const rng = o.rng ?? Math.random;
    const scope = o.scope ?? 'core';
    const usable = servants.filter(s => !s.fun && (scope === 'all' || s.core));
    const byClass = c => usable.filter(s => s.cls === c);
    const used = new Set();
    const identities = new Set();
    const identity = s => norm(s.name).replace(/\s*\([^)]*\)/g, '').trim().toLowerCase();
    const available = s => !used.has(s.no) && !identities.has(identity(s));
    const roster = [];
    const take = (s) => { if (s && available(s)) { used.add(s.no); identities.add(identity(s)); roster.push(s); return true; } return false; };
    const warnings = [];

    if (o.partner) take(o.partner);
    const classes = REGULAR.filter(cls => cls !== o.partner?.cls);
    if (o.mode === 'select') classes.sort((a,b) => Number(!!o.picks?.[b]) - Number(!!o.picks?.[a]));
    for (const cls of classes) {
        let pick = null;
        if (o.mode === 'select' && o.picks?.[cls] != null) {
            pick = usable.find(s => s.cls === cls && s.no === Number(o.picks[cls]));
            if (!pick || !available(pick)) throw new Error(className(cls) + ' 지정이 다른 진영과 중복되거나 후보 범위를 벗어났습니다.');
        } else if (o.mode === 'fixed' && PRESETS[o.preset]) {
            const re = PRESETS[o.preset].picks[cls];
            pick = servants.find(s => s.cls === cls && re.test(norm(s.name)));
            if (pick && !available(pick)) pick = null;
            if (!pick) warnings.push(`${className(cls)}: 프리셋 항목을 풀에서 찾지 못해 랜덤으로 대체`);
        }
        if (!pick) {
            const cand = byClass(cls).filter(s => available(s));
            if (!cand.length) { warnings.push(`${className(cls)}: 선택 가능한 서번트가 없음`); continue; }
            pick = rand(cand, rng);
        }
        take(pick);
    }
    if (roster.length !== REGULAR.length) throw new Error('정규 7클래스 편성에 필요한 후보가 부족합니다.');
    // 8기 이상: 남은 풀에서 클래스 제한 없이 추가 (extraClass 포함 가능)
    while (roster.length < o.size) {
        const cand = usable.filter(s => available(s) && (o.extraClasses ? true : s.regular));
        if (!cand.length) { warnings.push('추가 인원을 채울 풀이 부족'); break; }
        take(rand(cand, rng));
    }
    if (roster.length < o.size) throw new Error('추가 인원을 채울 후보가 부족합니다.');
    return { roster: roster.slice(0, Math.max(o.size, 0)), warnings };
}

/** 풀 항목의 표시 이름: 한글(영어). 한글이 추정이면 끝에 '*' */
export function dname(s) {
    if (!s) return '?';
    return s.ko ? `${s.ko}${s.koEst ? '*' : ''} (${s.name})` : s.name;
}

/** 로스터 + 마스터 배열 → 채팅 상태의 camps 배열 */
export function toCamps(roster, masters = []) {
    return roster.map((s, i) => ({
        id: 'c' + (i + 1),
        servantNo: s.no,
        cls: s.cls,
        alive: true,
        trueNameLevel: 0, // 0 클래스만 / 1 외형·성향 / 2 보구 / 3 진명
        weaknessKnown: false,
        masterKnown: false,
        master: masters[i] ?? { kind: 'npc', name: null },
        status: [],
    }));
}

/**
 * 유저 역할 반영. master: 한 진영의 마스터가 유저. servant: 한 진영의 서번트가 유저의 오리지널 서번트(마스터는 원작/NPC 그대로).
 * supervisor: 진영 소속 없음. campIndex 미지정이면 랜덤.
 */
export function applyPlayer(camps, role, rng = Math.random, campIndex = null) {
    const player = { role: role || 'none', campId: null };
    if (!camps.length || !['master', 'servant'].includes(role)) return { camps, player };
    const idx = campIndex ?? Math.floor(rng() * camps.length);
    const c = camps[idx];
    player.campId = c.id;
    if (role === 'master') c.master = { kind: 'player' };
    else { c.servantNo = null; c.servantPlayer = true; }
    return { camps, player };
}

function masterText(m) {
    if (!m) return '마스터 불명';
    if (m.kind === 'player') return '마스터: 플레이어';
    if (m.kind === 'canon') return `마스터: ${m.name}${m.est ? '*' : ''} (${m.en}, 원작·${m.warLabel ?? m.war})`;
    return `마스터: ${m.name || '미상'} (NPC) / ${m.affiliation} / 회로 ${m.circuits} / 특기 ${m.specialty} / 소원: ${m.wish} / 기질: ${m.temperament}`;
}

const MORAL = { Good: '선', Balanced: '중립', Evil: '악', Mad: '광', Summer: '여름', Bride: '신부' };
const ORDER = { Lawful: '질서', Neutral: '중립', Chaotic: '혼돈' };
function alignText(a = []) { return (ORDER[a[0]] ?? '불명') + '·' + (MORAL[a[1]] ?? '불명'); }

/** 주입용 프롬프트. servantsByNo: Map(no → 풀 항목) */
export function buildPrompt(state, servantsByNo) {
    if (!state?.camps?.length) return '';
    const lines = [];
    for (const c of state.camps) {
        const own = c.id === state.player.campId;
        const s = servantsByNo.get(c.servantNo);
        const lv = own ? 3 : c.trueNameLevel;
        const row = [className(c.cls), c.alive ? '생존' : '탈락', own ? '플레이어 진영' : '정보 ' + lv];
        if (c.servantPlayer) row.push('플레이어의 오리지널 서번트', state.persona?.name || '무명');
        else if (s && lv >= 3) row.push('진명 ' + dname(s));
        if (lv >= 1) row.push('성향 ' + alignText(c.align || s?.align));
        const np = c.np || s?.np;
        if (np && lv >= 2) row.push('보구 ' + np.name + ' (' + np.rank + ', ' + (RANGE_KO[np.range] || '특수') + ')');
        if (own || c.masterKnown) row.push(masterText(c.master));
        if (own && state.persona) row.push('플레이어 설정 ' + JSON.stringify(state.persona));
        if (s && lv >= 3) {
            if (s.stats) row.push('패러미터 ' + statText(s.stats));
            row.push(detailText(s, own || c.weaknessKnown));
        } else if (c.weaknessKnown) row.push('확인한 약점 ' + c.weaknessList.join(', '));
        lines.push('- ' + row.filter(Boolean).join(' / '));
    }
    return ['[성배전쟁 로스터 — ' + state.war.day + '일차 / 최대 ' + state.war.maxDay + '일]',
        '(플레이어가 현재 알고 있는 수준. 이 범위를 넘는 정보는 추측하여 공개하지 않는다.)',
        ...lines].join('\n');
}
