// 신규 채팅의 소환 대기 → 파트너 확정 → 다른 진영 편성
import { MASTERS, PAIRS, WAR_LABEL, assignMasters, generateNpcMaster } from './masters.js';
import { REGULAR } from './pool.js';
import { PRESETS, generateRoster, toCamps, className, dname } from './roster.js';
import { aiPick } from './decisions.js';
import { initWar } from './loop.js';
import { GW_OPEN, GW_CLOSE, DIRECTIVE } from './panel.js';
import { zoneName } from './engine.js';

export const KEYWORDS = ['명예','충성','보호','구원','탐구','야망','복수','쾌락','자유','의무'];
// 소실된 원작 마스터 궁합표를 대신하는 시뮬레이션용 가설. 공식 프로필에 쓰지 않는다.
const profiles = {
    kiritsugu:'NG 구원 의무', tokiomi:'LN 명예 탐구', kayneth:'LN 명예 야망', waver:'NG 탐구 자유',
    ryuunosuke:'CE 쾌락 탐구', kirei:'LE 탐구 쾌락', kariya:'CG 보호 복수', shirou:'NG 구원 보호',
    rin:'LG 의무 탐구', bazett:'LN 충성 의무', sakura:'NG 보호', souichirou:'NN 충성', illya:'CN 복수 자유',
    leo:'LN 의무 명예', dan:'LN 명예 충성', ranrukun:'CN 자유', shinji:'CN 야망', alice:'NN 자유',
    julius:'LN 충성 의무', rani:'LN 탐구', gordes:'LN 야망 명예', darnic:'LE 야망 탐구', fiore:'LG 보호 의무',
    celenike:'CE 쾌락', roche:'NN 탐구', caules:'NG 보호 자유', hyouma:'NE 야망', kairi:'CN 자유 보호',
    shirokoto:'LG 구원', tine:'LG 의무 보호', ayaka:'NG 자유', dris:'LN 명예', francesca:'CE 쾌락 탐구',
    manaka:'CN 자유', kohaku:'NN 복수',
};
export function masterPool(persona, policy, rng = Math.random) {
    const list = policy === 'npc-only' ? [] : Object.entries(MASTERS).map(([key, m]) => {
        const [code, ...keywords] = profiles[key].split(' ');
        const war = PAIRS.find(row => row[3] === key)?.[2];
        const align = [{L:'Lawful',N:'Neutral',C:'Chaotic'}[code[0]], {G:'Good',N:'Balanced',E:'Evil'}[code[1]]];
        return { kind:'canon', key, name:m.ko, en:m.en, war, warLabel:WAR_LABEL[war], align, temperament:keywords.join(' ') };
    });
    for (let i = 0; i < 6; i++) {
        const m = generateNpcMaster(persona, rng);
        if (list.some(x => x.name === m.name)) m.name += ' ' + (i + 1);
        list.push({ ...m, align: [null, persona?.align?.[1] ?? 'Balanced'] });
    }
    return list;
}

export function weight(p, c) {
    return [0, 1].reduce((w,i) => p?.align?.[i] && p.align[i] === c.align?.[i] ? w * 2 : w, 1);
}
function draw(pool, p, rng) {
    const weights = pool.map(c => weight(p, c));
    let n = rng() * weights.reduce((a,b) => a + b, 0);
    const i = weights.findIndex(w => (n -= w) < 0);
    return pool[i < 0 ? pool.length - 1 : i];
}

export function servantPool(servants, o) {
    // 파트너 후보와 상대 진영의 모드를 분리한다. 고정·직접 선택은 남은 클래스에 적용한다.
    const pool = servants.filter(s => REGULAR.includes(s.cls) && !s.fun && (o.scope === 'all' || s.core));
    if (o.method === 'catalyst') return pool.filter(s => s.no === Number(o.catalyst));
    if (o.method === 'class') return pool.filter(s => s.cls === o.summonClass);
    return pool;
}

export async function choose(pool, p, text, generate, rng = Math.random) {
    if (!pool.length) throw new Error('소환 후보가 없습니다. 풀과 지정 조건을 확인하세요.');
    if (pool.length === 1) return { choice:pool[0], source:'fixed', reason:'지정 조건에 맞는 유일한 후보' };
    let fallback = 'off';
    if (generate) {
        const available = [...pool], shortlist = [];
        while (available.length && shortlist.length < 10) {
            const c = draw(available, p, rng);
            shortlist.push(c);
            available.splice(available.indexOf(c), 1);
        }
        const result = await aiPick(shortlist, p, text, generate);
        if (result.choice) return result;
        fallback = result.source;
    }
    const choice = draw(pool, p, rng);
    const matches = Math.log2(weight(p, choice));
    return { choice, source:'weighted', fallback, reason: matches ? '성향 ' + matches + '개 축 일치에 따른 가중 추첨' : '소환 후보 중 추첨' };
}

const escapeHtml = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
export function prepare(o, servants) {
    const role = o.playerRole;
    const persona = o.persona?.type === role ? structuredClone(o.persona) : null;
    const setup = { ...o, persona };
    const master = role === 'master';
    if (master && !servantPool(servants, setup).length) throw new Error('소환 조건에 맞는 후보를 선택하세요.');
    const how = o.method === 'catalyst' ? '촉매 · ' + dname(servantPool(servants, setup)[0]) :
        o.method === 'class' ? className(o.summonClass) + ' 지정 (궁합 소환)' : '촉매 없음 (궁합 소환)';
    const who = master ? (persona?.name || '무명') + ' · 회로 ' + (persona?.circuits || 'C') :
        (persona?.cls ? className(persona.cls) : '클래스 무작위') + ' · ' + (persona?.name || '무명');
    const hint = master ? '영창, 촉매를 놓는 행동, 소원 등을 자유롭게 입력하세요.' : '부름에 응답하는 말이나 행동을 자유롭게 입력하세요.';
    const lastPanel = GW_OPEN + '<div class="gw-panel gw-prelude"><div class="gw-head">⟦ 소환 준비 ⟧</div><div class="gw-r gw-me"><b>' +
        (master ? '마스터' : '나') + '</b> ' + escapeHtml(who) + '</div>' +
        (master ? '<div class="gw-r">소환 방식 · ' + escapeHtml(how) + '</div>' : '') +
        '<div class="gw-hint">' + hint + '</div></div>' + GW_CLOSE;
    return { v:3, setup, player:{role, campId:null}, lastPanel, resultPrompt:'[소환 대기] 아직 계약과 판정이 이루어지지 않았다. 소환 결과를 임의로 정하지 않는다.' };
}

export async function start(o, servants, text, generate, detail, rng = Math.random) {
    const role = o.playerRole;
    const isMaster = role === 'master';
    const p = o.persona?.type === role ? o.persona : null;
    const player = { role, campId: role === 'supervisor' ? null : 'c1' };
    let partner, master, result;
    if (isMaster) {
        result = await choose(servantPool(servants, o), p, text, generate, rng);
        partner = result.choice;
        master = { kind:'player', name:p?.name, specialty:p?.specialty, wish:p?.wish };
    } else if (role === 'servant') {
        result = await choose(masterPool(p, o.masterPolicy, rng), p, text, generate, rng);
        master = result.choice;
        partner = { no:null, name:p?.name || '오리지널 서번트', cls:p?.cls || REGULAR[Math.floor(rng()*7)] };
    }
    const { roster, warnings } = generateRoster(servants, { ...o, partner, rng });
    const others = roster.slice(partner ? 1 : 0);
    const masters = assignMasters(others, {
        war:o.mode === 'fixed' ? PRESETS[o.preset]?.war : null, policy:o.masterPolicy, rng,
        reserved:master?.key ? [master.key] : [], names:master?.name ? [master.name] : [],
    });
    if (partner) masters.unshift(master);
    const camps = toCamps(roster, masters);
    if (role === 'servant') camps[0].servantPlayer = true;
    const selected = roster.filter(s => s.no != null);
    const failed = await detail?.(selected);
    if (failed?.length) warnings.push('상세 정보 ' + failed.length + '건을 받지 못해 기본 능력치를 사용합니다.');
    const byNo = new Map(selected.map(s => [s.no, s]));
    const st = initWar({ camps, player, byNo, persona:p, rng, rosterMode:o.mode, classTendency:o.classTendency });
    // 활성 진영만 보관한다. 풀을 갱신하거나 다른 기기로 옮겨도 확정된 인물을 유지한다.
    st.entries = structuredClone(selected);
    if (partner) {
        const method = isMaster ? o.method || 'none' : 'response';
        const methodKo = { none:'촉매 없이', catalyst:'촉매로', class:'클래스를 지정해', response:'부름에 응해' }[method];
        const cls = className(partner.cls);
        const catalystNote = method === 'class' ? cls + ' 클래스 지정, 촉매 없음' : methodKo;
        const { choice, ...meta } = result;
        st.summon = { ...meta, method, methodKo, catalystNote, text };
        st.resultPrompt = [...DIRECTIVE, '[전쟁 개막 — 1일차 아침]', '현재 위치 · ' + zoneName(st.camps[0].zone),
            isMaster ? '[서번트 소환] ' + methodKo + ' 소환한 파트너는 ' + cls + ' ' + (partner.ko || partner.name) + '. 플레이어는 그 진명을 안다.' :
                '[부름에 응답] 플레이어는 ' + cls + '. 소환한 마스터는 ' + master.name + '. 마스터의 첫 대면을 묘사한다.',
            '궁합 참고 자료(직접 인용하지 않는다) ' + JSON.stringify(result.reason),
            '직전 입력을 이어 소환진의 반응과 현현, 파트너의 첫 대사까지 쓴다. 계약에 대한 플레이어의 답을 대신 쓰지 않는다. 다른 진영을 언급하지 않는다. 시간 경과나 판정은 없다.',
        ].join('\n');
    }
    return { st, warnings };
}
