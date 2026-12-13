// 화면 표시 전용. 판정용 난수와 별개로 문양을 정하고 전쟁 상태에 보존한다.
import { assignSeals, canonIds, originals, sealSvg } from './seals.js';

export function bindEmblems(st, preferences, personaKey) {
    if (!st.camps?.length || st.camps.every(c => 'emblem' in c.master)) return;
    const masters = st.camps.map(c => ({ ...c.master, personaId: personaKey }));
    const hasPlayer = masters.some(m => m.kind === 'player');
    const saved = hasPlayer ? preferences.sealChoices ?? {} : {};
    // 다른 전쟁에만 등장하는 프로필이 현재 NPC의 배정을 막지 않게 한다.
    const known = saved[personaKey];
    const available = originals.filter(id => !Object.values(saved).includes(id));
    const chosen = hasPlayer && (known ?? available[Math.floor(Math.random() * available.length)]);
    // 기존 저장에 고유 키가 없거나 도안이 소진된 경우에도 숫자는 표시한다.
    const seen = new Set();
    const eligible = masters.map(m => {
        if (m.kind === 'player' && !chosen) return {kind:'unknown'};
        if (m.kind !== 'canon') return m;
        if (!canonIds.includes(m.key) || seen.has(m.key)) return {kind:'unknown'};
        seen.add(m.key);
        return m;
    });
    const { ids } = assignSeals(eligible, chosen ? { [personaKey]: chosen } : {});
    st.camps.forEach((c,i) => { c.master.emblem = ids[i]; });
    if (hasPlayer && !known && chosen) {
        preferences.sealChoices = { ...saved, [personaKey]: chosen };
        return true;
    }
    return false;
}

const css = {
    pre: 'https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/static/pretendard-dynamic-subset.css',
    book: 'https://cdn.jsdelivr.net/gh/adrinerDP/font-kopubworld@28997aceeb0fa6322357b03b63aaf292e74868f4/css/batang.css',
    line: 'https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@700&display=swap',
    dark: 'https://fonts.googleapis.com/css2?family=Cinzel:wght@700&display=swap',
    light: 'https://fonts.googleapis.com/css2?family=Rajdhani:wght@700&display=swap',
};
const faces = {
    dark: ['MaruBuri',700,'https://hangeul.pstatic.net/hangeul_static/webfont/MaruBuri/MaruBuri-Bold.woff2'],
    line: ['BookkMyungjo',400,'https://cdn.jsdelivr.net/gh/projectnoonnu/noonfonts_2302@1.0/BookkMyungjo-Lt.woff2'],
};

export function loadPanelStyle(theme) {
    if (!globalThis.document?.head) return;
    for (const key of ['pre', theme, ...(theme === 'line' ? ['book'] : [])]) {
        if (document.getElementById('gw-font-' + key)) continue;
        const link = document.createElement('link');
        link.id = 'gw-font-' + key;
        link.rel = 'stylesheet';
        link.href = css[key];
        link.crossOrigin = 'anonymous';
        link.onerror = () => link.remove();
        document.head.append(link);
    }
    if (faces[theme] && !document.getElementById('gw-face-' + theme)) {
        const [name,weight,url] = faces[theme];
        const style = document.createElement('style');
        style.id = 'gw-face-' + theme;
        style.textContent = `@font-face{font-family:'${name}';src:url('${url}') format('woff2');font-weight:${weight};font-display:swap}`;
        document.head.append(style);
    }
    // 채팅에는 도안 식별자와 남은 획수만 남겨 SVG가 필터링되어도 표시한다.
    if (document.getElementById('gw-seal-styles')) return;
    const rules = [`.gw-panel,.custom-gw-panel {
        --gw-cup:${ring('#897445','#0c1026',true)};
        --gw-blue:${ring('#71b2d3','#f8fcff')};
        --gw-gold-ring:${ring('#85775f','#181e3c')};
    }`];
    for (const id of [...canonIds, ...originals]) {
        for (let n = 0; n <= 3; n++) {
            const cls = 'gw-mark-' + id + '-' + n;
            const src = encodeURIComponent(sealSvg(id,n));
            rules.push(`.${cls},.custom-${cls}{--gw-mark:url("data:image/svg+xml,${src}")}`);
        }
    }
    const style = document.createElement('style');
    style.id = 'gw-seal-styles';
    style.textContent = rules.join('\n');
    document.head.append(style);
}

// 머리글과 영주에 공통으로 쓰는 관측환
function ring(color, paper, cup = false) {
    const ticks = Array.from({length:48}, (_, i) =>
        `<path transform="rotate(${i * 7.5})" d="M0 -38V-${i%4 ? 36 : 32}"/>`).join('');
    const stars = Array.from({length:7}, (_, i) =>
        `<g transform="rotate(${i*360/7})"><circle cy="-29" r="1.6"/><path d="M0 -29L28.27 6.45"/></g>`).join('');
    const icon = cup ? '<path fill="#ecd194" d="M-12 -11H12L8 0 1 5V10L9 13H-9L-1 10V5L-8 0Z"/><path stroke="#ecd194" d="M-9 -8H-16Q-15 1 -6 1 M9 -8H16Q15 1 6 1"/>' : '';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-40 -40 80 80" stroke="${color}" fill="none" stroke-width=".8"><circle r="39"/><circle r="35"/><circle r="29"/>${ticks}${stars}<circle r="${cup?22:27}" fill="${paper}"/>${icon}</svg>`;
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}
