// Agent Arena panel. Plain DOM, no framework; everything from the host is set as text, never as HTML.
(function () {
  const vscode = acquireVsCodeApi();
  const app = document.getElementById('app');
  const saved = vscode.getState() || {};

  let host = { providers: [], unsupported: [], roster: null, config: null, workspace: '', state: null, busy: false, history: [], followUp: null, jobs: [] };
  /** The run you pressed Stop on, until it has stopped. */
  let stopping = null;
  /** Discuss under a finished run: null follows the run (on under a discussion), true or false once you pressed it. */
  let sayTalk = null;
  /** The run whose discussion you asked to wrap up. */
  let wrapAsked = '';
  let transcripts = {};
  /** What the user is composing. `agents`/`judge` are null until the host's roster arrives; null elsewhere: as last time, or as the config says. */
  let draft = Object.assign({ prompt: '', agents: null, judge: undefined, how: null, mode: null, rounds: null, test: null, ask: null, access: null, routing: {}, writeup: null, branch: null, apply: null, talkLength: null, watch: null, grace: null, peerVote: null, subagents: null, liveTalk: null, minds: null, lead: null, attachments: [] }, saved.draft || {});
  let notice = null;
  /** A task sent to the extension and not yet started there: its text stays in the box until it is. */
  let sending = null;
  let showAllCases = false;
  let menu = null; // which popover is open
  let answers = {}; // question id -> answer being composed
  let answersFor = 0;
  let askAt = 0; // the question shown in the judge's dialog
  let askCursor = 0; // the highlighted choice in it; one past the last choice is your own answer
  let askFocus = false; // put the keyboard on the dialog at the next render
  let moreOpen = false; // the start screen's "More options"
  const openKeys = new Set(saved.open || []);
  const lanes = new Map();
  /** How a run is shown: `main`, the board or the conversation; `all`, every agent's work in full, side by side. */
  let view = 'main';
  /** The panel beside it: what it shows, whether it is open on a wide page, and whether it covers a narrow one. */
  let sideTab = 'talk';
  let sideOpen = saved.side !== false;
  let sheet = false;
  let sayText = '';
  let sayTo = null; // who the next message goes to; null: the judge while the agents work, else everyone
  let followTo = null; // who a follow-up is for, once the run has ended: 'auto' (the judge decides), an agent's id or 'all'
  let jump = false; // go to the newest message at the next render, wherever the conversation was scrolled to
  let sayAttachments = []; // what is attached to the message being written under a run
  const latest = {}; // agent id -> the last thing it thought, did or said

  const TIERS = ['strong', 'balanced', 'cheap'];
  const choiceText = (c) => [c.label || c.model || 'default model', c.effort].filter(Boolean).join(' · ');
  const COLORS = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'];

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else if (k === 'checked' || k === 'disabled' || k === 'value' || k === 'selected') node[k] = v;
      else node.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat(3)) {
      if (c === undefined || c === null || c === false) continue;
      node.append(c.nodeType ? c : document.createTextNode(String(c)));
    }
    return node;
  }

  /** Line icons, drawn here: a webview has no icon font of its own. */
  const ICONS = {
    clip: 'M13.5 7.5l-5.6 5.6a3.2 3.2 0 0 1-4.5-4.5l6-6a2.1 2.1 0 0 1 3 3l-6 6a1 1 0 0 1-1.5-1.5l5.4-5.4',
    plus: 'M8 3v10M3 8h10', close: 'M4 4l8 8M12 4l-8 8', check: 'M3 8.5l3.2 3.2L13 5', down: 'M4 6l4 4 4-4', right: 'M6 4l4 4-4 4', back: 'M10 3L5 8l5 5',
    send: 'M8 13V3M4 7l4-4 4 4', stop: 'M4.5 4.5h7v7h-7z', gear: 'M2.5 4.5h7M12.5 4.5h1M2.5 8h2M7.5 8h6M2.5 11.5h7M12.5 11.5h1M11 3v3M6 6.5v3M11 10v3',
    talk: 'M2.5 3.5h11v7.5h-6l-3 2.5v-2.5h-2z', together: 'M5.5 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM10.5 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM2 13c0-2.2 1.5-3.6 3.5-3.6S8 10 8 10s.5-.6 2.5-.6S14 10.8 14 13',
    compete: 'M5 2.5h6v3.5a3 3 0 0 1-6 0zM5 3.5H2.8c0 2 .8 3 2.4 3.2M11 3.5h2.2c0 2-.8 3-2.4 3.2M8 9v2.5M5.5 13.5h5', shield: 'M8 2l5 1.8v3.7c0 3-2 5.2-5 6.5-3-1.3-5-3.5-5-6.5V3.8z',
    ask: 'M6 6.2a2 2 0 1 1 2.8 1.9c-.6.3-.8.7-.8 1.3M8 11.8v.2M8 14.2A6.2 6.2 0 1 0 8 1.8a6.2 6.2 0 0 0 0 12.4z', done: 'M8 14.2A6.2 6.2 0 1 0 8 1.8a6.2 6.2 0 0 0 0 12.4zM5.2 8.2l2 2 3.6-3.8',
    people: 'M6 7.5a2.3 2.3 0 1 0 0-4.6 2.3 2.3 0 0 0 0 4.6zM1.8 13c0-2.4 1.8-3.8 4.2-3.8s4.2 1.4 4.2 3.8M10.5 3.2a2.2 2.2 0 0 1 0 4.2M12 9.6c1.4.5 2.2 1.7 2.2 3.4', columns: 'M2.5 3h11v10h-11zM8 3v10', list: 'M3 4h10M3 8h10M3 12h6', copy: 'M5.5 5.5h7v7h-7zM3.5 10.5v-7h7', warn: 'M8 2.5l6 10.5H2zM8 6.5v3M8 11.2v.2',
    think: 'M5 11.3a3.1 3.1 0 0 1-.4-6.1A3.6 3.6 0 0 1 11.4 5a3.1 3.1 0 0 1-.2 6.3zM5.2 13.4v.2M3.4 14.6v.1', term: 'M2.5 3.5h11v9h-11zM5 6.5l2 1.7-2 1.7M8.5 10.2h2.5', pencil: 'M3 13l.6-2.6 7-7 2 2-7 7zM9.4 4.6l2 2',
    eye: 'M1.8 8S4 4 8 4s6.2 4 6.2 4S12 12 8 12 1.8 8 1.8 8zM8 9.8a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6z', pause: 'M6 4.5v7M10 4.5v7',
    up: 'M5 7.5V13H2.8V7.5zM5 7.8L7.6 3c1 0 1.6.7 1.4 1.7l-.4 1.8h3.6c.8 0 1.3.7 1.1 1.4l-1 4.1c-.2.6-.6 1-1.2 1H5', dn: 'M11 8.5V3h2.2v5.5zM11 8.2L8.4 13c-1 0-1.6-.7-1.4-1.7l.4-1.8H3.8c-.8 0-1.3-.7-1.1-1.4l1-4.1c.2-.6.6-1 1.2-1H11',
    branch: 'M5 5.2v5.6M5 5.2A1.6 1.6 0 1 0 5 2a1.6 1.6 0 0 0 0 3.2zM5 14a1.6 1.6 0 1 0 0-3.2A1.6 1.6 0 0 0 5 14zM11 6.5a1.6 1.6 0 1 0 0-3.2 1.6 1.6 0 0 0 0 3.2zM11 6.5c0 2.6-6 1.6-6 4.3', card: 'M3 3.5h10v9H3zM5.5 6.5h5M5.5 9h3',
  };
  function icon(name, cls) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('class', 'ic' + (cls ? ' ' + cls : ''));
    svg.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', ICONS[name]);
    svg.append(p);
    return svg;
  }

  function persist() {
    vscode.setState({ draft, open: [...openKeys], side: sideOpen });
  }

  /**
   * Bring the children of `parent` to exactly `nodes`. A node that stays is not taken out and put
   * back, so what is selected, scrolled or opened in it stays as it is.
   */
  function settle(parent, nodes) {
    const want = new Set(nodes);
    for (const c of [...parent.childNodes]) if (!want.has(c)) c.remove();
    nodes.forEach((n, i) => { if (parent.childNodes[i] !== n) parent.insertBefore(n, parent.childNodes[i] || null); });
  }

  /** A <details> that stays open or closed across re-renders. */
  function fold(key, summary, attrs, ...children) {
    const d = el('details', attrs || {}, el('summary', {}, summary), ...children);
    d.open = openKeys.has(key);
    d.addEventListener('toggle', () => { d.open ? openKeys.add(key) : openKeys.delete(key); persist(); });
    return d;
  }

  function duration(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return s + ' s';
    const m = Math.floor(s / 60);
    return m < 60 ? `${m} min${s % 60 ? ` ${s % 60} s` : ''}` : `${Math.floor(m / 60)} h ${m % 60} min`;
  }

  /**
   * What a seat's work cost. On a claude.ai login the amount is what Claude says the work would cost
   * at API prices: it counts against the plan's limits and is not charged, so it must not read as a bill.
   */
  const PLAN_COST = 'What this work would cost at API prices. It ran on your claude.ai login, so it counts against the limits of your plan and is not charged to you.';
  function costOf(u, long) {
    if (!u || !u.costUsd) return null;
    const all = '$' + u.costUsd.toFixed(2);
    const plan = u.planUsd || 0;
    if (plan >= u.costUsd - 0.005) return { text: long ? `≈ ${all} at API prices, not billed` : `≈ ${all}, not billed`, title: PLAN_COST, plan: true };
    if (plan >= 0.005) return { text: `${all} (≈ $${plan.toFixed(2)} of it not billed)`, title: 'The part marked ≈ ran on your claude.ai login: it counts against the limits of your plan and is not charged. The rest ran on an API key.', plan: true };
    return { text: all, title: '' };
  }

  function tokens(n) {
    return n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1000 ? Math.round(n / 1000) + 'k' : String(n);
  }

  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const and = (list) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`);
  const count = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;

  function clock(t, seconds) {
    return new Date(t).toLocaleTimeString([], seconds ? { hour: '2-digit', minute: '2-digit', second: '2-digit' } : { hour: '2-digit', minute: '2-digit' });
  }

  function agentOf(id) {
    return host.state && host.state.agents.find((x) => x.id === id);
  }
  function labelOf(id) {
    const a = agentOf(id);
    return a ? a.label : id;
  }
  /** What an agent is called in the conversation: its tool's name, with a number when the tool sits here twice. */
  function nick(id) {
    if (id === 'user') return 'You';
    if (id === 'tests') return 'The tests';
    if (id === 'all') return 'everyone';
    const a = agentOf(id);
    if (!a) return id;
    if (a.role === 'judge') return 'Judge';
    const base = (x) => x.label.split(' · ')[0].trim() || x.id;
    const same = host.state.agents.filter((x) => x.role !== 'judge' && base(x) === base(a));
    return same.length > 1 ? `${base(a)} ${same.indexOf(a) + 1}` : base(a);
  }
  /** The model part of a seat's name. */
  function modelOf(a) {
    const inner = a.role === 'judge' ? (/\((.*)\)/.exec(a.label) || ['', a.label])[1] : a.label;
    const parts = inner.split(' · ').slice(1).join(' · ');
    if (a.auto) return a.using && a.status === 'working' ? `Auto: ${a.using}` : 'Auto';
    return parts || [a.model, a.effort].filter(Boolean).join(' · ') || 'Default model';
  }
  /** Each contestant keeps one colour everywhere. */
  function colorOf(agentId) {
    if (agentId === 'user') return 'cu';
    const list = host.state ? host.state.agents.filter((a) => a.role === 'contestant') : [];
    const i = list.findIndex((a) => a.id === agentId);
    return i < 0 ? 'cj' : COLORS[i % COLORS.length];
  }
  function dot(agentId) {
    return el('span', { class: 'swatch ' + colorOf(agentId) });
  }
  const MARK = { claude: 'Cl', codex: 'Cx', gemini: 'Ge', cursor: 'Cu', copilot: 'Co', opencode: 'Oc', aider: 'Ai' };
  const mark = (type, name) => MARK[type] || MARK[String(name).toLowerCase().split(/\W/)[0]] || String(name).replace(/[^A-Za-z0-9]/g, '').slice(0, 2) || '?';
  function face(type, name, color, small) {
    return el('span', { class: `face ${color}${small ? ' small-face' : ''}`, 'aria-hidden': 'true', text: color === 'cj' ? 'J' : mark(type, name) });
  }
  function faceOf(id, small) {
    const a = agentOf(id);
    return a ? face(a.type, a.label, colorOf(id), small) : null;
  }

  // ---------------------------------------------------------------- text

  /** Inline code, bold, italics and links, as DOM. */
  function inline(row, src) {
    const re = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)|(?<![\w*])\*[^*\s][^*\n]*\*(?![\w*]))/g;
    let last = 0;
    let m;
    while ((m = re.exec(src))) {
      if (m.index > last) row.append(src.slice(last, m.index));
      const s = m[0];
      if (s[0] === '`') row.append(el('code', { text: s.slice(1, -1) }));
      else if (s.startsWith('**')) row.append(el('strong', { text: s.slice(2, -2) }));
      else if (s[0] === '[') { const l = /^\[(.+)\]\((.+)\)$/.exec(s); row.append(el('a', { href: l[2], text: l[1] })); }
      else row.append(el('em', { text: s.slice(1, -1) }));
      last = m.index + s.length;
    }
    if (last < src.length) row.append(src.slice(last));
    return row;
  }

  /** Markdown as DOM: headings, lists, tables, fenced code. No HTML is ever parsed. */
  function prose(text) {
    const root = el('div', { class: 'prose' });
    String(text).trim().split(/^```/m).forEach((part, i) => {
      if (i % 2 === 1) {
        root.append(el('pre', { class: 'code', text: part.replace(/^[a-zA-Z0-9_+-]*\n/, '').replace(/\n$/, '') }));
        return;
      }
      // Bold that runs over the end of a line is one piece.
      const lines = part.split('\n').reduce((all, l) => {
        const was = all[all.length - 1];
        if (was && l.trim() && (was.match(/\*\*/g) || []).length % 2) all[all.length - 1] = was + ' ' + l.trim();
        else all.push(l);
        return all;
      }, []);
      const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      for (let k = 0; k < lines.length; k++) {
        const line = lines[k];
        if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[k + 1] || '') && (lines[k + 1] || '').includes('-')) {
          const head = cells(line);
          const rows = [];
          for (k += 2; k < lines.length && /^\s*\|/.test(lines[k]); k++) rows.push(cells(lines[k]));
          k--;
          root.append(el('div', { class: 'scroll-x' }, el('table', { class: 'md' },
            el('thead', {}, el('tr', {}, head.map((c) => inline(el('th', {}), c)))),
            el('tbody', {}, rows.map((r) => el('tr', {}, r.map((c) => inline(el('td', {}), c))))))));
          continue;
        }
        const h = /^(#{1,4})\s+(.*)$/.exec(line);
        const li = /^(\s*)[-*•]\s+(.*)$/.exec(line);
        const ol = /^(\s*)(\d+)[.)]\s+(.*)$/.exec(line);
        if (!line.trim()) { if (root.lastChild && !root.lastChild.classList.contains('gap')) root.append(el('div', { class: 'gap' })); continue; }
        const row = el('div', { class: h ? 'h h' + h[1].length : li ? 'line li' : ol ? 'line ol' : 'line' });
        if (li || ol) {
          const deep = Math.min(3, Math.floor((li || ol)[1].length / 2));
          if (deep) row.classList.add('in' + deep);
          row.append(el('span', { class: 'bul', text: li ? '•' : ol[2] + '.' }));
          row.append(inline(el('span', {}), li ? li[2] : ol[3]));
        } else inline(row, h ? h[2] : line);
        root.append(row);
      }
    });
    return root;
  }

  /** An agent's reply without the JSON it ends with for the run. */
  function words(text) {
    return String(text).replace(/```json[\s\S]*?(```|$)/g, '').replace(/^\s*\{[\s\S]*\}\s*$/, '').trim();
  }

  // ----------------------------------------------------------- the team

  function provider(id) {
    return host.providers.find((p) => p.id === id);
  }

  function ensureRoster() {
    const usable = (e) => e && provider(e.provider);
    if (!draft.agents || !draft.agents.length || !draft.agents.every(usable)) draft.agents = host.roster ? host.roster.agents.map((e) => ({ ...e })) : [];
    if (draft.judge === undefined || (draft.judge && !usable(draft.judge))) draft.judge = host.roster && host.roster.judge ? { ...host.roster.judge } : null;
  }

  const toolName = (p) => p.label.replace(/ (Code|CLI|Agent)$/, '');
  const effortsOf = (p, model) => (model && model.efforts) || p.efforts || [];

  /** The seat as it will run: a choice that cannot work here is replaced by the tool's working one. */
  function seatOf(entry) {
    const p = provider(entry.provider);
    if (entry.model === 'auto' && !p.tiers) entry.model = p.defaultModel;
    const auto = entry.model === 'auto';
    if (!auto && !entry.custom && (p.models.find((m) => m.id === entry.model) || {}).unusable && p.defaultModel !== entry.model) { entry.model = p.defaultModel; entry.effort = ''; }
    const model = auto ? null : p.models.find((m) => m.id === entry.model);
    const efforts = auto ? [] : effortsOf(p, model);
    return { p, auto, model, efforts };
  }

  /** The model of a seat in a few words: "Auto", "GPT-5.6-Luna · high". */
  function seatModel(entry) {
    const { auto, model } = seatOf(entry);
    const m = auto ? 'Auto' : model ? (model.id ? model.label : 'Default model') : entry.model || 'Default model';
    return [m, auto ? '' : entry.effort].filter(Boolean).join(' · ');
  }

  /** One choice of a menu: a title, what it means, and a tick on the one in force. */
  const pick = (on, title, sub, onclick, disabled) => el('button', { class: 'pick' + (on ? ' on' : ''), role: 'menuitemradio', 'aria-checked': String(on), disabled, onclick },
    el('span', { class: 'tick' }, on ? icon('check') : null),
    el('span', { class: 'pick-text' }, el('span', { text: title }), sub ? el('span', { class: 'muted small', text: sub }) : null));

  /**
   * The model part of a seat's menu, the same before a run and during it: Auto, the current models
   * with what each is for, the earlier ones folded away, and how hard the chosen one thinks.
   */
  function modelPicks(p, now, isJudge, choose) {
    const auto = now.model === 'auto';
    const row = (m) => pick(!auto && !now.typed && m.id === now.model, m.id ? m.label : 'Default', m.unusable ? 'Not available on your account' : m.note ? cap(m.note) : m.id ? '' : 'As you run it yourself: the model and effort set in the tool', () => choose(m.id, ''), !!m.unusable);
    const current = p.models.filter((m) => !m.older);
    const older = p.models.filter((m) => m.older);
    const inOlder = older.some((m) => m.id === now.model) && !now.typed;
    const olderFold = older.length ? fold('oldmodels', `Earlier models (${older.length})`, { class: 'oldmodels' }, older.map(row)) : null;
    if (olderFold && inOlder) olderFold.open = true;
    const model = p.models.find((m) => m.id === now.model);
    const efforts = auto || now.typed === '' ? [] : effortsOf(p, model);
    return [
      el('div', { class: 'menu-label', text: 'Model' }),
      p.tiers ? pick(auto && !now.typed, 'Auto', isJudge ? 'Picks a model for each step. Recommended.' : 'Strong model for hard steps, cheaper for simple ones', () => choose('auto', '')) : null,
      current.map(row),
      olderFold,
      efforts.length && now.same !== false ? [
        el('div', { class: 'menu-label', text: 'How hard it thinks' }),
        el('div', { class: 'picks-row' }, [''].concat(efforts).map((x) => el('button', { class: 'seg' + ((now.effort || '') === x ? ' on' : ''), 'aria-pressed': String((now.effort || '') === x), text: x || 'default', onclick: () => choose(now.model, x) }))),
      ] : null,
      auto && p.tiers ? el('div', { class: 'muted small menu-note', text: TIERS.filter((t) => p.tiers[t]).map((t) => `${{ strong: 'Hard steps', balanced: 'Everyday steps', cheap: 'Simple steps' }[t]}: ${choiceText(p.tiers[t])}`).join('\n') }) : null,
    ];
  }

  /** What opens under a seat: which tool, which model, how hard it thinks. */
  function seatMenu(entry, isJudge, onRemove) {
    const { p, auto } = seatOf(entry);
    const set = (patch) => { Object.assign(entry, patch); persist(); render(); };
    const typed = !!entry.custom || (!auto && !p.models.some((m) => m.id === entry.model));
    return el('div', { class: 'menu seatmenu', role: 'menu', onclick: (e) => e.stopPropagation() },
      host.providers.length > 1 ? [
        el('div', { class: 'menu-label', text: isJudge ? 'Who judges' : 'Agent' }),
        el('div', { class: 'picks-row' }, host.providers.map((x) => el('button', {
          class: 'seg' + (x.id === p.id ? ' on' : ''), 'aria-pressed': String(x.id === p.id), text: toolName(x),
          title: `${x.label}${x.version ? ' ' + x.version : ''}${x.verified ? '' : ' (not tested with the real tool yet)'}`,
          onclick: () => set({ provider: x.id, model: x.tiers && isJudge ? 'auto' : x.defaultModel, effort: '', custom: false }),
        }))),
      ] : null,
      modelPicks(p, { model: entry.model, effort: entry.effort, typed: typed ? entry.model : undefined }, isJudge, (model, effort) => set({ model, effort, custom: false })),
      p.type !== 'custom' || p.source !== '.arena.json' ? pick(typed, 'Another model…', 'Type its exact name', () => set({ custom: true, model: '', effort: '' })) : null,
      typed ? el('input', {
        type: 'text', value: entry.model, 'aria-label': 'Exact model name', placeholder: p.type === 'claude' ? 'for example claude-opus-5-6' : 'as the tool expects it',
        oninput: (e) => { entry.model = e.target.value.trim(); persist(); }, onchange: () => render(),
      }) : null,
      onRemove ? el('button', { class: 'pick remove', onclick: onRemove }, el('span', { class: 'tick' }, icon('close')), el('span', { class: 'pick-text', text: isJudge ? 'Work without a judge' : 'Remove from the team' })) : null);
  }

  function seatChip(key, entry, color, isJudge, onRemove) {
    const open = menu === key;
    const p = provider(entry.provider);
    return el('div', { class: 'menuwrap' },
      el('button', {
        class: 'seat' + (open ? ' on' : ''), 'aria-haspopup': 'menu', 'aria-expanded': String(open),
        title: isJudge ? 'The judge asks you what the work depends on, answers you while they work, and checks the result. Click to change.' : 'Click to change the model, or to take it off the team',
        onclick: (e) => { e.stopPropagation(); menu = open ? null : key; render(); },
      },
        face(p.type, p.label, color),
        el('span', { class: 'seat-text' }, el('strong', { text: isJudge ? `Judge` : toolName(p) }), el('span', { class: 'muted small', text: (isJudge ? toolName(p) + ' · ' : '') + seatModel(entry) })),
        icon('down', 'caret')),
      open ? seatMenu(entry, isJudge, onRemove) : null);
  }

  /** Pictures and files that come without a path (pasted, or dropped from outside the editor). */
  function sendFiles(files) {
    for (const f of files) {
      if (f.size > 25 * 1024 * 1024) { flash('error', `${f.name} is larger than 25 MB, so it was not attached.`); continue; }
      const reader = new FileReader();
      reader.onload = () => vscode.postMessage({ type: 'attachData', name: f.name || 'pasted', data: String(reader.result).replace(/^data:[^,]*,/, '') });
      reader.readAsDataURL(f);
    }
  }

  /** The button that adds something to what is being written, and what it offers. */
  function attachMenu(key, label) {
    const open = menu === key;
    return el('div', { class: 'menuwrap' },
      el('button', { class: 'tool attach', title: 'Attach files, a folder, the file you have open, or the text you selected', 'aria-label': 'Attach', 'aria-haspopup': 'menu', 'aria-expanded': String(open), onclick: (e) => { e.stopPropagation(); menu = open ? null : key; render(); } }, icon('clip'), label || null),
      open ? el('div', { class: 'menu seatmenu', role: 'menu' },
        [['files', 'Files…', 'Code, documents, images'], ['folder', 'A folder…', 'Everything in it'], ['active', 'The file open in the editor', ''], ['selection', 'The text selected in the editor', '']].map(([what, title, sub]) =>
          el('button', { class: 'pick', role: 'menuitem', onclick: () => { menu = null; render(); vscode.postMessage({ type: 'attach', what }); } },
            el('span', { class: 'tick' }), el('span', { class: 'pick-text' }, el('span', { text: title }), sub ? el('span', { class: 'muted small', text: sub }) : null))),
        el('div', { class: 'muted small menu-note', text: 'You can also paste a picture into the box, or hold Shift and drop files on it.' })) : null);
  }

  /** What is attached so far, each with a way to take it off again. */
  function attachChips(list) {
    if (!list.length) return null;
    return el('div', { class: 'row attached' }, list.map((a, i) => el('span', { class: 'attchip', title: a.path || a.from || a.name },
      el('span', { class: 'what', text: a.name }),
      el('button', { class: 'icon', title: 'Remove', 'aria-label': 'Remove ' + a.name, onclick: () => { list.splice(i, 1); persist(); render(); } }, icon('close')))));
  }

  function dropped(e) {
    e.preventDefault();
    const dt = e.dataTransfer;
    if (!dt) return;
    const list = dt.getData('application/vnd.code.uri-list') || dt.getData('text/uri-list') || '';
    const uris = list.split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));
    if (uris.length) vscode.postMessage({ type: 'attachUris', uris });
    else if (dt.files && dt.files.length) sendFiles([...dt.files]);
  }


  // ------------------------------------------------------------- choices

  /** Ways to work, for the start screen. `icon`, name, what happens. */
  const WAYS = [
    ['together', 'together', 'Together', 'One result, made by all of them at once. They put up ideas, pick what suits each, follow each other\'s thinking and step in when it goes wrong.'],
    ['compete', 'compete', 'Compete', 'Each builds a result of its own. They review each other, and the best one wins or the best parts are combined.'],
    ['talk', 'talk', 'Just talk', 'They discuss it with each other and tell you what they came to. Nothing in your project changes.'],
  ];

  const ACCESS = [
    ['full', 'Runs commands, with a safety check', 'They run what they need by themselves. Claude\'s own safety check looks at each command and may stop one; you can then let it run with one click.', 'Commands: checked'],
    ['unchecked', 'Runs every command, no checks', 'Nothing is stopped or asked about, also outside the project: restart a service, start a server, push, delete files. Pick this when you trust the task.', 'Commands: no checks'],
    ['restricted', 'Works on the files only', 'They read and change files in the project, and use no web and none of your connected tools.', 'Files only'],
  ];

  const ASK = [
    ['always', 'When something is unclear', 'The judge asks you at the start, and later what the agents could not settle.', 'Asks when unclear'],
    ['start', 'Only before they start', 'Once they work, they decide for themselves.', 'Asks at the start'],
    ['never', 'Never', 'They decide everything themselves.', 'Asks nothing'],
  ];

  const APPLY = [
    ['approve', 'Ask me first', 'You look at the result and press Apply.', 'Result: you apply it'],
    ['auto', 'Put it into my project', 'It goes in as soon as it is done. Undo takes it out again.', 'Result: goes in by itself'],
    ['manual', 'I pick among the results', 'Nobody picks for you.', 'Result: you pick'],
  ];

  /** A small button that says how something stands, and opens the choices with what each means. */
  function choice(key, ic, list, now, set, title) {
    const open = menu === 'ch:' + key;
    const cur = list.find(([v]) => v === now) || list[0];
    return el('div', { class: 'menuwrap' },
      el('button', { class: 'chip choice' + (open ? ' on' : '') + (key === 'access' && now === 'unchecked' ? ' bold' : ''), 'aria-haspopup': 'menu', 'aria-expanded': String(open), title, onclick: (e) => { e.stopPropagation(); menu = open ? null : 'ch:' + key; render(); } },
        icon(ic), el('span', { text: cur[3] || cur[1] }), icon('down', 'caret')),
      open ? el('div', { class: 'menu seatmenu', role: 'menu', onclick: (e) => e.stopPropagation() },
        el('div', { class: 'menu-label', text: title }),
        list.map(([v, name, sub]) => pick(v === now, name, sub, () => { menu = null; set(v); }))) : null);
  }

  /**
   * The settings beyond those on the start screen itself, one under the other: a name, what it
   * means, and the choice. Those that have no bearing on this way of working are left out.
   * `o` holds the values, `ctx` what the run has, `set(key, value)` changes one.
   */
  function optionRows(o, ctx, set, all) {
    const many = ctx.agents > 1;
    const compete = ctx.how === 'compete' && many;
    const few = o.discussion !== 'unlimited' && Number(o.discussion) > 1 ? Number(o.discussion) : 3;
    const talk = o.discussion === 'unlimited' ? 'unlimited' : String(Number(o.discussion) > 1 ? few : Number(o.discussion));
    const yesNo = [['yes', 'Yes'], ['no', 'No']];
    const short = (list) => list.map(([v, name]) => [v, name]);
    const rows = [
      all && o.access ? ['access', 'What they may run', o.access, short(ACCESS), (ACCESS.find(([v]) => v === o.access) || ACCESS[0])[2]] : null,
      all && ctx.judge ? ['ask', 'Ask me questions', o.ask, short(ASK), (ASK.find(([v]) => v === o.ask) || ASK[0])[2]] : null,
      all && ctx.solve ? ['apply', 'When the result is ready', o.apply, short(APPLY).filter(([v]) => compete || v !== 'manual' || o.apply === 'manual'), (APPLY.find(([v]) => v === o.apply) || APPLY[0])[2]] : null,
      compete ? ['liveTalk', 'Talk while they work', o.liveTalk === false ? 'no' : 'yes', yesNo, 'They tell each other what they find while each builds its own.'] : null,
      compete ? ['discussion', 'Talk it over after the reviews', talk, [['unlimited', 'As long as needed'], [String(few), `Up to ${few} messages each`], ['1', 'One message each'], ['0', 'No']], 'One at a time, each seeing everything said before. Each message is one more turn.'] : null,
      compete ? ['watch', 'Look over each other\'s shoulder', o.watch, [['peers', 'Yes'], ['off', 'No']], 'Every few minutes one looks at what another is doing, and speaks up if it is going off course.'] : null,
      compete && ctx.solve ? ['grace', 'Wait for a slow agent', String(o.grace || 0), [['0', 'Always'], ['1', 'As long again'], ['0.5', 'Half as long']], ctx.test ? 'Counted from when one result passes every test.' : 'Needs a test command; without one, every agent is waited for.', !ctx.test] : null,
      compete ? ['peerVote', 'They judge each other\'s results', o.peerVote === false ? 'no' : 'yes', yesNo, 'Each ranks every result at the end. The judge must say why if it picks another.'] : null,
      ctx.how === 'together' && many ? ['minds', 'Follow each other\'s thinking', o.minds === false ? 'no' : 'yes', yesNo, 'What goes through one\'s mind reaches the others about once a minute, so they can step in before a mistake is made.'] : null,
      ['subagents', 'Helpers of their own', o.subagents ? 'yes' : 'no', yesNo, 'An agent may hand parts of its work to helpers. Several at once can use up a plan\'s limit in minutes.'],
      ctx.solve ? ['writeup', 'Write a commit message', o.writeup === false ? 'no' : 'yes', yesNo, 'And the text of a pull request. Text only.'] : null,
      ctx.solve ? ['branch', 'Save the result on a new branch', o.branch === false ? 'no' : 'yes', yesNo, 'In a git project. Your files and your current branch stay as they are.'] : null,
    ].filter(Boolean);
    const value = (key, v) => (key === 'discussion' ? (v === 'unlimited' ? v : Number(v)) : key === 'grace' ? Number(v) : ['peerVote', 'subagents', 'liveTalk', 'minds', 'writeup', 'branch'].includes(key) ? v === 'yes' : v);
    return el('div', { class: 'optrows' }, rows.map(([key, label, current, choices, help, off]) => optRow(label, choices.length === 2 && choices[0][0] === 'yes'
      ? el('button', { class: 'switch' + (current === 'yes' ? ' on' : ''), role: 'switch', 'aria-checked': String(current === 'yes'), 'aria-label': label, disabled: !!off, onclick: () => set(key, value(key, current === 'yes' ? 'no' : 'yes')) }, el('span', { class: 'knob' }))
      : el('select', { 'aria-label': label, disabled: !!off, onchange: (e) => set(key, value(key, e.target.value)) }, choices.map(([v, t]) => el('option', { value: v, text: t, selected: v === current }))), help)));
  }
  function optRow(label, control, help) {
    return el('div', { class: 'optrow' }, el('div', { class: 'opt-text' }, el('div', { class: 'opt-label', text: label }), help ? el('div', { class: 'muted small', text: help }) : null), control);
  }

  // -------------------------------------------------------- start screen

  function composer() {
    const cfg = host.config;
    if (!cfg) {
      return el('div', { class: 'start' }, el('section', { class: 'card' },
        el('h2', { text: 'Agent Arena' }),
        el('p', { class: 'error', text: host.configError || 'No configuration.' }),
        el('button', { text: 'Open config', onclick: () => vscode.postMessage({ type: 'openConfig' }) })));
    }
    ensureRoster();
    const last = host.last || {};
    const or = (...v) => v.find((x) => x !== null && x !== undefined && x !== '');
    const mode = or(draft.mode, cfg.mode);
    const how = or(draft.how, last.how, cfg.style, 'together');
    const access = or(draft.access, last.access, 'full');
    const rounds = or(draft.rounds, cfg.maxRounds);
    const test = draft.test === null || draft.test === undefined ? cfg.test : draft.test;
    const ask = or(draft.ask, cfg.ask);
    const apply = or(draft.apply, cfg.apply, 'approve');
    const noTools = !host.providers.length;
    const routing = Object.assign({}, cfg.routing, draft.routing || {});
    const writeup = or(draft.writeup, cfg.writeup);
    const branch = or(draft.branch, cfg.branch !== false);
    const discussion = or(draft.talkLength, cfg.discussion, 'unlimited');
    const subagents = or(draft.subagents, cfg.subagents !== false);
    const liveTalk = or(draft.liveTalk, cfg.liveTalk !== false);
    const minds = or(draft.minds, cfg.minds !== false);
    const watch = draft.agents.length < 2 ? 'off' : or(draft.watch, cfg.watch, 'off');
    const grace = Number(or(draft.grace, cfg.grace, 0)) || 0;
    const peerVote = or(draft.peerVote, cfg.peerVote !== false);
    const anyAuto = draft.agents.concat(draft.judge ? [draft.judge] : []).some((e) => e.model === 'auto');
    const named = !['auto', 'best', 'judge'].includes(cfg.lead) ? cfg.lead : null;
    const lead = draft.lead || named || 'auto';
    const team = draft.agents.length > 1;
    const talking = team && how === 'talk';
    const set = (key, v) => { draft[key === 'discussion' ? 'talkLength' : key] = v; persist(); render(); };

    function start() {
      if (sending) return;
      if (!draft.prompt.trim()) return flash('error', 'Write what you want done first.');
      if (!draft.agents.length) return flash('error', 'Add at least one agent.');
      const clean = (e) => ({ provider: e.provider, model: e.model || '', effort: e.model === 'auto' ? '' : e.effort || '' });
      vscode.postMessage({
        type: 'start', prompt: draft.prompt, agents: draft.agents.map(clean), judge: draft.judge ? clean(draft.judge) : null, mode, how, style: how === 'compete' ? 'compete' : 'together', talk: talking, rounds: Number(rounds), test: mode === 'solve' ? test : '',
        ask: draft.judge ? ask : 'never', access, routing, writeup, branch, discussion: discussion === 'unlimited' ? 'unlimited' : Number(discussion), watch, grace, peerVote, subagents, liveTalk, minds, apply: mode === 'solve' ? apply : 'approve',
        lead: draft.judge || lead !== 'judge' ? lead : 'auto', followUp: host.followUp ? host.followUp.id : undefined, attachments: draft.attachments || [],
      });
      // The box keeps the task until the run has started: a refusal or a host that does not answer loses nothing.
      sending = { at: Date.now() };
      render();
      setTimeout(() => {
        if (!sending || Date.now() - sending.at < 7000) return;
        sending = null;
        flash('error', 'Agent Arena did not answer. Close this tab and open Agent Arena again: your text is kept.');
      }, 7500);
    }

    const promptBox = el('textarea', {
      class: 'prompt', rows: 3, value: draft.prompt, 'aria-label': 'Task',
      placeholder: talking ? 'What should they talk about?' : 'Describe what you want done, or ask a question…',
      oninput: (e) => { draft.prompt = e.target.value; persist(); tall(e.target); showSkills(e.target, (v) => { draft.prompt = v; persist(); }); },
      onkeydown: (e) => { if (skillKey(e)) return; if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); start(); } },
      onblur: () => setTimeout(closeSkills, 150),
      // A picture on the clipboard is attached; pasted text goes into the box as usual.
      onpaste: (e) => { const files = [...((e.clipboardData && e.clipboardData.files) || [])]; if (files.length) { e.preventDefault(); sendFiles(files); } },
    });
    requestAnimationFrame(() => tall(promptBox));

    const fresh = (p) => ({ provider: p.id, model: p.defaultModel, effort: '' });
    const seats = el('div', { class: 'seats' },
      draft.agents.map((e, i) => seatChip('seat:' + i, e, COLORS[i % COLORS.length], false, draft.agents.length > 1 ? () => { draft.agents.splice(i, 1); menu = null; persist(); render(); } : null)),
      el('div', { class: 'menuwrap' },
        el('button', { class: 'seat add', title: 'Add another agent to the team', disabled: noTools, 'aria-haspopup': 'menu', 'aria-expanded': String(menu === 'add'), onclick: (e) => { e.stopPropagation(); menu = menu === 'add' ? null : 'add'; render(); } }, icon('plus'), el('span', { text: 'Add' })),
        menu === 'add' ? el('div', { class: 'menu seatmenu', role: 'menu' }, host.providers.map((p) => el('button', { class: 'pick', role: 'menuitem', onclick: () => { draft.agents.push(fresh(p)); menu = null; persist(); render(); } },
          face(p.type, p.label, COLORS[draft.agents.length % COLORS.length], true), el('span', { class: 'pick-text' }, el('span', { text: p.label }), el('span', { class: 'muted small', text: p.verified ? 'Found on this machine' : 'Found on this machine, not tested with the real tool yet' }))))) : null),
      el('span', { class: 'spacer' }),
      draft.judge
        ? seatChip('judge', draft.judge, 'cj', true, () => { draft.judge = null; menu = null; persist(); render(); })
        : el('button', { class: 'seat add', disabled: noTools, title: 'A judge asks you what the work depends on, answers you while they work, and checks the result', onclick: () => { draft.judge = Object.assign(fresh(host.providers[0]), host.providers[0].tiers ? { model: 'auto' } : {}); persist(); render(); } }, icon('plus'), el('span', { text: 'Judge' })));

    const found = host.providers.filter((p) => p.source !== '.arena.json');
    const untested = [...new Set(draft.agents.concat(draft.judge ? [draft.judge] : []).map((e) => provider(e.provider)).filter((p) => p && !p.verified).map((p) => p.label))];
    const compete = how === 'compete' && team;

    return el('div', { class: 'start' },
      el('header', { class: 'hero' }, el('h1', { text: host.followUp ? 'What next?' : 'What should the team work on?' })),

      el('section', { class: 'promptcard', ondragover: (e) => { e.preventDefault(); }, ondrop: dropped },
        host.followUp ? el('div', { class: 'row followup' },
          el('span', { class: 'tag live', text: 'Continues' }),
          el('span', { class: 'muted small what', title: (host.followUp.attached || []).length ? 'Still attached from before: ' + host.followUp.attached.join(', ') : '', text: host.followUp.prompt + ((host.followUp.attached || []).length ? `  ·  ${count(host.followUp.attached.length, 'attachment')} from before` : '') }),
          el('button', { class: 'icon', title: 'Start a fresh task instead', 'aria-label': 'Start a fresh task instead', onclick: () => vscode.postMessage({ type: 'newRun' }) }, icon('close'))) : null,
        promptBox,
        attachChips(draft.attachments || []),
        el('div', { class: 'row promptbar' },
          attachMenu('attach', 'Attach'),
          el('span', { class: 'muted small hintline', text: 'Type / for a skill' }),
          el('span', { class: 'spacer' }),
          host.busy ? newTabButton() : null,
          el('button', { class: 'primary send', title: 'Enter to start, Shift+Enter for a new line', disabled: !!sending || host.busy || noTools, onclick: start }, sending ? el('span', { class: 'spinner' }) : null, sending ? 'Starting…' : host.busy ? 'A run is in progress' : talking ? 'Start talking' : 'Start'))),

      noTools ? el('p', { class: 'error', text: 'No agent tool was found on this machine. Install Claude Code or Codex, then press "Look again" below.' }) : null,

      el('section', { class: 'setup' },
        el('h3', { class: 'sectiontitle', text: 'Team' }),
        seats,
        untested.length ? el('p', { class: 'muted small', text: `${untested.join(', ')}: set up from the tool's documentation and not yet tested with the real tool.` }) : null,

        team ? el('h3', { class: 'sectiontitle', text: 'How they work' }) : null,
        team ? el('div', { class: 'ways', role: 'radiogroup', 'aria-label': 'How they work' }, WAYS.map(([v, ic, name, what]) => el('button', {
          class: 'way' + (how === v ? ' on' : ''), role: 'radio', 'aria-checked': String(how === v), onclick: () => { draft.how = v; persist(); render(); },
        }, el('span', { class: 'way-head' }, icon(ic), el('strong', { text: name }), how === v ? icon('check', 'on') : null), el('span', { class: 'muted small', text: what })))) : el('p', { class: 'muted small', text: 'One agent works alone. Add a second one and they work as a team: they talk, split the work and check each other.' }),

        el('div', { class: 'row choices' },
          choice('access', 'shield', ACCESS, access, (v) => set('access', v), 'What may they run?'),
          draft.judge ? choice('ask', 'ask', ASK, ask, (v) => set('ask', v), 'May they ask you questions?') : null,
          mode === 'solve' && !talking ? choice('apply', 'done', APPLY.filter(([v]) => compete || v !== 'manual'), apply === 'manual' && !compete ? 'approve' : apply, (v) => set('apply', v), 'When the result is ready') : null,
          el('span', { class: 'spacer' }),
          el('button', { class: 'link', 'aria-expanded': String(moreOpen), text: moreOpen ? 'Fewer options' : 'More options', onclick: () => { moreOpen = !moreOpen; render(); } })),

        moreOpen ? el('section', { class: 'card more' },
          talking ? null : optRow('Let them change files', el('button', { class: 'switch' + (mode === 'solve' ? ' on' : ''), role: 'switch', 'aria-checked': String(mode === 'solve'), 'aria-label': 'Let them change files', onclick: () => { draft.mode = mode === 'solve' ? 'discuss' : 'solve'; persist(); render(); } }, el('span', { class: 'knob' })), 'Off: they only answer.'),
          mode === 'solve' && !talking ? optRow('Test command', el('input', { type: 'text', value: test, 'aria-label': 'Command that checks a result', placeholder: 'npm test', oninput: (e) => { draft.test = e.target.value; persist(); } }), 'Run on the result. When it fails, they fix it before you see it. Leave empty for none.') : null,
          talking ? null : optionRows({ ask, discussion, watch, grace, peerVote, subagents, liveTalk, minds, apply, writeup, branch }, { judge: !!draft.judge, agents: draft.agents.length, solve: mode === 'solve', test: !!String(test || '').trim(), how }, set, false),
          compete ? optRow('Combine the results',
            el('select', { 'aria-label': 'Combining the results into one', onchange: (e) => { draft.lead = e.target.value; persist(); render(); } },
              el('option', { value: 'auto', text: draft.judge ? 'The judge decides' : 'By the leading agent', selected: lead === 'auto' }),
              draft.judge ? el('option', { value: 'best', text: 'Always, by the leading agent', selected: lead === 'best' }) : null,
              draft.judge ? el('option', { value: 'judge', text: 'Always, by the judge', selected: lead === 'judge' }) : null,
              named ? el('option', { value: named, text: `Always, by ${named}`, selected: lead === named }) : null), 'You can also say it in the task: "combine them using Claude".') : null,
          talking || !team ? null : optRow(compete ? 'Rounds of changes' : 'How often it may be sent back', el('input', { type: 'number', min: 0, max: 10, value: rounds, 'aria-label': 'Rounds of changes before deciding', oninput: (e) => { draft.rounds = e.target.value; persist(); } }), compete ? 'Before the result is decided.' : 'When the judge finds something missing, they go on with it this many times.'),
          anyAuto ? fold('routing', 'Which strength of model each step gets, for those on Auto', { class: 'routingfold' },
            el('div', { class: 'routing' }, (host.jobs || []).filter((j) => mode === 'solve' || j.id !== 'writeup').map((j) => el('label', { class: 'route' },
              el('span', { text: j.label }),
              el('select', { 'aria-label': 'Model strength for: ' + j.label, onchange: (e) => { draft.routing = Object.assign({}, draft.routing, { [j.id]: e.target.value }); persist(); } },
                TIERS.map((t) => el('option', { value: t, text: t, selected: routing[j.id] === t }))))))) : null) : null),

      history(),

      el('footer', { class: 'foot muted small' },
        el('span', { text: found.length ? 'Found: ' + found.map((p) => p.label).join(', ') + '.' : '' }),
        host.unsupported.length ? el('span', { text: ` No command line, so cannot take part: ${host.unsupported.map((u) => u.label).join(', ')}.` }) : null,
        el('button', { class: 'link', text: 'Look again', onclick: () => vscode.postMessage({ type: 'rescan' }) }),
        el('button', { class: 'link', text: 'Config file', onclick: () => vscode.postMessage({ type: 'openConfig' }) })));
  }

  function tall(box) {
    box.style.height = 'auto';
    box.style.height = Math.min(420, box.scrollHeight + 2) + 'px';
  }

  function when(t) {
    const d = new Date(t);
    const today = new Date().toDateString() === d.toDateString();
    return today ? clock(t) : d.toLocaleDateString([], { day: 'numeric', month: 'short' });
  }

  /** One row per conversation: the task it began with, and how its last message stands. Every run of it is kept. */
  function history() {
    const runs = host.history || [];
    if (!runs.length) return null;
    const word = { done: '', failed: 'could not finish', stopped: 'stopped', running: 'running' };
    return el('section', { class: 'recent' },
      el('h3', { class: 'sectiontitle', text: 'Recent' }),
      el('div', { class: 'history' }, runs.map((r) => el('div', { class: 'row' },
        el('button', { class: 'hist', title: r.last ? `${r.prompt}\n\nLast: ${r.last}` : r.prompt, onclick: () => vscode.postMessage({ type: 'openRun', id: r.id }) },
          r.status === 'running' ? el('span', { class: 'spinner' }) : el('span', { class: 'dot ' + (r.status === 'done' ? 'done' : r.status === 'failed' ? 'failed' : '') }),
          el('span', { class: 'what' }, r.title ? el('strong', { text: r.title }) : r.prompt, r.title ? el('span', { class: 'muted', text: '  ' + r.prompt }) : null),
          el('span', { class: 'muted small when', text: [r.messages > 1 ? count(r.messages, 'message') : '', word[r.status], when(r.startedAt)].filter(Boolean).join(' · ') })),
        r.status !== 'running' ? el('button', { class: 'icon', title: r.messages > 1 ? 'Delete this conversation, every message of it' : 'Delete this run and its copies', 'aria-label': 'Delete conversation', onclick: () => vscode.postMessage({ type: 'deleteConversation', id: r.id }) }, icon('close')) : null))));
  }

  /** Another Arena tab, for a task that runs beside this one. */
  function newTabButton() {
    return el('button', { class: 'tool', title: 'Another task in a new tab, side by side with this one', onclick: () => vscode.postMessage({ type: 'newTab' }) }, icon('plus'), el('span', { class: 'word', text: 'New tab' }));
  }

  /**
   * The judge's questions, as a dialog in place of the message box: one question at a time, its
   * choices as a numbered list. ↑↓ move, Enter or a number picks and goes on, the last row takes
   * an answer in your own words. Once the last question is answered, the answers go.
   */
  function questionCard(state) {
    const pending = state.pending;
    if (!pending) return null;
    const qs = pending.questions;
    const cursorFor = (q) => {
      const i = q.options.indexOf(answers[q.id]);
      if (i >= 0) return i;
      if (answers[q.id]) return q.options.length;
      const r = q.options.indexOf(q.recommended);
      return r >= 0 ? r : 0;
    };
    if (answersFor !== pending.askedAt) {
      answers = {}; answersFor = pending.askedAt; askAt = 0;
      askCursor = cursorFor(qs[0]);
      askFocus = true;
    }
    askAt = Math.min(askAt, qs.length - 1);
    const q = qs[askAt];
    const n = q.options.length;
    const send = (skip) => vscode.postMessage({ type: 'answer', answers: skip ? null : answers });
    const go = (i) => { askAt = i; askCursor = cursorFor(qs[i]); askFocus = true; render(); };
    const next = () => (askAt < qs.length - 1 ? go(askAt + 1) : send(false));
    const toOwn = () => { askCursor = n; askFocus = true; render(); };
    const choose = (i) => {
      if (i < n) { answers[q.id] = q.options[i]; next(); } else toOwn();
    };
    const keys = (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'BUTTON' || e.isComposing) return;
      const k = e.key;
      if (k === 'ArrowDown' || k === 'ArrowUp') {
        e.preventDefault();
        askCursor = Math.max(0, Math.min(n, askCursor + (k === 'ArrowDown' ? 1 : -1)));
        askFocus = true;
        render();
      } else if (k === 'Enter') { e.preventDefault(); choose(askCursor); }
      else if (/^[1-9]$/.test(k) && Number(k) <= n + 1) { e.preventDefault(); askCursor = Number(k) - 1; choose(askCursor); }
      else if (k === 'ArrowRight' && askAt < qs.length - 1) { e.preventDefault(); go(askAt + 1); }
      else if (k === 'ArrowLeft' && askAt > 0) { e.preventDefault(); go(askAt - 1); }
      else if (k === 'Escape') { e.preventDefault(); answers[q.id] = ''; next(); }
    };
    const own = q.options.includes(answers[q.id]) ? '' : (answers[q.id] || '');
    const row = (i, label, extra) => el('div', {
      class: 'askopt' + (i === askCursor ? ' hl' : ''), role: 'radio', 'aria-checked': String(i < n ? answers[q.id] === label : !!own),
      onclick: () => { askCursor = i; choose(i); },
    },
      el('span', { class: 'radio' + ((i < n ? answers[q.id] === label : !!own) ? ' on' : '') }),
      el('span', { class: 'askopt-text' }, extra || el('span', { class: 'askopt-label', text: label }),
        i < n && label === q.recommended ? el('span', { class: 'askopt-sub', text: 'Suggested by the judge' }) : null),
      el('span', { class: 'askkey', text: String(i + 1) }));
    const ownInput = el('input', {
      type: 'text', class: 'askown', 'aria-label': 'Your own answer', value: own,
      placeholder: n ? 'Something else: type it here' : 'Your answer',
      onfocus: () => { if (askCursor !== n) { askCursor = n; render(); } },
      oninput: (e) => { answers[q.id] = e.target.value; },
      onkeydown: (e) => {
        if (e.isComposing) return;
        if (e.key === 'Enter') { e.preventDefault(); answers[q.id] = e.target.value.trim(); next(); }
        else if (e.key === 'ArrowUp' && n) { e.preventDefault(); askCursor = n - 1; askFocus = true; render(); }
        else if (e.key === 'Escape') { e.preventDefault(); answers[q.id] = ''; next(); }
      },
    });
    return el('section', { class: 'askdialog', tabindex: 0, role: 'dialog', 'aria-label': 'The judge\'s questions', onkeydown: keys },
      el('div', { class: 'askhead' },
        el('span', { class: 'askwho' }, el('span', { class: 'askmark', text: '?' }), el('span', { text: qs.length === 1 ? 'The judge asks' : 'The judge has some questions' })),
        qs.length > 1 ? el('div', { class: 'asktabs', role: 'tablist' }, qs.map((x, i) => el('button', {
          class: 'asktab' + (i === askAt ? ' on' : '') + (answers[x.id] ? ' done' : ''), role: 'tab', 'aria-selected': String(i === askAt),
          title: x.question, onclick: (e) => { e.stopPropagation(); go(i); },
        }, answers[x.id] ? '✓ ' : '', `Question ${i + 1}`))) : null,
        el('span', { class: 'spacer' }),
        el('span', { class: 'muted small', text: pending.stage === 'start' ? 'The agents start once you answer' : 'The agents could not settle this' })),
      el('div', { class: 'askbody' },
        el('div', { class: 'askq' }, prose(q.question)),
        q.why ? el('div', { class: 'muted small', text: q.why }) : null,
        el('div', { class: 'askopts', role: 'radiogroup' },
          q.options.map((o, i) => row(i, o)),
          n ? row(n, '', ownInput) : ownInput)),
      el('div', { class: 'askfoot' },
        el('span', { class: 'muted small', text: `Enter to choose · ↑↓ to move${qs.length > 1 ? ' · ←→ between questions' : ''} · Esc to leave it to the agents` }),
        el('span', { class: 'spacer' }),
        el('button', { class: 'ghost', text: 'Let the agents decide', title: 'Send no answers: the agents decide everything asked here', onclick: () => send(true) }),
        el('button', { class: 'primary', text: qs.length > 1 ? 'Send answers' : 'Send', onclick: () => send(false) })));
  }

  /** Which model did which steps, and what each cost. */
  function modelsUsed(state) {
    const rows = state.agents.flatMap((a) => (a.models || []).map((m) => ({ a, m })));
    if (!rows.length) return null;
    const jobName = (id) => ((host.jobs || []).find((j) => j.id === id) || { label: id }).label;
    return fold('models', 'Models and cost', { class: 'card' },
      el('div', { class: 'scroll-x' }, el('table', { class: 'score models' },
        el('thead', {}, el('tr', {}, ['Agent', 'Model', 'What it did', 'Turns', 'Tokens in / out', 'Cost'].map((h) => el('th', { text: h })))),
        el('tbody', {}, rows.map(({ a, m }) => el('tr', {},
          el('td', {}, a.role === 'judge' ? el('span', { class: 'swatch cj' }) : dot(a.id), ' ' + a.label),
          el('td', { class: 'case', text: m.model }),
          el('td', { text: m.jobs.map(jobName).join(', ') }),
          el('td', { text: String(m.usage.turns) }),
          el('td', { text: `${tokens(m.usage.inputTokens)} / ${tokens(m.usage.outputTokens)}` }),
          el('td', { text: (costOf(m.usage, true) || { text: '–' }).text })))))),
      rows.some(({ m }) => (costOf(m.usage) || {}).plan)
        ? el('p', { class: 'muted small', text: 'Amounts marked ≈ ran on your claude.ai login. They are what Claude says the work would cost at API prices: they count against the limits of your plan and are not charged to you.' })
        : null);
  }

  function scoreboard(state) {
    const tested = state.candidates.filter((c) => c.status === 'ready' && c.test);
    if (!tested.length) return null;
    const ids = [];
    const seen = new Set();
    for (const c of tested) for (const k of c.test.cases) if (!seen.has(k.id)) { seen.add(k.id); ids.push(k.id); }
    const cellOf = (c, id) => c.test.cases.find((k) => k.id === id);
    const differs = (id) => new Set(tested.map((c) => { const k = cellOf(c, id); return k ? k.pass : null; })).size > 1 || tested.some((c) => { const k = cellOf(c, id); return k && !k.pass; });
    const many = ids.length > 40;
    const shown = many && !showAllCases ? ids.filter(differs) : ids;
    const winner = state.verdict && state.verdict.winner;
    return fold('d:scores', 'Scores', { class: 'card' },
      el('div', { class: 'muted small', text: 'Checked with: ' + state.testCommand }),
      el('div', { class: 'scroll-x' }, el('table', { class: 'score' },
        el('thead', {}, el('tr', {}, el('th', { text: 'Check' }), tested.map((c) => el('th', { class: c.id === winner ? 'win' : '', title: c.id }, dot(c.author), ' ' + shortOf(c))))),
        el('tbody', {},
          shown.map((id) => el('tr', {}, el('td', { class: 'case', text: id }), tested.map((c) => {
            const k = cellOf(c, id);
            if (!k) return el('td', { class: 'none', text: '–' });
            return el('td', { class: (k.pass ? 'pass' : 'fail') + (c.id === winner ? ' win' : ''), title: k.detail || '' }, k.pass ? '✓' : '✗', k.score !== undefined ? el('span', { class: 'num', text: ' ' + Number(k.score.toFixed(3)) }) : null);
          }))),
          el('tr', { class: 'total' }, el('td', { text: 'Passed' }), tested.map((c) => el('td', { class: c.id === winner ? 'win' : '', text: `${c.test.passed}/${c.test.total}` })))))),
      many ? el('button', { class: 'link', text: showAllCases ? 'Show only checks that fail or differ' : `Show all ${ids.length} checks (${shown.length} fail or differ)`, onclick: () => { showAllCases = !showAllCases; render(); } }) : null);
  }

  function candidates(state) {
    if (!state.candidates.length) return null;
    const winner = state.verdict && state.verdict.winner;
    const act = (type, c) => () => vscode.postMessage({ type, candidateId: c.id });
    return fold('d:results', state.mode === 'solve' ? 'Each result' : 'Each answer', { class: 'card' },
      el('div', { class: 'cands' }, state.candidates.map((c) => el('div', { class: 'cand ' + colorOf(c.author) + (c.id === winner ? ' win' : '') + (c.status === 'failed' ? ' failed' : '') },
        el('div', { class: 'row' },
          dot(c.author), el('strong', { text: shortOf(c), title: c.id }),
          c.id === winner ? el('span', { class: 'tag good', text: 'picked' }) : null,
          state.applied === c.id ? el('span', { class: 'tag good', text: 'applied' }) : null,
          c.status === 'building' ? el('span', { class: 'tag', text: 'in progress' }) : null,
          c.status === 'failed' ? el('span', { class: 'tag bad', text: 'failed' }) : null),
        c.kind === 'merged' ? el('div', { class: 'muted small', text: `The best parts of each, written by ${labelOf(c.author)}` }) : null,
        c.status === 'ready' && (c.test || state.mode === 'solve') ? el('div', { class: 'row stats' },
          c.test ? el('span', { class: 'tag ' + (c.test.passed === c.test.total ? 'good' : 'warn'), text: `${c.test.passed}/${c.test.total} checks passed` }) : null,
          state.mode === 'solve' ? el('span', { class: 'muted small', text: `${c.changedFiles.length} file${c.changedFiles.length === 1 ? '' : 's'} · +${c.insertions} −${c.deletions}` }) : null) : null,
        c.error ? el('p', { class: 'error small', text: c.error }) : null,
        c.status === 'ready' ? el('div', { class: 'row actions' },
          c.patchFile ? el('button', { class: 'secondary', text: 'Changes', onclick: act('diff', c) }) : null,
          c.test ? el('button', { class: 'secondary', text: 'Test output', onclick: act('testLog', c) }) : null,
          c.patchFile ? el('button', { class: 'secondary', text: 'Patch file', onclick: act('patch', c) }) : null,
          state.shared ? null : el('button', { class: 'secondary', text: 'Open its copy', onclick: act('openCopy', c) }),
          c.patchFile && state.status !== 'running' && c.id !== winner ? el('button', { class: 'secondary', text: 'Apply this one', onclick: act('apply', c) }) : null) : null,
        c.summary ? fold('report:' + c.id, state.mode === 'solve' ? 'What it says' : 'Answer', {}, prose(c.summary)) : null))));
  }

  // --------------------------------------------------------- moving things

  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  const canMove = () => !still.matches && !document.hidden;
  let flying = 0;

  /** Something small travels from one place on the page to another: a face to a card it picks, a word to whoever it is for. */
  function fly(from, to, what, ms) {
    if (!canMove() || !from || !to || flying > 5) return;
    const a = from.getBoundingClientRect();
    const b = to.getBoundingClientRect();
    if (!a.width || !b.width || b.bottom < 0 || b.top > window.innerHeight) return;
    flying++;
    const node = el('div', { class: 'flyer', 'aria-hidden': 'true' }, what);
    document.body.append(node);
    const x = (r) => r.left + r.width / 2;
    const y = (r) => r.top + r.height / 2;
    const [x0, y0, x1, y1] = [x(a), y(a), x(b), y(b)];
    const lift = Math.min(70, 20 + Math.abs(x1 - x0) / 6);
    const at = (px, py, s, o) => ({ transform: `translate(${px}px, ${py}px) translate(-50%, -50%) scale(${s})`, opacity: o });
    node.animate([at(x0, y0, 0.5, 0), at(x0, y0, 1, 1), at((x0 + x1) / 2, Math.min(y0, y1) - lift, 1.15, 1), at(x1, y1, 0.8, 0.9), at(x1, y1, 0.4, 0)], { duration: ms || 900, easing: 'cubic-bezier(.45,.05,.3,1)' })
      .finished.catch(() => {}).then(() => { node.remove(); flying--; });
  }

  // ------------------------------------------------------------ the stage

  /** What an agent is at, from the last thing it did: it gives its tile its look. */
  const MOODS = { thinking: ['think', 'thinking'], running: ['term', 'running'], editing: ['pencil', 'changing files'], reading: ['eye', 'reading'], talking: ['talk', 'talking'], waiting: ['pause', 'waiting'], done: ['check', 'finished'], failed: ['warn', 'ran into a problem'] };
  function moodOf(a) {
    if (a.status === 'failed' || (a.stopped && a.status !== 'working')) return 'failed';
    if (a.status === 'done') return 'done';
    if (a.status !== 'working') return 'waiting';
    const items = transcripts[a.id] || [];
    for (let i = items.length - 1; i >= 0; i--) {
      const k = items[i].kind;
      if (k === 'tool') return { chat: 'talking', edit: 'editing', read: 'reading', run: 'running' }[deed(items[i].text).kind];
      if (k === 'thinking' || k === 'text' || k === 'result' || k === 'phase') return 'thinking';
    }
    return 'thinking';
  }

  /** The thought an agent had last in the step it is on: the end of it, where it has got to. */
  function thoughtOf(a) {
    const items = transcripts[a.id] || [];
    for (let i = items.length - 1; i >= 0 && items[i].kind !== 'phase'; i--) {
      if (items[i].kind !== 'thinking' && items[i].kind !== 'text') continue;
      const text = words(items[i].text).replace(/```[\s\S]*?(```|$)/g, ' ').replace(/[*#`>|]+/g, '').replace(/\s+/g, ' ').trim();
      if (text.length < 12) continue;
      if (text.length <= 300) return text;
      const end = text.slice(-280);
      const cut = end.search(/[.!?:] /);
      return cut > 0 && cut < 140 ? end.slice(cut + 2) : '… ' + end.replace(/^\S*\s/, '');
    }
    return '';
  }

  /** Whose thoughts reached an agent just now, by agent: shown at its head for a while. */
  const guests = new Map();
  const actors = new Map();

  function actorNode(a) {
    let m = actors.get(a.id);
    if (!m) {
      m = { orb: el('div', { class: 'orb' }), head: el('div', { class: 'actor-head' }), now: el('div', { class: 'actor-now' }), mind: el('div', { class: 'mind' }), extra: el('div', { class: 'actor-extra' }), sigs: {} };
      m.root = el('section', { 'aria-label': `What ${nick(a.id)} is doing` }, el('div', { class: 'aurora', 'aria-hidden': 'true' }), m.orb, el('div', { class: 'actor-body' }, m.head, m.now, m.mind, m.extra));
      actors.set(a.id, m);
    }
    return m;
  }

  /** Bring one agent's tile up to date. Only what changed is drawn again, so its motion never restarts. */
  function drawActor(a, state, withHead) {
    const m = actorNode(a);
    const mood = moodOf(a);
    const judge = a.role === 'judge';
    const small = judge && a.status !== 'working';
    const cls = `actor ${colorOf(a.id)} ${mood}${small ? ' slim' : ''}`;
    if (m.root.className !== cls) m.root.className = cls;
    if (m.sigs.mood !== mood) { m.sigs.mood = mood; m.orb.replaceChildren(el('i', { class: 'ring' }), el('i', { class: 'ring two' }), faceOf(a.id), el('span', { class: 'badge', title: MOODS[mood][1] }, icon(MOODS[mood][0]))); }
    if (withHead) m.head.replaceChildren(el('strong', { text: nick(a.id) }), liveModelChip(a, state) || el('span', { class: 'muted small', text: modelOf(a) }));

    const items = transcripts[a.id] || [];
    let last = null;
    for (let i = items.length - 1; i >= 0 && !last && items[i].kind !== 'phase'; i--) if (items[i].kind === 'tool' && !CHATTER.test(items[i].text)) last = items[i];
    const act = last && a.status === 'working' ? deed(last.text) : null;
    const busy = mood === 'running' || mood === 'editing' || mood === 'reading';
    const now = small ? (state.status === 'running' ? 'Ask me anything' : '')
      : act ? (act.kind === 'run' ? act.text.replace(/^running /, '') : cap(act.text))
        : a.status === 'working' ? cap(a.activity || 'starting') : a.stopped ? `Stopped. ${a.stopped}` : cap(doing(a));
    const nowSig = now + busy + (act && act.kind);
    if (m.sigs.now !== nowSig) {
      m.sigs.now = nowSig;
      m.now.className = 'actor-now' + (act && act.kind === 'run' ? ' term' : '') + (busy ? ' on' : '');
      m.now.replaceChildren(...(act && act.kind === 'run' ? [el('span', { class: 'prompt', text: '$' }), el('span', { class: 'what', title: now, text: now.slice(0, 200) })] : [el('span', { class: 'what', title: now, text: now })]));
    }

    const thought = a.status === 'working' ? thoughtOf(a) : '';
    if (m.sigs.mind !== thought) {
      m.sigs.mind = thought;
      const list = thought.split(' ');
      m.mind.replaceChildren(...(thought ? list.map((w, i) => el('span', { class: 'w', style: `--i:${Math.min(i, 60)}`, text: w + ' ' })) : a.status === 'working' ? [el('span', { class: 'dots' }, el('i'), el('i'), el('i'))] : []));
    }

    // Someone stepped into its thinking, or its teammate's thoughts just reached it.
    const step = (state.chat || []).filter((x) => x.on && x.to === a.id && Date.now() - x.t < 45_000).pop();
    const guest = guests.get(a.id);
    const fresh = guest && Date.now() - guest.t < 20_000 ? guest : null;
    const halted = !!a.stopped && a.status !== 'working' && state.status === 'running';
    const extraSig = halted ? 'halted' : step ? 'g' + step.id : fresh && a.status === 'working' ? 'm' + fresh.from + fresh.t : '';
    if (m.sigs.extra !== extraSig) {
      m.sigs.extra = extraSig;
      m.extra.replaceChildren(...(halted
        ? [el('div', { class: 'row halted' }, el('button', { class: 'secondary', text: 'Try again', title: `${nick(a.id)} goes back to work with the others, on the model it has`, onclick: () => vscode.postMessage({ type: 'retry', run: state.id, agent: a.id }) }), el('span', { class: 'muted small', text: 'or pick another model above' }))]
        : step
        ? [el('div', { class: 'stepin ' + colorOf(step.from) }, faceOf(step.from, true), el('div', {}, el('strong', { text: `${nick(step.from)} steps in: ` }), step.text.length > 240 ? step.text.slice(0, 240) + '…' : step.text))]
        : extraSig ? [el('div', { class: 'guest ' + colorOf(fresh.from), title: fresh.text }, faceOf(fresh.from, true), el('span', { text: `has ${nick(fresh.from)}'s thoughts in mind` }))] : []));
    }
    return m.root;
  }

  /** What was said last, going from one to the other. */
  function speechNode(state) {
    const said = (state.chat || []).filter((m) => !(m.card && (m.card.op === 'take' || m.card.op === 'free') && !m.text));
    const m = said[said.length - 1];
    if (!m) return null;
    return once('speech', m.id, () => {
      const list = state.agents.filter((a) => a.role === 'contestant').map((a) => a.id);
      const back = list.indexOf(m.from) > 0;
      return el('button', { class: `speech ${colorOf(m.from)}${back ? ' back' : ''}`, title: 'Open the talk', onclick: () => openSide('talk', true) },
        faceOf(m.from, true) || faceOfOther(m.from), el('span', { class: 'speech-text' }, el('strong', { text: nick(m.from) }), el('span', { class: 'muted', text: m.to === 'all' ? '' : ` to ${nick(m.to)}` }), ' ', el('span', { class: 'what', text: tellCard(state, m) || m.text.replace(/\s+|`|\*\*/g, (x) => (x.trim() ? '' : ' ')) })), el('span', { class: 'muted small time', text: clock(m.t) }));
    });
  }
  const faceOfOther = (id) => el('span', { class: 'face small-face ' + (id === 'user' ? 'cu' : 'cj'), 'aria-hidden': 'true' }, id === 'user' ? 'You' : id === 'tests' ? icon('done') : 'J');

  function drawStage(state, withHead) {
    if (!shell || !shell.stage) return;
    const live = state.status === 'running';
    const used = state.agents.filter((a) => !a.skipped || a.role === 'judge');
    const order = [...used.filter((a) => a.role !== 'judge'), ...used.filter((a) => a.role === 'judge')];
    const unused = state.agents.filter((a) => a.skipped && a.role !== 'judge');
    settle(shell.actors, live ? order.map((a) => drawActor(a, state, withHead || !actors.has(a.id))) : []);
    const callIn = (a) => { sayTo = a.id; render(); if (box) box.area.focus(); };
    settle(shell.stage, live ? [shell.actors,
      unused.length ? once('unused', unused.map((a) => a.id).join(), () => el('div', { class: 'row muted small unused' }, unused.map((a) => [faceOf(a.id, true), el('span', { text: `${nick(a.id)} is not in this one.` }), el('button', { class: 'link', text: 'Call it in', title: 'Write to it: it reads what the others have done and joins them', onclick: () => callIn(a) })]))) : null,
      speechNode(state)].filter(Boolean) : []);
  }

  const orbOf = (id) => { const m = actors.get(id); return m && m.root.isConnected ? m.orb : null; };

  /** What happened since the last time, shown as it happens: a word goes over, a face goes to its card. */
  let seenChat = null;
  function playNews(state) {
    const chat = state.chat || [];
    const from = seenChat && seenChat.run === state.id ? seenChat.n : chat.length;
    seenChat = { run: state.id, n: chat.length };
    for (const m of chat.slice(from).slice(-4)) {
      const orb = orbOf(m.from);
      const mark = m.card;
      if (mark && mark.op !== 'put' && shell && shell.grid) {
        const tile = shell.grid.querySelector(`[data-card="${mark.n}"]`);
        fly(orb, tile, mark.op === 'take' ? faceOf(m.from) : el('span', { class: 'puff ' + colorOf(m.from) }, icon({ for: 'up', against: 'dn', better: 'pencil', done: 'check', drop: 'close', free: 'back' }[mark.op] || 'talk')));
      } else if (!mark) {
        for (const a of state.agents) if (a.role === 'contestant' && a.id !== m.from && (m.to === 'all' || m.to === a.id)) fly(orb, orbOf(a.id), el('span', { class: 'puff ' + colorOf(m.from) }, icon(m.on ? 'think' : 'talk')));
      }
    }
  }

  // ------------------------------------------------------------ the mosaic

  const UNIT = 4;
  const GAP = 12;
  const sized = new ResizeObserver((list) => { for (const e of list) spanOf(e.target); });
  function spanOf(inner) {
    // What is cut short can be opened.
    inner.classList.toggle('clipped', [...inner.querySelectorAll('.why, .view-text, .out > span:last-child')].some((n) => n.scrollHeight > n.clientHeight + 2));
    const h = inner.offsetHeight;
    if (h && inner.parentNode) { const s = `span ${Math.ceil((h + GAP) / UNIT)}`; if (inner.parentNode.style.gridRowEnd !== s) inner.parentNode.style.gridRowEnd = s; }
  }

  /** Tiles of any height, laid without holes. One that changes its place glides there; a new card comes from whoever put it up. */
  function layTiles(grid, nodes) {
    const now = [...grid.children];
    if (now.length === nodes.length && now.every((n, i) => n === nodes[i])) return;
    const move = canMove() && now.length > 0 && grid.isConnected;
    const was = new Map(move ? now.map((n) => [n.dataset.key, n.getBoundingClientRect()]) : []);
    settle(grid, nodes);
    for (const n of nodes) { sized.observe(n.firstElementChild); spanOf(n.firstElementChild); }
    if (!move) return;
    for (const n of nodes) {
      const b = n.getBoundingClientRect();
      const a = was.get(n.dataset.key);
      if (a) {
        const [dx, dy] = [a.left - b.left, a.top - b.top];
        if (Math.abs(dx) + Math.abs(dy) > 2) n.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 480, easing: 'cubic-bezier(.2,.8,.2,1)' });
      } else {
        const orb = orbOf(n.dataset.by);
        const o = orb && orb.getBoundingClientRect();
        const start = o ? `translate(${o.left + o.width / 2 - b.left - b.width / 2}px, ${o.top + o.height / 2 - b.top - b.height / 2}px) scale(.12)` : 'scale(.92)';
        n.animate([{ transform: start, opacity: 0.2 }, { transform: 'none', opacity: 1 }], { duration: o ? 700 : 320, easing: 'cubic-bezier(.2,.9,.25,1.05)' });
      }
    }
  }

  const tile = (key, cls, by, ...inner) => el('article', { class: 'tile ' + cls, 'data-key': key, 'data-by': by || '' }, el('div', { class: 'tile-in' }, ...inner));
  const whose = (id) => (id === 'user' ? 'Your card' : id === 'judge' || (agentOf(id) || {}).role === 'judge' ? 'From the judge' : id === 'tests' ? 'From the tests' : `${nick(id)}'s idea`);
  const anyFace = (id, small) => faceOf(id, small) || faceOfOther(id);
  const STANCE = { for: ['up', 'is for it'], against: ['dn', 'is against it'], better: ['pencil', 'would do it differently'] };

  /** One card: whose idea it is, what the others think of it, who is on it, and what came of it. */
  function cardTile(c, live) {
    const open = openKeys.has('card' + c.n);
    const state = c.status;
    const holder = c.who && state !== 'open' ? c.who : c.by;
    const wide = state === 'taken' || (state === 'open' && c.views.length > 1) || (state === 'done' && (c.result || '').length > 150);
    const node = tile('card' + c.n, `idea ${state} ${colorOf(holder)}${wide ? ' wide' : ''}${open ? ' full' : ''}${live ? '' : ' still'}`, c.by,
      el('div', { class: 'tile-top' }, anyFace(c.by, true), el('span', { class: 'muted small', text: whose(c.by) }), el('span', { class: 'spacer' }),
        state === 'done' ? el('span', { class: 'seal', title: 'Done' }, icon('check')) : state === 'dropped' ? el('span', { class: 'muted small', text: 'dropped' }) : el('span', { class: 'num', text: c.n })),
      el('h4', {}, inline(el('span', {}), c.title)),
      c.why && state !== 'done' ? el('p', { class: 'why' }, inline(el('span', {}), c.why)) : null,
      state !== 'done' && c.views.length ? el('div', { class: 'views' }, c.views.map((v) => el('div', { class: `view ${v.stance} ${colorOf(v.by)}`, title: `${nick(v.by)} ${STANCE[v.stance][1]}` }, anyFace(v.by, true), icon(STANCE[v.stance][0]), inline(el('span', { class: 'view-text' }), v.text)))) : null,
      state === 'taken' ? el('div', { class: 'holder' }, anyFace(c.who), el('span', {}, el('strong', { text: nick(c.who) }), live ? ' is on it' : ' was on it', live && c.takenAt ? el('span', { class: 'muted small', text: ` since ${clock(c.takenAt)}` }) : null)) : null,
      state === 'open' && live ? el('div', { class: 'holder free muted small' }, el('span', { class: 'slot' }), 'who takes it?') : null,
      c.result ? el('div', { class: 'out' }, state === 'done' && c.who ? anyFace(c.who, true) : null, inline(el('span', {}), c.result)) : null,
      c.status !== 'dropped' || c.result ? el('button', { class: 'link small more', text: open ? 'Less' : 'More', onclick: () => { open ? openKeys.delete('card' + c.n) : openKeys.add('card' + c.n); persist(); drawBoard(); } }) : null);
    node.dataset.card = c.n;
    return node;
  }

  /** One in the other's head: the thought it was about, and what was said to it. */
  function guideTile(m) {
    return tile('guide' + m.id, `inmind ${colorOf(m.from)}`, m.from,
      el('div', { class: 'cloud ' + colorOf(m.to) }, faceOf(m.to, true), el('span', {}, m.on), el('i'), el('i')),
      el('div', { class: 'advice' }, faceOf(m.from, true), el('div', {}, el('div', { class: 'muted small', text: `${nick(m.from)} steps into ${nick(m.to)}'s thinking` }), inline(el('span', {}), m.text))));
  }

  /** Something you said while they worked, and the answer to it. */
  function askTile(n, state) {
    const waits = (n.waiting || []).length > 0 && state.status === 'running';
    return tile('note' + n.id, 'yours wide', 'user',
      el('div', { class: 'mine-line' }, el('div', { class: 'bubble' }, prose(n.text), attachedRow(n.attached))),
      (n.replies || []).map((r) => (r.auto ? el('div', { class: 'muted small aside', text: `${nick(r.by)} ${r.text}` }) : el('div', { class: 'reply ' + colorOf(r.by) }, faceOf(r.by, true), prose(r.text)))),
      waits ? el('div', { class: 'reply muted small' }, faceOf(n.waiting[0], true), el('span', { class: 'dots' }, el('i'), el('i'), el('i')), `${nick(n.waiting[0])} has it`) : null,
      !waits && !(n.replies || []).length ? el('div', { class: 'muted small aside', text: n.answered ? 'Taken as your answer to the judge.' : (n.seenBy || []).length ? `Read by ${and(n.seenBy.map(nick))}.` : 'Not read yet.' }) : null);
  }

  function backTile(c, i) {
    return tile('back' + i, 'sentback cj', c.by, el('div', { class: 'tile-top' }, anyFace(c.by === 'tests' ? 'tests' : c.by, true), el('strong', { text: c.by === 'tests' ? 'The tests do not pass yet' : 'The judge sent it back' })), prose(c.points.map((x) => '- ' + x).join('\n')));
  }

  /** Each builds its own: a tile per result, as it grows. */
  function resultTile(c, state) {
    const win = state.verdict && state.verdict.winner === c.id;
    const say = c.summary ? words(c.summary).split('\n').map((l) => l.replace(/^#+\s*/, '').trim()).filter((l) => l && !/^[-|]/.test(l)).slice(0, 2).join(' ') : '';
    const views = state.reviews.filter((r) => r.best === c.id && r.agentId !== c.author);
    return tile('cand' + c.id, `result ${c.status} ${colorOf(c.author)}${win ? ' win' : ''}${c.status === 'ready' ? ' wide' : ''}`, c.author,
      el('div', { class: 'tile-top' }, faceOf(c.author, true), el('strong', { text: c.kind === 'merged' ? 'The best of both, combined' : `${nick(c.author)}'s own version` }), el('span', { class: 'spacer' }),
        win ? el('span', { class: 'tag good', text: 'picked' }) : c.status === 'building' ? el('span', { class: 'dots' }, el('i'), el('i'), el('i')) : null),
      say ? el('p', { class: 'why' }, inline(el('span', {}), say.slice(0, 320))) : c.status === 'building' ? el('p', { class: 'muted', text: 'Building it now.' }) : null,
      c.error ? el('p', { class: 'error small', text: c.error }) : null,
      c.test || c.changedFiles.length ? el('div', { class: 'row small' },
        c.test ? el('span', { class: 'tag ' + (c.test.passed === c.test.total ? 'good' : 'warn'), text: `${c.test.passed}/${c.test.total} tests` }) : null,
        c.changedFiles.length ? el('span', { class: 'muted', text: `${count(c.changedFiles.length, 'file')}, +${c.insertions} −${c.deletions}` }) : null) : null,
      views.map((r) => el('div', { class: 'view for ' + colorOf(r.agentId) }, faceOf(r.agentId, true), icon('up'), el('span', { class: 'view-text', text: 'would build on this one' }))));
  }

  /** An empty place on the board that you can fill. */
  function addTile() {
    let m = made.get('addcard');
    if (!m) {
      const input = el('input', { type: 'text', 'aria-label': 'Your own card', placeholder: 'Your idea, or something to do…', onkeydown: (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); send(); } } });
      const send = () => { const text = input.value.trim(); if (!text) return input.focus(); input.value = ''; vscode.postMessage({ type: 'card', text }); };
      m = { node: tile('add', 'add', 'user', el('div', { class: 'tile-top' }, icon('plus'), el('span', { class: 'muted small', text: 'Add a card' })), el('div', { class: 'row' }, input, el('button', { class: 'icon', title: 'Put it up', 'aria-label': 'Put up your card', onclick: send }, icon('send')))) };
      made.set('addcard', m);
    }
    return m.node;
  }

  function boardTiles(state) {
    const live = state.status === 'running';
    const joint = state.style === 'together';
    const list = [];
    const put = (rank, t, key, sig, make) => list.push({ rank, t, node: once('T' + key, sig, make) });
    const cards = state.cards || [];
    for (const c of cards) {
      const rank = !live ? (c.status === 'dropped' ? 8 : 2) : { taken: 0, open: 2, done: 6, dropped: 8 }[c.status];
      put(rank, c.n, 'c' + c.n, JSON.stringify([c.status, c.who, c.result, c.views.length, live, openKeys.has('card' + c.n)]), () => cardTile(c, live));
    }
    const guided = (state.chat || []).filter((m) => m.on);
    for (const m of live ? guided.slice(-3) : guided) put(4, -m.t, 'g' + m.id, '', () => guideTile(m));
    const notes = (state.notes || []).filter((n) => !n.via && !n.inTalk);
    for (const n of notes) put(live && (n.waiting || []).length ? 0.5 : live && Date.now() - n.t < 240_000 ? 1 : 7, -n.t, 'n' + n.id, JSON.stringify([n.waiting, n.replies, n.answered, n.seenBy, live]), () => askTile(n, state));
    (state.checks || []).forEach((c, i) => { if (!c.accept && c.points.length) put(5, -c.t, 'k' + i, '', () => backTile(c, i)); });
    state.clarifications.forEach((c, i) => put(7, i, 'q' + i, c.answer, () => tile('q' + i, 'settled', '', el('div', { class: 'muted small', text: c.question }), el('div', {}, el('strong', { text: c.by === 'user' ? 'You: ' : 'The judge: ' }), c.answer))));
    if (!joint) for (const c of state.candidates) put(c.status === 'building' ? 0 : 1.5, 0, 'r' + c.id, JSON.stringify([c.status, c.test && c.test.passed, c.changedFiles.length, (c.summary || '').length, state.verdict && state.verdict.winner, state.reviews.length]), () => resultTile(c, state));
    const works = live && state.phases.some((p) => p.name === 'propose' && p.status === 'running');
    if (joint && works) {
      list.push({ rank: 3, t: 0, node: addTile() });
      // Until the first ideas are up, their places are shown.
      if (!cards.length) for (let i = 0; i < 3; i++) put(3.5, i, 'ghost' + i, '', () => tile('ghost' + i, 'ghost' + (i === 1 ? ' tall' : ''), '', el('span', { class: 'bar' }), el('span', { class: 'bar b2' }), el('span', { class: 'bar b3' })));
    }
    return list.sort((a, b) => a.rank - b.rank || a.t - b.t).map((x) => x.node);
  }

  /** What was asked, as the judge understood it, and where the work happens. */
  function taskBlock(state) {
    const start = state.start && !state.start.gone ? state.start : null;
    const sig = JSON.stringify([state.title, state.brief, start && start.name, state.away, (state.attachments || []).length, state.reply ? 1 : 0]);
    return once('taskblock', sig, () => {
      const judge = state.agents.find((a) => a.role === 'judge');
      const facts = state.away ? [el('span', { class: 'fact' }, icon('card'), 'In a folder of its own: this has nothing to do with your project, so it is left alone')]
        : start ? [el('span', { class: 'fact', title: `The project as it was when they began${start.withUncommitted ? ', with what you had not committed' : ''}. The result goes on this branch. Your own branch and files are not touched.` }, icon('branch'), start.name)] : [];
      const long = state.prompt.trim().length > 520 || state.prompt.trim().split('\n').length > 5;
      return el('div', { class: 'taskblock' },
        el('div', { class: 'mine-line' }, el('div', { class: 'bubble' + (long ? ' clamp' : ''), title: long ? 'Show all of it' : '', onclick: long ? (e) => e.currentTarget.classList.remove('clamp') : null }, prose(state.prompt.trim()), attachedRow(state.attachments))),
        state.brief && !state.reply ? el('div', { class: 'understood' }, judge ? faceOf(judge.id, true) : null, prose(words(state.brief))) : null,
        facts.length ? el('div', { class: 'row small facts' }, facts) : null);
    });
  }

  function drawBoard() {
    const state = host.state;
    if (!state || !shell || shell.id !== state.id || shell.mode !== 'board') return;
    const live = state.status === 'running';
    const tiles = boardTiles(state);
    shell.boardTitle.textContent = live ? '' : tiles.length ? 'How they got there' : '';
    layTiles(shell.grid, tiles);
    playNews(state);
  }

  // -------------------------------------------------------------- the talk

  /** A message about a card, in words: null when it is not about one. */
  function tellCard(state, m) {
    if (!m.card) return null;
    if (m.card.op === 'put') return `has an idea: ${m.card.title || m.text}`;
    const c = (state.cards || [])[(m.card.n || 0) - 1];
    const what = { for: 'is for', against: 'is against', better: 'would change', take: 'takes', free: 'puts back', done: 'is done with', drop: 'drops' }[m.card.op];
    return `${what} "${c ? c.title : 'card ' + m.card.n}"${m.text ? ': ' + m.text : ''}`;
  }

  /** Everything that was said, as a mosaic: each speaker its colour, each message as wide as it is long. */
  function quilt(state) {
    const out = [];
    const live = state.status === 'running';
    const add = (t, key, sig, make) => out.push({ t, i: out.length, node: once('Q' + key, sig, make) });
    const size = (n) => (n < 50 ? 's' : n < 130 ? 'm' : n < 270 ? 'l' : 'xl');
    const patch = (from, t, text, o) => el('div', { class: `patch ${size(text.length)} ${colorOf(from)}${from === 'user' ? ' mine' : ''}${o.cls ? ' ' + o.cls : ''}` },
      el('div', { class: 'patch-head' }, anyFace(from, true), el('strong', { text: nick(from) }), o.head ? el('span', { class: 'muted', text: o.head }) : null, el('span', { class: 'muted time', text: clock(t) })),
      o.on ? el('div', { class: 'thoughtof', text: o.on }) : null,
      o.title ? el('div', { class: 'patch-title' }, o.icon ? icon(o.icon) : null, el('span', { text: o.title })) : null,
      text ? prose(text) : null, o.below || null);
    const many = state.agents.filter((a) => a.role === 'contestant').length > 2;
    const notes = state.notes || [];
    (state.chat || []).forEach((m) => {
      if (m.from === 'user' && !m.card && notes.some((n) => n.text === m.text)) return;
      const k = m.card;
      const c = k ? (state.cards || [])[k.op === 'put' ? -1 : (k.n || 0) - 1] : null;
      const to = m.to === 'all' ? '' : many || m.from === 'user' ? `to ${nick(m.to)}` : '';
      const o = !k ? { head: m.on ? 'steps in' : to, on: m.on, cls: m.on ? 'stepsin' : '' }
        : k.op === 'put' ? { head: 'has an idea', title: k.title, icon: 'card', cls: 'oncard' }
          : { head: { for: 'is for it', against: 'has a doubt', better: 'would change it', take: 'takes it', free: 'puts it back', done: 'is done', drop: 'drops it' }[k.op], title: c ? c.title : 'Card ' + k.n, icon: { for: 'up', against: 'dn', better: 'pencil', take: 'right', free: 'back', done: 'check', drop: 'close' }[k.op], cls: 'oncard ' + k.op };
      add(m.t, 'c' + m.id, c ? c.title : '', () => patch(m.from, m.t, m.text, o));
    });
    (state.talk || []).forEach((m, i) => add(m.t, 't' + i, String(m.done), () => patch(m.from, m.t, m.text, { head: m.to && m.to !== 'all' ? `to ${nick(m.to)}` : '', below: m.done ? el('div', { class: 'muted small', text: 'nothing more to add' }) : null })));
    for (const r of state.watch || []) {
      add(r.t, 'w' + r.id, '', () => patch(r.from, r.t, r.text, { head: `to ${nick(r.to)}` }));
      if (r.reply) add(r.repliedAt || r.t + 1, 'wr' + r.id, r.reply, () => patch(r.to, r.repliedAt || r.t, r.reply, { head: `to ${nick(r.from)}` }));
    }
    for (const n of notes) {
      if (n.inTalk && !n.via) continue;
      add(n.t, 'n' + n.id, JSON.stringify([n.waiting, n.answered]), () => patch(n.via || 'user', n.t, n.text, { head: `to ${nick(n.to)}`, below: [attachedRow(n.attached), live && (n.waiting || []).length ? el('div', { class: 'muted small', text: `${nick(n.waiting[0])} has it` }) : null] }));
      (n.replies || []).forEach((r, i) => add(r.t, `n${n.id}r${i}`, '', () => (r.auto ? el('div', { class: 'patch xl plain muted small', text: `${nick(r.by)} ${r.text}` }) : patch(r.by, r.t, r.text, { head: n.via ? '' : 'to you' }))));
    }
    (state.checks || []).forEach((c, i) => add(c.t, 'k' + i, '', () => patch(c.by, c.t, c.accept ? (c.reasons || 'It is right as it is.') : c.points.map((x) => '- ' + x).join('\n'), { head: c.accept ? (c.by === 'tests' ? 'pass' : 'accepts it') : c.by === 'tests' ? 'do not pass yet' : 'sends it back' })));
    const nodes = out.sort((a, b) => a.t - b.t || a.i - b.i).map((x) => x.node);
    const busy = live ? state.agents.filter((a) => a.status === 'working') : [];
    return [...nodes, busy.length ? typing(state) : null].filter(Boolean);
  }

  /** The talk beside the board. New messages keep it at the end, unless you scrolled up to read. */
  function drawTalk(state) {
    const q = shell.quilt;
    const bottom = shell.talkFresh || q.scrollHeight - q.scrollTop - q.clientHeight < 90;
    const list = quilt(state);
    settle(shell.patches, list.length ? list : [once('Qnone', '', () => el('p', { class: 'muted empty', text: 'Nothing has been said yet. What they say to each other shows up here as they say it.' }))]);
    if (bottom && q.isConnected) { q.scrollTop = q.scrollHeight; shell.talkFresh = false; }
    if (sideShown('talk')) talkSeen = said(state);
  }
  const said = (state) => (state.chat || []).length + (state.talk || []).length;
  /** How much of the talk you have seen, for the number on its button. */
  let talkSeen = 0;

  // ------------------------------------------------ what an agent is doing

  /** The tools the agents talk to each other with: what is said shows in the conversation, so the calls do not. */
  const CHATTER = /^(mcp__arena__\w+|arena\.\w+|ToolSearch\b)/;
  const base = (f) => String(f).replace(/^["']|["',]$/g, '').split('/').pop();

  /** A tool call in plain words: what kind of thing it is, and on what. */
  function deed(text) {
    let one = String(text).trim();
    const sh = /^(?:\S*\/)?(?:ba|z)?sh -l?c (['"]?)([\s\S]*)$/.exec(one);
    if (sh) one = sh[1] && sh[2].endsWith(sh[1]) ? sh[2].slice(0, -1) : sh[2];
    one = one.split('\n')[0].trim();
    if (CHATTER.test(one)) return { kind: 'chat', text: /look/.test(one) ? 'looking at what the others are doing' : /listen/.test(one) ? 'waiting to hear from the others' : 'talking to the others' };
    let m = /^(?:Edit|Write|MultiEdit|NotebookEdit)\s+(.+)$/.exec(one);
    if (m) return { kind: 'edit', files: [base(m[1])], text: 'changing ' + base(m[1]) };
    m = /^edit (.+)$/.exec(one);
    if (m) { const files = m[1].split(', ').map((x) => base(x.replace(/^(add|update|delete|\[object Object\])\s+/, ''))); return { kind: 'edit', files, text: 'changing ' + files.join(', ') }; }
    m = /^Read\s+(.+)$/.exec(one);
    if (m) return { kind: 'read', text: 'reading ' + base(m[1]) };
    m = /^(Grep|Glob|LS|WebSearch|web search|WebFetch)\s*(.*)$/.exec(one);
    if (m) return { kind: 'read', text: (/^web/i.test(m[1]) ? 'looking on the web: ' : 'searching for ') + m[2] };
    m = /^(?:Bash\s+)?(?:cd \S+\s*(?:;|&&)\s*)?([\s\S]+)$/.exec(one);
    return { kind: 'run', text: 'running ' + (m ? m[1] : one) };
  }

  /** One line for "what is this agent doing right now". */
  function note(item) {
    if (item.kind === 'tool') return deed(item.text).text.slice(0, 160);
    if (item.kind === 'thinking') return 'thinking';
    const lines = words(item.text).replace(/```[a-z]*/g, '').replace(/[#*`]/g, '').split('\n').map((l) => l.trim()).filter(Boolean);
    return (lines.filter((l) => !/^[{}\[\]"]/.test(l)).pop() || '').slice(0, 160);
  }

  function remember(agentId, items) {
    for (let i = items.length - 1; i >= 0; i--) {
      if (['phase', 'user', 'judge', 'peer', 'mind', 'result', 'info'].includes(items[i].kind)) continue;
      latest[agentId] = note(items[i]) || latest[agentId] || '';
      return;
    }
  }

  function doing(a) {
    if (a.status === 'working') return latest[a.id] || a.activity || 'starting';
    if (a.status === 'failed') return (a.activity || 'ran into a problem').replace(/^.*? failed: /, '');
    if (a.status === 'done') return 'finished';
    return a.activity || (host.state.status === 'running' ? 'waiting' : 'finished');
  }

  // ---------------------------------------------------------------- lanes

  function laneItem(item) {
    if (item.kind === 'phase') return el('div', { class: 'item phase-mark', text: item.text });
    if (item.kind === 'text') { const t = words(item.text); return el('div', { class: 'item text' }, t ? prose(t) : el('span', { class: 'muted small', text: 'gave its reply' })); }
    if (item.kind === 'user') return el('div', { class: 'item user' }, el('span', { class: 'label', text: 'You' }), el('div', { text: item.text }));
    if (item.kind === 'judge') return el('div', { class: 'item user byjudge' }, el('span', { class: 'label', text: 'The judge, for you' }), el('div', { text: item.text }));
    if (item.kind === 'peer') return el('div', { class: 'item user byjudge' }, el('span', { class: 'label', text: `${nick(item.from)}, after looking at its work` }), el('div', { text: item.text }));
    if (item.kind === 'mind') return el('div', { class: 'item mindshare ' + colorOf(item.from) }, faceOf(item.from, true), el('div', {}, el('span', { class: 'label', text: `${nick(item.from)}'s thoughts reached it` }), item.text));
    if (item.kind === 'thinking') {
      // Long thinking is cut to a few lines; a click shows all of it.
      const long = item.text.length > 420 || item.text.split('\n').length > 6;
      const box = el('div', { class: 'item thinking' + (long ? ' clamp' : '') }, prose(item.text));
      if (long) {
        box.setAttribute('role', 'button');
        box.setAttribute('tabindex', '0');
        box.title = 'Show all of it';
        const toggle = () => box.classList.toggle('clamp');
        box.addEventListener('click', toggle);
        box.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
      }
      return box;
    }
    return el('div', { class: 'item ' + item.kind, text: item.text });
  }

  /** Tool calls are folded into one line per burst, as in a chat with an agent. */
  function addToLane(lane, item) {
    if (item.kind === 'tool' && CHATTER.test(item.text)) return;
    if (item.kind === 'tool' || item.kind === 'result') {
      let group = lane.body.lastElementChild;
      if (!group || !group.classList.contains('tools')) {
        group = el('details', { class: 'tools' }, el('summary', {}), el('div', { class: 'tool-list' }));
        group.dataset.n = '0';
        lane.body.append(group);
      }
      group.lastElementChild.append(el('div', { class: 'item ' + item.kind, text: item.text }));
      if (item.kind === 'tool') {
        group.dataset.n = String(Number(group.dataset.n) + 1);
        const n = Number(group.dataset.n);
        group.firstElementChild.textContent = `${n > 1 ? n + ' steps · ' : ''}${cap(deed(item.text).text).slice(0, 120)}`;
      }
      return;
    }
    lane.body.append(laneItem(item));
  }

  function appendToLane(agentId, items) {
    remember(agentId, items);
    for (const node of app.querySelectorAll('[data-latest]')) if (node.dataset.latest === agentId) node.textContent = latest[agentId] || '';
    const lane = lanes.get(agentId);
    if (!lane) return;
    const atBottom = lane.body.scrollHeight - lane.body.scrollTop - lane.body.clientHeight < 80;
    for (const item of items) addToLane(lane, item);
    while (lane.body.childElementCount > 600) lane.body.firstElementChild.remove();
    if (atBottom) lane.body.scrollTop = lane.body.scrollHeight;
  }

  /** One agent's pane: who it is, what it is doing, and everything it thought and did. The pane stays; its head is redrawn. */
  function agentPane(a, state) {
    let lane = lanes.get(a.id);
    if (!lane) {
      lane = { head: el('div', { class: 'pane-head' }), body: el('div', { class: 'lane-body' }) };
      lane.root = el('section', { class: 'pane ' + colorOf(a.id), 'aria-label': `What ${nick(a.id)} does` }, lane.head, lane.body);
      lanes.set(a.id, lane);
      for (const item of transcripts[a.id] || []) addToLane(lane, item);
      lane.keep = { bottom: true, top: 0 };
    }
    const u = a.usage;
    const cost = costOf(u);
    const use = [u.turns ? count(u.turns, 'turn') : '', u.inputTokens || u.outputTokens ? `${tokens(u.inputTokens)} in, ${tokens(u.outputTokens)} out` : '', cost ? cost.text : ''].filter(Boolean).join(' · ');
    lane.head.replaceChildren(
      faceOf(a.id),
      el('div', { class: 'pane-who' },
        el('div', { class: 'row' }, el('strong', { text: nick(a.id) }), liveModelChip(a, state) || el('span', { class: 'muted small', text: modelOf(a) })),
        el('div', { class: 'pane-doing small ' + (a.status === 'failed' ? 'error' : 'muted'), title: use + (cost && cost.title ? '\n' + cost.title : '') }, a.status === 'working' ? el('span', { class: 'spinner' }) : null, a.status === 'working' ? el('span', { class: 'what', 'data-latest': a.id, text: doing(a) }) : el('span', { class: 'what', text: cap(doing(a)) + (use ? ' · ' + use : '') }))));
    lane.root.classList.toggle('quiet', a.role === 'judge' && a.status !== 'working' && view !== 'all');
    return lane.root;
  }

  /** The tool shown in a seat's live model menu, while the user looks at another one's models. */
  const liveTool = new Map();

  /**
   * While the run goes on: another model for this seat (the judge's too), from its next step. Of the
   * same tool, it keeps its conversation; another tool takes the seat over, in the same folder.
   */
  function liveModelChip(a, state) {
    if (state.status !== 'running') return null;
    const key = 'livemodel:' + a.id;
    const open = menu === key;
    if (!open) liveTool.delete(a.id);
    const own = provider(a.provider);
    const tools = host.providers.filter((x) => x.models.length || x.tiers);
    const p = provider(liveTool.get(a.id) || a.provider) || own;
    if (!p || (!own && tools.length < 2)) return null;
    const same = !!own && p.id === own.id;
    const send = (model, effort) => { menu = null; liveTool.delete(a.id); render(); vscode.postMessage({ type: 'setModel', id: state.id, agent: a.id, provider: p.id, model, effort }); };
    const who = a.role === 'judge' ? 'the judge' : 'this agent';
    const what = same
      ? (a.status === 'working' ? 'The step it is on now finishes on the model it started with. ' : '') + 'It keeps its conversation, and your next message starts on the new model too.'
      : `${toolName(p)} takes this seat over from its next step${a.status === 'working' ? ' (the step running now finishes first)' : ''}, in the same folder. It starts a conversation of its own, with a handover of where ${own ? toolName(own) : 'the seat'} stood and its whole transcript to read.`;
    return el('div', { class: 'menuwrap livemodel' },
      el('button', {
        class: 'modelchip' + (open ? ' on' : ''), 'aria-haspopup': 'menu', 'aria-expanded': String(open),
        title: `Change the model or the tool ${who} uses, from its next step`,
        onclick: (e) => { e.stopPropagation(); menu = open ? null : key; render(); },
      }, el('span', { text: modelOf(a) }), icon('down', 'caret')),
      open ? el('div', { class: 'menu seatmenu', role: 'menu', onclick: (e) => e.stopPropagation() },
        tools.length > 1 ? [
          el('div', { class: 'menu-label', text: a.role === 'judge' ? 'Who judges' : 'Agent' }),
          el('div', { class: 'picks-row' }, tools.map((x) => el('button', {
            class: 'seg' + (x.id === p.id ? ' on' : ''), 'aria-pressed': String(x.id === p.id), text: toolName(x),
            title: own && x.id === own.id ? 'The tool in this seat now' : `Put ${toolName(x)} in this seat: pick its model below`,
            onclick: () => { liveTool.set(a.id, x.id); render(); },
          }))),
        ] : null,
        modelPicks(p, { model: same ? (a.auto ? 'auto' : a.model || '') : null, effort: a.effort, same }, a.role === 'judge', send),
        el('div', { class: 'muted small menu-note', text: what })) : null);
  }

  // --------------------------------------------------------- conversation

  /** The nodes of the conversation on screen, by key: one is made again only when what it shows changed. */
  let made = new Map();
  function once(key, sig, make) {
    const had = made.get(key);
    if (had && had.sig === sig) return had.node;
    const node = make();
    made.set(key, { sig, node });
    return node;
  }

  /** A step of the run, as a line across the conversation. */
  function stepWords(state, p) {
    const together = state.style === 'together' && state.agents.filter((a) => a.role === 'contestant' && !a.skipped).length > 1;
    const works = state.agents.filter((a) => a.role === 'contestant' && !a.skipped);
    return {
      setup: 'Getting the project ready', ask: state.parent ? 'The judge reads your message' : 'The judge reads the task',
      propose: works.length === 1 ? `${nick(works[0].id)} works on it` : together ? (p.round > 1 ? 'They go on with what was missing' : 'They work on it together') : 'Each builds its own',
      act: 'Done directly in your project', test: together || works.length === 1 ? 'The tests run' : 'Every result is tested',
      review: 'They read each other\'s work', discuss: state.kind === 'talk' ? 'They talk about it' : 'They talk it over', summary: 'The judge sums it up', plan: 'Is one better, or do they belong together?',
      merge: 'The best parts are put together', vote: 'The others check the combined result', rank: 'They rank the results', judge: together ? 'The judge checks the result' : 'The judge decides', writeup: 'The commit message is written',
    }[p.name] || p.name;
  }

  /** What an agent did between two things it said: one line in the conversation, all of it on a click. */
  function burstsOf(a, state) {
    const said = [...(state.chat || []), ...(state.talk || [])].filter((m) => m.from === a.id).map((m) => m.t).sort((x, y) => x - y);
    const out = [];
    let cur = null;
    let s = 0;
    for (const item of transcripts[a.id] || []) {
      while (s < said.length && said[s] <= item.t) { cur = null; s++; }
      if (item.kind === 'phase') { cur = null; continue; }
      if (['user', 'judge', 'peer', 'mind'].includes(item.kind)) continue;
      if (item.kind === 'tool' && CHATTER.test(item.text)) continue;
      if (item.kind === 'info' && /^(To |Sent it back)/.test(item.text)) continue;
      if (item.kind === 'text' && !words(item.text)) continue;
      if (!cur) { cur = { id: a.id, t: item.t, items: [], runs: 0, files: new Set(), say: '' }; out.push(cur); }
      cur.end = item.t;
      cur.items.push(item);
      if (item.kind === 'tool') { const d = deed(item.text); if (d.kind === 'edit') d.files.forEach((f) => cur.files.add(f)); else cur.runs++; }
      if (item.kind === 'text') cur.say = note(Object.assign({}, item, { text: words(item.text).split('\n').filter((l) => l.trim())[0] || '' }));
    }
    return out.filter((b) => b.runs || b.files.size || b.say);
  }

  function burstNode(b, key) {
    let m = made.get(key);
    if (!m) {
      const head = el('summary', {});
      const list = el('div', { class: 'lane-body worklist' });
      const node = el('details', { class: 'work ' + colorOf(b.id) }, head, list);
      m = { node, head, list, n: 0, sig: '' };
      // What it did is drawn when it is first opened: a long run has thousands of steps.
      node.addEventListener('toggle', () => fill(m));
      made.set(key, m);
    }
    m.b = b;
    const facts = [b.files.size ? 'changed ' + (b.files.size > 3 ? count(b.files.size, 'file') : [...b.files].join(', ')) : '', b.runs ? count(b.runs, 'step') : '', b.end - b.t > 5000 ? duration(b.end - b.t) : ''].filter(Boolean).join(' · ');
    const sig = b.say + '|' + facts;
    if (m.sig !== sig) {
      m.sig = sig;
      m.head.replaceChildren(icon('right', 'turn'), el('strong', { text: nick(b.id) }), el('span', { class: 'what', text: b.say || 'worked' }), el('span', { class: 'facts muted', text: facts }));
    }
    fill(m);
    return m.node;
  }
  function fill(m) {
    if (!m.node.open || m.n >= m.b.items.length) return;
    const lane = { body: m.list };
    for (const item of m.b.items.slice(m.n)) {
      if (item.kind === 'tool' || item.kind === 'result') m.list.append(el('div', { class: 'item ' + item.kind, text: item.text.replace(/^Bash /, '') }));
      else addToLane(lane, item);
    }
    m.n = m.b.items.length;
  }

  function attachedRow(list) {
    return (list || []).length ? el('div', { class: 'row attached' }, list.map((a) => el('span', { class: 'attchip', title: a.where || a.name || '' }, icon('clip'), a.name || a))) : null;
  }

  /** Something you wrote: on the right. */
  function mineNode(text, attrs, ...below) {
    return el('div', { class: 'mine' }, el('div', { class: 'bubble' }, prose(text), attachedRow(attrs.attached)),
      el('div', { class: 'muted small under' }, attrs.to ? el('span', { text: 'to ' + attrs.to }) : null, attrs.t ? el('span', { text: clock(attrs.t) }) : null), below);
  }

  /** Something an agent or the judge said: on the left, with its face. */
  function saidNode(from, text, attrs) {
    const o = attrs || {};
    return el('div', { class: `said-by ${colorOf(from)}${o.soft ? ' soft' : ''}` }, faceOf(from),
      el('div', { class: 'said-body' },
        el('div', { class: 'said-head' }, el('strong', { text: nick(from) }),
          o.to ? el('span', { class: 'muted small', text: 'to ' + o.to }) : null,
          o.t ? el('span', { class: 'muted small time', text: clock(o.t) }) : null,
          o.tag ? el('span', { class: 'tag', text: o.tag }) : null,
          el('button', { class: 'icon copy', title: 'Copy', 'aria-label': 'Copy this message', onclick: () => vscode.postMessage({ type: 'copy', text, what: 'The message' }) }, icon('copy'))),
        el('div', { class: 'bubble' + (o.failed ? ' failed' : '') }, prose(text), o.below || null)));
  }

  /** Everything that happened in the run, in the order it happened. */
  function entries(state) {
    const live = state.status === 'running';
    const out = [];
    const add = (t, node) => out.push({ t, node });
    const contestants = state.agents.filter((a) => a.role === 'contestant');

    add(state.startedAt - 2, once('task', state.prompt.length + ':' + (state.attachments || []).length, () => mineNode(state.prompt.trim(), { t: state.startedAt, attached: state.attachments })));

    if (state.route && state.route.agent && state.route.handle !== 'answer') {
      const who = nick(state.route.agent);
      const phase = state.phases.find((p) => p.name === 'propose' || p.name === 'act');
      const text = state.route.by === 'user' ? `You gave this to ${who}.` : state.route.handle === 'do' ? `${who} does this directly in your project.` : `The judge gave this to ${who}${state.route.why ? ': ' + state.route.why : '.'}`;
      add((phase ? phase.startedAt : state.startedAt) - 1, once('route', text, () => el('div', { class: 'aside muted small', text })));
    }

    // A question the judge answered by itself: the answer is all there is to see. How it got there is under Work.
    const asked = state.reply && state.agents.some((a) => a.id === state.reply.by && a.role === 'judge');
    for (const [i, p] of asked ? [] : state.phases.entries()) {
      if (p.status === 'skipped' || (p.name === 'setup' && p.status === 'done') || p.name === 'writeup') continue;
      const text = stepWords(state, p);
      add(p.startedAt, once('p' + i, p.status + text, () => el('div', { class: 'stepline ' + p.status, title: p.note || '' }, el('span', {}, p.status === 'running' ? el('span', { class: 'spinner' }) : null, text))));
    }

    for (const a of asked ? [] : state.agents) burstsOf(a, state).forEach((b, i) => add(b.t, burstNode(b, `b:${a.id}:${i}`)));

    const notes = state.notes || [];
    (state.chat || []).forEach((m, i) => {
      if (m.from === 'user' && notes.some((n) => n.text === m.text)) return;
      add(m.t, once('c' + i, '', () => (m.from === 'user' ? mineNode(m.text, { t: m.t, to: nick(m.to) }) : saidNode(m.from, m.text, { t: m.t, to: contestants.length > 2 || m.to === 'all' ? nick(m.to) : '' }))));
    });
    (state.talk || []).forEach((m, i) => add(m.t, once('t' + i, String(m.done), () => (m.from === 'user' ? mineNode(m.text, { t: m.t, to: m.to && m.to !== 'all' ? nick(m.to) : '' }) : saidNode(m.from, m.text, { t: m.t, to: m.to && m.to !== 'all' ? nick(m.to) : '', tag: m.done ? 'nothing more to add' : '' })))));
    for (const r of state.watch || []) {
      add(r.t, once('w' + r.id, '', () => saidNode(r.from, r.text, { t: r.t, to: nick(r.to) })));
      if (r.reply) add(r.repliedAt || r.t + 1, once('wr' + r.id, r.reply, () => saidNode(r.to, r.reply, { t: r.repliedAt, to: nick(r.from) })));
    }

    // What you wrote meanwhile, and what came of it.
    const busyWith = (n) => (n.waiting || []).map((id) => {
      const a = agentOf(id);
      const now = a && /^(answering|reading what the agents)/.test(a.activity || '');
      return !live ? `The run ended before ${nick(id)} answered.` : now ? `${nick(id)} is answering…` : (n.handed || []).includes(id) ? `${nick(id)} has it, and reads it when its command ends.` : a && a.status === 'working' ? `${nick(id)} reads it when its step ends.` : `${nick(id)} is about to answer…`;
    });
    for (const n of notes) {
      if (n.inTalk && !n.via) continue;
      const passed = notes.some((x) => x.about === n.id);
      const quiet = !n.answered && !(n.replies || []).length && !(n.waiting || []).length && !passed;
      const under = [
        ...busyWith(n),
        n.answered ? 'Taken as your answer to the judge\'s questions.' : '',
        n.did && n.did.wrapped ? 'The judge is bringing their conversation to a close.' : '',
        n.did && n.did.stopped ? 'The judge stopped the run, as you asked.' : '',
        quiet && !n.via ? (n.seenBy.length ? `Read by ${and(n.seenBy.map(nick))}.` : live ? 'Not read yet.' : 'The run ended before anyone read it.') : '',
      ].filter(Boolean).map((text) => el('div', { class: 'muted small under', text }));
      const sig = under.map((u) => u.textContent).join('|');
      add(n.t, once('n' + n.id, sig, () => (n.via ? saidNode(n.via, n.text, { t: n.t, to: nick(n.to), below: under }) : mineNode(n.text, { t: n.t, to: nick(n.to), attached: n.attached }, under))));
      (n.replies || []).forEach((r, i) => add(r.t, once(`n${n.id}r${i}`, '', () => (r.auto ? el('div', { class: 'aside muted small', text: `${nick(r.by)} ${r.text}` }) : saidNode(r.by, r.text, { t: r.t, to: n.via ? '' : 'you', failed: r.failed })))));
    }

    (state.checks || []).forEach((c, i) => {
      if (c.accept || !c.points.length) return;
      const text = (c.by === 'tests' ? 'The tests do not pass yet:' : 'Not done yet. Still missing:') + '\n' + c.points.map((x) => '- ' + x).join('\n');
      add(c.t, once('k' + i, '', () => (c.by === 'tests' ? el('div', { class: 'note warn' }, icon('warn'), prose(text)) : saidNode(c.by, text, { t: c.t, to: 'everyone' }))));
    });

    for (const r of state.refusals || []) {
      const said = { allowed: 'You let it run.', left: 'Left as it is.', blocked: 'It is still refused with the checks off: a setting of the tool on this computer, or a protection built into it, stops it.', open: live ? 'Waiting for you, below.' : 'It was not run.' }[r.status];
      add(r.t, once('r' + r.id, r.status + live, () => el('div', { class: 'note ' + (r.status === 'open' ? 'warn' : '') }, icon('shield'), el('div', {}, el('div', {}, `${nick(r.agentId)}'s safety check stopped a command. ${said}`), el('code', { class: 'cmd', text: r.what })))));
    }

    const after = (name) => { const p = [...state.phases].reverse().find((x) => x.name === name && x.status !== 'skipped'); return p ? (p.endedAt || Date.now()) - 1 : state.endedAt || Date.now(); };
    state.reviews.forEach((r, i) => add(after('review'), once('rv' + i, r.text.length + (r.best || ''), () => el('details', { class: 'work ' + colorOf(r.agentId) }, el('summary', {}, icon('right', 'turn'), el('strong', { text: nick(r.agentId) }), el('span', { class: 'what', text: `reviewed the results${r.best ? `, and would build on ${nameOfId(state, r.best)}` : ''}` })), el('div', { class: 'worklist' }, prose(words(r.text)))))));
    state.votes.forEach((v, i) => add(after('vote'), once('v' + i, '', () => saidNode(v.agentId, (v.approve ? 'I approve the combined result.' : 'I do not approve it yet.') + (v.blocking.length ? '\n' + v.blocking.map((b) => '- ' + b).join('\n') : '') + (v.comments ? '\n\n' + v.comments : ''), {}))));
    if (state.plan) add(after('plan'), once('plan', state.plan.why, () => el('div', { class: 'aside muted small', text: `${state.plan.merge ? `${nick(state.plan.lead)} puts the best parts together` : 'No combined result needed'}: ${state.plan.why}` })));
    state.clarifications.forEach((c, i) => add(after('ask'), once('q' + i, c.answer, () => el('div', { class: 'note' }, icon('ask'), el('div', {}, el('div', { class: 'muted', text: c.question }), el('div', {}, el('strong', { text: c.by === 'user' ? 'You: ' : 'The judge: ' }), c.answer))))));

    return out.map((x, i) => ({ ...x, i })).sort((x, y) => x.t - y.t || x.i - y.i).map((x) => x.node);
  }

  /** Who is at it right now, where the next message will appear. */
  function typing(state) {
    if (state.status !== 'running' || state.pending) return null;
    const busy = state.agents.filter((a) => a.status === 'working');
    let m = made.get('typing');
    if (!m) made.set('typing', (m = { node: el('div', { class: 'typing' }), sig: '' }));
    const sig = busy.map((a) => a.id).join() + (busy.length ? '' : 'none');
    if (m.sig !== sig) {
      m.sig = sig;
      m.node.replaceChildren(...(busy.length ? busy.map((a) => el('div', { class: 'typer' }, faceOf(a.id, true), el('span', { class: 'dots' }, el('i'), el('i'), el('i')), el('span', { class: 'what muted small', 'data-latest': a.id, text: doing(a) }))) : [el('div', { class: 'typer' }, el('span', { class: 'spinner' }), el('span', { class: 'muted small', text: 'One moment…' }))]));
    }
    return m.node;
  }

  /** An earlier exchange of the conversation: what you asked and what came of it. */
  function exchangeView(x) {
    const open = () => vscode.postMessage({ type: 'openRun', id: x.id });
    return [
      mineNode(x.prompt, { attached: (x.attached || []).map((n) => ({ name: n })) }),
      el('div', { class: 'past' },
        el('div', { class: 'row' }, el('strong', { text: x.kind === 'reply' ? x.by : x.kind === 'talk' ? 'They talked about it' : x.kind === 'result' ? x.by : 'No result' }), x.facts ? el('span', { class: 'muted small', text: x.facts }) : null, el('span', { class: 'spacer' }), el('button', { class: 'link', text: 'Open', title: 'Show this part of the conversation in full', onclick: open })),
        x.text.length > 700 ? el('details', { class: 'longtext' }, el('summary', {}, prose(x.text.slice(0, 420).replace(/\s+\S*$/, '') + ' …')), prose(x.text)) : prose(x.text)),
    ];
  }

  // -------------------------------------------------------------- result

  /** A result in words: whose it is, never its internal id. */
  const isJoint = (c) => !!(c.by && c.by.length > 1);
  function shortOf(c) {
    return isJoint(c) ? 'Joint result' : c.kind === 'merged' ? 'Combined' + (c.round > 1 ? ' ' + c.round : '') : nick(c.author);
  }
  function nameOf(c) {
    return isJoint(c) ? `the result ${and(c.by.map(nick))} made together` : c.kind === 'merged' ? `the combined result (written by ${nick(c.author)})` : `${nick(c.author)}'s result`;
  }
  function nameOfId(state, id) {
    const c = state.candidates.find((x) => x.id === id);
    return c ? nameOf(c) : id;
  }

  /** How each agent ranked the finished results, best first. */
  function rankingsView(state) {
    const rs = state.rankings || [];
    if (!rs.length) return null;
    const pickd = state.peerPick;
    return fold('rankings', `How they judged each other (${rs.length})`, { class: 'rankings' },
      rs.map((r) => el('div', { class: 'ranking' },
        el('div', { class: 'row' }, el('strong', { text: nick(r.agentId) }), el('span', { class: 'muted small', text: r.order.map((id) => { const c = state.candidates.find((x) => x.id === id); return c ? shortOf(c) : id; }).join('  ›  ') })),
        r.why ? el('div', { class: 'muted small', text: r.why }) : null)),
      pickd && Object.keys(pickd.points).length ? el('div', { class: 'muted small', text: `${pickd.firsts} of ${pickd.voters} ranked ${nameOfId(state, pickd.winner)} first.` }) : null);
  }

  /** What the work was made of, one small square for each thing said or done on the board, in its speaker's colour. */
  function weave(state) {
    const all = [...(state.chat || []), ...(state.talk || [])].sort((a, b) => a.t - b.t);
    if (all.length < 3) return null;
    const step = Math.max(1, all.length / 72);
    const list = [];
    for (let i = 0; i < all.length; i += step) list.push(all[Math.floor(i)]);
    return el('div', { class: 'weave', 'aria-hidden': 'true', title: `${all.length} messages and moves` }, list.map((m, i) => el('i', { class: colorOf(m.from), style: `--i:${i}` })));
  }
  const stat = (value, what, cls) => el('div', { class: 'stat' + (cls ? ' ' + cls : '') }, el('b', { text: value }), el('span', { class: 'muted small', text: what }));

  function resultCard(state) {
    if (state.status === 'running') return null;
    return replyCard(state) || outcomeCard(state) || verdictCard(state) || pickCard(state) || endCard(state);
  }

  function endCard(state) {
    if (state.status === 'failed') return el('section', { class: 'final bad' }, el('h2', {}, icon('warn'), 'This could not be finished'), el('p', { text: state.error || '' }), el('p', { class: 'muted small', text: 'Write below to go on from here.' }));
    if (state.status === 'stopped') return el('section', { class: 'final quiet' }, el('h2', { text: 'Stopped' }), el('p', { class: 'muted', text: /^Interrupted/.test(state.error || '') ? state.error : 'What they did so far is kept. Write below, and they carry on from where they were.' }));
    return null;
  }

  function verdictCard(state) {
    const v = state.verdict;
    if (!v) return null;
    const winner = state.candidates.find((c) => c.id === v.winner);
    const joint = winner && isJoint(winner);
    const name = winner ? nameOf(winner) : v.winner;
    const alone = state.candidates.length === 1;
    const lastCheck = (state.checks || []).filter((c) => c.by !== 'tests').pop();
    const headline = joint || (alone && v.decidedBy !== 'user')
      ? (lastCheck && !lastCheck.accept ? 'Finished, with something still open' : v.decidedBy === 'judge' ? 'Done, and checked by the judge' : 'Done')
      : ({
        judge: `The judge picked ${name}`, user: `You picked ${name}`, consensus: `Everyone agreed on ${name}`, scoreboard: `${cap(name)} scored best`,
        'peer-review': `Most preferred ${name}`, agents: `They judged ${name} best`, 'only-candidate': `${cap(name)} is the only one that finished`,
      }[v.decidedBy] || `Picked: ${name}`);
    const changed = winner && winner.patchFile && winner.changedFiles.length;
    const send = (type, more) => () => vscode.postMessage({ type, candidateId: v.winner, ...more });
    const report = winner && winner.summary ? words(winner.summary) : '';
    const applied = state.applied === v.winner;
    const rest = state.after && !state.afterStarted ? state.after : '';
    const judge = state.agents.find((a) => a.role === 'judge');
    const makers = winner ? winner.by || [winner.author] : [];
    const cardsDone = (state.cards || []).filter((c) => c.status === 'done').length;
    const talked = (state.chat || []).filter((m) => m.from !== 'user' && m.text).length + (state.talk || []).length;
    const open = lastCheck && !lastCheck.accept;
    const took = state.endedAt ? state.endedAt - state.startedAt : 0;
    const long = report.length > 2400;
    return el('section', { class: 'final good trophy' + (open ? ' half' : '') },
      weave(state),
      el('div', { class: 'final-top' },
        el('span', { class: 'bigcheck', 'aria-hidden': 'true' }, icon(open ? 'warn' : 'check')),
        el('div', { class: 'final-title' }, el('h2', { text: headline }), el('div', { class: 'row small muted' }, makers.map((id) => faceOf(id, true)), el('span', { text: `made by ${and(makers.map(nick))}` }), !joint && v.decidedBy === 'judge' && v.consensus && !alone ? el('span', { text: '· they agreed too' }) : null)),
        report ? el('button', { class: 'icon', title: 'Copy the report', 'aria-label': 'Copy the result', onclick: () => vscode.postMessage({ type: 'copy', text: report, what: 'The report' }) }, icon('copy')) : null),
      v.reasons && v.decidedBy !== 'only-candidate' ? el('div', { class: 'lead' }, v.decidedBy === 'judge' && judge ? faceOf(judge.id) : null, prose(v.reasons)) : null,
      el('div', { class: 'stats' },
        winner && winner.test ? stat(`${winner.test.passed}/${winner.test.total}`, 'tests pass', winner.test.passed === winner.test.total ? 'good' : 'warn') : null,
        changed ? stat(String(winner.changedFiles.length), winner.changedFiles.length === 1 ? 'file changed' : 'files changed') : null,
        changed ? stat(`+${winner.insertions} −${winner.deletions}`, 'lines') : null,
        cardsDone ? stat(String(cardsDone), cardsDone === 1 ? 'card done' : 'cards done') : null,
        talked ? stat(String(talked), 'times they spoke') : null,
        took ? stat(took > 300_000 ? duration(Math.round(took / 60_000) * 60_000) : duration(took), 'from start to end') : null),
      changed || state.applied ? el('div', { class: 'row actions' },
        changed && !state.applied ? el('button', { class: 'primary', text: rest ? 'Apply, then do the rest' : 'Apply to my project', onclick: send(rest ? 'applyThen' : 'apply') }) : null,
        changed && !state.applied && rest ? el('button', { class: 'secondary', text: 'Only apply', onclick: send('apply') }) : null,
        applied && rest ? el('button', { class: 'primary', text: 'Do the rest', onclick: () => vscode.postMessage({ type: 'finish', id: state.id }) }) : null,
        changed ? el('button', { class: 'secondary', text: 'See the changes', onclick: send('diff') }) : null,
        state.applied ? el('span', { class: 'tag good' }, icon('check'), applied ? 'In your project' : 'Another result is in your project') : null,
        applied ? el('button', { class: 'link', text: 'Undo', title: 'Take these changes out of your project again', onclick: send('undo') }) : null) : null,
      rest ? el('div', { class: 'muted small' }, 'What is left can only be done in your real project:', prose(rest)) : null,
      report ? (long ? el('details', { class: 'longtext report' }, el('summary', {}, prose(report.slice(0, 1500).replace(/\n[^\n]*$/, '')), el('span', { class: 'readall', text: 'Read all of it' })), prose(report)) : el('div', { class: 'report' }, prose(report))) : null,
      changed ? el('div', { class: 'row files' }, winner.changedFiles.slice(0, 14).map((f) => el('button', { class: 'filechip', title: `${f}: see the changes`, onclick: send('diff') }, base(f))), winner.changedFiles.length > 14 ? el('span', { class: 'muted small', text: `and ${winner.changedFiles.length - 14} more` }) : null) : null,
      v.peerPick && v.peerPick !== v.winner ? el('div', { class: 'judged' }, prose(`**They chose ${nameOfId(state, v.peerPick)}; the judge did not.** ${v.overrides || 'The judge gave no reason.'}`)) : null,
      v.risks.length || v.followups.length ? el('div', { class: 'grid2' },
        v.risks.length ? el('div', {}, el('h4', { text: lastCheck && !lastCheck.accept ? 'Still open' : 'Good to know' }), prose(v.risks.map((r) => '- ' + r).join('\n'))) : null,
        v.followups.length ? el('div', {}, el('h4', { text: 'Worth doing next' }), prose(v.followups.map((r) => '- ' + r).join('\n'))) : null) : null,
      state.branch ? el('div', { class: 'row small muted' },
        icon('branch'), el('span', { text: 'On the branch' }), el('code', { text: state.branch.name }),
        el('button', { class: 'icon', title: 'Copy the branch name', 'aria-label': 'Copy the branch name', onclick: () => vscode.postMessage({ type: 'copy', text: state.branch.name, what: 'Branch name' }) }, icon('copy')),
        state.branch.withUncommitted ? el('span', { text: '. Its first commit holds what you had not committed yet.' }) : null) : null,
      rankingsView(state),
      state.writeup ? fold('writeup', 'Commit message and pull request text', { class: 'writeup' },
        [['Commit message', state.writeup.commit], ['Pull request title', state.writeup.title], ['Pull request description', state.writeup.body]].map(([what, text]) => el('div', { class: 'piece' },
          el('div', { class: 'row' }, el('h4', { text: what }), el('span', { class: 'spacer' }), el('button', { class: 'link', text: 'Copy', onclick: () => vscode.postMessage({ type: 'copy', text, what }) })),
          el('pre', { class: 'code', text })))) : null);
  }

  /** An answer rather than a result: the judge's to a question, or an agent's report of what it did in your project. */
  function replyCard(state) {
    if (!state.reply) return null;
    const did = state.route && state.route.handle === 'do';
    return el('section', { class: 'final answer ' + colorOf(state.reply.by) },
      el('div', { class: 'row final-head' }, faceOf(state.reply.by), el('h2', { text: did ? `${nick(state.reply.by)} did this in your project` : nick(state.reply.by) }), el('span', { class: 'muted small', text: state.endedAt ? duration(state.endedAt - state.startedAt) : '' }), el('span', { class: 'spacer' }),
        el('button', { class: 'icon', title: 'Copy', 'aria-label': 'Copy the answer', onclick: () => vscode.postMessage({ type: 'copy', text: state.reply.text, what: 'The answer' }) }, icon('copy'))),
      el('div', { class: 'report' }, prose(words(state.reply.text) || state.reply.text)));
  }

  /** What came of a discussion you started: the judge's summary, and what to do with it. */
  function outcomeCard(state) {
    if (state.kind !== 'talk') return null;
    const o = state.outcome;
    if (!o && !(state.talk || []).some((m) => m.from !== 'user')) return null;
    const act = o ? o.act : 'Carry out what you agreed on in the discussion.';
    const go = (text, talk) => {
      if (host.busy) return flash('error', 'Another run is still going. Wait for it, or stop it, then try again.');
      vscode.postMessage({ type: 'continue', id: state.id, text, attachments: [], talk });
    };
    const list = (title, items) => (items && items.length ? el('div', {}, el('h4', { text: title }), prose(items.map((x) => '- ' + x).join('\n'))) : null);
    return el('section', { class: 'final good' },
      el('div', { class: 'row final-head' }, el('h2', {}, icon('talk'), o ? 'What they came to' : 'They are done talking')),
      o ? el('div', { class: 'report' }, prose(o.text)) : null,
      o ? el('div', { class: 'grid2' }, list('Agreed', o.agreed), list('Still open', o.open)) : null,
      o && o.recommend ? el('div', { class: 'judged' }, faceOf(o.by, true), prose(o.recommend)) : null,
      el('div', { class: 'row actions' },
        act ? el('button', { class: 'primary', text: 'Do what they agreed', onclick: () => go(act, false) }) : null,
        state.talkEnd && state.talkEnd.how === 'limit' ? el('button', { class: 'secondary', text: 'Let them go on', onclick: () => go('Go on from where you stopped.', true) }) : null,
        el('button', { class: 'secondary', text: 'Say more to them', onclick: () => { sayTalk = true; render(); if (box) box.area.focus(); } })),
      act && o ? el('div', { class: 'muted small', text: 'They would be told: ' + act }) : null);
  }

  /** Picking by hand: the run ended with nobody naming a winner, so every result is offered. */
  function pickCard(state) {
    if (state.status !== 'done' || state.mode !== 'solve') return null;
    const ready = state.candidates.filter((c) => c.status === 'ready' && c.patchFile && c.changedFiles.length);
    if (!ready.length) return null;
    // The combined result first, then whoever passed the most checks.
    ready.sort((a, b) => (b.kind === 'merged') - (a.kind === 'merged') || ((b.test ? b.test.passed : 0) - (a.test ? a.test.passed : 0)));
    const send = (type, c) => () => vscode.postMessage({ type, candidateId: c.id });
    return el('section', { class: 'final good' },
      el('h2', {}, icon('done'), ready.length === 1 ? 'One result is ready' : `${ready.length} results are ready: pick one`),
      el('p', { class: 'muted small', text: 'Nothing is in your project yet.' }),
      ready.map((c) => el('div', { class: 'row pickrow' },
        faceOf(c.author), el('strong', { text: shortOf(c) }),
        c.test ? el('span', { class: 'tag ' + (c.test.passed === c.test.total ? 'good' : 'warn'), text: `${c.test.passed}/${c.test.total} tests` }) : null,
        el('span', { class: 'muted small', text: `${count(c.changedFiles.length, 'file')}, +${c.insertions} −${c.deletions}` }),
        el('span', { class: 'spacer' }),
        el('button', { class: 'secondary', text: 'See the changes', onclick: send('diff', c) }),
        el('button', { class: 'primary', text: 'Use this one', title: 'It goes into your project (you are asked first)', onclick: send('choose', c) }))));
  }

  /**
   * The "/" menu of a message box: typing / or $ at the start of a word lists the skills on this
   * machine. The one picked goes in as /name, and every agent gets it the same way.
   * Returns true when it took the key (the box must not act on it then).
   */
  let skillPop = null;
  function skillToken(box) {
    const before = box.value.slice(0, box.selectionStart);
    const m = /(^|\s)([/$])([\w:-]*)$/.exec(before);
    return m ? { at: before.length - m[3].length - 1, q: m[3].toLowerCase() } : null;
  }
  function closeSkills() {
    if (skillPop) skillPop.el.remove();
    skillPop = null;
  }
  function showSkills(box, onPick) {
    const t = skillToken(box);
    const all = host.skills || [];
    const list = t ? all.filter((k) => k.name.toLowerCase().includes(t.q)).sort((a, b) => (b.name.toLowerCase().startsWith(t.q)) - (a.name.toLowerCase().startsWith(t.q)) || a.name.length - b.name.length || a.name.localeCompare(b.name)).slice(0, 8) : [];
    if (!t || !list.length) return closeSkills();
    const sel = skillPop && skillPop.box === box ? Math.min(skillPop.sel, list.length - 1) : 0;
    closeSkills();
    const pick = (k) => {
      const end = box.selectionStart;
      box.value = box.value.slice(0, t.at) + '/' + k.name + ' ' + box.value.slice(end);
      const caret = t.at + k.name.length + 2;
      box.setSelectionRange(caret, caret);
      closeSkills();
      onPick(box.value);
      box.focus();
    };
    const pop = el('div', { class: 'skillpop', role: 'listbox', 'aria-label': 'Skills' },
      el('div', { class: 'skillhead muted small', text: 'Skills · every agent gets the one you pick, the same way' }),
      list.map((k, i) => el('div', { class: 'skillopt' + (i === sel ? ' hl' : ''), role: 'option', 'aria-selected': String(i === sel),
        onmousedown: (e) => { e.preventDefault(); pick(k); } },
        el('span', { class: 'skillname', text: '/' + k.name }), el('span', { class: 'muted small', text: k.description || '' }))));
    box.parentNode.insertBefore(pop, box);
    skillPop = { el: pop, box, list, sel, pick };
  }
  function skillKey(e) {
    if (!skillPop || skillPop.box !== e.target) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      skillPop.sel = (skillPop.sel + (e.key === 'ArrowDown' ? 1 : -1) + skillPop.list.length) % skillPop.list.length;
      [...skillPop.el.querySelectorAll('.skillopt')].forEach((o, i) => o.classList.toggle('hl', i === skillPop.sel));
      return true;
    }
    if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
      e.preventDefault();
      skillPop.pick(skillPop.list[skillPop.sel]);
      return true;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      closeSkills();
      return true;
    }
    return false;
  }

  // ------------------------------------------------------- the message box

  /**
   * The box you write in under a run. It stays the same node for as long as the run is on screen, so
   * nothing that happens in the run takes the cursor away; what is around it is redrawn.
   */
  let box = null;
  function sayBox(state) {
    const live = state.status === 'running';
    const talking = live && state.phases.some((p) => p.name === 'discuss' && p.status === 'running');
    const contestants = state.agents.filter((a) => a.role === 'contestant');
    const canTalk = !live && contestants.length > 1;
    // Under a discussion the box carries the discussion on, unless you switch that off.
    const asTalk = canTalk && (sayTalk === null ? state.kind === 'talk' : sayTalk);
    // While the agents work, the judge is who you talk to: it is free, and it can see all of them.
    const judgeSeat = state.agents.find((a) => a.role === 'judge');
    if (sayTo !== null && sayTo !== 'all' && !agentOf(sayTo)) sayTo = null;
    const to = sayTo !== null ? sayTo : judgeSeat && !talking ? judgeSeat.id : 'all';
    // Once the run has ended, a follow-up starts new work: you may say who takes it.
    const followOptions = !live && !asTalk ? [
      judgeSeat ? ['auto', 'The team'] : null,
      judgeSeat ? [judgeSeat.id, 'Judge'] : null,
      contestants.length > 1 ? ['all', judgeSeat ? 'All agents' : 'The team'] : null,
      ...contestants.map((a) => [a.id, contestants.length > 1 ? `Only ${nick(a.id)}` : nick(a.id)]),
    ].filter(Boolean) : [];
    if (followTo !== null && !followOptions.some(([v]) => v === followTo)) followTo = null;
    const follow = followTo !== null ? followTo : followOptions.length ? followOptions[0][0] : 'auto';

    if (!box) {
      const area = el('textarea', {
        class: 'msg', rows: 1, 'aria-label': 'Message to the team',
        oninput: (e) => { sayText = e.target.value; grow(e.target); showSkills(e.target, (v) => { sayText = v; grow(e.target); }); },
        onkeydown: (e) => { if (skillKey(e)) return; if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); box.send(); } },
        onblur: () => setTimeout(closeSkills, 150),
        onpaste: (e) => { const files = [...((e.clipboardData && e.clipboardData.files) || [])]; if (files.length) { e.preventDefault(); sendFiles(files); } },
      });
      box = { area, chips: el('div', { class: 'boxchips' }), foot: el('div', { class: 'row boxfoot' }), hint: el('div', { class: 'row muted small boxhint' }) };
      box.root = el('section', { class: 'saybox', ondragover: (e) => { e.preventDefault(); }, ondrop: dropped }, box.chips, area, box.foot);
      box.node = el('div', { class: 'boxwrap' }, box.root, box.hint);
    }
    box.send = () => {
      const text = sayText.trim();
      const files = sayAttachments;
      if (!text && !files.length) return;
      if (!live && host.busy) return flash('error', 'Another run is still going. Wait for it, or stop it, then send this.');
      sayText = '';
      sayAttachments = [];
      jump = true;
      if (live) vscode.postMessage({ type: 'say', text, to, attachments: files });
      // It goes out from here, to the same team, and stays in this conversation.
      else { vscode.postMessage({ type: 'continue', id: state.id, text: text || 'See what I attached.', attachments: files, talk: asTalk, to: asTalk || follow === 'auto' ? undefined : follow }); sayTalk = null; }
      render();
    };
    // The same follow-up, but with the team and settings picked again on the start screen.
    const elsewhere = () => {
      draft.prompt = sayText.trim();
      draft.attachments = (draft.attachments || []).concat(sayAttachments);
      sayText = '';
      sayAttachments = [];
      persist();
      vscode.postMessage({ type: 'followUp', id: state.id });
    };
    const closing = talking && wrapAsked === state.id;
    const toAgent = agentOf(to);
    const toJudge = toAgent && toAgent.role === 'judge';
    const hint = live
      ? (state.pending && (to === 'all' || toJudge) ? 'This is taken as your answer to the judge\'s questions.'
        : talking && !toJudge ? 'It goes into their conversation, and whoever you address answers next.'
          : toJudge ? 'The judge answers right away and passes on what they need to hear. They keep working.'
            : toAgent && toAgent.skipped ? `${nick(to)} is not working on this yet: your message calls it in, and it joins the others.`
              : toAgent ? `${nick(to)} reads it as soon as it can, in the middle of its work.` : 'Everyone reads it as soon as they can, in the middle of their work.')
      : asTalk ? 'They talk about it with each other. Nothing in your project changes.' : followHint(follow, !!judgeSeat);
    box.area.placeholder = live ? (talking ? 'Join in…' : 'Message the team…') : asTalk ? 'What should they talk about?' : 'What next?';
    if (box.area.value !== sayText) { box.area.value = sayText; grow(box.area); }
    box.chips.replaceChildren(...[attachChips(sayAttachments)].filter(Boolean));
    const targets = live && state.agents.length > 1
      ? [['all', 'Everyone'], ...state.agents.map((a) => [a.id, nick(a.id) + (a.skipped ? ' (calls it in)' : '')])] : followOptions.length > 1 ? followOptions : [];
    box.foot.replaceChildren(...[
      attachMenu('sayattach', ''),
      targets.length ? el('label', { class: 'towhom', title: 'Who this is for' }, el('span', { class: 'muted small', text: 'To' }), el('select', { 'aria-label': 'Send to', onchange: (e) => { if (live) sayTo = e.target.value; else followTo = e.target.value; render(); box.area.focus(); } },
        targets.map(([v, t]) => el('option', { value: v, text: t, selected: (live ? to : follow) === v })))) : null,
      canTalk ? el('button', { class: 'tool toggle' + (asTalk ? ' on' : ''), 'aria-pressed': String(asTalk), title: 'On: they only talk about it. Off: they work on it.', onclick: () => { sayTalk = !asTalk; render(); } }, icon('talk'), el('span', { text: 'Just talk' })) : null,
      talking ? el('button', { class: 'link', disabled: closing, text: closing ? 'Closing after this message…' : 'Wrap up the discussion', title: 'Whoever is speaking finishes, then the conversation ends', onclick: () => { wrapAsked = state.id; vscode.postMessage({ type: 'wrapUp' }); render(); } }) : null,
      el('span', { class: 'spacer' }),
      el('button', { class: 'sendbtn', title: 'Send (Enter)', 'aria-label': 'Send', onclick: () => box.send() }, icon('send')),
    ].filter(Boolean));
    box.hint.replaceChildren(...[
      el('span', { text: hint }), el('span', { class: 'spacer' }),
      live || asTalk ? null : el('button', { class: 'link', text: 'Change team or settings', title: 'Pick other agents, models or settings for this message. The conversation carries on.', onclick: elsewhere }),
    ].filter(Boolean));
    return box.node;
  }

  /** A message box grows with what is written in it, up to a limit, then scrolls. */
  function grow(area) {
    area.style.height = 'auto';
    area.style.height = Math.min(200, area.scrollHeight + 2) + 'px';
  }

  /** What happens to a follow-up sent to `follow`, in one line under the box. */
  function followHint(follow, hasJudge) {
    const a = agentOf(follow);
    if (follow === 'auto' || !follow) return hasJudge ? 'The judge reads it first: it answers a question itself, or has the team do it.' : 'The same team works on it.';
    if (a && a.role === 'judge') return 'The judge answers it itself. If files have to change, it has the team do it.';
    if (follow === 'all') return 'Every agent works on it.';
    return a ? `${nick(follow)} works on it alone${hasJudge ? ', and the judge checks the result' : ''}.` : '';
  }

  /** A command that an agent's own safety check stopped, for you to allow: above the message box, where it cannot be missed. */
  function refusalCard(state) {
    const open = (state.refusals || []).filter((r) => r.status === 'open');
    if (!open.length || state.status !== 'running') return null;
    const r = open[open.length - 1];
    const send = (yes) => () => vscode.postMessage({ type: 'allow', run: state.id, id: r.id, yes });
    return el('section', { class: 'askallow', role: 'alert' },
      el('div', { class: 'row' }, icon('shield'), el('strong', { text: `${nick(r.agentId)}'s safety check stopped this command` }), open.length > 1 ? el('span', { class: 'muted small', text: `and ${open.length - 1} more` }) : null),
      el('code', { class: 'cmd', text: r.what }),
      r.why ? el('div', { class: 'muted small', title: r.why, text: r.why.length > 220 ? r.why.slice(0, 220) + '…' : r.why }) : null,
      el('div', { class: 'row actions' },
        el('button', { class: 'primary', text: 'Let it run', title: 'It runs now, and no command is stopped for the rest of this run', onclick: send(true) }),
        el('button', { class: 'secondary', text: 'Leave it', onclick: send(false) }),
        el('span', { class: 'muted small', text: 'Letting it run turns the checks off for the rest of this run.' })));
  }

  // ----------------------------------------------------------- the panel beside

  /** How this run was set up, in a few lines. */
  function setupOf(state) {
    const works = state.agents.filter((a) => a.role === 'contestant');
    const rows = [
      ['How', state.kind === 'talk' ? 'They talk; nothing is built' : state.mode !== 'solve' ? 'They answer; no files change' : works.length < 2 ? 'One agent' : state.style === 'together' ? 'Together, on one result' : 'Each builds its own'],
      state.mode === 'solve' && state.kind !== 'talk' ? ['Where', state.route && state.route.handle === 'do' ? 'Directly in your project' : state.shared ? 'In the project folder, with their changes kept apart until you apply them' : 'In a copy of the project'] : null,
      state.testCommand ? ['Tests', state.testCommand] : null,
      ['Started', new Date(state.startedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })],
    ].filter(Boolean);
    return el('div', { class: 'kv' }, ...rows.flatMap(([k, v]) => [el('span', { class: 'muted', text: k }), el('span', { text: v })]));
  }

  /** What is open beside the board now, on a page as wide as this one is. */
  const narrow = () => window.innerWidth <= 900;
  const sideOn = () => (narrow() ? sheet : !shell || shell.mode === 'board' ? sideOpen : plainOpen === shell.id);
  /** The run without a board (an answer, one agent's work) beside which you opened the panel: there it stays closed until you do. */
  let plainOpen = '';
  function setSide(on) {
    if (narrow()) sheet = on;
    else if (!shell || shell.mode === 'board') sideOpen = on;
    else plainOpen = on ? shell.id : '';
  }
  const sideShown = (tab) => view !== 'all' && sideTab === tab && sideOn();
  /** One press opens the panel on what was asked for, the next closes it. */
  function openSide(tab, only) {
    const shown = sideShown(tab);
    if (shown && only) return;
    view = 'main';
    sideTab = tab;
    setSide(!shown);
    if (shell) shell.talkFresh = true;
    persist();
    render();
  }

  function sidePanel(state) {
    const title = { talk: 'What they say', agents: 'What each one does', details: 'Details' }[sideTab] || 'Options';
    const head = el('div', { class: 'sidehead' }, el('strong', { text: title }), el('span', { class: 'spacer' }),
      sideTab === 'agents' ? el('button', { class: 'tool', title: 'Every agent in full, side by side, over the whole page', onclick: () => { view = 'all'; sheet = false; render(); } }, icon('columns'), el('span', { text: 'Side by side' })) : null,
      el('button', { class: 'icon', title: 'Close', 'aria-label': 'Close the side panel', onclick: () => { setSide(false); persist(); render(); } }, icon('close')));
    if (sideTab === 'talk') return [head, shell.quilt];
    if (sideTab === 'details') {
      const live = state.status === 'running';
      return [head, el('div', { class: 'sidebody', 'data-keep': 'details' },
        host.runOptions ? el('section', { class: 'block' }, el('h4', { text: 'Options' }), el('p', { class: 'muted small', text: live ? 'What you change here counts at once, and for what you send next.' : 'For what you send next.' }),
          optionRows(host.runOptions, { judge: state.agents.some((a) => a.role === 'judge'), agents: state.agents.filter((a) => a.role === 'contestant').length, solve: state.mode === 'solve', test: !!state.testCommand, how: state.style === 'together' ? 'together' : 'compete' },
            (key, v) => { host.runOptions = Object.assign({}, host.runOptions, { [key]: v }); render(); vscode.postMessage({ type: 'options', id: state.id, options: { [key]: v } }); }, true)) : null,
        el('section', { class: 'block' }, el('h4', { text: 'This run' }), setupOf(state)),
        scoreboard(state), candidates(state), modelsUsed(state),
        state.log.length ? fold('log', `Notes from the run (${state.log.length})`, { class: 'block' }, state.log.map((l) => el('div', { class: 'item ' + (l.level === 'info' ? 'info' : 'error'), text: l.text }))) : null)];
    }
    return [head, ...panes(state)];
  }

  /** Every agent that takes part, in a pane of its own; those that do not are one line, with a way to call them in. */
  function panes(state) {
    const used = state.agents.filter((a) => !a.skipped);
    const unused = state.agents.filter((a) => a.skipped);
    const callIn = (a) => { sayTo = a.id; render(); if (box) box.area.focus(); };
    return [
      ...used.map((a) => agentPane(a, state)),
      unused.length ? el('div', { class: 'row muted small unused' }, unused.map((a) => [faceOf(a.id, true), el('span', { text: `${nick(a.id)} is not in this one.` }), state.status === 'running' ? el('button', { class: 'link', text: 'Call it in', title: 'Write to it: it reads what the others have done and joins them', onclick: () => callIn(a) }) : null])) : null,
    ].filter(Boolean);
  }

  // ------------------------------------------------------------ the run view

  let shell = null;

  /**
   * How a run is best shown. A team at work: the board. A discussion: what is said is the thing itself.
   * An answer, one agent alone, or something done directly in the project: a plain conversation.
   */
  function modeOf(state) {
    if (state.kind === 'talk') return 'talk';
    if (state.reply || (state.route && (state.route.handle === 'do' || state.route.handle === 'answer'))) return 'thread';
    const works = state.agents.filter((a) => a.role === 'contestant' && !a.skipped);
    return works.length > 1 || (state.cards || []).length ? 'board' : 'thread';
  }

  function makeShell(state) {
    made = new Map();
    box = null;
    actors.clear();
    guests.clear();
    seenChat = null;
    talkSeen = said(state);
    const before = el('div', { class: 'before' });
    const ask = el('div', {});
    const actorsRow = el('div', { class: 'actors' });
    const stage = el('div', { class: 'stage' });
    const boardTitle = el('h3', { class: 'sectiontitle' });
    const grid = el('div', { class: 'mosaic' });
    const final = el('div', { class: 'finalwrap' });
    const board = el('div', { class: 'board' }, ask, stage, boardTitle, el('div', { class: 'mosaicwrap' }, grid), final);
    const thread = el('div', { class: 'thread' });
    const scroller = el('div', { class: 'scroller', role: 'log', 'aria-label': 'The run' });
    const down = el('button', { class: 'todown', title: 'To the newest message', 'aria-label': 'To the newest message', onclick: () => { scroller.scrollTo({ top: scroller.scrollHeight, behavior: still.matches ? 'auto' : 'smooth' }); } }, icon('down'));
    const dock = el('div', { class: 'dock' });
    const col = el('div', { class: 'col' }, scroller, down, dock);
    const side = el('aside', { class: 'side' });
    const patches = el('div', { class: 'patches' });
    const quiltBox = el('div', { class: 'quilt', role: 'log', 'aria-label': 'What they say' }, patches);
    shell = { id: state.id, before, ask, actors: actorsRow, stage, boardTitle, grid, final, board, thread, scroller, down, dock, col, side, patches, quilt: quiltBox, lanesView: el('div', { class: 'lanes' }), main: el('div', { class: 'main' }, col, side), fresh: true, talkFresh: true, mode: '' };
    scroller.addEventListener('scroll', () => down.classList.toggle('shown', shell.mode !== 'board' && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 160));
  }

  function runView(state) {
    const live = state.status === 'running';
    if (!shell || shell.id !== state.id) makeShell(state);
    const mode = modeOf(state);
    if (shell.mode !== mode) { shell.mode = mode; shell.fresh = true; }
    const end = state.endedAt || Date.now();
    const st = state.pending ? ['warn', 'Needs your answer'] : { done: ['good', 'Done'], failed: ['bad', 'Could not finish'], stopped: ['', 'Stopped'], running: ['live', stepNow(state)] }[state.status] || ['', state.status];
    const first = (host.thread || [])[0];
    const title = state.title || (first ? first.prompt : state.prompt).trim().split('\n')[0].replace(/^#+\s*|\*\*|`/g, '');
    const unread = sideShown('talk') ? 0 : Math.max(0, said(state) - talkSeen);
    const toggle = (tab, ic, label, hint, n) => el('button', { class: 'tool toggle' + (sideShown(tab) || (tab === 'agents' && view === 'all') ? ' on' : ''), title: hint, 'aria-pressed': String(sideShown(tab)), 'aria-label': label, onclick: () => { if (tab === 'agents' && view === 'all') { view = 'main'; render(); } else openSide(tab); } }, icon(ic), el('span', { class: 'word', text: label }), n ? el('span', { class: 'count', text: n > 99 ? '99+' : n }) : null);
    const hasTalk = mode === 'board' || (mode === 'thread' && (state.chat || []).length > 0);
    if (!hasTalk && sideTab === 'talk') sideTab = 'agents';
    const top = el('header', { class: 'topbar' },
      el('button', { class: 'icon', title: live ? 'Start another task in a new tab: this one keeps going here' : 'Back to the start screen', 'aria-label': 'New task', onclick: () => vscode.postMessage({ type: 'newRun' }) }, icon('back')),
      el('h1', { class: 'what', title: state.prompt, text: title }),
      el('span', { class: 'tag ' + st[0] }, live && !state.pending ? el('span', { class: 'spinner' }) : null, el('span', { class: 'word', text: st[1] }), el('span', { id: 'elapsed', class: 'muted', text: duration(end - state.startedAt) })),
      el('span', { class: 'spacer' }),
      hasTalk ? toggle('talk', 'talk', 'Talk', 'What they say to each other. Press again to close it.', unread) : null,
      toggle('agents', 'people', 'Work', 'What each agent thinks and does, in full'),
      toggle('details', 'gear', 'Details', 'Options, results, models and cost'),
      newTabButton(),
      live ? el('button', { class: 'danger', disabled: stopping === state.id, title: 'Stop the run. What they did is kept, and your next message carries on from there.', onclick: () => { stopping = state.id; render(); vscode.postMessage({ type: 'stop' }); } }, icon('stop'), el('span', { class: 'word', text: stopping === state.id ? 'Stopping…' : 'Stop' })) : null);

    // While the judge asks, its questions take the message box's place, as a dialog.
    settle(shell.dock, state.pending ? [questionCard(state)] : [refusalCard(state), sayBox(state)].filter(Boolean));
    if (view === 'all') {
      settle(shell.lanesView, panes(state));
      settle(shell.col, [shell.lanesView, shell.dock]);
      settle(shell.main, [shell.col]);
    } else {
      settle(shell.scroller, mode === 'board' ? [shell.before, shell.board] : [shell.before, shell.thread]);
      settle(shell.col, [shell.scroller, shell.down, shell.dock]);
      settle(shell.main, [shell.col, shell.side]);
      settle(shell.side, sidePanel(state));
    }
    shell.main.className = `main in-${mode}` + (view === 'all' ? ' all' : '') + (sideOn() || narrow() ? '' : ' noside') + (sheet ? ' sheet' : '');
    return [top, shell.main];
  }

  /** The step the run is in, in a word or two, beside its clock. */
  function stepNow(state) {
    const p = [...state.phases].reverse().find((x) => x.status === 'running');
    return (p && { setup: 'Getting ready', ask: 'Reading your request', propose: 'Working', act: 'Working', test: 'Testing', review: 'Reading each other\'s work', discuss: 'Talking', summary: 'Summing up', plan: 'Comparing', merge: 'Combining', vote: 'Checking', rank: 'Comparing', judge: 'Checking the result', writeup: 'Writing it up' }[p.name]) || 'Working';
  }

  /** The run brought up to date, without touching what is already there. */
  function drawThread(full) {
    const state = host.state;
    if (!state || !shell || shell.id !== state.id) return;
    const s = shell.scroller;
    const board = shell.mode === 'board';
    const bottom = shell.fresh || jump || s.scrollHeight - s.scrollTop - s.clientHeight < 90;
    const past = host.thread || [];
    settle(shell.before, past.length ? [once('before', past.map((x) => x.id + x.facts).join(), () => {
      const all = past.map((x) => el('div', { class: 'exchange' }, exchangeView(x)));
      return board && past.length > 1 ? el('details', { class: 'earlier' }, el('summary', { class: 'muted small' }, `Earlier in this conversation: ${count(past.length, 'message')}`), all) : el('div', { class: 'exchanges' }, all);
    })] : []);
    const v = state.verdict;
    const sig = JSON.stringify([state.status, state.error, v, state.applied, state.after, state.afterStarted, state.branch && state.branch.name, !!state.writeup, state.reply, state.outcome, host.busy, state.candidates.map((c) => c.status + c.id)]);
    const result = once('result', sig, () => resultCard(state) || el('span'));
    if (board) {
      settle(shell.ask, [taskBlock(state)]);
      drawStage(state, full === true);
      drawBoard();
      settle(shell.final, [result]);
      // The result is what you came for: it comes into view when it is there.
      const over = state.status !== 'running';
      if (over && s.isConnected && (shell.fresh || jump || shell.wasLive) && result.offsetHeight) {
        const y = s.scrollTop + shell.final.getBoundingClientRect().top - s.getBoundingClientRect().top - 10;
        s.scrollTo({ top: y, behavior: shell.wasLive && !still.matches ? 'smooth' : 'auto' });
      } else if (jump) s.scrollTo({ top: 0, behavior: 'auto' });
      shell.wasLive = !over;
      if (s.isConnected) { shell.fresh = false; jump = false; }
    } else {
      const talk = shell.mode === 'talk';
      const task = talk ? taskBlock(state) : null;
      if (talk) {
        const patches = once('mainpatches', '', () => el('div', { class: 'patches big' }));
        settle(patches, quilt(state));
        settle(shell.thread, [task, patches, result]);
      } else settle(shell.thread, [...entries(state), typing(state), result].filter(Boolean));
      if (bottom && s.isConnected) { s.scrollTop = s.scrollHeight; shell.fresh = false; jump = false; }
    }
    if (sideShown('talk')) drawTalk(state);
  }
  let threadDue = null;
  function threadSoon() {
    threadDue = threadDue || setTimeout(() => { threadDue = null; drawThread(); }, 300);
  }

  // -------------------------------------------------------------- render

  function flash(level, text) {
    notice = { level, text };
    render();
    setTimeout(() => { if (notice && notice.text === text) { notice = null; render(); } }, 8000);
  }

  function render() {
    const page = document.scrollingElement;
    const scroll = page ? page.scrollTop : 0;
    const active = document.activeElement;
    const focusKey = active && active !== document.body && active.getAttribute ? active.getAttribute('aria-label') : null;
    const caret = active && typeof active.selectionStart === 'number' ? active.selectionStart : null;
    for (const lane of lanes.values()) {
      if (lane.body.isConnected) lane.keep = { bottom: lane.body.scrollHeight - lane.body.scrollTop - lane.body.clientHeight < 80, top: lane.body.scrollTop };
    }
    // Boxes that scroll on their own keep their place across a re-render.
    const keep = {};
    for (const n of app.querySelectorAll('[data-keep], .menu')) keep[n.dataset.keep || 'menu'] = n.scrollTop;
    const body = host.state ? runView(host.state) : [composer()];
    app.className = host.state ? 'run' : 'compose';
    settle(app, [notice ? el('div', { class: 'notice ' + notice.level, role: 'status', text: notice.text }) : null, ...body].filter(Boolean));
    if (host.state) drawThread(true);
    for (const lane of lanes.values()) {
      if (lane.body.isConnected) lane.body.scrollTop = lane.keep.bottom ? lane.body.scrollHeight : lane.keep.top;
    }
    for (const n of app.querySelectorAll('[data-keep], .menu')) n.scrollTop = keep[n.dataset.keep || 'menu'] || 0;
    if (page && !host.state) page.scrollTop = scroll;
    placeMenu();
    // A re-render must not take the keyboard away from the field being typed in.
    if (focusKey && document.activeElement !== active) {
      const again = [...app.querySelectorAll('[aria-label]')].find((n) => n.getAttribute('aria-label') === focusKey && n.tagName === active.tagName);
      if (again) {
        again.focus({ preventScroll: true });
        if (caret !== null && again.setSelectionRange) { try { again.setSelectionRange(caret, caret); } catch (e) { /* not a text field */ } }
      }
    }
    // The judge's dialog takes the keyboard when it opens and as you move in it: Enter and the numbers work at once.
    if (askFocus) {
      askFocus = false;
      const dialog = app.querySelector('.askdialog');
      const target = dialog && (dialog.querySelector('.askopt.hl .askown, .askopts > .askown') || dialog);
      if (target) {
        target.focus({ preventScroll: true });
        const hl = dialog.querySelector('.askopt.hl');
        if (hl) hl.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  /** An open menu stays inside the page: it is moved in from the edges, and scrolls when it is taller than the room there is. */
  function placeMenu() {
    const m = app.querySelector('.menu');
    if (!m) return;
    const at = m.parentNode.getBoundingClientRect();
    const below = window.innerHeight - at.bottom - 12;
    const above = at.top - 12;
    const up = below < Math.min(m.scrollHeight, 320) && above > below;
    m.style.position = 'fixed';
    m.style.maxHeight = Math.max(160, up ? above : below) + 'px';
    m.style.left = Math.max(8, Math.min(at.left, window.innerWidth - m.offsetWidth - 8)) + 'px';
    m.style.right = 'auto';
    m.style.top = up ? 'auto' : at.bottom + 4 + 'px';
    m.style.bottom = up ? window.innerHeight - at.top + 4 + 'px' : 'auto';
  }

  document.addEventListener('click', () => { if (menu) { menu = null; render(); } });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (menu) { menu = null; render(); } else if (sheet) { sheet = false; render(); }
  });
  window.addEventListener('resize', () => { if (menu) placeMenu(); });

  window.addEventListener('message', (e) => {
    const m = e.data;
    if (m.type === 'init') {
      if (sending && m.state) {
        // The run started: the task is in it now.
        sending = null;
        draft.prompt = '';
        draft.attachments = [];
        persist();
      }
      const sameRun = host.state && m.state && host.state.id === m.state.id;
      host = m;
      if (!sameRun) {
        lanes.clear();
        shell = null;
        transcripts = m.transcripts || {};
        for (const k of Object.keys(latest)) delete latest[k];
        for (const [id, items] of Object.entries(transcripts)) remember(id, items);
        showAllCases = false;
        menu = null;
        sayText = '';
        sayTo = null;
        followTo = null;
        sayAttachments = [];
        sayTalk = null;
        sheet = false;
        sideTab = 'talk';
        view = 'main';
      }
      render();
    } else if (m.type === 'offers') {
      host.providers = m.providers;
      host.unsupported = m.unsupported;
      render();
    } else if (m.type === 'options') {
      if (!host.state || host.state.id !== m.id) return;
      host.runOptions = m.options;
      render();
    } else if (m.type === 'state') {
      if (!host.state || host.state.id !== m.state.id) return;
      host.state = m.state;
      render();
    } else if (m.type === 'streams') {
      const by = {};
      for (const s of m.items) (by[s.agentId] = by[s.agentId] || []).push(s.item);
      for (const [id, items] of Object.entries(by)) {
        (transcripts[id] = transcripts[id] || []).push(...items);
        for (const i of items) if (i.kind === 'mind' && i.from) { guests.set(id, { from: i.from, text: i.text, t: Date.now() }); fly(orbOf(i.from), orbOf(id), el('span', { class: 'puff ' + colorOf(i.from) }, icon('think')), 1300); }
        appendToLane(id, items);
      }
      threadSoon();
    } else if (m.type === 'attached') {
      // Under a run it belongs to the message being written there; otherwise to the task.
      draft.attachments = draft.attachments || [];
      const list = host.state ? sayAttachments : draft.attachments;
      for (const a of m.items) {
        if (!list.some((x) => (a.path && x.path === a.path) || (a.text !== undefined && x.text === a.text && x.from === a.from))) list.push(a);
      }
      persist();
      render();
    } else if (m.type === 'notice') {
      // A refusal: the task stays in the box to be sent again.
      if (m.level === 'error') sending = null;
      flash(m.level, m.text);
    }
  });

  // Only the clock moves between events; the rest of the page is left alone.
  setInterval(() => {
    const s = host.state;
    const node = document.getElementById('elapsed');
    if (s && s.status === 'running' && node) node.textContent = duration(Date.now() - s.startedAt);
    // What is only just new on the stage fades again.
    if (s && s.status === 'running' && shell && shell.mode === 'board' && view !== 'all') drawStage(s, false);
  }, 1000);

  vscode.postMessage({ type: 'ready' });
})();
