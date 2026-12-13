// 성배전쟁 시뮬 — 서번트 풀 확장 (SillyTavern third-party extension)
// 풀 데이터는 이 확장이 소유한다. 로어북에는 이번 전쟁 참가자만 프롬프트로 주입한다.
import { buildPack, classCounts, fetchDetail, REGULAR } from './pool.js';
import { buildPrompt, className, dname, PRESETS } from './roster.js';
import { MASTERS } from './masters.js';
import { SERVANT_KO_SUPP, SERVANT_KO_EST } from './names_ko.js';
import { validateServantPersona, ko as clsKo } from './engine.js';
import { KEYWORDS, prepare, start, servantPool } from './summon.js';
import { processInput, undoTurn, upgrade } from './loop.js';
import { buildPanel, GW_OPEN, PANEL_RE } from './panel.js';

import { bindEmblems, loadPanelStyle } from './display.js';

const MODULE = 'grailwar';
const API = 'https://api.atlasacademy.io';
const LS_PACK = 'grailwar_pool_pack_v1';
const PROMPT_KEY = 'grailwar_roster';
const RESULT_KEY = 'grailwar_result';

const DEFAULTS = { panelTheme:'line', useAI:true, method:'none', summonClass:'saber', catalyst:'', target: 120, scope: 'core', size: 7, mode: 'random', preset: 'fuyuki5', extraClasses: false, masterPolicy: 'canon-first', playerRole: 'none', persona: null, classTendency: true };

const ctx = () => SillyTavern.getContext();
const settings = () => {
    const s = ctx().extensionSettings;
    if (!s[MODULE]) s[MODULE] = {};
    // 같은 객체를 계속 돌려준다 (매번 새 객체를 만들면 UI 핸들러가 바꾼 값이 사라진다)
    for (const k of Object.keys(DEFAULTS)) if (!(k in s[MODULE])) s[MODULE][k] = DEFAULTS[k];
    return s[MODULE];
};
const save = () => ctx().saveSettingsDebounced();

/** 이 봇 카드에서만 활성: 카드 extensions.grailwar === true 이거나 이름에 '성배전쟁'/'Grail War' 포함 */
function isActiveCard() {
    const c = ctx();
    const ch = c.characters?.[c.characterId];
    if (!ch) return false;
    return ch.data?.extensions?.grailwar === true || /성배전쟁|grail\s*war/i.test(ch.name || '');
}

// ---------- 풀 저장소 ----------
let pack = null;
function loadPack() {
    try { pack = JSON.parse(localStorage.getItem(LS_PACK) || 'null'); } catch { pack = null; }
    return pack;
}
function savePack(p) {
    localStorage.setItem(LS_PACK, JSON.stringify(p));
    pack = p;
}
const byNo = () => new Map((getState()?.entries || pack?.servants || []).map(s => [s.no, s]));

async function fetchJson(path) {
    const r = await fetch(API + path);
    if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
    return r.json();
}

/** FGO(JP) 최신 서번트 풀로 갱신. 게임 데이터 해시가 같으면 force 없이는 건너뜀 */
async function updatePool({ force = false } = {}) {
    const info = (await fetchJson('/info')).JP;
    if (!force && pack?.meta?.hash === info.hash && pack?.meta?.target === settings().target) {
        return { updated: false, reason: '이미 최신 (hash 동일)' };
    }
    const list = await fetchJson('/export/JP/nice_servant_lang_en.json');
    // 한글명: FGO 한국 서버 데이터(공식 번역). 실패해도 보충 사전만으로 진행
    const byId = {};
    try { (await fetchJson('/export/KR/basic_servant.json')).forEach(s => { if (s.name) byId[s.id] = s.name; }); } catch { /* 보충 사전 사용 */ }
    savePack(buildPack(list, info, settings().target, { byId, supp: SERVANT_KO_SUPP, est: SERVANT_KO_EST }));
    return { updated: true };
}

/** 로스터에 뽑힌 서번트의 상세(패러미터·스킬 등)를 조회해 풀에 캐시한다 (이미 있으면 건너뜀). 실패해도 진행한다. */
async function ensureDetail(roster, source) {
    const failed = [];
    await Promise.all(roster.map(async entry => {
        if (entry.detail) return;
        try { const d = await fetchDetail(API, entry.id); entry.stats = d.stats; entry.detail = d; } catch (e) { failed.push(entry.name); }
    }));
    if (source === pack) {
        try { savePack(pack); } catch { toastr.warning('브라우저 저장 공간이 부족해 이번 전쟁에만 상세 정보를 적용합니다.'); }
    }
    return failed;
}

// ---------- 상태 (채팅 메타데이터) ----------
function getState() { return ctx().chatMetadata?.[MODULE] ?? null; }
function attachEmblems(st) {
    const key = 'profile:' + (ctx().userAvatar || st.persona?.name || ctx().name1 || 'default');
    if (bindEmblems(st, settings(), key)) save();
}
async function setState(st) {
    ctx().chatMetadata[MODULE] = st;
    await ctx().saveMetadata();
    syncPrompt();
}

function syncPrompt() {
    const c = ctx();
    const active = isActiveCard();
    if (active) loadPanelStyle(settings().panelTheme);
    if (active && (pack || getState()?.entries)) upgrade(getState(), byNo());
    const text = active ? buildPrompt(getState(), byNo()) : '';
    // position 1 = IN_CHAT, depth 2
    c.setExtensionPrompt(PROMPT_KEY, text, 1, 2, false, 0);
    const st = getState();
    c.setExtensionPrompt(RESULT_KEY, active && st?.resultPrompt ? st.resultPrompt : '', 1, 0, false, 0);
}

// ---------- UI ----------
const esc = s => String(s).replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));

function renderStatus() {
    const el = $('#gw_status');
    if (!pack) { el.html('<span class="gw-warn">풀이 비어 있습니다. [FGO 최신 풀 받기]를 눌러주세요.</span>'); return; }
    const m = pack.meta;
    const cc = classCounts(pack.servants.filter(s => s.core));
    el.html(
        `출처 ${esc(m.source)} (${esc(m.region)}) · 스냅샷 ${esc(m.snapshotDate)} · hash ${esc(m.hash)}<br>` +
        `전체 ${m.count}기 / 기본 풀(core) ${m.coreCount}기 / 한글명 ${m.koCount ?? 0}기<br>` +
        REGULAR.map(c => `${className(c)} ${cc[c] ?? 0}`).join(' · '),
    );
}

function renderRoster() {
    const st = isActiveCard() ? getState() : null;
    const el = $('#gw_roster');
    if (st?.setup) { el.text('첫 입력으로 소환을 시작하세요.'); return; }
    if (!st?.camps?.length) { el.html('<i>생성된 로스터 없음</i>'); return; }
    const map = byNo();
    const rows = st.camps.map(c => {
        const s = map.get(c.servantNo);
        const m = c.master;
        const own = c.id === st.player.campId;
        const mt = !own && !c.masterKnown ? '미상' : m?.kind === 'player' ? '플레이어' : m?.kind === 'canon' ? `${m.name}${m.est ? '*' : ''} (원작)` : (m?.name ? `${m.name} (NPC)` : '-');
        const sv = c.servantPlayer ? '플레이어' : own || c.trueNameLevel >= 3 ? dname(s) : '미상';
        return `<tr><td>${esc(className(c.cls))}</td><td>${esc(sv)}</td><td>${esc(mt)}</td><td>Lv${c.trueNameLevel}</td><td>${c.alive ? '생존' : '탈락'}</td></tr>`;
    }).join('');
    el.html(`<table class="gw-roster"><tr><th>클래스</th><th>서번트</th><th>마스터</th><th>공개</th><th>상태</th></tr>${rows}</table><small>* 표기 미확인(추정)</small>`);
}

function renderSelects() {
    if (!pack) return;
    const conf = settings();
    const list = servantPool(pack.servants, { ...conf, method:'none' });
    $('#gw_catalyst').html('<option value="">촉매 대상 선택</option>' + list.map(e =>
        `<option value="${e.no}">${className(e.cls)} · ${esc(dname(e))}</option>`).join('')).val(conf.catalyst);
    const showAll = settings().scope === 'all';
    for (const cls of REGULAR) {
        const sel = $(`#gw_pick_${cls}`);
        const cur = sel.val();
        const opts = pack.servants
            .filter(s => s.cls === cls && !s.fun && (showAll || s.core))
            .map(s => `<option value="${s.no}">${esc(dname(s))} (★${s.rarity})</option>`).join('');
        sel.html('<option value="">(랜덤)</option>' + opts).val(cur);
    }
}

function togglePickRows() {
    $('#gw_summon').toggle(settings().playerRole === 'master');
    $('#gw_catalyst').toggle(settings().method === 'catalyst');
    $('#gw_summon_cls').toggle(settings().method === 'class');
    $('#gw_picks').toggle(settings().mode === 'select');
    $('#gw_manual_row').toggle(settings().mode !== 'fixed');
}

const sameChat = (c, state) => {
    const now = ctx();
    return now.chat === c.chat && now.characterId === c.characterId && now.chatId === c.chatId &&
        isActiveCard() && getState() === state;
};
const busy = new WeakSet();
async function onGenerate() {
    if (!pack) return toastr.warning('먼저 풀을 받아주세요.');
    if (!isActiveCard()) return toastr.warning('성배전쟁 카드에서만 시작할 수 있습니다.');
    const c = ctx(), previous = getState();
    if (busy.has(c.chat)) return;
    if (!c.chat.length || c.chat.at(-1)?.is_user) return toastr.warning('첫 인사가 표시된 채팅에서 시작하세요.');
    if (previous && !confirm('현재 채팅의 전쟁을 새로 시작할까요?')) return;
    const o = structuredClone(settings());
    delete o.sealChoices;
    o.size = Math.min(14, Math.max(7, Math.trunc(o.size) || 7));
    if (!['master','servant','supervisor'].includes(o.playerRole)) return toastr.warning('내 역할을 선택하세요.');
    o.picks = o.mode === 'select' ? Object.fromEntries(REGULAR.map(k => [k, $('#gw_pick_' + k).val()]).filter(([,v]) => v)) : {};
    if (o.playerRole !== 'supervisor' && o.persona?.type !== o.playerRole) toastr.info('일치하는 페르소나가 없어 기본값으로 시작합니다.');
    busy.add(c.chat);
    try {
        const source = pack;
        const { st, warnings = [] } = o.playerRole === 'supervisor' ?
            await start(o, source.servants, '', null, list => ensureDetail(list, source)) :
            { st:prepare(o, source.servants) };
        if (!sameChat(c, previous)) return;
        if (st.war) {
            st.war.poolHash = source.meta.hash;
            attachEmblems(st);
        }
        await setState(st);
        if (!sameChat(c, st)) return;
        renderRoster();
        await ensureGreetingPanel(true);
        warnings.forEach(w => toastr.warning(w));
        toastr.success(st.setup ? '소환 준비 완료' : '전쟁 시작');
    } catch (err) { toastr.error(err.message); }
    finally { busy.delete(c.chat); }
}

function attach(m, st) {
    m.mes = String(m.mes).replace(PANEL_RE, '').trimEnd() + '\n\n' + (st.lastPanel ?? buildPanel(st, byNo()));
    if (m.swipes && m.swipe_id != null) m.swipes[m.swipe_id] = m.mes;
}

async function ensureGreetingPanel(force = false) {
    const c = ctx(), st = getState();
    if (!st || !isActiveCard() || !c.chat?.length) return;
    const i = c.chat.length - 1, m = c.chat[i];
    // 로드만으로 과거 메시지를 덮어쓰지 않는다.
    if (m.is_user || m.is_system || (!force && (i > 0 || m.mes.includes(GW_OPEN)))) return;
    if (i && st.sentId != null && i !== st.sentId + 1) return;
    attach(m, st);
    c.updateMessageBlock?.(i, m);
    await c.saveChat?.();
}

async function onMessageSent(id) {
    if (!isActiveCard()) return;
    const c = ctx(), current = getState(), m = c.chat[id];
    if (!current || !m?.is_user || busy.has(c.chat) || current.war?.ended) return;
    if (!pack && !current.entries) return toastr.warning('기존 전쟁을 이어가려면 먼저 풀을 받으세요.');
    if (current.sentId === Number(id) && current.sentText === m.mes) return;
    busy.add(c.chat);
    const text = m.mes;
    const generate = settings().useAI && c.generateRaw ? opts => c.generateRaw(opts) : null;
    try {
        let st;
        if (current.setup) {
            const source = pack;
            if (!source) return toastr.warning('풀을 먼저 받아 주세요.');
            const result = await start(current.setup, source.servants, text, generate, list => ensureDetail(list, source));
            st = result.st;
            st.war.poolHash = source.meta.hash;
            result.warnings.forEach(w => toastr.warning(w));
        } else {
            st = structuredClone(current);
            attachEmblems(st);
            const r = await processInput(st, text, byNo(), generate);
            if (!r.handled) return;
            if (r.error) toastr.warning(r.error);
        }
        if (!sameChat(c, current) || c.chat[id] !== m || m.mes !== text) return;
        if (current.setup) {
            attachEmblems(st);
            st.lastPanel = buildPanel(st, new Map(st.entries.map(s => [s.no,s])));
        }
        st.sentId = Number(id);
        st.sentText = text;
        await setState(st);
        renderRoster();
    } catch (err) { toastr.error('성배전쟁 진행 오류 · ' + err.message); }
    finally { busy.delete(c.chat); }
}

function onMessageReceived(id, type) {
    if (!isActiveCard() || ['quiet','impersonate'].includes(type)) return;
    const st = getState(), m = ctx().chat[id];
    if (st && m && !m.is_user && !m.is_system) attach(m, st);
}

/** 정규식 스크립트가 없어도 프롬프트에는 패널이 들어가지 않게 한다 (Chat Completion) */
function onPromptReady(data) {
    if (!data?.chat || !isActiveCard()) return;
    for (const msg of data.chat) {
        if (Array.isArray(msg.content)) for (const part of msg.content) {
            if (typeof part?.text === 'string') part.text = part.text.replace(PANEL_RE, '');
        }
        if (typeof msg.content === 'string') msg.content = msg.content.replace(PANEL_RE, '');
    }
}

async function onUndo() {
    const st = getState();
    if (!isActiveCard() || !st || busy.has(ctx().chat)) return;
    const prev = undoTurn(st, byNo());
    if (!prev) return toastr.info('되돌릴 구간이 없습니다.');
    await setState(prev);
    renderRoster();
    toastr.success('직전 구간을 취소했습니다. 마지막 AI 메시지를 삭제하고 다시 선택하세요.');
}

async function onReset() {
    if (!isActiveCard() || !getState() || busy.has(ctx().chat)) return;
    if (!confirm('현재 채팅의 전쟁 상태를 삭제합니다. 계속할까요?')) return;
    const origin = ctx();
    delete origin.chatMetadata[MODULE];
    await ctx().saveMetadata();
    if (!sameChat(origin, null)) return;
    syncPrompt(); renderRoster();
    const c = ctx(), i = c.chat.length - 1, m = c.chat[i];
    if (m && !m.is_user && m.mes.includes(GW_OPEN)) {
        m.mes = m.mes.replace(PANEL_RE,'').trimEnd();
        if (m.swipes && m.swipe_id != null) m.swipes[m.swipe_id] = m.mes;
        c.updateMessageBlock?.(i, m);
        await c.saveChat?.();
    }
}

// ---------- 페르소나 도우미 ----------
const RANK_OPTS = [['5', 'A'], ['4', 'B'], ['3', 'C'], ['2', 'D'], ['1', 'E']];
const CLS_ORDER = ['saber', 'lancer', 'archer', 'rider', 'caster', 'assassin', 'berserker'];
const NPRANK = ['A', 'B', 'C', 'D', 'E'];
const RANGE_OPTS = [['person', '대인'], ['army', '대군'], ['fort', '대성'], ['nation', '대국'], ['world', '대계']];

function readPersona() {
    const type = $('#gw_p_type').val();
    const name = String($('#gw_p_name').val() || '').trim();
    const common = { type, name, align:[$('#gw_order').val(), $('#gw_moral').val()],
        keywords:$('#gw_keys input:checked').map((_, x) => x.value).get() };
    if (type === 'master') return { ...common, circuits: $('#gw_p_circ').val(), specialty: String($('#gw_p_spec').val() || '').trim(), wish: String($('#gw_p_wish').val() || '').trim() };
    return {
        ...common, cls: $('#gw_p_cls').val(),
        stats: { str: +$('#gw_p_str').val(), end: +$('#gw_p_end').val(), agi: +$('#gw_p_agi').val(), mag: +$('#gw_p_mag').val(), luk: +$('#gw_p_luk').val() },
        nps: [{ name: String($('#gw_p_npn').val() || '').trim() || '이름 없는 보구', rank: $('#gw_p_npr').val(), range: $('#gw_p_npg').val() }],
        weaknesses: String($('#gw_p_weak').val() || '').split('\n').map(x => x.trim()).filter(Boolean),
    };
}

function checkPersona() {
    const p = readPersona();
    if (p.keywords.length > 3) { $('#gw_p_budget').text('기질은 최대 3개까지 선택하세요.'); return {ok:false, p}; }
    if (p.type === 'master') { $('#gw_p_budget').html('마스터 페르소나는 포인트 제한이 없습니다. 회로 등급이 판정 보정(A +2 … E −2)에 반영됩니다.'); return { ok: true, p }; }
    const v = validateServantPersona(p, 'std');
    $('#gw_p_budget').html(`포인트 ${v.total} / ${v.budget} (${clsKo(p.cls)} 표준)` + (v.errs.length ? '<br><span class="gw-warn">' + v.errs.map(esc).join('<br>') + '</span>' : ' — 사용 가능'));
    return { ok: v.ok, p };
}

function togglePersonaType() {
    const m = $('#gw_p_type').val() === 'master';
    $('#gw_p_servant').toggle(!m); $('#gw_p_master').toggle(m);
}

function personaText(p) {
    const a = {Lawful:'질서',Neutral:'중립',Chaotic:'혼돈',Good:'선',Balanced:'중립',Evil:'악'};
    return '성향 ' + p.align.map(x => a[x]).join('·') + ' / 기질 ' + (p.keywords.join(', ') || '미정') + '\n' + personaBase(p);
}
function personaBase(p) {
    if (p.type === 'master') return `이름: ${p.name || '(미정)'}\n역할: 마스터 (마술 회로 ${p.circuits})\n특기: ${p.specialty || '-'}\n소원: ${p.wish || '-'}`;
    const s = p.stats; const R = n => ({ 5: 'A', 4: 'B', 3: 'C', 2: 'D', 1: 'E' }[n]);
    return `이름: ${p.name || '(미정)'}\n역할: ${clsKo(p.cls)} 서번트 (오리지널)\n근력 ${R(s.str)} / 내구 ${R(s.end)} / 민첩 ${R(s.agi)} / 마력 ${R(s.mag)} / 행운 ${R(s.luk)}\n보구: ${p.nps[0].name} (${p.nps[0].rank}, ${RANGE_OPTS.find(r => r[0] === p.nps[0].range)?.[1]})\n약점: ${p.weaknesses.join(' / ')}`;
}

function mountPersona() {
    const sel = (id, opts, cur) => `<select id="${id}" class="text_pole" style="width:64px">${opts.map(([v, l]) => `<option value="${v}"${String(v) === String(cur) ? ' selected' : ''}>${l}</option>`).join('')}</select>`;
    const stat = (id, label, d) => `<span>${label} ${sel(id, RANK_OPTS, d)}</span>`;
    return `
    <hr><b>페르소나 도우미</b> <small>(이 카드 전용)</small>
    <div class="gw-row"><label>종류</label><select id="gw_p_type" class="text_pole"><option value="servant">서번트(오리지널)</option><option value="master">마스터</option></select>
      <label>이름</label><input id="gw_p_name" class="text_pole" style="width:140px" placeholder="이름"></div>
    <div class="gw-row">성향 ${sel('gw_order',[['Lawful','질서'],['Neutral','중립'],['Chaotic','혼돈']],'Neutral')} ${sel('gw_moral',[['Good','선'],['Balanced','중립'],['Evil','악']],'Balanced')}</div>
    <div class="gw-row" id="gw_keys">기질 (최대 3개) ${KEYWORDS.map(k => `<label><input type="checkbox" value="${k}"> ${k}</label>`).join('')}</div>
    <div id="gw_p_servant">
      <div class="gw-row"><label>클래스</label><select id="gw_p_cls" class="text_pole">${CLS_ORDER.map(c => `<option value="${c}">${clsKo(c)}</option>`).join('')}</select></div>
      <div class="gw-row">${stat('gw_p_str', '근력', 3)}${stat('gw_p_end', '내구', 3)}${stat('gw_p_agi', '민첩', 3)}${stat('gw_p_mag', '마력', 3)}${stat('gw_p_luk', '행운', 3)}</div>
      <div class="gw-row"><label>보구</label><input id="gw_p_npn" class="text_pole" style="width:150px" placeholder="보구 이름"> ${sel('gw_p_npr', NPRANK.map(r => [r, r]), 'B')} ${sel('gw_p_npg', RANGE_OPTS, 'person')}</div>
      <div class="gw-row"><label>약점(줄바꿈 구분, 1개 이상)</label></div>
      <textarea id="gw_p_weak" class="text_pole" rows="3" placeholder="예: 불꽃에 약함"></textarea>
    </div>
    <div id="gw_p_master">
      <div class="gw-row"><label>마술 회로</label>${sel('gw_p_circ', NPRANK.map(r => [r, r]), 'C')}</div>
      <div class="gw-row"><input id="gw_p_spec" class="text_pole" placeholder="특기(예: 사역마, 결계)"><input id="gw_p_wish" class="text_pole" placeholder="소원"></div>
    </div>
    <div id="gw_p_budget" class="gw-status"></div>
    <div class="gw-row"><input id="gw_p_save" class="menu_button" type="button" value="페르소나 저장"><input id="gw_p_apply" class="menu_button" type="button" value="ST 페르소나 설명에 반영"></div>`;
}

function bindPersona() {
    const s = settings();
    const p = s.persona;
    if (p) {
        if (p.align) { $('#gw_order').val(p.align[0]); $('#gw_moral').val(p.align[1]); }
        $('#gw_keys input').val(p.keywords || []);
        $('#gw_p_type').val(p.type); $('#gw_p_name').val(p.name || '');
        if (p.type === 'master') { $('#gw_p_circ').val(p.circuits); $('#gw_p_spec').val(p.specialty); $('#gw_p_wish').val(p.wish); }
        else {
            $('#gw_p_cls').val(p.cls);
            ['str', 'end', 'agi', 'mag', 'luk'].forEach(k => $(`#gw_p_${k}`).val(p.stats[k]));
            $('#gw_p_npn').val(p.nps[0].name); $('#gw_p_npr').val(p.nps[0].rank); $('#gw_p_npg').val(p.nps[0].range);
            $('#gw_p_weak').val((p.weaknesses || []).join('\n'));
        }
    }
    togglePersonaType();
    $('#gw_p_type').on('change', () => { togglePersonaType(); checkPersona(); });
    $('#gw_p_servant, #gw_p_master, #gw_p_name, #gw_keys').on('change input', checkPersona);
    $('#gw_p_save').on('click', () => {
        const r = checkPersona();
        if (!r.ok) return toastr.warning('규칙에 맞지 않는 항목이 있어 저장하지 않았습니다.');
        s.persona = r.p; save();
        toastr.success('페르소나 저장 완료. 다음 [로스터 생성]부터 반영됩니다.');
    });
    $('#gw_p_apply').on('click', () => {
        const r = checkPersona();
        if (!r.ok) return toastr.warning('먼저 규칙에 맞게 수정하세요.');
        const ta = $('#persona_description');
        if (!ta.length) return toastr.warning('페르소나 설명 입력칸을 찾지 못했습니다.');
        ta.val(personaText(r.p)).trigger('input');
        toastr.success('ST 페르소나 설명에 반영했습니다.');
    });
    checkPersona();
}

function mountUi() {
    const presetOpts = ['fuyuki4','fuyuki5'].map(k => `<option value="${k}">${esc(PRESETS[k].label)}</option>`).join('');
    const picks = REGULAR.map(c => `<div class="gw-row"><label style="width:64px">${className(c)}</label><select id="gw_pick_${c}" class="text_pole"></select></div>`).join('');
    const html = `
<div class="inline-drawer">
  <div class="inline-drawer-toggle inline-drawer-header"><b>성배전쟁 시뮬 — 서번트 풀</b><div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div></div>
  <div class="inline-drawer-content"><div class="gw-box">
    <div class="gw-row"><label for="gw_theme">상태창</label><select id="gw_theme" class="text_pole">
      <option value="light">밝은 칼데아</option><option value="dark">어두운 칼데아</option><option value="line">직사</option>
    </select></div>
    <div id="gw_status" class="gw-status"></div>
    <div class="gw-row">
      <input id="gw_btn_update" class="menu_button" type="button" value="FGO 최신 풀 받기">
      <input id="gw_btn_force" class="menu_button" type="button" value="강제 갱신">
    </div>
    <div class="gw-row"><label>기본 풀 크기</label><input id="gw_target" type="number" class="text_pole" min="35" max="300" style="width:80px"> <small>(변경 후 갱신 필요)</small></div>
    <hr>
    <div class="gw-row"><label for="gw_mode">진영 구성</label>
      <select id="gw_mode" class="text_pole">${presetOpts}<option value="random">랜덤</option></select>
      <label>인원</label><input id="gw_size" type="number" class="text_pole" min="7" max="14" style="width:60px">
    </div>
    <label id="gw_manual_row"><input id="gw_manual" type="checkbox"> 일부 클래스 직접 선택 (나머지는 랜덤)</label>
    <div class="gw-row"><label>풀 범위</label><select id="gw_scope" class="text_pole"><option value="core">기본 풀</option><option value="all">전체</option></select>
      <label><input id="gw_extra" type="checkbox"> 8기 이상일 때 엑스트라 클래스 포함</label></div>
    <div class="gw-row"><label>마스터</label><select id="gw_mpolicy" class="text_pole"><option value="canon-first">원작 우선 → NPC 생성</option><option value="npc-only">전원 NPC 생성</option></select>
      <label>내 역할</label><select id="gw_prole" class="text_pole"><option value="none">미지정</option><option value="master">마스터</option><option value="servant">서번트</option><option value="supervisor">감독관</option></select></div>
    <div id="gw_summon" class="gw-row">파트너 소환
        <select id="gw_method" class="text_pole"><option value="none">촉매 없음 · 궁합</option><option value="class">클래스 지정 · 궁합</option><option value="catalyst">촉매 · 서번트 지정</option></select>
        <select id="gw_summon_cls" class="text_pole">${REGULAR.map(c => `<option value="${c}">${className(c)}</option>`).join('')}</select>
        <select id="gw_catalyst" class="text_pole"></select>
    </div>
    <small>내 진영을 먼저 정합니다. 고정 구성과 직접 선택은 남은 클래스에 적용됩니다.</small>
    <label><input id="gw_ai" type="checkbox"> AI 판단 사용 (궁합 소환 · 직접 행동 분류)</label>
    <div id="gw_picks">${picks}</div>
    ${mountPersona()}
    <div class="gw-row"><label><input id="gw_tend" type="checkbox"> 클래스 상성(±1) 적용</label></div>
    <div class="gw-row"><input id="gw_btn_dict" class="menu_button" type="button" value="한글 이름 사전 내보내기(JSON)"></div>
    <div class="gw-row"><input id="gw_btn_gen" class="menu_button" type="button" value="로스터 생성(새 전쟁)"><input id="gw_btn_undo" class="menu_button" type="button" value="직전 구간 되돌리기"><input id="gw_btn_reset" class="menu_button" type="button" value="전쟁 삭제"></div>
    <div id="gw_roster"></div>
  </div></div>
</div>`;
    $('#extensions_settings2').append(html);

    const s = settings();
    const setTheme = value => {
        s.panelTheme = ['dark','light'].includes(value) ? value : 'line';
        if (globalThis.document) document.documentElement.dataset.gwTheme = s.panelTheme;
        if (isActiveCard()) loadPanelStyle(s.panelTheme);
    };
    setTheme(s.panelTheme);
    $('#gw_theme').val(s.panelTheme).on('change', function () { setTheme(this.value); save(); });
    $('#gw_ai').prop('checked', s.useAI).on('change', function () { s.useAI = this.checked; save(); });
    for (const [id,key] of [['gw_method','method'],['gw_summon_cls','summonClass'],['gw_catalyst','catalyst']]) {
        $('#' + id).val(s[key]).on('change', function () { s[key] = this.value; save(); togglePickRows(); });
    }
    $('#gw_target').val(s.target).on('change', function () { s.target = Math.max(35, Number(this.value) || 120); save(); });
    // 저장된 고정 구성과 직접 선택 설정을 기존 형식 그대로 읽고 쓴다.
    $('#gw_mode').val(s.mode === 'fixed' ? s.preset : 'random').on('change', function () {
        const fixed = Object.hasOwn(PRESETS, this.value);
        s.mode = fixed ? 'fixed' : 'random';
        if (fixed) s.preset = this.value;
        $('#gw_manual').prop('checked', false);
        save();
        togglePickRows();
    });
    $('#gw_manual').prop('checked', s.mode === 'select').on('change', function () {
        if (s.mode === 'fixed') return;
        s.mode = this.checked ? 'select' : 'random';
        save();
        togglePickRows();
    });
    $('#gw_size').val(s.size).on('change', function () { s.size = Math.min(14, Math.max(7, Math.trunc(Number(this.value)) || 7)); save(); });
    $('#gw_scope').val(s.scope).on('change', function () { s.scope = this.value; save(); renderSelects(); });
    $('#gw_mpolicy').val(s.masterPolicy).on('change', function () { s.masterPolicy = this.value; save(); });
    $('#gw_prole').val(s.playerRole).on('change', function () { s.playerRole = this.value; save(); togglePickRows(); });
    $('#gw_extra').prop('checked', s.extraClasses).on('change', function () { s.extraClasses = this.checked; save(); });

    const run = (force) => async () => {
        try {
            toastr.info('FGO 서번트 데이터를 받는 중…');
            const r = await updatePool({ force });
            if (!r.updated) toastr.info(r.reason);
            else toastr.success('풀 갱신 완료');
        } catch (e) {
            toastr.error('갱신 실패: ' + e.message + (pack ? ' (기존 풀 유지)' : ''));
        }
        renderStatus(); renderSelects(); syncPrompt();
    };
    $('#gw_btn_update').on('click', run(false));
    $('#gw_btn_force').on('click', run(true));
    $('#gw_btn_gen').on('click', onGenerate);
    $('#gw_btn_undo').on('click', onUndo);
    $('#gw_btn_reset').on('click', onReset);
    $('#gw_tend').prop('checked', s.classTendency).on('change', function () { s.classTendency = this.checked; save(); });
    bindPersona();
    $('#gw_btn_dict').on('click', () => {
        if (!pack) return toastr.warning('먼저 풀을 받아주세요.');
        const servants = {};
        pack.servants.forEach(s => { servants[s.no] = { en: s.name, jp: s.jp, ko: s.ko, est: !!s.koEst }; });
        const blob = new Blob([JSON.stringify({ snapshot: pack.meta.snapshotDate, servants, masters: MASTERS }, null, 1)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = 'grailwar-names-ko.json'; a.click();
        URL.revokeObjectURL(a.href);
    });

    togglePickRows(); renderStatus(); renderSelects(); renderRoster();
}

jQuery(async () => {
    loadPack();
    mountUi();
    const { eventSource, eventTypes } = ctx();
    eventSource.on(eventTypes.CHAT_CHANGED, async () => { syncPrompt(); renderRoster(); await ensureGreetingPanel(); });
    eventSource.on(eventTypes.MESSAGE_SENT, onMessageSent);
    eventSource.on(eventTypes.MESSAGE_RECEIVED, onMessageReceived);
    eventSource.on(eventTypes.MESSAGE_SWIPED, () => ensureGreetingPanel(true));
    if (eventTypes.CHAT_COMPLETION_PROMPT_READY) eventSource.on(eventTypes.CHAT_COMPLETION_PROMPT_READY, onPromptReady);
    syncPrompt();
    await ensureGreetingPanel();
});
