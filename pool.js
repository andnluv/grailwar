// 성배전쟁 시뮬 — 서번트 풀 로직 (Atlas Academy FGO 데이터 → 풀 팩)
// 순수 함수만 포함. SillyTavern·DOM에 의존하지 않는다.

export const STAT_KEYS = ['strength', 'endurance', 'agility', 'magic', 'luck', 'np'];

/** 'A++' → {v:5, plus:2, minus:0}, 'EX' → {v:6, ex:true}, '?'/'None' → {v:null} */
export function parseRank(raw) {
    const t = String(raw ?? '').trim();
    if (/^EX/i.test(t)) return { v: 6, plus: 0, minus: 0, ex: true, raw: t };
    const m = t.match(/^([A-E])/);
    if (!m) return { v: null, plus: 0, minus: 0, raw: t };
    const v = { E: 1, D: 2, C: 3, B: 4, A: 5 }[m[1]];
    return { v, plus: (t.match(/\+/g) || []).length, minus: (t.match(/-/g) || []).length, raw: t };
}

/** 서번트 1기의 상세 조회(lore): 패러미터·스킬·클래스 스킬·보구 효과·출전 */
export async function fetchDetail(apiBase, id) {
    const r = await fetch(`${apiBase}/nice/JP/servant/${id}?lang=en&lore=true`, { signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`detail ${id}: HTTP ${r.status}`);
    const d = await r.json();
    const st = d.profile?.stats;
    if (!st) throw new Error(`detail ${id}: 패러미터 없음`);
    const stats = {};
    [...STAT_KEYS, 'deity', 'policy', 'personality'].forEach(k => { stats[k] = st[k] ?? null; });
    // 스킬: 슬롯(num)별로 우선순위가 가장 높은(최종 강화) 것만
    const slot = {};
    (d.skills || []).forEach(s => { if (!slot[s.num] || s.priority > slot[s.num].priority) slot[s.num] = s; });
    const skills = Object.values(slot).map(s => ({ n: s.name, d: (s.detail || '').slice(0, 60) }));
    const passives = (d.classPassive || []).map(s => s.name);
    const np = d.noblePhantasms?.[d.noblePhantasms.length - 1];
    const comments = (d.profile.comments || []).map(c => c.comment || '').join('\n');
    const pick = re => (comments.match(re) || [])[1]?.trim() || null;
    return {
        stats,
        skills,
        passives,
        npDetail: np ? (np.detail || '').slice(0, 80) : null,
        origin: pick(/出典：([^\n]*)/),
        region: pick(/地域：([^\n]*)/),
    };
}

export const REGULAR = ['saber', 'archer', 'lancer', 'rider', 'caster', 'assassin', 'berserker'];

const TAGS = {
    dragon: 'dragon', divine: 'divine', king: 'king', riding: 'riding', demonic: 'demonic',
    livingHuman: 'human', mechanical: 'mechanical', childServant: 'child', saberface: 'saberface',
    arthur: 'arthur', knightsOfTheRound: 'round', greekMythologyMales: 'greek', roman: 'roman',
    lamia: 'lamia', fairyTaleServant: 'fairytale', brynhildsBeloved: 'brynhild',
    weakToEnumaElish: 'enuma', havingAnimalsCharacteristics: 'beast', existenceOutsideTheDomain: 'outside',
    divineSpirit: 'spirit',
};

// 원작(Fate 본편·외전) 성배전쟁에 등장하는 서번트를 우선 선발하기 위한 이름 패턴
const CANON_RE = new RegExp([
    'altria|artoria|nero claudius|gawain|mordred|siegfried|diarmuid|cu chulainn|karna|scathach',
    'vlad|elizabeth bathory|fionn|gilgamesh|emiya|robin hood|atalanta|arjuna|chiron|arash',
    'iskandar|medusa|drake|astolfo|achilles|ozymandias|perseus|medea|gilles|tamamo no mae',
    'hans christian|archimedes|dumas|shakespeare|paracelsus|hassan|kojirou|li shuwen',
    'jack the ripper|semiramis|lancelot|heracles|spartacus|frankenstein|jekyll|lu bu|darius',
    'quade|humbaba|charlemagne|richard|brynhild|enkidu|hippolyta|nursery|pale rider|prelati|avicebron|atalant|alcides|cu chulainn|okita',
].join('|'), 'i');

const norm = n => n.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const FUN_RE = /santa|halloween|christmas|bunny|valentine|lily|summer|swimsuit|bride|nursery rhyme \(/i;

function npRange(typeText = '') {
    if (/界/.test(typeText)) return 'world';
    if (/国/.test(typeText)) return 'nation';
    if (/城|都市|陣|結界/.test(typeText)) return 'fortress';
    if (/軍/.test(typeText)) return 'army';
    if (/人/.test(typeText)) return 'person';
    return 'other';
}

function alignOf(traits) {
    const n = traits.map(t => t.name);
    const order = ['Lawful', 'Neutral', 'Chaotic'].find(a => n.includes('alignment' + a)) || null;
    const moral = ['Good', 'Balanced', 'Evil', 'Mad', 'Summer', 'Bride'].find(a => n.includes('alignment' + a)) || null;
    return [order, moral];
}

/** nice_servant 배열 → 풀 항목 배열 */
export function transformServants(list, koById = {}, koSupp = {}, koEst = []) {
    return list
        .filter(s => (s.type === 'normal' || s.type === 'heroine') && s.collectionNo > 0)
        .map(s => {
            const names = s.traits.map(t => t.name);
            const np = s.noblePhantasms[s.noblePhantasms.length - 1];
            const fun = names.includes('summerModeServant') || names.includes('alignmentSummer') || FUN_RE.test(s.name);
            return {
                no: s.collectionNo,
                id: s.id,
                name: s.name,
                ko: koById[s.id] ?? koSupp[s.collectionNo] ?? null,
                koEst: koById[s.id] == null && koSupp[s.collectionNo] != null && koEst.includes(s.collectionNo),
                jp: s.originalName,
                cls: s.className,
                regular: REGULAR.includes(s.className),
                rarity: s.rarity,
                attr: s.attribute,
                gender: s.gender,
                align: alignOf(s.traits),
                np: np ? { name: np.name, rank: np.rank, range: npRange(np.type), card: np.card } : null,
                tags: [...new Set(names.map(n => TAGS[n]).filter(Boolean))],
                fun,
                canon: CANON_RE.test(norm(s.name)),
            };
        });
}

const baseName = n => n.replace(/\s*\(.*?\)\s*/g, '').trim();

/** 클래스별 perClass기를 선발해 core 표시. 7클래스 합계 = perClass*7 (+extra를 맨 앞 클래스부터 배분) */
export function pickCore(entries, target = 120) {
    const per = Math.floor(target / REGULAR.length);
    let extra = target - per * REGULAR.length;
    const seenBase = {};
    entries.forEach(e => { e.core = false; });
    for (const cls of REGULAR) {
        const quota = per + (extra-- > 0 ? 1 : 0);
        const pool = entries
            .filter(e => e.cls === cls && !e.fun)
            .sort((a, b) => (b.canon - a.canon) || (b.rarity - a.rarity) || (a.no - b.no));
        let n = 0;
        for (const e of pool) {
            if (n >= quota) break;
            const b = baseName(e.name);
            if ((seenBase[b] || 0) >= 3) continue;
            seenBase[b] = (seenBase[b] || 0) + 1;
            e.core = true;
            n++;
        }
    }
    return entries;
}

export function buildPack(niceList, info, target = 120, ko = {}) {
    const servants = pickCore(transformServants(niceList, ko.byId, ko.supp, ko.est), target);
    return {
        meta: {
            source: 'atlasacademy.io',
            region: 'JP',
            hash: info?.hash ?? null,
            gameTimestamp: info?.timestamp ?? null,
            snapshotDate: new Date().toISOString().slice(0, 10),
            count: servants.length,
            coreCount: servants.filter(s => s.core).length,
            target,
            koCount: servants.filter(s => s.ko).length,
            version: 1,
        },
        servants,
    };
}

export function classCounts(servants, only = null) {
    const c = {};
    servants.filter(s => !only || s[only]).forEach(s => { c[s.cls] = (c[s.cls] || 0) + 1; });
    return c;
}
