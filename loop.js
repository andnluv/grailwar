// 성배전쟁 시뮬 — 한 판의 생성·진행 글루 (순수 로직, DOM 비의존)
import { classify } from './decisions.js';
import * as E from './engine.js';
import { weaknessFor } from './weakness.js';
import { buildPanel, buildOpeningPrompt, buildResultPrompt, DIRECTIVE } from './panel.js';

/** "3", "3번", "3. ...", "[3] ..." 로 시작하는 입력만 선택지로 인정 */
export function parseChoice(text) {
    const m = String(text ?? '').trim().match(/^[\[(]?\s*(\d{1,2})\s*(?:[\])]|번|[.:])?(?=\s|$)/);
    return m ? Number(m[1]) : null;
}

/** applyPlayer를 거친 camps에 런타임 필드를 채워 전쟁 상태를 만든다 */
export function initWar({ camps, player, byNo, persona = null, rng = Math.random, rosterMode = 'random', classTendency = true }) {
    const out = camps.map(c => {
        const entry = byNo.get(c.servantNo) ?? { cls: c.cls, rarity: 3, tags: [], align: [null, null] };
        const usePersona = c.servantPlayer && persona?.type === 'servant';
        const cc = E.initCamp(c, entry, rng, usePersona ? { personaServant: E.personaToServant(persona) } : {});
        if (usePersona && persona.align) cc.align = persona.align;
        cc.weaknessList = usePersona ? (persona.weaknesses ?? []).filter(Boolean) : weaknessFor(entry).map(w => w.t);
        if (c.master?.kind === 'player' && persona?.type === 'master') {
            cc.master.name = persona.name || null;
            cc.master.circuits = persona.circuits || 'C';
        }
        return cc;
    });
    const st = E.newWarState(out, { player, rosterMode, classTendency });
    st.persona = persona;
    E.startWar(st, rng);
    st.resultPrompt = buildOpeningPrompt(st, byNo);
    st.lastPanel = buildPanel(st, byNo, null);
    return st;
}

const note = t => [...DIRECTIVE, '', t].join('\n');

/** 사용자 입력 처리. handled=false면 확장은 개입하지 않는다(전쟁 미진행/종료 상태 포함). */
export function handleSend(st, text, byNo, rng = Math.random, direct = null) {
    if (!st || st.war.ended) return { handled: false };
    const n = parseChoice(text);
    if (n == null) {
        st.resultPrompt = note('[자유 입력] 플레이어가 선택지 대신 자유롭게 행동·대화한다. 시간은 흐르지 않았고 판정은 없다. 전투·정보 공개·생사 같은 확정되지 않은 결과를 만들지 말 것. 판정이 필요한 행동이면 선택지 번호로 진행하라고 짧게 암시한다.');
        st.lastPanel = buildPanel(st, byNo, null);
        return { handled: true, free: true };
    }
    const when = { day: st.war.day, phase: st.war.phase };
    const snap = JSON.stringify({ ...st, entries: undefined, prevSnap: undefined, resultPrompt: undefined, lastPanel: undefined });
    const res = E.takeTurn(st, n, rng);
    if (!res.ok) {
        st.resultPrompt = note(`[입력 오류] ${res.error}. 시간은 흐르지 않았다. 같은 장면에서 선택을 다시 기다린다는 점만 한두 문장으로 서술한다.`);
        st.lastPanel = buildPanel(st, byNo, null);
        return { handled: true, error: res.error };
    }
    st.prevSnap = snap;
    st.direct = direct;
    if (direct) res.direct = direct;
    st.resultPrompt = buildResultPrompt(st, res, byNo, when);
    st.lastPanel = buildPanel(st, byNo, res);
    return { handled: true, res };
}

/** 직전 구간 되돌리기 (1단계). 성공하면 새 상태 객체 반환, 불가하면 null */
export function undoTurn(st, byNo) {
    if (!st?.prevSnap) return null;
    const prev = upgrade(JSON.parse(st.prevSnap), byNo);
    if (!prev.entries && st.entries) prev.entries = st.entries;
    prev.resultPrompt = note('[되돌림] 직전 구간이 취소되었다. 같은 시점에서 선택을 다시 기다린다. 한두 문장으로 장면만 유지한다.');
    prev.lastPanel = buildPanel(prev, byNo, null);
    return prev;
}

// 저장된 행동 번호와 판정을 유지하고 누락된 마지막 선택지만 덧붙인다.
export function upgrade(st, byNo) {
    if (!st?.war || st.v >= 3) return st;
    st.v = 3;
    const selected = st.camps.filter(c => c.servantNo != null).map(c => byNo.get(c.servantNo));
    if (selected.length && selected.every(Boolean)) st.entries = structuredClone(selected);
    if (st.war.ended) {
        st.pending = { encounter:null, menu:[] };
        if (st.war.ended.type === 'time_up') {
            st.war.phase = 3;
            st.resultPrompt = st.resultPrompt?.replace('지금은 14일차 아침','지금은 14일차 심야');
        }
    } else st.pending.menu = E.withDirect(st.pending.menu);
    const log = st.lastPanel?.match(/<details class="gw-log">[\s\S]*?<\/details>/)?.[0] ?? '';
    st.lastPanel = buildPanel(st, byNo).replace(/(?=<div class="gw-(?:menu|warn|end)")/, () => log);
    return st;
}

export async function processInput(st, text, byNo, generate, rng = Math.random) {
    if (!st?.war || st.war.ended) return { handled:false };
    const n = parseChoice(text);
    if (!st.pending.menu.some(m => m.type === 'free' && m.id === n)) return handleSend(st, text, byNo, rng);
    const body = text.trim().replace(/^[\[(]?\s*\d{1,2}\s*(?:[\])]|번|[.:])?\s*/, '').trim();
    const decision = body && await classify(st.pending.menu, body, generate);
    if (!decision?.id) {
        const error = body ? '지금 가능한 행동으로 분류할 수 없습니다. 다시 입력해 주세요.' : '번호 뒤에 행동을 적어 주세요.';
        st.resultPrompt = note('[입력 안내] ' + error + ' 시간과 판정은 그대로 두고 안내만 한다.');
        return { handled:true, error };
    }
    return handleSend(st, String(decision.id), byNo, rng, { ...decision, text:body });
}
