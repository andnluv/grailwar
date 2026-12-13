// 성배전쟁 시뮬 — 판정 엔진 (순수 로직, DOM·SillyTavern 비의존)
// 원칙: 숫자·생존·정보 공개는 엔진이 소유하고, LLM은 결과를 서술만 한다.
import { parseRank } from './pool.js';

export const PHASES = ['아침', '낮', '저녁', '심야'];

export const ZONES = [
    { id: 'downtown', name: '신도 시가지', expo: 3, mana: 0 },
    { id: 'residential', name: '주택가', expo: 2, mana: 0 },
    { id: 'academy', name: '학원 부지', expo: 2, mana: 0 },
    { id: 'riverside', name: '강변 공원', expo: 1, mana: 0 },
    { id: 'forest', name: '교외 숲', expo: 0, mana: 1 },
    { id: 'harbor', name: '항만 창고가', expo: 1, mana: 0 },
    { id: 'church', name: '교회(중립 구역)', expo: 0, mana: 0, neutral: true },
    { id: 'leyline', name: '지맥 거점', expo: 0, mana: 2 },
];
export const CLASS_KO = { saber: '세이버', lancer: '랜서', archer: '아처', rider: '라이더', caster: '캐스터', assassin: '어새신', berserker: '버서커', ruler: '룰러', avenger: '아벤저', moonCancer: '문캔서', alterEgo: '얼터에고', foreigner: '포리너', pretender: '프리텐더', shielder: '실더', beast: '비스트' };
export const ko = c => CLASS_KO[c] ?? c;
const josa = (w, a, b) => { const ch = String(w).trim().slice(-1).charCodeAt(0); if (ch < 0xAC00 || ch > 0xD7A3) return b; const f = (ch - 0xAC00) % 28; return f === 0 || (a === '로' && f === 8) ? a : b; }; // 받침 없음/ㄹ → a
export const zoneName = id => ZONES.find(z => z.id === id)?.name ?? id;
const zoneOf = id => ZONES.find(z => z.id === id);

const WOUND = ['무상', '경상', '중상', '치명', '소멸'];
export const woundName = w => WOUND[Math.min(w, 4)];

// ---------- 난수 ----------
export function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
const d20 = rng => 1 + Math.floor(rng() * 20);
const pick = (arr, rng) => arr[Math.floor(rng() * arr.length)];
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// ---------- 능력치 변환 ----------
const CLASS_BASE = { // 근 내 민 마 행 보 (클래스 기본, 나무위키 클래스 문서 기준) — 패러미터 조회 실패 시 대체
    saber: [5, 4, 4, 3, 2, 4], lancer: [4, 3, 5, 2, 1, 4], archer: [3, 3, 3, 1, 1, 4], rider: [2, 2, 4, 3, 1, 4],
    caster: [1, 1, 3, 5, 4, 4], assassin: [2, 2, 4, 1, 4, 3], berserker: [3, 2, 2, 1, 1, 4],
};
const KEYS = ['str', 'end', 'agi', 'mag', 'luk', 'np'];
const RAW_KEYS = ['strength', 'endurance', 'agility', 'magic', 'luck', 'np'];

/** 풀 항목(+조회된 stats) → 엔진용 능력치. EX는 6, 알 수 없음은 클래스 기본값 */
export function statsFromEntry(entry) {
    const base = CLASS_BASE[entry.cls] ?? [3, 3, 3, 3, 3, 4];
    const out = { str: 0, end: 0, agi: 0, mag: 0, luk: 0, np: 0 };
    const plus = { str: 0, end: 0, agi: 0, mag: 0, luk: 0, np: 0 };
    const minus = { str: 0, end: 0, agi: 0, mag: 0, luk: 0, np: 0 };
    KEYS.forEach((k, i) => {
        const r = parseRank(entry.stats?.[RAW_KEYS[i]]);
        out[k] = r.v ?? base[i];
        plus[k] = r.plus;
        minus[k] = r.minus;
    });
    return { stats: out, plus, minus };
}

function passiveValue(entry, re) {
    for (const p of entry.detail?.passives ?? []) {
        const m = p.match(re);
        if (m) return parseRank(m[1]).v ?? 0;
    }
    return 0;
}

const CIRCUIT = { A: 2, B: 1, C: 0, D: -1, E: -2 };
export const circuitMod = c => CIRCUIT[String(c ?? 'C')[0]] ?? 0;

// 클래스 경향 (공격 → 방어, 공격측 보정). docs: 세이버>랜서>아처>세이버, 라이더>캐스터>어새신>라이더, 버서커 양방향 +1
const BEATS = { saber: 'lancer', lancer: 'archer', archer: 'saber', rider: 'caster', caster: 'assassin', assassin: 'rider' };
export function tendency(a, d) {
    if (a === 'berserker' && d !== 'berserker') return 1;
    if (d === 'berserker' && a !== 'berserker') return 1;
    if (BEATS[a] === d) return 1;
    if (BEATS[d] === a) return -1;
    return 0;
}

function npCostOf(npVal) { return 15 + 8 * npVal; } // D(2)=31 … A(5)=55, EX(6)=63
function aggressionOf(entry) {
    const p = entry.stats?.personality ?? '';
    const pol = entry.stats?.policy ?? '';
    let a = 0;
    if (/evil/.test(p)) a += 1;
    if (/mad/.test(p)) a += 2;
    if (/chaotic/.test(pol)) a += 1;
    if (/lawful/.test(pol)) a -= 1;
    if (/good/.test(p)) a -= 1;
    if (entry.cls === 'berserker') a += 2;
    if (entry.cls === 'assassin') a += 1;
    return a;
}

/**
 * 풀 항목으로 진영 런타임 필드를 채운다. base는 toCamps 결과.
 * persona가 있으면(플레이어 서번트) 능력치를 persona에서 가져온다.
 */
export function initCamp(base, entry, rng, opts = {}) {
    const c = { ...base };
    const src = opts.personaServant ?? entry;
    const { stats, plus, minus } = opts.personaServant
        ? { stats: opts.personaServant.stats, plus: zeroKeys(), minus: zeroKeys() }
        : statsFromEntry(entry);
    c.stats = stats; c.plus = plus; c.minus = minus;
    const mr = opts.personaServant ? (opts.personaServant.mr ?? 0) : passiveValue(entry, /Magic Resistance\s+([A-E][+-]*|EX)/);
    const ia = opts.personaServant ? 0 : passiveValue(entry, /Independent Action\s+([A-E][+-]*|EX)/);
    const pc = opts.personaServant ? 0 : passiveValue(entry, /Presence Concealment\s+([A-E][+-]*|EX)/);
    c.pass = { mr, ia, pc };
    const npr = src.np ?? entry.np ?? { name: '불명', rank: 'C', range: 'person' };
    const detail = (entry.detail?.npDetail ?? '') + '';
    c.np = {
        name: npr.name, rank: npr.rank, range: npr.range, cost: npCostOf(stats.np),
        special: /特攻/.test(detail) ? 2 : (npr.range === 'nation' || npr.range === 'world') ? 1 : 0,
        ignoreDef: /防御力無視/.test(detail),
    };
    c.fame = clamp((entry.rarity ?? 3) - 3, -1, 2);
    c.aggr = aggressionOf(entry);
    c.align = entry.align ?? [null, null];
    c.tags = entry.tags ?? [];
    c.wound = 0;
    c.mana = 80;
    c.exposure = 0;
    c.hidden = false;
    c.burstUsed = false;
    c.npUsed = false;
    c.guard = false;
    c.truce = {};
    c.masterless = null;
    c.kills = 0;
    c.zone = pick(ZONES.filter(z => !z.neutral).map(z => z.id), rng);
    c.home = c.zone;
    if (c.cls === 'caster') { c.home = 'leyline'; c.zone = 'leyline'; }
    const m = c.master ?? {};
    c.master = {
        kind: m.kind ?? 'npc', name: m.name ?? null, circuits: m.circuits ?? m.circ ?? 'C',
        alive: true, wound: 0, seals: 3, en: m.en, est: m.est, war: m.war, warLabel: m.warLabel, key: m.key,
        affiliation: m.affiliation, specialty: m.specialty, wish: m.wish, temperament: m.temperament,
    };
    return c;
}
const zeroKeys = () => ({ str: 0, end: 0, agi: 0, mag: 0, luk: 0, np: 0 });

// ---------- 전쟁 상태 ----------
export function newWarState(camps, o = {}) {
    return {
        v: 3,
        war: { day: 1, phase: 0, maxDay: o.maxDay ?? 14, size: camps.length, rosterMode: o.rosterMode ?? 'random', ended: null, finale: false, turn: 0 },
        player: o.player ?? { role: 'none', campId: null },
        camps,
        secrecy: { violation: 0, alert: 0 },
        options: { classTendency: o.classTendency ?? true },
        pending: { menu: [], encounter: null },
        events: [], // 이번 구간 이벤트(프롬프트용). advance마다 갈아끼움
        log: [], // 전체 기록 (최근 N개만 유지)
        dayLines: [], // 오늘의 요약 줄
        summaries: [], // 지난 날 요약
        grail: { fallen: 0 },
    };
}

export const campById = (st, id) => st.camps.find(c => c.id === id);
export const alive = st => st.camps.filter(c => c.alive);
export const playerCamp = st => campById(st, st.player.campId);

// ---------- 판정 ----------
function landMod(c, zoneId) {
    let m = 0;
    if (zoneId === c.home) m += 1;
    if (zoneId === 'leyline' && c.cls === 'caster') m += 2;
    if (zoneOf(zoneId)?.mana) m += 0; // 지맥은 마나 회복에 반영
    return clamp(m, -2, 2);
}
function supplyMod(c) {
    const m = c.master;
    if (!m.alive) return -2;
    return circuitMod(m.circuits);
}
function fatigueMod(c) { return c.mana < 10 ? -2 : c.mana < 25 ? -1 : 0; }
function woundMod(c) { return c.wound >= 3 ? -2 : c.wound >= 2 ? -1 : 0; }
function nightMod(c, phase) {
    if (c.cls === 'assassin') return phase === 3 ? 1 : phase === 0 ? 0 : 0;
    return 0;
}
function luckMod(c) { return clamp(Math.round((c.stats.luk - 3) / 2), -1, 1); }

function tier(m) {
    if (m >= 10) return 'crush';
    if (m >= 4) return 'hit';
    if (m >= -3) return 'clash';
    if (m >= -9) return 'parried';
    return 'counter';
}
export const TIER_KO = { crush: '압도', hit: '명중', clash: '교착', parried: '막힘', counter: '반격당함', fizzle: '불발' };

function burstBonus(c, key) {
    // 랭크의 '+'/'++': 구간당 1회 일시 상승. 원문은 2배/3배이나 +3 단계 상한으로 완화(밸런스)
    const p = c.plus[key];
    if (!p || c.burstUsed) return 0;
    const mult = p >= 2 ? 3 : 2;
    return Math.min(c.stats[key] * (mult - 1), 3);
}

export function weaknessList(c) {
    return c.weaknessList ?? [];
}

/**
 * 한 번의 충돌 판정. mode: melee | magic | np
 * opts: {burst, seal:'boost', surprise}
 */
export function resolveClash(st, aId, dId, mode, rng, opts = {}) {
    const A = campById(st, aId), D = campById(st, dId);
    const phase = st.war.phase;
    const rec = { type: 'clash', day: st.war.day, phase, zone: A.zone, a: aId, d: dId, mode, rolls: {}, notes: [], wounds: {}, vis: 'zone' };
    let cost = mode === 'np' ? A.np.cost : mode === 'magic' ? 8 : 4;
    if (A.master.alive === false) cost = Math.round(cost * 1.3);
    if (mode === 'np' && A.mana < cost) {
        rec.tier = 'fizzle';
        rec.notes.push('마력 부족으로 보구 불발');
        A.mana = Math.max(0, A.mana - 10);
        return rec;
    }
    A.mana = Math.max(0, A.mana - cost);
    if (mode === 'np') { A.npUsed = true; }
    const key = mode === 'np' ? 'np' : mode === 'magic' ? 'mag' : 'str';
    const bb = burstBonus(A, key);
    if (bb) { A.burstUsed = true; rec.notes.push(`랭크 상승분 일시 해방(+${bb})`); }
    const atkVal = A.stats[key] + bb - (A.minus[key] ? 1 : 0);
    let defVal = mode === 'magic' ? Math.max(D.pass.mr, D.stats.end - 1) : D.stats.end - (D.minus.end ? 1 : 0);
    if (mode === 'np' && A.np.ignoreDef) { defVal = Math.max(1, defVal - 2); rec.notes.push('방어 무시 효과'); }
    if (D.guard) defVal += 1;

    let atkMod = A.fame + landMod(A, A.zone) + supplyMod(A) + luckMod(A) + fatigueMod(A) + woundMod(A) + nightMod(A, phase);
    let defMod = D.fame + landMod(D, A.zone) + supplyMod(D) + luckMod(D) + fatigueMod(D) + woundMod(D) + nightMod(D, phase);
    if (st.options.classTendency) { const t = tendency(A.cls, D.cls); if (t) { atkMod += t; rec.notes.push(`클래스 경향 ${t > 0 ? '+' : ''}${t}`); } }
    if (mode === 'np' && A.np.special) { atkMod += A.np.special; rec.notes.push(`보구 특성 +${A.np.special}`); }
    // 약점: 공격측이 알고 있을 때만 (플레이어는 weaknessKnown, NPC는 낮은 확률로 간파)
    const weak = weaknessList(D);
    const knows = (A.id === st.player.campId) ? D.weaknessKnown : rng() < 0.12;
    if (weak.length && knows) { atkMod += 3; rec.notes.push(`약점 공략 +3 (${weak[0]})`); rec.weak = true; }
    if (opts.surprise || (A.hidden && !D.hidden)) { atkMod += 2; rec.notes.push('기습 +2'); }
    if (opts.seal === 'boost') { atkMod += 4; rec.notes.push('영주 소모 +4'); }
    if (zoneOf(A.zone)?.neutral) { atkMod -= 3; rec.notes.push('중립 구역 위반 -3'); st.secrecy.violation += 3; }

    const ra = d20(rng), rd = d20(rng);
    rec.rolls = { a: ra, d: rd, atkVal, defVal, atkMod, defMod };
    let totalA = ra + 2 * atkVal + atkMod + (ra === 20 ? 3 : 0) + (ra === 1 ? -3 : 0);
    let totalD = rd + 2 * defVal + defMod + (rd === 20 ? 3 : 0) + (rd === 1 ? -3 : 0);
    rec.rolls.totalA = totalA; rec.rolls.totalD = totalD;
    const m = totalA - totalD;
    rec.margin = m;
    rec.tier = tier(m);

    // 피해 적용
    const T = rec.tier;
    const dmg = mode === 'np'
        ? { crush: 3, hit: 2, clash: 1, parried: 0, counter: 0 }[T]
          : { crush: 3, hit: 2, clash: 0, parried: 0, counter: 0 }[T];
    if (dmg) { D.wound += dmg; rec.wounds[D.id] = dmg; }
    if (T === 'counter') { A.wound += 1; rec.wounds[A.id] = 1; rec.notes.push('반격으로 공격측 부상'); }
    if (T === 'clash') { A.mana = Math.max(0, A.mana - 3); D.mana = Math.max(0, D.mana - 3); }
    // 노출
    const expo = (zoneOf(A.zone)?.expo ?? 1) + (mode === 'np' ? 2 : 0) + (phase <= 1 ? 1 : 0);
    st.secrecy.violation += Math.max(0, expo - 1 - (mode === 'np' ? 0 : 1));
    A.exposure = clamp(A.exposure + 1 + (mode === 'np' ? 2 : 0), 0, 10);
    D.exposure = clamp(D.exposure + 1, 0, 10);
    A.hidden = false; D.hidden = false;
    rec.expo = expo;
    if (mode === 'np') rec.np = A.np.name;
    rec.after = { [A.id]: Math.min(A.wound, 4), [D.id]: Math.min(D.wound, 4) };
    if (D.wound >= 4 && D.alive) eliminate(st, D, A, rec);
    if (A.wound >= 4 && A.alive) eliminate(st, A, D, rec);
    return rec;
}

function eliminate(st, c, by, rec) {
    c.alive = false;
    c.wound = 4;
    st.grail.fallen += 1;
    if (by && by.alive) by.kills += 1;
    rec.fell = rec.fell ?? [];
    rec.fell.push(c.id);
    if (st.player.campId === c.id && st.player.role === 'servant') rec.notes.push('플레이어 서번트 소멸');
}

/** 마스터 습격(암살). 마스터는 서번트가 같은 구역에 있으면 방어가 올라간다 */
export function resolveMasterStrike(st, aId, dId, rng, opts = {}) {
    const A = campById(st, aId), D = campById(st, dId);
    const rec = { type: 'strike', day: st.war.day, phase: st.war.phase, zone: A.zone, a: aId, d: dId, rolls: {}, notes: [], wounds: {}, vis: 'zone' };
    const guardBonus = D.alive && D.zone === A.zone ? 3 : 0;
    const base = 3 + circuitMod(D.master.circuits);
    const atkVal = Math.max(A.stats.agi, A.stats.str) + (A.cls === 'assassin' ? 2 : 0) + (A.pass.pc ? 1 : 0);
    const defVal = base + guardBonus + (D.hidden ? 2 : 0);
    const ra = d20(rng), rd = d20(rng);
    const atkMod = A.fame + luckMod(A) + fatigueMod(A) + (A.hidden ? 2 : 0) + (opts.seal === 'boost' ? 4 : 0);
    const totalA = ra + 2 * atkVal + atkMod, totalD = rd + 2 * defVal;
    rec.rolls = { a: ra, d: rd, atkVal, defVal, atkMod, defMod: 0, totalA, totalD };
    rec.margin = totalA - totalD;
    rec.tier = tier(rec.margin);
    A.mana = Math.max(0, A.mana - 4);
    const dmg = { crush: 2, hit: 1, clash: 0, parried: 0, counter: 0 }[rec.tier];
    if (dmg) {
        D.master.wound += dmg;
        rec.wounds[D.id + ':master'] = dmg;
        if (D.master.wound >= 2) { D.master.alive = false; rec.notes.push('마스터 사망'); onMasterDeath(D); }
    }
    if (rec.tier === 'counter') { A.wound += 1; rec.wounds[A.id] = 1; }
    st.secrecy.violation += 2;
    A.exposure = clamp(A.exposure + 2, 0, 10);
    A.hidden = false;
    rec.after = { [A.id]: A.wound, [D.id]: D.wound };
    if (A.wound >= 4 && A.alive) eliminate(st, A, D, rec);
    return rec;
}

function onMasterDeath(c) {
    // 단독행동 랭크가 높을수록 오래 버틴다. 최소 2구간
    c.masterless = 2 + (c.pass.ia >= 3 ? (c.pass.ia - 2) * 2 : 0);
}

// ---------- 정보 공개 ----------
export function revealLevel(c, level, cause) {
    if (c.trueNameLevel >= level) return null;
    c.trueNameLevel = level;
    return { id: c.id, level, cause };
}

function revealFromClash(st, rec) {
    const out = [];
    const pid = st.player.campId;
    const inZone = c => c.alive && c.zone === rec.zone;
    const A = campById(st, rec.a), D = campById(st, rec.d);
    const witnessed = st.player.role === 'supervisor' ? (rec.expo ?? 0) >= 2 || !!rec.fell?.length :
        [A, D].some(c => c.id === pid) || (playerCamp(st) && inZone(playerCamp(st)));
    if (!witnessed) return out;
    for (const t of [A, D]) {
        if (t.id === pid) continue;
        const r1 = revealLevel(t, 1, '교전 목격');
        if (r1) out.push(r1);
        if (rec.mode === 'np' && t.id === rec.a) {
            const r2 = revealLevel(t, 2, '보구 목격');
            if (r2) out.push(r2);
            if (t.fame >= 1) { const r3 = revealLevel(t, 3, '보구와 지명도로 진명 특정'); if (r3) out.push(r3); }
        }
        if (rec.weak && t.id === rec.d) t.weaknessKnown = true;
    }
    return out;
}

/** 조사: 대상의 정보 단계를 1 올릴 기회. 성공 시 {ok, level} */
export function investigate(st, targetId, rng) {
    const T = campById(st, targetId);
    const P = playerCamp(st);
    const lvl = T.trueNameLevel;
    const dc = [10, 13, 15][Math.min(lvl, 2)] - (T.exposure >= 3 ? 2 : 0) - (T.fame >= 1 ? 1 : 0);
    let bonus = 0;
    if (st.player.role === 'supervisor') bonus += 3;
    else if (st.player.role === 'master') bonus += Math.max(0, circuitMod(P.master.circuits)) + 1;
    else bonus += P ? Math.max(0, P.stats.luk - 2) : 0; // 서번트: 행운이 정보운
    if (T.pass.pc) bonus -= T.pass.pc; // 기척 차단
    const r = d20(rng);
    const total = r + bonus;
    const ok = total >= dc;
    const rec = { type: 'investigate', target: targetId, rolls: { a: r, bonus, dc, total }, ok, notes: [] };
    if (ok) {
        if (lvl < 3) { T.trueNameLevel = lvl + 1; rec.level = T.trueNameLevel; }
        else if (!T.weaknessKnown) { T.weaknessKnown = true; rec.weak = true; }
        else if (!T.masterKnown) { T.masterKnown = true; rec.master = true; }
    }
    return rec;
}

// ---------- 메뉴 ----------
const ACTION_KO = {
    attack: '교전', np: '보구', strike: '마스터 습격', move: '이동', scout: '정찰', investigate: '조사', negotiate: '교섭',
    hide: '은신', rest: '휴식', seal: '영주 사용', flee: '후퇴', survey: '감시', warn: '경고 발령', cover: '은닉 작업', mediate: '중재',
};
export const actionName = t => ACTION_KO[t] ?? t;

function enemiesInZone(st, c) { return st.camps.filter(x => x.alive && x.id !== c.id && x.zone === c.zone); }

/** 현재 구간에서 플레이어가 고를 수 있는 행동 목록. id는 1부터 시작하는 번호와 일치 */
export function withDirect(menu) {
    if (!menu.length || menu.some(m => m.type === 'free')) return menu;
    const id = menu.length + 1;
    return [...menu, { id, type:'free', desc: '직접 행동 입력 — 예) ' + id + ' ' +
        (menu.some(m => m.type === 'survey') ? '시내를 감시한다' :
            menu.some(m => m.type === 'flee') ? '교전을 피해 후퇴한다' : '기척을 죽이고 몸을 숨긴다') }];
}
export function buildMenu(st, rng = Math.random) {
    return withDirect(standardMenu(st, rng));
}
function standardMenu(st, rng) {
    const menu = [];
    const add = (type, o = {}) => menu.push({ id: menu.length + 1, type, ...o });
    const role = st.player.role;
    if (st.war.ended) return [];
    if (role === 'supervisor') {
        add('survey', { desc: '관측 가능한 구역을 감시한다 (정보 단계 상승 기회)' });
        add('warn', { desc: '가장 눈에 띄는 진영에 경고를 발령한다' });
        add('cover', { desc: '은닉 작업으로 기록·목격자를 정리한다 (은닉 위반 감소)' });
        const ex = st.camps.filter(c => c.alive).sort((a, b) => b.exposure - a.exposure).slice(0, 2);
        if (ex.length === 2) add('mediate', { a: ex[0].id, b: ex[1].id, desc: `${ko(ex[0].cls)}${josa(ko(ex[0].cls),'와','과')} ${ko(ex[1].cls)}의 충돌을 중재한다` });
        add('rest', { desc: '관할을 정비하며 한 구간을 보낸다' });
        return menu;
    }
    const P = playerCamp(st);
    if (!P || !P.alive) return [];
    if (st.pending.encounter) {
        const e = st.pending.encounter;
        const foe = campById(st, e.by);
        add('attack', { target: foe.id, desc: '정면으로 맞선다 (일반 교전)' });
        add('np', { target: foe.id, desc: `보구를 해방해 응전한다 (마력 ${P.np.cost})`, disabled: P.mana < Math.round(P.np.cost * (P.master.alive ? 1 : 1.3)) });
        add('flee', { target: foe.id, desc: '교전을 피해 후퇴한다' });
        add('negotiate', { target: foe.id, desc: '말을 걸어 교전을 유예시킨다' });
        if (P.master.seals > 0 && st.player.role === 'master') add('seal', { target: foe.id, mode: 'rescue', desc: '영주를 소모해 위기를 벗어난다 (남은 영주 ' + P.master.seals + ')' });
        return menu;
    }
    const foes = enemiesInZone(st, P).filter(f => !P.truce[f.id]);
    if (foes.length) {
        const f = foes[0];
        add('attack', { target: f.id, desc: `${ko(f.cls)}${josa(ko(f.cls),'와','과')} 교전한다` });
        add('np', { target: f.id, desc: `보구를 해방한다 (마력 ${P.np.cost})`, disabled: P.mana < Math.round(P.np.cost * (P.master.alive ? 1 : 1.3)) });
        add('negotiate', { target: f.id, desc: `${ko(f.cls)}에게 교섭을 건다` });
        if (f.master.alive && (P.cls === 'assassin' || P.hidden)) add('strike', { target: f.id, desc: `${ko(f.cls)}의 마스터를 노린다` });
    } else {
        const known = st.camps.filter(c => c.alive && c.id !== P.id && c.trueNameLevel >= 1 && !(c.trueNameLevel >= 3 && c.weaknessKnown && c.masterKnown));
        const unk = st.camps.filter(c => c.alive && c.id !== P.id && !(c.trueNameLevel >= 3 && c.weaknessKnown && c.masterKnown));
        const t = (known[0] ?? unk[0]);
        if (t) add('investigate', { target: t.id, desc: `${ko(t.cls)}의 정체를 조사한다 (현재 단계 ${t.trueNameLevel})` });
    }
    // 이동 후보: 현재 구역 제외 2곳 (적이 있는 곳 우선)
    const withFoes = st.camps.filter(c => c.alive && c.id !== P.id && c.zone !== P.zone).map(c => c.zone);
    const zs = [...new Set(withFoes)].slice(0, 1);
    const others = ZONES.filter(z => z.id !== P.zone && !zs.includes(z.id) && !z.neutral).map(z => z.id);
    zs.push(pick(others, rng));
    for (const z of zs.slice(0, 2)) add('move', { zone: z, desc: `${zoneName(z)}${josa(zoneName(z),'로','으로')} 이동한다` });
    add('scout', { zone: P.zone, desc: `${zoneName(P.zone)} 일대를 정찰한다` });
    add('hide', { desc: '기척을 지우고 몸을 숨긴다' });
    add('rest', { desc: P.wound > 0 ? '휴식하며 상처와 마력을 회복한다' : '휴식하며 마력을 회복한다' });
    if (st.player.role === 'master' && P.master.seals > 0 && P.mana < 40) add('seal', { mode: 'refill', desc: '영주로 서번트에게 마력을 보충한다 (남은 영주 ' + P.master.seals + ')' });
    return menu;
}

// ---------- 행동 해석 (플레이어) ----------
export function applyPlayerAction(st, actionId, rng) {
    const menu = st.pending.menu;
    const a = menu.find(m => m.id === Number(actionId));
    if (a?.type === 'free') return { ok:false, error:'번호 뒤에 행동을 적어 주세요.' };
    if (!a) return { ok: false, error: '유효하지 않은 선택지' };
    if (a.disabled) return { ok: false, error: '현재 선택할 수 없는 행동 (마력 부족 등)' };
    const P = playerCamp(st);
    const res = { ok: true, action: a, recs: [], notes: [] };
    const enc = st.pending.encounter;
    st.pending.encounter = null;
    switch (a.type) {
        case 'attack': res.recs.push(afterClash(st, resolveClash(st, P.id, a.target, 'melee', rng, {}))); break;
        case 'np': res.recs.push(afterClash(st, resolveClash(st, P.id, a.target, 'np', rng, {}))); break;
        case 'strike': res.recs.push(afterClash(st, resolveMasterStrike(st, P.id, a.target, rng, {}))); break;
        case 'move': P.zone = a.zone; P.hidden = false; res.notes.push(`${zoneName(a.zone)}${josa(zoneName(a.zone),'로','으로')} 이동`); break;
        case 'hide': {
            const bonus = P.pass.pc + (P.cls === 'assassin' ? 2 : 0);
            const r = d20(rng) + bonus;
            P.hidden = r >= 9; P.exposure = Math.max(0, P.exposure - 2);
            res.recs.push({ type: 'hide', ok: P.hidden, rolls: { a: r - bonus, bonus, dc: 9, total: r } });
            break;
        }
        case 'rest': {
            if (!P) { res.notes.push('정비'); break; }
            P.mana = Math.min(100, P.mana + 20);
            if (P.wound > 0 && P.wound < 4 && (!enc)) { P.wound -= 1; res.notes.push('상처가 한 단계 회복'); }
            P.exposure = Math.max(0, P.exposure - 1);
            res.notes.push('마력 +20');
            break;
        }
        case 'scout': {
            const r = d20(rng) + Math.max(P.stats.agi, 2);
            const found = st.camps.filter(c => c.alive && c.id !== P.id && c.zone === P.zone);
            const hiddenOnes = found.filter(c => c.hidden);
            const out = { type: 'scout', zone: P.zone, rolls: { a: r - Math.max(P.stats.agi, 2), bonus: Math.max(P.stats.agi, 2), total: r, dc: 10 }, ok: r >= 10, seen: [], notes: [] };
            if (out.ok) {
                for (const c of found) {
                    if (c.hidden && r < 10 + c.pass.pc * 2) continue;
                    out.seen.push(c.id);
                    const rv = revealLevel(c, 1, '정찰');
                    if (rv) res.notes.push(`${ko(c.cls)}의 외형·성향 파악`);
                }
                // 소문: 다른 구역의 높은 노출 진영 위치
                const loud = st.camps.filter(c => c.alive && c.id !== P.id && c.exposure >= 3 && c.zone !== P.zone)[0];
                if (loud) out.rumor = { id: loud.id, zone: loud.zone };
            }
            res.recs.push(out);
            break;
        }
        case 'investigate': res.recs.push(investigate(st, a.target, rng)); break;
        case 'negotiate': {
            const T = campById(st, a.target);
            const bonus = (P.align[1] === 'Good' ? 1 : 0) + (P.fame >= 1 ? 1 : 0) - (T.aggr > 1 ? 2 : 0) - (T.aggr > 2 ? 2 : 0);
            const r = d20(rng) + bonus;
            const dc = 12 + Math.max(0, T.aggr);
            const ok = r >= dc;
            if (ok) { P.truce[T.id] = 2; T.truce[P.id] = 2; }
            res.recs.push({ type: 'negotiate', target: T.id, ok, rolls: { a: r - bonus, bonus, dc, total: r } });
            break;
        }
        case 'flee': {
            const foe = campById(st, a.target);
            const r = d20(rng) + P.stats.agi * 1, dc = 8 + foe.stats.agi;
            const ok = r >= dc;
            if (ok) { P.zone = pick(ZONES.filter(z => z.id !== P.zone && !z.neutral).map(z => z.id), rng); P.hidden = false; }
            else { res.recs.push(afterClash(st, resolveClash(st, foe.id, P.id, 'melee', rng, { surprise: true }))); }
            res.recs.unshift({ type: 'flee', ok, rolls: { a: r - P.stats.agi, bonus: P.stats.agi, dc, total: r } });
            break;
        }
        case 'seal': {
            if (P.master.seals <= 0) { res.notes.push('영주 없음'); break; }
            P.master.seals -= 1;
            if (a.mode === 'refill') { P.mana = Math.min(100, P.mana + 50); res.notes.push('영주 1획 소모, 마력 +50'); }
            else { P.zone = 'church'; P.hidden = false; res.notes.push('영주 1획 소모, 위기 이탈(교회 구역으로 이동)'); }
            break;
        }
        case 'survey': {
            const targets = st.camps.filter(c => c.alive && c.trueNameLevel < 1);
            const t = targets.length ? pick(targets, rng) : null;
            const r = d20(rng) + 3;
            const ok = r >= 9;
            if (ok && t) { revealLevel(t, 1, '감시'); res.notes.push(`${ko(t.cls)} 외형·성향 파악`); }
            // 최신 이벤트의 모든 교전을 파악
            res.recs.push({ type: 'survey', ok, rolls: { a: r - 3, bonus: 3, total: r, dc: 9 } });
            break;
        }
        case 'warn': {
            const t = st.camps.filter(c => c.alive).sort((x, y) => y.exposure - x.exposure)[0];
            if (t) { t.exposure = Math.max(0, t.exposure - 3); t.warned = 2; st.secrecy.violation = Math.max(0, st.secrecy.violation - 2); res.notes.push(`${ko(t.cls)}에게 경고 발령`); }
            break;
        }
        case 'cover': st.secrecy.violation = Math.max(0, st.secrecy.violation - 3); res.notes.push('은닉 위반 -3'); break;
        case 'mediate': {
            const A = campById(st, a.a), B = campById(st, a.b);
            const r = d20(rng) + 4, dc = 12 + Math.max(A.aggr, B.aggr, 0);
            const ok = r >= dc;
            if (ok) { A.truce[B.id] = 3; B.truce[A.id] = 3; }
            res.recs.push({ type: 'mediate', a: A.id, b: B.id, ok, rolls: { a: r - 4, bonus: 4, total: r, dc } });
            break;
        }
        default: break;
    }
    P && (P.guard = a.type === 'hide' || a.type === 'flee');
    return res;
}

function afterClash(st, rec) {
    st.events.push(rec);
    rec.reveals = revealFromClash(st, rec);
    return rec;
}

// ---------- NPC ----------
const W = [ // [rest, move, scout, attack, hide, negotiate] 구간별 가중치
    [3, 3, 3, 2, 2, 1],
    [2, 3, 3, 4, 2, 1],
    [1, 3, 3, 6, 2, 1],
    [1, 2, 2, 8, 3, 0],
];
const ACT = ['rest', 'move', 'scout', 'attack', 'hide', 'negotiate'];

function chooseNpcAction(st, c, rng) {
    const w = [...W[st.war.phase]];
    if (c.wound >= 3) { w[0] += 6; w[4] += 3; w[3] = 0; }
    else if (c.wound >= 2) { w[0] += 2; w[3] = Math.max(0, w[3] - 2); }
    if (c.mana < 30) { w[0] += 3; w[3] = Math.max(0, w[3] - 2); }
    w[3] += Math.max(-2, Math.min(3, c.aggr));
    w[3] += Math.floor(st.war.day / 2) + (alive(st).length <= 3 ? 3 : 0); // 전쟁이 길어질수록 격화
    w[0] = Math.max(1, w[0] - Math.floor(st.war.day / 4));
    if (c.cls === 'assassin') { w[4] += 1; w[3] += st.war.phase === 3 ? 1 : 0; }
    if (c.cls === 'caster') { w[0] += 1; w[1] -= 1; }
    if (st.war.finale) { w[3] += 30; w[0] = 0; w[4] = 0; w[1] = 0; w[2] = 0; w[5] = 0; }
    let tot = w.reduce((s, v) => s + Math.max(0, v), 0);
    let r = rng() * tot;
    for (let i = 0; i < w.length; i++) { r -= Math.max(0, w[i]); if (r <= 0) return ACT[i]; }
    return 'rest';
}

function npcTurn(st, c, rng, queue) {
    if (c.masterless != null && c.masterless <= 0) return;
    const act = chooseNpcAction(st, c, rng);
    if (act === 'rest') {
        c.mana = Math.min(100, c.mana + 18);
        if (c.wound > 0 && rng() < 0.3) c.wound -= 1;
        c.hidden = false; c.exposure = Math.max(0, c.exposure - 1);
    } else if (act === 'hide') {
        c.hidden = rng() < 0.65 + c.pass.pc * 0.05;
        c.exposure = Math.max(0, c.exposure - 2);
    } else if (act === 'move') {
        const foes = st.camps.filter(x => x.alive && x.id !== c.id);
        const ctr = foes.length && rng() < 0.5 ? pick(foes, rng).zone : pick(ZONES.filter(z => !z.neutral).map(z => z.id), rng);
        c.zone = ctr; c.hidden = false;
    } else if (act === 'scout') {
        c.exposure = Math.max(0, c.exposure - 1);
    } else if (act === 'negotiate') {
        const t = st.camps.filter(x => x.alive && x.id !== c.id && x.zone === c.zone)[0];
        if (t && rng() < 0.4 - Math.max(0, t.aggr) * 0.08) { c.truce[t.id] = 2; t.truce[c.id] = 2; }
    } else if (act === 'attack') {
        // 대상 선정: 진행 중인 휴전 제외, 부상자·고노출자 우선
        const cand = st.camps.filter(x => x.alive && x.id !== c.id && !c.truce[x.id] && !(c.zone === 'church'));
        if (!cand.length) return;
        const sc = cand.map(x => ({ x, s: (x.wound * 2) + x.exposure + (x.zone === c.zone ? 4 : 0) + rng() * 4 - (x.wound >= 4 ? 99 : 0) }));
        sc.sort((a, b) => b.s - a.s);
        const t = sc[0].x;
        if (t.zone !== c.zone) { c.zone = t.zone; c.hidden = false; if (!st.war.finale && rng() < 0.5) return; }
        queue.push({ c, t });
    }
}

function runNpcCombat(st, rng, queue) {
    const P = playerCamp(st);
    // 개시 순서: 민첩
    queue.sort((a, b) => b.c.stats.agi - a.c.stats.agi + (rng() - 0.5));
    for (const { c, t } of queue) {
        if (!c.alive || !t.alive || c.truce[t.id]) continue;
        if (c.zone !== t.zone) continue;
        // 플레이어 진영 습격 → 조우 이벤트로 넘긴다 (한 구간 1회)
        if (P && t.id === P.id && P.alive && st.player.role !== 'supervisor') {
            if (st.pending.encounter) continue;
            if (rng() < (P.hidden ? 0.7 : 0.4)) continue; // 상대가 플레이어를 놓침 (연속 습격 완화)
            st.pending.encounter = { by: c.id, zone: c.zone, mode: 'melee' };
            st.events.push({ type: 'encounter', day: st.war.day, phase: st.war.phase, zone: c.zone, a: c.id, d: P.id, vis: 'zone', notes: [] });
            continue;
        }
        if (P && c.id === P.id) continue;
        const useNp = c.mana >= c.np.cost + 10 && (rng() < 0.35 + (c.wound >= 2 ? 0.2 : 0) + (st.war.finale ? 0.4 : 0));
        const mode = useNp ? 'np' : (c.cls === 'caster' && rng() < 0.6) ? 'magic' : 'melee';
        // 마스터 습격: 어새신 계열 일부
        if (c.cls === 'assassin' && t.master.alive && rng() < 0.25) {
            afterClash(st, resolveMasterStrike(st, c.id, t.id, rng, {}));
            continue;
        }
        const useSeal = c.master.alive && c.master.seals > 0 && mode === 'np' && c.mana < c.np.cost && rng() < 0.5;
        if (useSeal) { c.master.seals -= 1; c.mana = Math.min(100, c.mana + 50); }
        afterClash(st, resolveClash(st, c.id, t.id, mode, rng, { surprise: c.hidden }));
        // NPC 위기 시 영주
        if (t.alive && t.wound >= 3 && t.master.alive && t.master.seals > 0 && rng() < 0.6) {
            t.master.seals -= 1; t.wound = 2; t.zone = 'church'; st.events.push({ type: 'sealRescue', zone: c.zone, id: t.id, vis: 'zone' });
        }
    }
}

// ---------- 구간 진행 ----------
function regen(st) {
    for (const c of alive(st)) {
        const z = zoneOf(c.zone);
        const sup = supplyMod(c);
        const base = 8 + sup * 2 + (z?.mana ?? 0) * 3;
        c.mana = clamp(c.mana + Math.max(2, base), 0, 100);
        c.burstUsed = false; c.npUsed = false;
        for (const k of Object.keys(c.truce)) { c.truce[k] -= 1; if (c.truce[k] <= 0) delete c.truce[k]; }
        if (c.warned) c.warned -= 1;
    }
}

function maskerlessTick(st) {
    for (const c of alive(st)) {
        if (c.masterless != null) {
            c.masterless -= 1;
            if (c.masterless <= 0 && c.alive) {
                c.alive = false; c.wound = 4; st.grail.fallen += 1;
                st.events.push({ type: 'vanish', zone: c.zone, id: c.id, vis: 'public', day: st.war.day, phase: st.war.phase });
            }
        }
    }
}

function supervisorStep(st, rng) {
    if (st.secrecy.violation >= 10) {
        st.secrecy.alert += 1;
        const t = alive(st).sort((a, b) => b.exposure - a.exposure)[0];
        if (t) {
            t.mana = Math.max(0, t.mana - 20);
            st.secrecy.violation = 4;
            st.events.push({ type: 'overseer', id: t.id, vis: 'public', day: st.war.day, phase: st.war.phase, notes: [`감독관이 ${ko(t.cls)} 진영에 은닉 위반 제재(마력 -20)`] });
        }
    }
}

/** 한 구간을 진행: NPC 행동 → 노출·마력·타이머 → 종료 판정 → 구간/일 이동 */
export function advanceWorld(st, rng) {
    const P = playerCamp(st);
    const queue = [];
    if (st.war.finale) { const L = alive(st); const fz = zoneOf(L[0]?.zone)?.neutral ? 'forest' : L[0]?.zone; for (const x of L) { if (x.zone !== fz) { x.zone = fz; x.hidden = false; } } }
    for (const c of alive(st)) {
        if (P && c.id === P.id && st.player.role !== 'supervisor') continue; // 플레이어 진영은 직접 행동
        if (st.pending.encounter && c.id === st.pending.encounter.by) continue;
        npcTurn(st, c, rng, queue);
    }
    runNpcCombat(st, rng, queue);
    maskerlessTick(st);
    supervisorStep(st, rng);
    // 노출 자연 감소
    for (const c of alive(st)) { c.exposure = Math.max(0, c.exposure - 1); }
    regen(st);
    // 성배 각성: 둘만 남으면 피날레
    const left = alive(st);
    if (!st.war.finale && st.war.size >= 4 && left.length >= 2 && left.length <= (st.war.size >= 6 ? 3 : 2)) {
        st.war.finale = true;
        st.events.push({ type: 'finale', vis: 'public', day: st.war.day, phase: st.war.phase, notes: [`성배가 각성했다. 남은 ${left.length}개 진영은 서로를 피할 수 없다.`] });
        for (const c of left) c.truce = {};
    }
    const end = checkEnding(st);
    const foe = campById(st, st.pending.encounter?.by);
    if (st.pending.encounter && (end || !foe?.alive || foe.zone !== P?.zone)) {
        st.pending.encounter = null;
        st.events = st.events.filter(e => e.type !== 'encounter');
    }
    // 구간/일 이동
    st.war.turn += 1;
    const dayEnded = st.war.phase === 3;
    const expired = dayEnded && st.war.day >= st.war.maxDay;
    if (dayEnded) endOfDay(st, rng);
    if (end || expired) {
        st.war.ended = end || forcedEnding(st);
        st.pending.encounter = null;
        st.events = st.events.filter(e => e.type !== 'encounter');
    } else if (dayEnded) {
        st.war.day += 1;
        st.war.phase = 0;
    } else st.war.phase += 1;
    return { end: st.war.ended, dayEnded };
}

function endOfDay(st, rng) {
    for (const c of alive(st)) {
        c.mana = clamp(c.mana + 10, 0, 100);
        if (c.wound > 0 && rng() < 0.25) c.wound -= 1;
    }
    const falls = [...new Set([...st.log, ...st.events].filter(e => e.day === st.war.day).flatMap(e => e.type === 'vanish' ? [e.id] : e.fell ?? []))];
    st.summaries.push({
        day: st.war.day,
        alive: alive(st).length,
        fallen: falls,
        violation: st.secrecy.violation,
    });
}

export function checkEnding(st) {
    const left = alive(st);
    const P = playerCamp(st);
    if (st.player.role === 'servant' && P && !P.alive) return { type: 'player_fell', winner: null, note: '플레이어의 서번트가 소멸했다.' };
    if (st.player.role === 'master' && P) {
        if (!P.master.alive) return { type: 'player_dead', winner: null, note: '플레이어(마스터)가 사망했다.' };
        if (!P.alive) {
            // 서번트를 잃은 마스터: 교회 보호 판정은 확장에서 서술. 엔진은 탈락으로 처리
            return { type: 'player_lost_servant', winner: null, note: '플레이어의 서번트가 소멸했다.' };
        }
    }
    if (left.length === 1) return { type: 'last_standing', winner: left[0].id, note: '마지막까지 남은 진영이 성배를 얻었다.' };
    if (left.length === 0) return { type: 'annihilation', winner: null, note: '전 진영이 소멸했다.' };
    return null;
}

function forcedEnding(st) {
    const left = alive(st);
    const sc = left.map(c => ({ c, s: c.kills * 3 + (4 - c.wound) + (c.master.alive ? 2 : 0) + c.mana / 50 }));
    sc.sort((a, b) => b.s - a.s);
    const top = sc[0]?.c ?? null;
    return { type: 'time_up', winner: null, leading: top ? top.id : null, survivors: left.map(c => c.id), note: '14일차가 종료되었다. 성배는 미결 상태로 남았다.' };
}

// ---------- 한 사이클 (플레이어 행동 → 월드) ----------
export function takeTurn(st, actionId, rng) {
    if (st.war.ended) return {ok:false, error:'종료된 전쟁입니다.'};
    const saved = st.events;
    st.events = [];
    const res = applyPlayerAction(st, actionId, rng);
    if (!res.ok) { st.events = saved; return res; }
    // 플레이어 행동 직후 종료 판정 (플레이어 탈락 등)
    const pre = checkEnding(st);
    if (pre) { st.war.ended = pre; st.war.turn++; }
    let adv = { end: st.war.ended, dayEnded: false };
    if (!st.war.ended) adv = advanceWorld(st, rng);
    res.advance = adv;
    // 로그 누적(최근 120개 유지)
    for (const e of st.events) st.log.push(e);
    if (st.log.length > 120) st.log.splice(0, st.log.length - 120);
    st.pending.menu = st.war.ended ? [] : buildMenu(st, rng);
    return res;
}

export function startWar(st, rng) {
    st.pending.menu = buildMenu(st, rng);
    return st;
}

// ---------- 시각화 가능한 요약 ----------
export function statusLine(st) {
    const P = playerCamp(st);
    const base = `${st.war.day}일차 ${PHASES[st.war.phase]} (${st.war.turn + (st.war.ended ? 0 : 1)}/${st.war.maxDay * 4})`;
    const left = alive(st).length;
    return { base, alive: `${left}/${st.war.size}`, violation: st.secrecy.violation, P };
}

// ---------- 페르소나 포인트 예산 검증 ----------
export const CLASS_BASE_SUM = { saber: 18, lancer: 15, archer: 11, rider: 12, caster: 14, assassin: 13, berserker: 9 };
export const BUDGET = {
    saber: { low: 16, std: 19, high: 22 }, lancer: { low: 14, std: 19, high: 21 }, archer: { low: 14, std: 17, high: 22 },
    rider: { low: 15, std: 18, high: 20 }, caster: { low: 11, std: 14, high: 18 }, assassin: { low: 11, std: 16, high: 19 },
    berserker: { low: 13, std: 18, high: 20 },
};
/** persona = {cls, stats:{str,end,agi,mag,luk} (1~5), nps:[{name,rank}], weaknesses:[...]} */
export function validateServantPersona(p, difficulty = 'std') {
    const errs = [];
    const b = CLASS_BASE[p.cls];
    if (!b) return { ok: false, errs: ['알 수 없는 클래스'], total: 0, budget: 0 };
    const keys = ['str', 'end', 'agi', 'mag', 'luk'];
    let total = 0;
    keys.forEach((k, i) => {
        const v = p.stats?.[k];
        if (!(v >= 1 && v <= 5)) errs.push(`${k}: 1(E)~5(A) 범위여야 함`);
        else {
            total += v;
            if (Math.abs(v - b[i]) > 2) errs.push(`${k}: 클래스 기본(${b[i]})에서 ±2 이내여야 함`);
        }
    });
    const nps = p.nps ?? [];
    if (nps.length < 1) errs.push('보구가 1개 이상 필요');
    if (nps.length > 3) errs.push('보구는 최대 3개');
    for (const n of nps) { const r = parseRank(n.rank); if (r.ex || (r.v ?? 9) > 5) errs.push(`보구 '${n.name}': 랭크는 E~A만 허용`); }
    const weak = (p.weaknesses ?? []).filter(Boolean);
    if (weak.length < 1) errs.push('약점이 1개 이상 필요');
    const refund = Math.min(2, Math.max(0, weak.length - 1));
    const budget = (BUDGET[p.cls]?.[difficulty] ?? BUDGET[p.cls].std) + refund;
    if (total > budget) errs.push(`포인트 초과: ${total} > ${budget}`);
    return { ok: errs.length === 0, errs, total, budget };
}

/** 서번트 페르소나 → initCamp용 personaServant */
export function personaToServant(p) {
    const n0 = p.nps?.[0] ?? { name: '불명', rank: 'C' };
    const np = parseRank(n0.rank).v ?? 3;
    return {
        stats: { str: p.stats.str, end: p.stats.end, agi: p.stats.agi, mag: p.stats.mag, luk: p.stats.luk, np },
        mr: p.mr ?? 0,
        np: { name: n0.name, rank: n0.rank, range: p.nps?.[0]?.range ?? 'person' },
    };
}
