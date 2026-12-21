// Agent Arena panel. Plain DOM, no framework; everything from the host is set as text, never as HTML.
(function () {
  const vscode = acquireVsCodeApi();
  const app = document.getElementById('app');
  const saved = vscode.getState() || {};

  let host = { providers: [], unsupported: [], roster: null, config: null, workspace: '', state: null, busy: false, history: [], followUp: null, jobs: [] };
  /** The card with what the agents said about each other's work in progress: null follows the run, true or false once you toggled it. */
  let watchOpen = null;
  /** The card of what the agents said while working: null follows the run, true or false once you toggled it. */
  let liveChatOpen = null;
  /** The run you pressed Stop on, until it has stopped. */
  let stopping = null;
  /** The discussion card: null follows the run (open while it is going), true or false once you toggled it. */
  let talkOpen = null;
  /** Discuss under a finished run: null follows the run (on under a discussion), true or false once you pressed it. */
  let sayTalk = null;
  /** The run whose discussion you asked to wrap up. */
  let wrapAsked = '';
  let transcripts = {};
  /** What the user is composing. `agents`/`judge` are null until the host's roster arrives. */
  let draft = Object.assign({ prompt: '', agents: null, judge: undefined, mode: null, rounds: null, test: null, ask: null, access: 'full', routing: {}, writeup: null, branch: null, apply: null, talkLength: null, watch: null, grace: null, peerVote: null, subagents: null, liveTalk: null, lead: null, attachments: [] }, saved.draft || {});
  let notice = null;
  /** A task sent to the extension and not yet started there: its text stays in the box until it is. */
  let sending = null;
  let showAllCases = false;
  let menu = null; // which popover is open: 'add', 'judge', 'seat:<n>'
  const expanded = new Set(); // agents whose activity is shown in the list
  let answers = {}; // question id -> answer being composed
  let answersFor = 0;
  let askAt = 0; // the question shown in the judge's dialog
  let askCursor = 0; // the highlighted choice in it; one past the last choice is your own answer
  let askFocus = false; // put the keyboard on the dialog at the next render
  let optsOpen = false; // the options panel above the message box under a run
  const openKeys = new Set(saved.open || []);
  const lanes = new Map();
  const FEED = '*'; // the lane that holds every agent's items in the order they happened
  // all: side by side (the view a run opens in), list: one row per agent, feed: one timeline.
  // The key changed when the default did, so a panel that only ever had the old default gets the new one.
  let laneView = saved.view3 || 'all';
  let sayText = '';
  let sayTo = null; // who the next message goes to; null: the judge while the agents work, else everyone
  let followTo = null; // who a follow-up is for, once the run has ended: 'auto' (the judge decides), an agent's id or 'all'
  let chatOpen = true; // the conversation above the message box: shown, or folded to its title
  let chatJump = false; // go to the newest message at the next render, wherever the page was scrolled to
  let settingsOpen = false; // the Settings button: the options before a run, the details of a run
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

  function persist() {
    vscode.setState({ draft, open: [...openKeys], view3: laneView });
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
    return m < 60 ? `${m} min ${s % 60} s` : `${Math.floor(m / 60)} h ${m % 60} min`;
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

  function agentOf(id) {
    return host.state && host.state.agents.find((x) => x.id === id);
  }
  function labelOf(id) {
    const a = agentOf(id);
    return a ? a.label : id;
  }
  /** Each contestant keeps one colour everywhere: lane, candidate, scoreboard column. */
  function colorOf(agentId) {
    const list = host.state ? host.state.agents.filter((a) => a.role === 'contestant') : [];
    const i = list.findIndex((a) => a.id === agentId);
    return i < 0 ? 'cj' : COLORS[i % COLORS.length];
  }
  function dot(agentId) {
    return el('span', { class: 'swatch ' + colorOf(agentId) });
  }

  // ---------------------------------------------------------------- text

  /** Markdown-ish text as DOM: headings, lists, fenced code, inline code, bold. No HTML is ever parsed. */
  function prose(text) {
    const root = el('div', { class: 'prose' });
    String(text).split(/```/).forEach((part, i) => {
      if (i % 2 === 1) {
        root.append(el('pre', { class: 'code', text: part.replace(/^[a-zA-Z0-9_-]*\n/, '').replace(/\n$/, '') }));
        return;
      }
      for (const line of part.split('\n')) {
        const h = /^(#{1,4})\s+(.*)$/.exec(line);
        const li = /^\s*[-*]\s+(.*)$/.exec(line);
        const row = el('div', { class: h ? 'h h' + h[1].length : li ? 'line li' : line.trim() ? 'line' : 'gap' });
        const src = h ? h[2] : li ? li[1] : line;
        const re = /(`[^`]+`|\*\*[^*]+\*\*)/g;
        let last = 0;
        let m;
        while ((m = re.exec(src))) {
          if (m.index > last) row.append(src.slice(last, m.index));
          row.append(m[0][0] === '`' ? el('code', { text: m[0].slice(1, -1) }) : el('strong', { text: m[0].slice(2, -2) }));
          last = m.index + m[0].length;
        }
        if (last < src.length) row.append(src.slice(last));
        root.append(row);
      }
    });
    return root;
  }

  // ------------------------------------------------------------ composer

  function provider(id) {
    return host.providers.find((p) => p.id === id);
  }

  function ensureRoster() {
    const usable = (e) => e && provider(e.provider);
    if (!draft.agents || !draft.agents.length || !draft.agents.every(usable)) draft.agents = host.roster ? host.roster.agents.map((e) => ({ ...e })) : [];
    if (draft.judge === undefined || (draft.judge && !usable(draft.judge))) draft.judge = host.roster && host.roster.judge ? { ...host.roster.judge } : null;
  }

  const toolName = (p) => p.label.replace(/ (Code|CLI|Agent)$/, '');

  /** The seat as it will run: a choice that cannot work here is replaced by the tool's working one. */
  function seatOf(entry) {
    const p = provider(entry.provider);
    if (entry.model === 'auto' && !p.tiers) entry.model = p.defaultModel;
    const auto = entry.model === 'auto';
    if (!auto && !entry.custom && (p.models.find((m) => m.id === entry.model) || {}).unusable && p.defaultModel !== entry.model) { entry.model = p.defaultModel; entry.effort = ''; }
    const model = auto ? null : p.models.find((m) => m.id === entry.model);
    const efforts = auto ? [] : ((model && model.efforts && model.efforts.length ? model.efforts : p.efforts) || []);
    return { p, auto, model, efforts };
  }

  /** A seat in a few words: "Claude · Auto", "Codex · GPT-5.6-Luna · high". */
  function seatName(entry) {
    const { p, auto, model } = seatOf(entry);
    const m = auto ? 'Auto' : model ? (model.id ? model.label : 'Default') : entry.model || 'Default';
    return [toolName(p), m, auto ? '' : entry.effort].filter(Boolean).join(' · ');
  }

  /** What opens under a seat: which tool, which model, how hard it thinks. */
  function seatMenu(entry, isJudge, onRemove) {
    const { p, auto, efforts } = seatOf(entry);
    const set = (patch) => { Object.assign(entry, patch); persist(); render(); };
    const pick = (on, title, sub, onclick, disabled) => el('button', { class: 'pick' + (on ? ' on' : ''), role: 'menuitemradio', 'aria-checked': String(on), disabled, onclick },
      el('span', { class: 'tick', text: on ? '✓' : '' }),
      el('span', { class: 'pick-text' }, el('span', { text: title }), sub ? el('span', { class: 'muted small', text: sub }) : null));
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
      el('div', { class: 'menu-label', text: 'Model' }),
      p.tiers ? pick(auto && !typed, 'Auto', isJudge ? 'Picks a model for each step. Recommended.' : 'Picks a model for each step: strong for hard ones, cheaper for simple ones.', () => set({ model: 'auto', effort: '', custom: false })) : null,
      p.models.map((m) => pick(!auto && !typed && m.id === entry.model, m.id ? m.label : 'Default', m.note || (m.id ? '' : 'as you run it yourself: the model and effort set in the tool'), () => set({ model: m.id, effort: '', custom: false }), !!m.unusable)),
      p.type !== 'custom' || p.source !== '.arena.json' ? pick(typed, 'Another model', 'Type its exact name', () => set({ custom: true, model: '', effort: '' })) : null,
      typed ? el('input', {
        type: 'text', value: entry.model, 'aria-label': 'Exact model name', placeholder: p.type === 'claude' ? 'for example claude-opus-5-5' : 'as the tool expects it',
        oninput: (e) => { entry.model = e.target.value.trim(); persist(); }, onchange: () => render(),
      }) : null,
      efforts.length ? [
        el('div', { class: 'menu-label', text: 'How hard it thinks' }),
        el('div', { class: 'picks-row' }, [''].concat(efforts).map((x) => el('button', { class: 'seg' + ((entry.effort || '') === x ? ' on' : ''), 'aria-pressed': String((entry.effort || '') === x), text: x || 'default', onclick: () => set({ effort: x }) }))),
      ] : null,
      auto ? el('div', { class: 'muted small menu-note', text: TIERS.filter((t) => p.tiers[t]).map((t) => `${{ strong: 'Hard steps', balanced: 'Everyday steps', cheap: 'Simple steps' }[t]}: ${choiceText(p.tiers[t])}`).join('\n') }) : null,
      onRemove ? el('button', { class: 'pick remove', onclick: onRemove }, el('span', { class: 'tick', text: '×' }), el('span', { class: 'pick-text', text: isJudge ? 'Run without a judge' : 'Remove this agent' })) : null);
  }

  function seatChip(key, entry, color, isJudge, onRemove) {
    const open = menu === key;
    return el('div', { class: 'menuwrap' },
      el('button', {
        class: 'chip seatchip' + (open ? ' on' : ''), 'aria-haspopup': 'menu', 'aria-expanded': String(open),
        title: isJudge ? 'The judge asks you what the agents need to know, and picks the best result. Click to change.' : 'Click to change the model, or to remove this agent',
        onclick: (e) => { e.stopPropagation(); menu = open ? null : key; render(); },
      },
        el('span', { class: 'swatch ' + color }), isJudge ? el('span', { class: 'muted', text: 'Judge:' }) : null, el('span', { text: seatName(entry) }), el('span', { class: 'caret', text: '▾' })),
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
      el('button', { class: 'chip attach', title: 'Attach files, a folder, the file you have open, or the text you selected', 'aria-label': 'Attach', 'aria-haspopup': 'menu', 'aria-expanded': String(open), onclick: (e) => { e.stopPropagation(); menu = open ? null : key; render(); } }, label ? '📎 ' + label : '📎'),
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
      el('button', { class: 'icon', title: 'Remove', 'aria-label': 'Remove ' + a.name, text: '×', onclick: () => { list.splice(i, 1); persist(); render(); } }))));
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

  function composer() {
    const cfg = host.config;
    if (!cfg) {
      return el('div', { class: 'center' }, el('section', { class: 'card' },
        el('h2', { text: 'Agent Arena' }),
        el('p', { class: 'error', text: host.configError || 'No configuration.' }),
        el('button', { text: 'Open config', onclick: () => vscode.postMessage({ type: 'openConfig' }) })));
    }
    ensureRoster();
    const mode = draft.mode || cfg.mode;
    const rounds = draft.rounds ?? cfg.maxRounds;
    const test = draft.test ?? cfg.test;
    const ask = draft.ask || cfg.ask;
    const noTools = !host.providers.length;
    const routing = Object.assign({}, cfg.routing, draft.routing || {});
    const writeup = draft.writeup === null || draft.writeup === undefined ? cfg.writeup : draft.writeup;
    const branch = draft.branch === null || draft.branch === undefined ? cfg.branch !== false : draft.branch;
    const apply = draft.apply || cfg.apply || 'approve';
    const discussion = draft.talkLength === null || draft.talkLength === undefined ? (cfg.discussion === undefined ? 'unlimited' : cfg.discussion) : draft.talkLength;
    // The short choice offers three messages each, or the number a config file or an earlier run set.
    const few = discussion !== 'unlimited' && Number(discussion) > 1 ? Number(discussion) : 3;
    const subagents = draft.subagents === null || draft.subagents === undefined ? cfg.subagents !== false : draft.subagents;
    const liveTalk = draft.liveTalk === null || draft.liveTalk === undefined ? cfg.liveTalk !== false : draft.liveTalk;
    const watch = draft.agents.length < 2 ? 'off' : draft.watch || cfg.watch || 'off';
    const everySec = cfg.watchEverySec || 180;
    const grace = draft.grace === null || draft.grace === undefined ? Number(cfg.grace) || 0 : Number(draft.grace);
    const peerVote = draft.peerVote === null || draft.peerVote === undefined ? cfg.peerVote !== false : draft.peerVote;
    const every = everySec < 90 ? `${everySec} seconds` : `${Math.round(everySec / 60)} minutes`;
    const anyAuto = draft.agents.concat(draft.judge ? [draft.judge] : []).some((e) => e.model === 'auto');
    // In the panel the judge decides unless you say otherwise here; a config file that names one agent is offered too.
    const named = !['auto', 'best', 'judge'].includes(cfg.lead) ? cfg.lead : null;
    const lead = draft.lead || named || 'auto';

    function start() {
      if (sending) return;
      if (!draft.prompt.trim()) return flash('error', 'Write what you want done first.');
      if (!draft.agents.length) return flash('error', 'Add at least one agent.');
      const clean = (e) => ({ provider: e.provider, model: e.model || '', effort: e.model === 'auto' ? '' : e.effort || '' });
      vscode.postMessage({ type: 'start', prompt: draft.prompt, agents: draft.agents.map(clean), judge: draft.judge ? clean(draft.judge) : null, mode, rounds: Number(rounds), test: mode === 'solve' ? test : '', ask: draft.judge ? ask : 'never', access: draft.access, routing, writeup, branch, discussion: discussion === 'unlimited' ? 'unlimited' : Number(discussion), watch, grace, peerVote, subagents, liveTalk, apply: mode === 'solve' ? apply : 'approve', lead: draft.judge || lead !== 'judge' ? lead : 'auto', followUp: host.followUp ? host.followUp.id : undefined, attachments: draft.attachments || [] });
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
      placeholder: 'Describe what you want done, or ask a question…   (/ for skills)',
      oninput: (e) => { draft.prompt = e.target.value; persist(); e.target.style.height = 'auto'; e.target.style.height = Math.min(420, e.target.scrollHeight + 2) + 'px'; showSkills(e.target, (v) => { draft.prompt = v; persist(); }); },
      onkeydown: (e) => { if (skillKey(e)) return; if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); start(); } },
      onblur: () => setTimeout(closeSkills, 150),
      // A picture on the clipboard is attached; pasted text goes into the box as usual.
      onpaste: (e) => { const files = [...((e.clipboardData && e.clipboardData.files) || [])]; if (files.length) { e.preventDefault(); sendFiles(files); } },
    });

    const attached = draft.attachments || [];

    const fresh = (p) => ({ provider: p.id, model: p.defaultModel, effort: '' });
    const team = el('div', { class: 'row team' },
      draft.agents.map((e, i) => seatChip('seat:' + i, e, COLORS[i % COLORS.length], false, draft.agents.length > 1 ? () => { draft.agents.splice(i, 1); menu = null; persist(); render(); } : null)),
      el('div', { class: 'menuwrap' },
        el('button', { class: 'chip add', title: 'Add another agent', disabled: noTools, 'aria-haspopup': 'menu', 'aria-expanded': String(menu === 'add'), onclick: (e) => { e.stopPropagation(); menu = menu === 'add' ? null : 'add'; render(); } }, '+ Agent'),
        menu === 'add' ? el('div', { class: 'menu seatmenu', role: 'menu' }, host.providers.map((p) => el('button', { class: 'pick', role: 'menuitem', onclick: () => { draft.agents.push(fresh(p)); menu = null; persist(); render(); } },
          el('span', { class: 'tick' }), el('span', { class: 'pick-text' }, el('span', { text: p.label }), el('span', { class: 'muted small', text: p.verified ? 'Found on this machine' : 'Found on this machine, not tested with the real tool yet' }))))) : null),
      el('span', { class: 'sep' }),
      draft.judge
        ? seatChip('judge', draft.judge, 'cj', true, () => { draft.judge = null; menu = null; persist(); render(); })
        : el('button', { class: 'chip add', disabled: noTools, title: 'A judge asks you what the agents need to know, and picks the best result', onclick: () => { draft.judge = fresh(host.providers[0]); persist(); render(); } }, '+ Judge'));

    const found = host.providers.filter((p) => p.source !== '.arena.json');
    const untested = [...new Set(draft.agents.concat(draft.judge ? [draft.judge] : []).map((e) => provider(e.provider)).filter((p) => p && !p.verified).map((p) => p.label))];
    const field = (label, control, help) => el('label', { class: 'field' }, el('span', { class: 'field-label', text: label }), control, help ? el('span', { class: 'muted small', text: help }) : null);
    // Radio buttons are not put inside a label: a click on the question would pick the first answer.
    const group = (label, control, help) => el('div', { class: 'field' }, el('span', { class: 'field-label', text: label }), control, help ? el('span', { class: 'muted small', text: help }) : null);

    return el('div', { class: 'center' },
      el('header', { class: 'hero' },
        el('h1', { text: host.followUp ? 'What next?' : 'What should the agents work on?' }),
        el('p', { class: 'muted', text: 'Every agent works on its own: what one changes, the others and your files do not get. Your files change only when you apply a result.' })),

      el('section', { class: 'card promptcard', ondragover: (e) => { e.preventDefault(); }, ondrop: dropped },
        host.followUp ? el('div', { class: 'row followup' },
          el('span', { class: 'tag live', text: 'Continues' }),
          el('span', { class: 'muted small what', title: (host.followUp.attached || []).length ? 'Still attached from before: ' + host.followUp.attached.join(', ') : '', text: host.followUp.prompt + ((host.followUp.attached || []).length ? `  ·  📎 ${host.followUp.attached.length} from before` : '') }),
          el('button', { class: 'icon', title: 'Start a fresh task instead', 'aria-label': 'Start a fresh task instead', text: '×', onclick: () => vscode.postMessage({ type: 'newRun' }) })) : null,
        promptBox,
        attachChips(attached),
        el('div', { class: 'row promptbar' },
          attachMenu('attach', 'Attach'),
          team,
          el('span', { class: 'spacer' }),
          host.busy ? newTabButton() : null,
          settingsButton('How the agents work, what they may use, and what happens with the result'),
          el('button', { class: 'primary send', text: sending ? 'Starting…' : host.busy ? 'A run is in progress' : 'Start', title: 'Enter to start, Shift+Enter for a new line', disabled: !!sending || host.busy || noTools, onclick: start }))),

      noTools ? el('p', { class: 'error', text: 'No agent tool was found on this machine. Install Claude Code or Codex, then press "Look again".' }) : null,
      untested.length ? el('p', { class: 'muted small', text: `${untested.join(', ')}: set up from the tool's documentation and not yet tested with the real tool.` }) : null,

      optionsCard({ ask, discussion, watch, grace, peerVote, subagents, liveTalk, apply, writeup, branch },
        { judge: !!draft.judge, agents: draft.agents.length, solve: mode === 'solve', test: !!String(test || '').trim() },
        (key, v) => { draft[key === 'discussion' ? 'talkLength' : key] = v; persist(); render(); },
        'Options', 'You can change these at any time, also while the agents work.'),

      !settingsOpen ? null : el('section', { class: 'card settings' },
        settingsHead('Settings'),
        el('div', { class: 'grid2' },
          group('Should the agents change code?',
            radios('Should the agents change code', 'mode', mode, [['solve', 'Yes, each in its own copy'], ['discuss', 'No, only answer']], (v) => { draft.mode = v; persist(); render(); })),
          mode === 'solve' ? el('label', { class: 'field wide' }, el('span', { class: 'field-label', text: 'Check every result with a command (optional)' }),
            el('input', { type: 'text', value: test, 'aria-label': 'Command that checks a result', placeholder: 'for example: npm test', oninput: (e) => { draft.test = e.target.value; persist(); } }),
            el('span', { class: 'muted small', text: 'With one, every result is run and scored. Without one, the agents and the judge decide by reading.' })) : null,
          group('What may the agents use?',
            radios('What may the agents use', 'access', draft.access, [['full', 'Everything they normally can'], ['unchecked', 'Everything, no checks'], ['restricted', 'Only the files in their copy']], (v) => { draft.access = v; persist(); render(); }),
            draft.access === 'unchecked'
              ? 'Every command runs without a safety check, also outside the project: restarting a service, starting a server, deleting files. Claude runs as with --dangerously-skip-permissions; Codex runs this way on Everything already. Your project itself stays protected in their copies.'
              : 'Everything: the web and the tools you have connected to them. Claude\'s safety check still approves each command, and may refuse ones that reach outside the project.'),
          fold('advanced', 'Advanced', { class: 'advanced' },
            el('div', { class: 'grid2' },
              field('Combining the results into one',
                el('select', { 'aria-label': 'Combining the results into one', onchange: (e) => { draft.lead = e.target.value; persist(); render(); } },
                  el('option', { value: 'auto', text: draft.judge ? 'Let the judge decide' : 'Always, by the leading agent', selected: lead === 'auto' }),
                  draft.judge ? el('option', { value: 'best', text: 'Always, by the leading agent', selected: lead === 'best' }) : null,
                  draft.judge ? el('option', { value: 'judge', text: 'Always, by the judge', selected: lead === 'judge' }) : null,
                  named ? el('option', { value: named, text: `Always, by ${named}`, selected: lead === named }) : null),
                lead === 'auto' && draft.judge ? 'You can also just say it in the task: "combine them using Claude", "do not combine".' : ''),
              field('Rounds of changes before deciding',
                el('input', { type: 'number', min: 0, max: 10, value: rounds, 'aria-label': 'Rounds of changes before deciding', oninput: (e) => { draft.rounds = e.target.value; persist(); } })),
              el('div', { class: 'field wide' },
                el('span', { class: 'field-label', text: 'How strong a model each step gets' }),
                el('span', { class: 'muted small', text: anyAuto ? 'For agents on Auto. Each uses its own model of that strength.' : 'No agent is on Auto right now, so this has no effect.' }),
                el('div', { class: 'routing' }, (host.jobs || []).filter((j) => mode === 'solve' || j.id !== 'writeup').map((j) => el('label', { class: 'route' },
                  el('span', { text: j.label }),
                  el('select', { 'aria-label': 'Model strength for: ' + j.label, onchange: (e) => { draft.routing = Object.assign({}, draft.routing, { [j.id]: e.target.value }); persist(); } },
                    TIERS.map((t) => el('option', { value: t, text: t, selected: routing[j.id] === t }))))))))))),

      history(),

      el('footer', { class: 'foot muted small' },
        el('span', { text: found.length ? 'Agents found: ' + found.map((p) => p.label).join(', ') + '.' : '' }),
        host.unsupported.length ? el('span', { text: ` Cannot take part (no command line): ${host.unsupported.map((u) => u.label).join(', ')}.` }) : null,
        el('button', { class: 'link', text: 'Look again', onclick: () => vscode.postMessage({ type: 'rescan' }) }),
        el('button', { class: 'link', text: 'Config file', onclick: () => vscode.postMessage({ type: 'openConfig' }) })));
  }

  function when(t) {
    const d = new Date(t);
    const today = new Date().toDateString() === d.toDateString();
    return today ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString([], { day: 'numeric', month: 'short' });
  }

  /**
   * The settings that can be changed at any time, as radio buttons: on the start screen for the next
   * task, under a run for the rest of it and the next follow-up. `o` holds the values, `ctx` what the
   * run has (a judge, how many agents, solve mode, a test command), `set(key, value)` changes one.
   */
  /** A row of radio buttons drawn as pills. `choices` are [value, text] pairs. */
  function radios(label, name, current, choices, pick, off) {
    return el('div', { class: 'pills', role: 'radiogroup', 'aria-label': label },
      choices.map(([v, text]) => el('label', { class: 'pill' + (current === v ? ' on' : '') },
        el('input', { type: 'radio', name: 'opt-' + name, value: v, checked: current === v, disabled: !!off, onchange: () => pick(v) }),
        el('span', { text }))));
  }

  function optionsCard(o, ctx, set, title, note, close) {
    const many = ctx.agents > 1;
    const few = o.discussion !== 'unlimited' && Number(o.discussion) > 1 ? Number(o.discussion) : 3;
    const talk = o.discussion === 'unlimited' ? 'unlimited' : String(Number(o.discussion) > 1 ? few : Number(o.discussion));
    const groups = [
      ['liveTalk', 'Talk while working', o.liveTalk === false ? 'no' : 'yes', [['yes', 'Yes'], ['no', 'No']], !many && 'Needs two agents.',
        'The agents can talk to each other while they work, as colleagues in one room do: say what they found, ask, split the work, disagree. Messages reach a working agent at once. It costs little: a message is a few lines, not a turn.'],
      ['ask', 'Ask me questions', o.ask, [['always', 'When unclear'], ['start', 'Only at the start'], ['never', 'Never']], !ctx.judge && 'Needs a judge: the judge decides what is worth asking.',
        'The judge reads the task, and later the agents\' questions, and asks you only what the work depends on.'],
      ['discussion', 'Talk it over', talk, [['unlimited', 'As long as needed'], [String(few), `Up to ${few} each`], ['1', 'One each'], ['0', 'No']], !many && 'Needs two agents.',
        'After reviewing, the agents talk one at a time, each seeing everything said so far. Each message is one more turn.'],
      ['watch', 'Look at each other while working', o.watch, [['peers', 'Yes'], ['off', 'No']], !many && 'Needs two agents.',
        'Every few minutes one agent is shown what another is doing, and says so only when it is going off course. Each look is one more short turn.'],
      ctx.solve ? ['grace', 'Wait for a slow agent', String(o.grace || 0), [['0', 'Always'], ['1', 'As long again'], ['0.5', 'Half as long']], !many ? 'Needs two agents.' : !ctx.test && 'Needs a test command: without one every agent is waited for.',
        'Once one result passes every test, the others get that much more time than it took; whoever has not finished is left out. Faster, but in the benchmark it lost a task the full arena solved.'] : null,
      ['peerVote', 'Agents judge each other\'s results', o.peerVote === false ? 'no' : 'yes', [['yes', 'Yes'], ['no', 'No']], !many ? 'Needs two agents.' : ctx.solve && o.apply === 'manual' && 'Off when you pick the result yourself.',
        'At the end each agent ranks every result, its own included. Without a judge their ranking picks the winner; with one, the judge sees it and must say why if it picks another. One more turn per agent.'],
      o.access ? ['access', 'What the agents may use', o.access, [['full', 'Everything'], ['unchecked', 'Everything, no checks'], ['restricted', 'Their copy only']], false,
        'Everything: Claude\'s safety check approves each command, and may refuse ones that reach outside the project. No checks: every command runs, also outside the project (restarting a service, starting a server). From each agent\'s next step.'] : null,
      ['subagents', 'Subagents', o.subagents ? 'yes' : 'no', [['yes', 'Yes'], ['no', 'No']], false,
        'Yes: an agent may hand parts of its work to helpers on its own model. Several at once can use up a plan\'s limit in minutes.'],
      ctx.solve ? ['apply', 'When a result is picked', o.apply, [['approve', 'Ask me'], ['auto', 'Apply it'], ['manual', 'I pick']], false,
        'Ask me: you press Apply. Apply it: it goes into your project when the run ends; Undo takes it out. I pick: the judge does not pick, you choose.'] : null,
      ctx.solve ? ['writeup', 'Commit message and PR text', o.writeup === false ? 'no' : 'yes', [['yes', 'Yes'], ['no', 'No']], false, 'Text only. Nothing is pushed.'] : null,
      ctx.solve ? ['branch', 'Save the result on a new branch', o.branch === false ? 'no' : 'yes', [['yes', 'Yes'], ['no', 'No']], false, 'In a git project, when the run ends. Your files and current branch stay as they are.'] : null,
    ].filter(Boolean);
    const value = (key, v) => (key === 'discussion' ? (v === 'unlimited' ? v : Number(v)) : key === 'grace' ? Number(v) : ['peerVote', 'subagents', 'liveTalk', 'writeup', 'branch'].includes(key) ? v === 'yes' : v);
    return el('section', { class: 'card options' + (close ? ' docked' : '') },
      el('div', { class: 'row optionshead' }, el('h3', { text: title }), note ? el('span', { class: 'muted small', text: note }) : null,
        close ? el('span', { class: 'spacer' }) : null,
        close ? el('button', { class: 'icon', title: 'Hide the options', 'aria-label': 'Hide the options', text: '×', onclick: close }) : null),
      el('div', { class: 'optgrid' }, groups.map(([key, label, current, choices, off, tip]) => el('div', { class: 'opt' + (off ? ' off' : ''), title: off || tip },
        el('span', { class: 'opt-label', text: label }),
        radios(label, key, current, choices, (v) => set(key, value(key, v)), off)))));
  }

  /** One row per conversation: the task it began with, and how its last message stands. Every run of it is kept. */
  function history() {
    const runs = host.history || [];
    if (!runs.length) return null;
    const word = { done: 'Finished', failed: 'Could not finish', stopped: 'Stopped', running: 'Running' };
    return el('section', { class: 'recent' },
      el('h3', { class: 'sectiontitle', text: 'Recent' }),
      el('div', { class: 'history' }, runs.map((r) => el('div', { class: 'row' },
        el('button', { class: 'hist', title: r.last ? `${r.prompt}\n\nLast: ${r.last}` : r.prompt, onclick: () => vscode.postMessage({ type: 'openRun', id: r.id }) },
          r.status === 'running' ? el('span', { class: 'spinner' }) : el('span', { class: 'dot ' + (r.status === 'done' ? 'done' : r.status === 'failed' ? 'failed' : '') }),
          el('span', { class: 'what', text: r.prompt }),
          el('span', { class: 'muted small when', text: `${r.messages > 1 ? `${r.messages} messages · ` : ''}${word[r.status] || r.status} · ${when(r.startedAt)}` })),
        r.status !== 'running' ? el('button', { class: 'icon', title: r.messages > 1 ? 'Delete this conversation, every message of it' : 'Delete this run and its copies', 'aria-label': 'Delete conversation', text: '×', onclick: () => vscode.postMessage({ type: 'deleteConversation', id: r.id }) }) : null))));
  }

  /** The one place for settings and details: nothing of it is on the page until this is pressed. */
  /** Another Arena tab, for a task that runs beside this one. */
  function newTabButton() {
    return el('button', { class: 'secondary', text: '＋ New tab', title: 'Open another Agent Arena tab, to run another task side by side', onclick: () => vscode.postMessage({ type: 'newTab' }) });
  }

  function settingsButton(title) {
    return el('button', { class: 'secondary gear' + (settingsOpen ? ' on' : ''), title, 'aria-expanded': String(settingsOpen), onclick: () => { settingsOpen = !settingsOpen; render(); if (settingsOpen && host.state) window.scrollTo(0, 0); } }, '⚙ Settings');
  }

  function settingsHead(text) {
    return el('div', { class: 'row settingshead' }, el('h3', { text }), el('span', { class: 'spacer' }),
      el('button', { class: 'icon', title: 'Close', 'aria-label': 'Close settings', text: '×', onclick: () => { settingsOpen = false; render(); } }));
  }

  // ----------------------------------------------------------------- run

  const STEP = { setup: 'Getting ready', ask: 'Questions', propose: 'Working', test: 'Checking', review: 'Reviewing', discuss: 'Talking it over', summary: 'Summing up', plan: 'Deciding', merge: 'Combining', vote: 'Agreeing', rank: 'Judging each other', judge: 'Picking the best', writeup: 'Writing it up' };

  /** The steps so far, in plain words. Steps that were not needed are left out. */
  function stepper(state) {
    const icon = { done: '✓', failed: '!', running: '' };
    return el('ol', { class: 'steps' }, state.phases.filter((p) => p.status !== 'skipped').map((p) =>
      el('li', { class: 'step ' + p.status, title: p.note || '' },
        el('span', { class: 'bullet' }, p.status === 'running' ? el('span', { class: 'spinner' }) : icon[p.status]),
        el('span', { class: 'step-label', text: (STEP[p.name] || p.name) + (p.round > 1 && p.name !== 'ask' ? `, round ${p.round}` : '') }))));
  }

  /** One sentence for what is happening right now. */
  function nowLine(state) {
    if (state.pending) return 'Waiting for your answer below.';
    const p = [...state.phases].reverse().find((x) => x.status === 'running');
    if (!p) return 'Working…';
    const n = state.agents.filter((a) => a.role === 'contestant' && a.status !== 'failed').length;
    const who = state.agents.filter((a) => a.status === 'working').map((a) => a.label);
    return {
      setup: state.kind === 'talk' ? 'Getting the agents together…' : state.parent && p.round === 0 ? 'Getting your message to the judge…' : 'Making a private copy of the project for each agent…',
      ask: state.parent ? 'The judge is reading your message…' : 'The judge is checking whether anything needs asking first…',
      propose: n === 1 ? 'The agent is working on it…' : `${n} agents are working on it, each on its own…`,
      test: 'Checking each result…',
      review: 'The agents are reading each other\'s work…',
      discuss: who.length === 1 ? `${who[0]} has the floor…` : state.kind === 'talk' ? 'The agents are discussing it…' : 'The agents are talking it over, one at a time…',
      summary: 'The judge is summing up the discussion…',
      plan: 'The judge is deciding whether to combine the results…',
      merge: `${who.length === 1 ? who[0] + ' is' : 'The agents are'} combining the best parts into one result…`,
      vote: 'The others are checking the combined result…',
      judge: 'The judge is picking the best result…',
      writeup: 'Drafting the commit message and PR description…',
    }[p.name] || 'Working…';
  }

  /** A result in words: whose it is, never its internal id. */
  function shortOf(c) {
    return c.kind === 'merged' ? 'Combined' + (c.round > 1 ? ' ' + c.round : '') : labelOf(c.author);
  }
  function nameOf(c) {
    return c.kind === 'merged' ? `the combined result (written by ${labelOf(c.author)})` : `${labelOf(c.author)}'s result`;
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

  /** How each agent ranked the finished results, best first. */
  function rankingsView(state) {
    const rs = state.rankings || [];
    if (!rs.length) return null;
    const pick = state.peerPick;
    return fold('rankings', `How the agents judged each other (${rs.length})`, { class: 'rankings' },
      rs.map((r) => el('div', { class: 'ranking' },
        el('div', { class: 'row' }, el('strong', { text: labelOf(r.agentId) }), el('span', { class: 'muted small', text: r.order.join('  ›  ') })),
        r.why ? el('div', { class: 'muted small', text: r.why }) : null)),
      pick && Object.keys(pick.points).length ? el('div', { class: 'muted small', text: `Points: ${Object.entries(pick.points).sort((a, b) => b[1] - a[1]).map(([id, n]) => `${id} ${n}`).join(', ')}. ${pick.firsts} of ${pick.voters} ranked ${pick.winner} first.` }) : null);
  }

  function verdictCard(state) {
    const v = state.verdict;
    if (!v) {
      if (state.status === 'failed') return el('section', { class: 'card bad' }, el('h3', { text: 'This run could not finish' }), el('p', { text: state.error || '' }));
      if (state.status === 'stopped') return el('section', { class: 'card' }, el('h3', { text: 'Stopped' }), el('p', { class: 'muted', text: state.error || 'The run was stopped before there was a result.' }));
      return null;
    }
    const winner = state.candidates.find((c) => c.id === v.winner);
    const name = winner ? nameOf(winner) : v.winner;
    const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
    const headline = {
      judge: `The judge picked ${name}`,
      user: `You picked ${name}`,
      consensus: `Everyone agreed on ${name}`,
      scoreboard: `${cap(name)} scored best`,
      'peer-review': `Most agents preferred ${name}`,
      agents: `The agents judged ${name} best`,
      'only-candidate': `${cap(name)} is the only one that finished`,
    }[v.decidedBy] || `Picked: ${name}`;
    const changed = winner && winner.patchFile && winner.changedFiles.length;
    const facts = [
      winner && winner.test ? `${winner.test.passed} of ${winner.test.total} checks passed` : '',
      changed ? `${winner.changedFiles.length} file${winner.changedFiles.length === 1 ? '' : 's'} changed` : '',
      v.decidedBy === 'judge' && v.consensus ? 'the agents agreed too' : '',
      v.decidedBy === 'judge' && v.peerPick && v.peerPick === v.winner && !v.consensus ? 'the agents ranked it best too' : '',
      v.confidence !== undefined ? `confidence ${Math.round(v.confidence * 100)}%` : '',
    ].filter(Boolean);
    const act = (type) => () => vscode.postMessage({ type, candidateId: v.winner });
    // A question gets an answer, not a patch: show what the picked agent said.
    const answer = winner && winner.summary && (state.mode === 'discuss' || !changed);
    return el('section', { class: 'card verdict' },
      el('div', { class: 'row' }, el('span', { class: 'check', text: '✓' }), el('h2', { text: headline })),
      facts.length ? el('div', { class: 'muted small facts', text: facts.join(' · ') }) : null,
      prose(v.reasons),
      v.peerPick && v.peerPick !== v.winner ? el('div', { class: 'override' },
        el('h4', { text: `The agents chose ${nameOf(state.candidates.find((c) => c.id === v.peerPick) || { id: v.peerPick, author: v.peerPick, kind: 'proposal' })}; the judge did not` }),
        prose(v.overrides || 'The judge gave no reason for picking another.')) : null,
      rankingsView(state),
      answer ? el('div', { class: 'answer' }, el('h4', { text: 'The answer' }), prose(winner.summary)) : null,
      v.risks.length || v.followups.length ? el('div', { class: 'grid2' },
        v.risks.length ? el('div', {}, el('h4', { text: 'Things to watch' }), el('ul', {}, v.risks.map((r) => el('li', { text: r })))) : null,
        v.followups.length ? el('div', {}, el('h4', { text: 'Worth doing next' }), el('ul', {}, v.followups.map((r) => el('li', { text: r })))) : null) : null,
      changed || state.applied ? el('div', { class: 'row actions' },
        changed && !state.applied ? el('button', { class: 'primary', text: 'Apply to my project', onclick: act('apply') }) : null,
        state.applied ? el('span', { class: 'tag good', text: state.applied === v.winner ? 'In your project' : 'Another result is in your project' }) : null,
        state.applied === v.winner ? el('button', { class: 'secondary', text: 'Undo', title: 'Take these changes out of your project again', onclick: act('undo') }) : null,
        changed ? el('button', { class: 'secondary', text: 'See the changes', onclick: act('diff') }) : null) : null,
      state.branch ? el('div', { class: 'row branchline' },
        el('span', { class: 'small', text: 'Also saved on a new branch:' }),
        el('code', { class: 'branchname', text: state.branch.name }),
        el('button', { class: 'secondary tiny', text: 'Copy', onclick: () => vscode.postMessage({ type: 'copy', text: state.branch.name, what: 'Branch name' }) }),
        el('span', { class: 'muted small', text: state.branch.withUncommitted
          ? 'Its first commit holds what you had not committed when the run began, because the result builds on it. Your files and your current branch are unchanged.'
          : 'Your files and your current branch are unchanged.' })) : null,
      state.writeup ? fold('writeup', 'Commit message and PR description', { class: 'writeup' },
        [['Commit message', state.writeup.commit], ['Pull request title', state.writeup.title], ['Pull request description', state.writeup.body]].map(([what, text]) => el('div', { class: 'piece' },
          el('div', { class: 'row' }, el('h4', { text: what }), el('span', { class: 'spacer' }), el('button', { class: 'secondary', text: 'Copy', onclick: () => vscode.postMessage({ type: 'copy', text, what }) })),
          el('pre', { class: 'code', text }))),
        el('p', { class: 'muted small', text: `Written by ${labelOf(state.writeup.by)}${state.writeup.model ? ' with ' + state.writeup.model : ''}. ${state.branch ? 'The commit on the new branch carries this message. Nothing was pushed or opened.' : 'Text only: nothing was committed, pushed or opened.'}` })) : null);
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

  function discussion(state) {
    const plan = state.plan;
    if (!state.reviews.length && !state.votes.length && !state.clarifications.length && !plan) return null;
    return fold('d:talk', 'Reviews and votes', { class: 'card' }, [
      plan ? el('div', { class: 'block' }, el('h4', { text: 'Combining the results' }),
        el('div', {}, el('span', { class: 'tag ' + (plan.merge ? 'live' : ''), text: plan.merge ? `${labelOf(plan.lead)} combines them` : 'not needed' }), ' ' + plan.why)) : null,
      state.clarifications.length ? el('div', { class: 'block' }, el('h4', { text: 'Settled along the way' }),
        state.clarifications.map((c) => el('div', { class: 'vote' }, el('div', { class: 'q-text', text: c.question }), el('div', {}, el('span', { class: 'tag', text: c.by === 'user' ? 'you' : 'judge' }), ' ' + c.answer)))) : null,
      state.votes.length ? el('div', { class: 'block' }, el('h4', { text: 'Votes on the combined result' }),
        state.votes.map((v) => el('div', { class: 'vote' },
          el('div', { class: 'row' }, dot(v.agentId), el('strong', { text: labelOf(v.agentId) }), el('span', { class: 'tag ' + (v.approve ? 'good' : 'bad'), text: v.approve ? 'approved' : 'not approved' }), ),
          v.blocking.length ? el('ul', {}, v.blocking.map((b) => el('li', { text: b }))) : null,
          v.comments ? el('p', { text: v.comments }) : null))) : null,
      state.reviews.length ? el('div', { class: 'block' }, el('h4', { text: 'Reviews' }),
        state.reviews.map((r) => fold('review:' + r.agentId, el('span', {}, dot(r.agentId), ' ' + labelOf(r.agentId), r.best ? el('span', { class: 'muted small', text: `  would build on ${r.best}` }) : null), {}, prose(r.text)))) : null,
    ]);
  }

  // ---------------------------------------------------------------- lanes

  function laneItem(item) {
    if (item.kind === 'phase') return el('div', { class: 'item phase-mark', text: item.text });
    if (item.kind === 'text') return el('div', { class: 'item text' }, prose(item.text));
    if (item.kind === 'user') return el('div', { class: 'item user' }, el('span', { class: 'label', text: 'You' }), el('div', { text: item.text }));
    if (item.kind === 'judge') return el('div', { class: 'item user byjudge' }, el('span', { class: 'label', text: 'The judge, for you' }), el('div', { text: item.text }));
    if (item.kind === 'peer') return el('div', { class: 'item user byjudge' }, el('span', { class: 'label', text: `${labelOf(item.from)}, after looking at its work` }), el('div', { text: item.text }));
    if (item.kind === 'thinking') {
      // Long thinking is cut to a few lines; a click shows all of it.
      const long = item.text.length > 420 || item.text.split('\n').length > 6;
      const box = el('div', { class: 'item thinking' + (long ? ' clamp' : '') }, el('span', { class: 'label', text: 'Thinking' }), prose(item.text));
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

  function clock(t) {
    return new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  /** Tool calls are folded into one line per burst, as in a chat with an agent. */
  function addToLane(lane, item, agentId) {
    if (lane.feed) {
      if (item.kind === 'user' || item.kind === 'judge') {
        // A message to everyone arrives once per agent; the timeline shows it once.
        if (lane.lastUser && lane.lastUser.text === item.text && Math.abs(item.t - lane.lastUser.t) < 3000) return;
        lane.lastUser = item;
        lane.lastAgent = null;
        lane.body.append(laneItem(item));
        return;
      }
      if (lane.lastAgent !== agentId) {
        lane.lastAgent = agentId;
        const a = agentOf(agentId);
        lane.body.append(el('div', { class: 'speaker' }, a && a.role === 'judge' ? el('span', { class: 'swatch cj' }) : dot(agentId), el('strong', { text: labelOf(agentId) }), el('span', { class: 'muted small', text: clock(item.t) })));
      }
    }
    if (item.kind === 'tool' || item.kind === 'result') {
      let group = lane.body.lastElementChild;
      if (!group || !group.classList.contains('tools')) {
        group = el('details', { class: 'tools' }, el('summary', {}), el('div', { class: 'tool-list' }));
        group.dataset.n = '0';
        lane.body.append(group);
      }
      group.lastElementChild.append(el('div', { class: 'item ' + item.kind, text: item.text }));
      if (item.kind === 'tool') group.dataset.n = String(Number(group.dataset.n) + 1);
      const n = Number(group.dataset.n);
      group.firstElementChild.textContent = `${n} action${n === 1 ? '' : 's'} · ${item.text.split('\n')[0].slice(0, 90)}`;
      return;
    }
    lane.body.append(laneItem(item));
  }

  /** One line for "what is this agent doing right now". */
  function note(item) {
    // The last line a person would read: not a line of the JSON an agent ends its reply with.
    const lines = item.text.replace(/```[a-z]*/g, '').replace(/[#*`]/g, '').split('\n').map((l) => l.trim()).filter(Boolean);
    const line = lines.filter((l) => !/^[{}\[\]"]/.test(l)).pop() || (lines.length ? 'gave its reply' : '');
    const lead = { thinking: 'thinking: ', tool: 'running: ', result: '', error: '', info: '', phase: '', user: 'you: ', judge: 'judge: ', peer: '', text: '' }[item.kind] || '';
    return (lead + line).slice(0, 160);
  }

  function remember(agentId, items) {
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].kind === 'phase' || items[i].kind === 'user' || items[i].kind === 'judge' || items[i].kind === 'peer') continue;
      latest[agentId] = note(items[i]);
      return;
    }
  }

  function appendToLane(agentId, items) {
    remember(agentId, items);
    for (const node of app.querySelectorAll('[data-latest]')) if (node.dataset.latest === agentId) node.textContent = latest[agentId] || '';
    for (const lane of [lanes.get(agentId), lanes.get(FEED)]) {
      if (!lane) continue;
      const atBottom = lane.body.scrollHeight - lane.body.scrollTop - lane.body.clientHeight < 80;
      for (const item of items) addToLane(lane, item, agentId);
      while (lane.body.childElementCount > (lane.feed ? 1500 : 600)) lane.body.firstElementChild.remove();
      if (atBottom) lane.body.scrollTop = lane.body.scrollHeight;
    }
  }

  function laneHead(a, run) {
    const u = a.usage;
    const cost = costOf(u);
    const use = [u.turns ? `${u.turns} turn${u.turns === 1 ? '' : 's'}` : '', u.inputTokens || u.outputTokens ? `${tokens(u.inputTokens)} in · ${tokens(u.outputTokens)} out` : '', cost ? cost.text : ''].filter(Boolean).join(' · ');
    const state = { idle: 'waiting', working: a.activity || 'working', done: 'done', failed: a.activity || 'failed' }[a.status];
    return [
      el('div', { class: 'row' },
        a.role === 'judge' ? el('span', { class: 'swatch cj' }) : dot(a.id),
        el('strong', { text: a.label }),
        el('span', { class: 'spacer' }),
        el('span', { class: 'muted small', title: cost ? cost.title : '', text: use }),
        run ? liveModelChip(a, run) : null),
      el('div', { class: 'row lane-state ' + a.status },
        a.status === 'working' ? el('span', { class: 'spinner' }) : el('span', { class: 'dot ' + a.status }),
        el('span', { class: a.status === 'failed' ? 'error small' : 'muted small', text: a.status === 'idle' && a.activity ? a.activity : state }),
        a.using && a.status === 'working' ? el('span', { class: 'tag using', title: 'The model this seat is using for the current step', text: a.using }) : null),
    ];
  }

  function agentLane(a, state) {
    let lane = lanes.get(a.id);
    if (!lane) {
      lane = { head: el('div', { class: 'lane-head' }), body: el('div', { class: 'lane-body' }), root: null, keep: { bottom: true, top: 0 } };
      lane.root = el('div', { class: 'lane ' + (a.role === 'judge' ? 'cj' : colorOf(a.id)) }, lane.head, lane.body);
      lanes.set(a.id, lane);
      for (const item of transcripts[a.id] || []) addToLane(lane, item, a.id);
    }
    lane.head.replaceChildren(...laneHead(a, state));
    return lane;
  }

  function feedLane(state) {
    let lane = lanes.get(FEED);
    if (!lane) {
      lane = { head: el('div', { class: 'lane-head' }), body: el('div', { class: 'lane-body' }), root: null, feed: true, lastAgent: null, lastUser: null, keep: { bottom: true, top: 0 } };
      lane.root = el('div', { class: 'lane feed' }, lane.head, lane.body);
      lanes.set(FEED, lane);
      const all = [];
      for (const a of state.agents) for (const item of transcripts[a.id] || []) all.push({ id: a.id, item });
      all.sort((x, y) => x.item.t - y.item.t);
      for (const x of all.slice(-1500)) addToLane(lane, x.item, x.id);
    }
    const working = state.agents.filter((a) => a.status === 'working');
    lane.head.replaceChildren(el('div', { class: 'row' },
      el('strong', { text: 'Everything, in the order it happened' }),
      el('span', { class: 'spacer' }),
      el('span', { class: 'muted small', text: working.length ? `working now: ${working.map((a) => a.label).join(', ')}` : '' })));
    return lane;
  }

  function statusWords(a) {
    const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
    if (a.status === 'working') return cap(a.activity || 'working') + '…';
    if (a.status === 'failed') return 'Ran into a problem';
    if (a.status === 'done') return 'Finished';
    return a.activity ? cap(a.activity) : 'Waiting for its turn';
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
    const same = own && p.id === own.id;
    const cur = same ? (a.auto ? 'auto' : a.model || '') : null;
    const send = (model, effort) => { menu = null; liveTool.delete(a.id); render(); vscode.postMessage({ type: 'setModel', id: state.id, agent: a.id, provider: p.id, model, effort }); };
    const model = same ? p.models.find((m) => m.id === cur) : null;
    const efforts = !same || a.auto ? [] : ((model && model.efforts && model.efforts.length ? model.efforts : p.efforts) || []);
    const pick = (on, title, sub, onclick, disabled) => el('button', { class: 'pick' + (on ? ' on' : ''), role: 'menuitemradio', 'aria-checked': String(on), disabled, onclick },
      el('span', { class: 'tick', text: on ? '✓' : '' }),
      el('span', { class: 'pick-text' }, el('span', { text: title }), sub ? el('span', { class: 'muted small', text: sub }) : null));
    const who = a.role === 'judge' ? 'the judge' : 'this agent';
    const note = same
      ? (a.status === 'working' ? 'The step it is on now finishes on the model it started with. ' : '') + 'It keeps its conversation, and the next message in this conversation starts on the new model too.'
      : `${toolName(p)} takes this seat over from its next step${a.status === 'working' ? ' (the step running now finishes first)' : ''}, in the same folder. The conversation does not move between tools: ${toolName(p)} starts its own, with a handover of where ${own ? toolName(own) : 'the seat'} stood and its whole transcript to read.`;
    return el('div', { class: 'menuwrap livemodel' },
      el('button', {
        class: 'chip modelchip' + (open ? ' on' : ''), 'aria-haspopup': 'menu', 'aria-expanded': String(open),
        title: `Change the model or the tool ${who} uses, from its next step`,
        onclick: (e) => { e.stopPropagation(); menu = open ? null : key; render(); },
      }, el('span', { text: 'Model' }), el('span', { class: 'caret', text: '▾' })),
      open ? el('div', { class: 'menu seatmenu', role: 'menu', onclick: (e) => e.stopPropagation() },
        tools.length > 1 ? [
          el('div', { class: 'menu-label', text: a.role === 'judge' ? 'Who judges' : 'Agent' }),
          el('div', { class: 'picks-row' }, tools.map((x) => el('button', {
            class: 'seg' + (x.id === p.id ? ' on' : ''), 'aria-pressed': String(x.id === p.id), text: toolName(x),
            title: own && x.id === own.id ? 'The tool in this seat now' : `Put ${toolName(x)} in this seat: pick its model below`,
            onclick: () => { liveTool.set(a.id, x.id); render(); },
          }))),
        ] : null,
        el('div', { class: 'menu-label', text: same ? 'Model, from its next step' : `${toolName(p)}'s model` }),
        p.tiers ? pick(cur === 'auto', 'Auto', 'Picks a model for each step: strong for hard ones, cheaper for simple ones.', () => send('auto', '')) : null,
        p.models.map((m) => pick(cur === m.id, m.id ? m.label : 'Default', m.note || (m.id ? '' : 'the model and effort set in the tool'), () => send(m.id, ''), !!m.unusable)),
        efforts.length ? [
          el('div', { class: 'menu-label', text: 'How hard it thinks' }),
          el('div', { class: 'picks-row' }, [''].concat(efforts).map((x) => el('button', { class: 'seg' + ((a.effort || '') === x ? ' on' : ''), 'aria-pressed': String((a.effort || '') === x), text: x || 'default', onclick: () => send(cur, x) }))),
        ] : null,
        el('div', { class: 'muted small menu-note', text: note })) : null);
  }

  /** One agent as a row: who, what it is doing, what it has produced. A click shows what it thought and did. */
  function agentCard(a, state) {
    const lane = agentLane(a, state);
    const open = expanded.has(a.id);
    const mine = state.candidates.filter((c) => c.author === a.id && c.status !== 'building');
    const tagOf = (c) => el('span', {
      class: 'tag ' + (c.status === 'failed' ? 'bad' : c.test ? (c.test.passed === c.test.total ? 'good' : 'warn') : ''),
      text: (c.kind === 'merged' ? 'combined: ' : '') + (c.status === 'failed' ? 'no result' : c.test ? `${c.test.passed}/${c.test.total} checks` : state.mode === 'solve' ? `${c.changedFiles.length} file${c.changedFiles.length === 1 ? '' : 's'} changed` : 'answered'),
    });
    const head = el('button', {
      class: 'agenthead', 'aria-expanded': String(open), title: open ? 'Hide what it did' : 'Show what it thought and did',
      onclick: () => { open ? expanded.delete(a.id) : expanded.add(a.id); render(); },
    },
      el('span', { class: 'row' },
        a.role === 'judge' ? el('span', { class: 'swatch cj' }) : dot(a.id),
        el('strong', { text: a.label }),
        a.status === 'working' ? el('span', { class: 'spinner' }) : el('span', { class: 'dot ' + a.status }),
        el('span', { class: a.status === 'failed' ? 'error small' : 'muted small', text: statusWords(a) }),
        a.using && a.status === 'working' ? el('span', { class: 'tag using', title: 'The model it is using for this step', text: a.using }) : null,
        el('span', { class: 'spacer' }),
        mine.map(tagOf),
        el('span', { class: 'caret', text: open ? '▴' : '▾' })),
      a.status === 'failed'
        ? el('span', { class: 'error small detail', text: (a.activity || '').replace(/^.*? failed: /, '') })
        : open ? null : el('span', { class: 'latest muted small', 'data-latest': a.id, text: latest[a.id] || '' }));
    const chip = liveModelChip(a, state);
    return el('div', { class: 'agentcard ' + (a.role === 'judge' ? 'cj' : colorOf(a.id)) + (menu === 'livemodel:' + a.id ? ' menuopen' : '') },
      chip ? el('div', { class: 'cardtop' }, head, chip) : head, open ? lane.body : null);
  }

  function agentsSection(state) {
    const view = (id, label, hint) => el('button', { class: 'seg' + (laneView === id ? ' on' : ''), title: hint, 'aria-pressed': String(laneView === id), text: label, onclick: () => { laneView = id; persist(); render(); } });
    const allOpen = state.agents.every((a) => expanded.has(a.id));
    const bar = el('div', { class: 'row sectionbar' },
      el('h3', { class: 'sectiontitle', text: 'Agents' }),
      el('span', { class: 'spacer' }),
      laneView === 'list' ? el('button', { class: 'link', text: allOpen ? 'Hide all activity' : 'Show all activity', onclick: () => { for (const a of state.agents) allOpen ? expanded.delete(a.id) : expanded.add(a.id); render(); } }) : null,
      el('div', { class: 'segs', role: 'group', 'aria-label': 'How the agents are shown' },
        view('all', 'Side by side', 'Every agent in its own column'),
        view('list', 'List', 'One agent per row. Click one to see what it thought and did.'),
        view('feed', 'Timeline', 'Everything every agent thought, did and said, in the order it happened')));
    // Agents the judge did not call on for a follow-up are named in one line, not listed.
    const used = state.agents.filter((a) => !a.skipped);
    const unused = state.agents.filter((a) => a.skipped);
    // While the run goes on, one of them can be called in to talk with those who work: a message to it does that.
    const callIn = (a) => {
      sayTo = a.id;
      render();
      const box = document.querySelector('.saybox textarea');
      if (box) box.focus();
    };
    const canCall = state.status === 'running' && !(host.runOptions && host.runOptions.liveTalk === false);
    const rest = unused.length ? el('div', { class: 'row muted small unused' },
      el('span', { text: 'Not needed this time: ' + unused.map((a) => a.label).join(', ') + '.' }),
      canCall ? unused.map((a) => el('button', { class: 'link', text: `Call ${a.label} in to talk`, title: `Write to ${a.label}: it reads what the others have done and talks it through with them. It changes no files.`, onclick: () => callIn(a) })) : null) : null;
    if (laneView === 'list') return [bar, el('div', { class: 'agentlist' }, used.map((a) => agentCard(a, state))), rest];
    const grid = el('div', { class: 'lanes' + (laneView === 'all' ? '' : ' solo') });
    if (laneView === 'feed') grid.append(feedLane(state).root);
    else for (const a of used) { const lane = agentLane(a, state); lane.root.append(lane.body); grid.append(lane.root); }
    return [bar, grid, rest];
  }

  /**
   * Talk to the agents while they work. After the run, the same box asks a follow-up, or, with
   * Discuss on, has the agents talk about it with each other.
   */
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

  function sayBox(state) {
    const live = state.status === 'running';
    const talking = live && state.phases.some((p) => p.name === 'discuss' && p.status === 'running');
    const canTalk = !live && state.agents.filter((a) => a.role === 'contestant').length > 1;
    // Under a discussion the box carries the discussion on, unless you switch that off.
    const asTalk = canTalk && (sayTalk === null ? state.kind === 'talk' : sayTalk);
    // While the agents work, the judge is who you talk to: it is free, and it can see all of them.
    const judgeSeat = state.agents.find((a) => a.role === 'judge');
    if (sayTo !== null && sayTo !== 'all' && !agentOf(sayTo)) sayTo = null;
    const to = sayTo !== null ? sayTo : judgeSeat && !talking ? judgeSeat.id : 'all';
    // Once the run has ended, a follow-up starts new work: you may say who takes it.
    const contestants = state.agents.filter((a) => a.role === 'contestant');
    const followOptions = !live && !asTalk ? [
      judgeSeat ? ['auto', 'The judge decides'] : null,
      judgeSeat ? [judgeSeat.id, judgeSeat.label] : null,
      contestants.length > 1 ? ['all', 'Everyone'] : null,
      ...contestants.map((a) => [a.id, a.label]),
    ].filter(Boolean) : [];
    if (followTo !== null && !followOptions.some(([v]) => v === followTo)) followTo = null;
    const follow = followTo !== null ? followTo : followOptions.length ? followOptions[0][0] : 'auto';
    const send = () => {
      const text = sayText.trim();
      const files = sayAttachments;
      if (!text && !files.length) return;
      if (!live && host.busy) return flash('error', 'Another run is still going. Wait for it, or stop it, then send this.');
      sayText = '';
      sayAttachments = [];
      if (live) {
        vscode.postMessage({ type: 'say', text, to, attachments: files });
        chatOpen = true;
        chatJump = true;
        render();
      } else {
        // It goes out from here, to the same team, and stays in this conversation.
        vscode.postMessage({ type: 'continue', id: state.id, text: text || 'See what I attached.', attachments: files, talk: asTalk, to: asTalk || follow === 'auto' ? undefined : follow });
        sayTalk = null;
        render();
      }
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
    const wrapUp = () => {
      wrapAsked = state.id;
      vscode.postMessage({ type: 'wrapUp' });
      render();
    };
    const hasJudge = state.agents.some((a) => a.role === 'judge');
    const closing = talking && wrapAsked === state.id;
    const toAgent = agentOf(to);
    const answering = state.pending && (to === 'all' || (toAgent && toAgent.role === 'judge'));
    const hintText = answering
      ? 'The run waits for your answer to the judge\'s questions: what you send now is taken as that answer.'
      : talking && !(toAgent && toAgent.role === 'judge')
      ? 'It goes into their conversation: the next to speak reads it, and whoever you address answers next.'
      : toAgent && toAgent.role === 'judge'
        ? 'The judge answers right away; the agents keep working. It looks at what they are doing and puts to them what they need to hear.'
        : toAgent && toAgent.skipped
          ? (host.runOptions && host.runOptions.liveTalk === false
            ? `${toAgent.label} is not working in this run. Turn on ⚙ Options → Talk while working to call it in.`
            : `${toAgent.label} is not working in this run: this calls it in. It reads what the others have done so far and talks it through with them, changing no files.`)
        : toAgent
          ? `${toAgent.label} answers as soon as its current step ends.`
          : hasJudge ? 'Everyone reads it when their current step ends, and the judge answers you.' : 'They read it as soon as their current step ends, and each of them answers.';
    const hint = live
      ? el('div', { class: 'row muted small' },
        el('span', { text: hintText }),
        el('span', { class: 'spacer' }),
        talking ? (closing ? el('span', { text: 'Closing after the current message…' }) : el('button', { class: 'link', text: 'Wrap up the discussion', title: 'Whoever is speaking finishes, then the conversation ends', onclick: wrapUp })) : null)
      : el('div', { class: 'row muted small' },
        el('span', { text: asTalk
          ? `The agents talk about it with each other, one at a time${hasJudge ? ', and the judge sums it up' : ''}. No code is changed.`
          : followHint(state, follow, hasJudge) }),
        el('span', { class: 'spacer' }),
        asTalk ? null : el('button', { class: 'link', text: 'Change agents or models', title: 'Pick other agents, models or settings for this follow-up on the start screen. The conversation carries on.', onclick: elsewhere }));
    const box = el('textarea', {
      class: 'msg', rows: 1, value: sayText, 'aria-label': live ? 'Message to the agents' : 'Follow-up',
      placeholder: (live ? (talking ? 'Say something in their conversation…' : 'Message the agents…') : asTalk ? (state.kind === 'talk' ? 'Say something to them…' : 'What should they discuss?') : 'Ask a follow-up…') + '   (Enter to send, / for skills)',
      oninput: (e) => { sayText = e.target.value; grow(e.target); showSkills(e.target, (v) => { sayText = v; grow(e.target); }); },
      onkeydown: (e) => { if (skillKey(e)) return; if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } },
      onblur: () => setTimeout(closeSkills, 150),
      onpaste: (e) => { const files = [...((e.clipboardData && e.clipboardData.files) || [])]; if (files.length) { e.preventDefault(); sendFiles(files); } },
    });
    requestAnimationFrame(() => grow(box));
    return [
      el('section', { class: 'saybox inputbox', ondragover: (e) => { e.preventDefault(); }, ondrop: dropped },
        attachChips(sayAttachments),
        box,
        el('div', { class: 'inputfoot' },
          attachMenu('sayattach', ''),
          live && state.agents.length > 1 ? el('select', { class: 'ghost', 'aria-label': 'Send to', title: 'Who this message is for', onchange: (e) => { sayTo = e.target.value; render(); } },
            el('option', { value: 'all', text: 'To everyone', selected: to === 'all' }),
            state.agents.map((a) => el('option', { value: a.id, text: 'To ' + a.label + (a.skipped ? ' (calls it in to talk)' : ''), selected: to === a.id })))
            : followOptions.length > 1 ? el('select', { class: 'ghost', 'aria-label': 'Send the follow-up to', title: 'Who takes this follow-up', onchange: (e) => { followTo = e.target.value; render(); } },
              followOptions.map(([v, t]) => el('option', { value: v, text: t, selected: follow === v }))) : null,
          canTalk ? el('button', { class: 'ghost' + (asTalk ? ' on' : ''), 'aria-pressed': String(asTalk), 'aria-label': 'Discuss', text: '💬 Discuss',
            title: 'On: the agents talk about it with each other, one at a time, and nothing is changed. Off: a normal follow-up.',
            onclick: () => { sayTalk = !asTalk; render(); } }) : null,
          host.runOptions ? el('button', { class: 'ghost' + (optsOpen ? ' on' : ''), 'aria-expanded': String(optsOpen), 'aria-label': 'Options',
            title: optsOpen ? 'Hide the options' : 'Show the options: questions, talking it over, looking at each other, and the rest. They can be changed at any time.',
            onclick: () => { optsOpen = !optsOpen; render(); } }, '⚙ Options ', el('span', { class: 'caret', text: optsOpen ? '▾' : '▴' })) : null,
          el('span', { class: 'spacer' }),
          el('button', { class: 'sendbtn', title: 'Send (Enter)', 'aria-label': 'Send', onclick: send }, '↑'))),
      hint,
    ];
  }

  /** A message box grows with what is written in it, up to a limit, then scrolls. */
  function grow(box) {
    box.style.height = 'auto';
    box.style.height = Math.min(200, box.scrollHeight + 2) + 'px';
  }

  /** What happens to a follow-up sent to `follow`, in one line under the box. */
  function followHint(state, follow, hasJudge) {
    const a = agentOf(follow);
    if (follow === 'auto' || !follow) return hasJudge ? 'Stays in this conversation. The judge reads it first: it answers a question itself, or puts the agents to work.' : 'Stays in this conversation. The same agents work on it.';
    if (a && a.role === 'judge') return 'The judge answers it itself. If files have to change, it puts the agents to work.';
    if (follow === 'all') return hasJudge ? 'Every agent works on it, and the judge picks the result.' : 'Every agent works on it.';
    return a ? `Only ${a.label} works on it${hasJudge ? ', and the judge checks the result' : ''}.` : '';
  }

  /** An earlier exchange of the conversation: what you asked and what came of it. Click the outcome to open that run. */
  function exchangeView(x) {
    const open = () => vscode.postMessage({ type: 'openRun', id: x.id });
    return [
      el('div', { class: 'bubble you past' }, el('span', { class: 'label', text: 'You' }), prose(x.prompt),
        (x.attached || []).length ? el('div', { class: 'row attached' }, x.attached.map((n) => el('span', { class: 'attchip', text: '📎 ' + n }))) : null),
      el('div', { class: 'bubble them past', role: 'button', tabindex: 0, title: 'Open this part of the conversation', onclick: open, onkeydown: (e) => { if (e.key === 'Enter') open(); } },
        el('span', { class: 'label', text: x.kind === 'reply' ? x.by : x.kind === 'talk' ? 'Discussion' : x.kind === 'result' ? 'Result · ' + x.by : 'No result' }),
        x.facts ? el('div', { class: 'muted small', text: x.facts }) : null,
        prose(x.text)),
    ];
  }

  /**
   * A conversation between the agents, as one thread: what they said to each other, one at a time,
   * and what you said to them meanwhile. After the reviews of a run it is folded once the run has
   * ended; a discussion you started stays open. Your own opening and closing of it is kept.
   */
  function talkCard(state) {
    const talk = state.talk || [];
    const own = state.kind === 'talk';
    const live = state.status === 'running';
    const going = live && state.phases.some((p) => p.name === 'discuss' && p.status === 'running');
    if (!talk.length && !(own && going)) return null;
    const said = talk.filter((m) => m.from !== 'user').length;
    const end = state.talkEnd;
    const how = going ? ' so far' : !end ? '' : ' · ' + { settled: 'nobody had more to add', limit: 'it was stopped at the safety stop', user: 'you closed it', judge: 'the judge closed it' }[end.how];
    const title = own ? (going ? 'The agents are discussing' : 'The discussion') : going ? 'The agents are talking it over' : 'The agents talked it over';
    // Who has the floor: the agent whose turn it is, or the judge looking in between turns.
    const speaking = going ? state.agents.find((a) => a.role === 'contestant' && a.status === 'working') : null;
    const judging = going && !speaking ? state.agents.find((a) => a.role === 'judge' && a.status === 'working') : null;
    const thread = el('div', { class: 'talkthread', 'data-keep': 'talk' },
      talk.map((m) => m.from === 'user'
        ? el('div', { class: 'talkmsg you' },
          el('div', { class: 'row' }, el('strong', { text: 'You' }), el('span', { class: 'muted small', text: (!m.to || m.to === 'all' ? 'to everyone' : 'to ' + labelOf(m.to)) + ' · ' + clock(m.t) })),
          el('div', { text: m.text }))
        : el('div', { class: 'talkmsg ' + colorOf(m.from) },
          el('div', { class: 'row' }, dot(m.from), el('strong', { text: labelOf(m.from) }),
            m.to && m.to !== 'all' ? el('span', { class: 'muted small', text: 'to ' + labelOf(m.to) }) : null,
            el('span', { class: 'muted small', text: clock(m.t) }),
            m.done ? el('span', { class: 'tag', text: 'nothing more to add' }) : null),
          prose(m.text))),
      speaking ? el('div', { class: 'talkmsg typing ' + colorOf(speaking.id) },
        el('div', { class: 'row' }, dot(speaking.id), el('strong', { text: speaking.label }), el('span', { class: 'spinner' }), el('span', { class: 'muted small', text: 'is writing…' }))) : null,
      judging ? el('div', { class: 'row muted small typing' }, el('span', { class: 'spinner' }), el('span', { text: `${judging.label} is looking in on the conversation…` })) : null);
    const d = el('details', { class: 'card talk' + (own ? ' own' : '') },
      el('summary', {}, el('span', { text: title }), el('span', { class: 'muted small', text: `  ${said} message${said === 1 ? '' : 's'}${how}` })),
      end && end.why && !going ? el('div', { class: 'muted small talkwhy', text: end.why }) : null,
      thread);
    const byDefault = live || own;
    d.open = talkOpen === null ? byDefault : talkOpen;
    d.addEventListener('toggle', () => { if (d.open !== (talkOpen === null ? byDefault : talkOpen)) talkOpen = d.open; });
    // While they talk, the newest message stays in view.
    return d;
  }

  /**
   * With "look at each other" on: what the agents said about each other's work while it was in
   * progress, and what each said back. Open while they work, folded once the results are in.
   */
  function watchCard(state) {
    if (state.looks === undefined && !(state.watch || []).length) return null;
    const said = state.watch || [];
    const looks = state.looks || 0;
    const live = state.status === 'running';
    const going = live && state.phases.some((p) => p.name === 'propose' && p.status === 'running');
    const count = `${looks} look${looks === 1 ? '' : 's'}${going ? ' so far' : ''} · ${said.length ? `${said.length} remark${said.length === 1 ? '' : 's'}` : going ? 'nothing to remark on yet' : 'nothing to remark on'}`;
    const title = going ? 'The agents are looking at each other\'s work' : 'The agents looked at each other\'s work';
    if (!said.length) return el('div', { class: 'muted small routed', text: `${title}: ${count}.` });
    const back = (r) => {
      if (r.reply) return el('div', { class: 'talkmsg ' + colorOf(r.to) },
        el('div', { class: 'row' }, dot(r.to), el('strong', { text: labelOf(r.to) }), el('span', { class: 'muted small', text: 'answered' + (r.repliedAt ? ' · ' + clock(r.repliedAt) : '') })),
        prose(r.reply));
      const words = r.status === 'answered' ? (r.changed ? `${labelOf(r.to)} read it when its step ended, and changed its result for it.` : `${labelOf(r.to)} read it and went on.`)
        : r.status === 'missed' ? `${labelOf(r.to)}'s step ended before it read this.`
          : !live ? `The run ended before ${labelOf(r.to)} read it.`
            : r.status === 'handed' ? `${labelOf(r.to)} has this in front of it and reads it as soon as the command it is running ends.`
              : `${labelOf(r.to)} reads it when the step it is on ends.`;
      return el('div', { class: 'chatnote muted small' }, live && r.status === 'handed' ? el('span', { class: 'spinner' }) : null, el('span', { text: words }));
    };
    const d = el('details', { class: 'card talk' },
      el('summary', {}, el('span', { text: title }), el('span', { class: 'muted small', text: '  ' + count })),
      el('div', { class: 'talkthread' }, said.map((r) => [
        el('div', { class: 'talkmsg ' + colorOf(r.from) },
          el('div', { class: 'row' }, dot(r.from), el('strong', { text: labelOf(r.from) }), el('span', { class: 'muted small', text: 'to ' + labelOf(r.to) + ' · ' + clock(r.t) })),
          prose(r.text)),
        back(r),
      ]).flat()));
    d.open = watchOpen === null ? going : watchOpen;
    d.addEventListener('toggle', () => { if (d.open !== (watchOpen === null ? going : watchOpen)) watchOpen = d.open; });
    return d;
  }

  /**
   * With "talk while working" on: what the agents said to each other while they worked, as they
   * said it. Open while they work, folded once the results are in.
   */
  function liveChatCard(state) {
    const said = state.chat || [];
    const live = state.status === 'running';
    const going = live && state.phases.some((p) => p.name === 'propose' && p.status === 'running');
    if (!said.length) return going && host.runOptions && host.runOptions.liveTalk !== false && state.agents.filter((a) => a.role === 'contestant').length > 1 ? el('div', { class: 'muted small routed', text: 'The agents can talk to each other while they work. Nothing said yet.' }) : null;
    const title = going ? 'The agents are talking while they work' : 'What the agents said while they worked';
    const d = el('details', { class: 'card talk live' },
      el('summary', {}, el('span', { text: title }), el('span', { class: 'muted small', text: `  ${said.length} message${said.length === 1 ? '' : 's'}${going ? ' so far' : ''}` })),
      el('div', { class: 'talkthread', 'data-keep': 'livechat' }, said.map((m) => el('div', { class: 'talkmsg ' + (m.from === 'user' ? 'you' : colorOf(m.from)) },
        el('div', { class: 'row' }, m.from === 'user' ? null : dot(m.from), el('strong', { text: m.from === 'user' ? 'You' : labelOf(m.from) }),
          el('span', { class: 'muted small', text: (m.to === 'all' ? 'to everyone' : 'to ' + labelOf(m.to)) + ' · ' + clock(m.t) })),
        prose(m.text)))));
    d.open = liveChatOpen === null ? going : liveChatOpen;
    d.addEventListener('toggle', () => { if (d.open !== (liveChatOpen === null ? going : liveChatOpen)) liveChatOpen = d.open; });
    return d;
  }

  /** What came of a discussion you started: the judge's summary, and what to do with it. */
  function outcomeCard(state) {
    if (state.kind !== 'talk' || state.status === 'running') return null;
    const o = state.outcome;
    if (!o && !(state.talk || []).some((m) => m.from !== 'user')) return null;
    const act = o ? o.act : 'Carry out what you agreed on in the discussion.';
    const go = () => {
      if (host.busy) return flash('error', 'Another run is still going. Wait for it, or stop it, then try again.');
      vscode.postMessage({ type: 'continue', id: state.id, text: act, attachments: [], talk: false });
    };
    const more = () => {
      sayTalk = true;
      render();
      const box = document.querySelector('.saybox textarea');
      if (box) box.focus();
    };
    const list = (title, items) => (items && items.length ? el('div', { class: 'block' }, el('h4', { text: title }), el('ul', {}, items.map((x) => el('li', { text: x })))) : null);
    return el('section', { class: 'card verdict outcome' },
      el('h2', { text: o ? 'What came of it' : 'The discussion is over' }),
      el('div', { class: 'muted small', text: o ? 'Summed up by ' + labelOf(o.by) : 'There is no judge in this team, so nobody summed it up.' }),
      o ? prose(o.text) : null,
      o ? list('They agreed', o.agreed) : null,
      o ? list('Still open', o.open) : null,
      o && o.recommend ? el('div', { class: 'block' }, el('h4', { text: 'Recommended' }), el('div', { text: o.recommend })) : null,
      el('div', { class: 'row actions' },
        act ? el('button', { class: 'primary', text: 'Do what they agreed', title: 'Starts a normal run in this conversation with the instruction below', onclick: go }) : null,
        state.talkEnd && state.talkEnd.how === 'limit' ? el('button', { class: 'secondary', text: 'Let them go on', title: 'The discussion carries on from where it was stopped', onclick: () => {
          if (host.busy) return flash('error', 'Another run is still going. Wait for it, or stop it, then try again.');
          vscode.postMessage({ type: 'continue', id: state.id, text: 'Go on from where you stopped.', attachments: [], talk: true });
        } }) : null,
        el('button', { class: 'secondary', text: 'Keep talking', title: 'Say more to them: the discussion carries on', onclick: more })),
      act && o ? el('div', { class: 'muted small', text: 'The agents would be told: ' + act }) : null,
      !act ? el('div', { class: 'muted small', text: 'The judge found nothing that needs changing in the project.' }) : null);
  }

  /** Picking by hand: the run ended with nobody naming a winner, so every result is offered. */
  function pickCard(state) {
    if (state.verdict || state.reply || state.status !== 'done' || state.mode !== 'solve') return null;
    const ready = state.candidates.filter((c) => c.status === 'ready' && c.patchFile && c.changedFiles.length);
    if (!ready.length) return null;
    // The combined result first, then whoever passed the most checks.
    ready.sort((a, b) => (b.kind === 'merged') - (a.kind === 'merged') || ((b.test ? b.test.passed : 0) - (a.test ? a.test.passed : 0)));
    const act = (type, c) => () => vscode.postMessage({ type, candidateId: c.id });
    return el('section', { class: 'card verdict pick' },
      el('h2', { text: ready.length === 1 ? 'One result is ready' : `${ready.length} results are ready. Pick one.` }),
      el('p', { class: 'muted small', text: 'You chose to pick yourself, so nobody picked for you. Nothing is in your project yet.' }),
      ready.map((c) => el('div', { class: 'row pickrow ' + colorOf(c.author) },
        dot(c.author), el('strong', { text: shortOf(c) }),
        c.kind === 'merged' ? el('span', { class: 'muted small', text: `the best parts of each, written by ${labelOf(c.author)}` }) : null,
        c.test ? el('span', { class: 'tag ' + (c.test.passed === c.test.total ? 'good' : 'warn'), text: `${c.test.passed}/${c.test.total} checks passed` }) : null,
        el('span', { class: 'muted small', text: `${c.changedFiles.length} file${c.changedFiles.length === 1 ? '' : 's'} · +${c.insertions} −${c.deletions}` }),
        el('span', { class: 'spacer' }),
        el('button', { class: 'secondary', text: 'See the changes', onclick: act('diff', c) }),
        el('button', { class: 'primary', text: 'Use this one', title: 'Makes it the result of this run and applies it to your project (you are asked first)', onclick: act('choose', c) }))));
  }

  /** A follow-up the judge answered itself: the answer, as in a chat. */
  function replyCard(state) {
    if (!state.reply) return null;
    return el('div', { class: 'bubble them' },
      el('div', { class: 'row' }, el('span', { class: 'label', text: labelOf(state.reply.by) }), el('span', { class: 'spacer' }),
        el('button', { class: 'link', text: 'Copy', onclick: () => vscode.postMessage({ type: 'copy', text: state.reply.text, what: 'The answer' }) })),
      prose(state.reply.text));
  }

  /** What you said while the run was going, and the answers: the judge's at once, an agent's when its step ends. */
  function chat(state) {
    const all = state.notes || [];
    const mine = all.filter((n) => !n.via && !n.inTalk);
    if (!mine.length) return null;
    const live = state.status === 'running';
    const name = (id) => (id === 'all' ? 'everyone' : labelOf(id));
    const waits = (n) => (n.waiting || []).map((id) => {
      if (!live) return el('div', { class: 'chatnote muted small', text: `The run ended before ${labelOf(id)} answered.` });
      const a = agentOf(id);
      const now = a && /^(answering|reading what the agents)/.test(a.activity || '');
      // Handed over inside the step it is on: it reads it between two commands, and goes on working.
      const inside = (n.handed || []).includes(id);
      return el('div', { class: 'chatnote muted small' }, now ? el('span', { class: 'spinner' }) : null,
        el('span', { text: now ? `${labelOf(id)} is answering…`
          : inside ? `${labelOf(id)} has this in front of it and reads it as soon as the command it is running ends.`
            : a && a.status === 'working' ? `${labelOf(id)} answers as soon as its current step ends.` : `${labelOf(id)} is about to answer…` }));
    });
    const answer = (r) => r.auto ? el('div', { class: 'chatnote muted small', text: `${labelOf(r.by)} ${r.text}` }) : el('div', { class: 'bubble them' + (r.failed ? ' failed' : '') },
      el('div', { class: 'row' }, el('span', { class: 'label', text: labelOf(r.by) }), el('span', { class: 'spacer' }),
        r.failed ? null : el('button', { class: 'link', text: 'Copy', onclick: () => vscode.postMessage({ type: 'copy', text: r.text, what: 'The answer' }) })),
      r.failed ? el('div', { class: 'muted', text: r.text }) : prose(r.text));
    // Who still owes you an answer. It spins only while one is being written: an agent deep in a long
    // command may not read your message for a while, and a spinner then looks like nothing happens.
    const owing = [...new Set(all.filter((n) => !n.inTalk).flatMap((n) => n.waiting || []))];
    const writing = owing.filter((id) => /^(answering|reading what the agents)/.test((agentOf(id) || {}).activity || ''));
    const waitingFor = owing.filter((id) => !writing.includes(id));
    const head = el('div', { class: 'row chathead' },
      el('span', { class: 'sectiontitle', text: 'You and the team' }),
      el('span', { class: 'muted small', text: `${mine.length} message${mine.length === 1 ? '' : 's'}` }),
      live && writing.length ? el('span', { class: 'chatnote muted small' }, el('span', { class: 'spinner' }), el('span', { text: `${writing.map(labelOf).join(' and ')} ${writing.length === 1 ? 'is' : 'are'} answering…` })) : null,
      live && waitingFor.length ? el('span', { class: 'chatnote muted small', title: 'It reads your message between two of its commands, or when its step ends', text: `waiting for ${waitingFor.map(labelOf).join(' and ')} to read it` }) : null,
      el('span', { class: 'spacer' }),
      el('button', { class: 'link', 'aria-expanded': String(chatOpen), title: chatOpen ? 'Fold the conversation away to see more of the agents' : 'Show the conversation', text: chatOpen ? 'Hide' : 'Show', onclick: () => { chatOpen = !chatOpen; chatJump = true; render(); } }));
    if (!chatOpen) return el('section', { class: 'card chatbox folded' }, head);
    return el('section', { class: 'card chatbox' }, head, el('div', { class: 'chat', role: 'log', 'data-keep': 'chat', 'aria-label': 'Your conversation with the team' }, ...mine.map((n) => {
      const passed = all.filter((x) => x.about === n.id);
      const quiet = !n.answered && !(n.replies || []).length && !(n.waiting || []).length && !passed.length;
      return [
        el('div', { class: 'bubble you' }, el('span', { class: 'label', text: 'You, to ' + name(n.to) }), el('div', { class: 'said', text: n.text }),
          (n.attached || []).length ? el('div', { class: 'row attached' }, n.attached.map((a) => el('span', { class: 'attchip', title: a.where || 'in the message', text: '📎 ' + a.name }))) : null),
        // In the order it happened: the judge may answer, put things to the agents, and answer again once they have.
        [
          ...(n.replies || []).map((r) => ({ t: r.t, show: answer(r) })),
          ...passed.map((x) => ({ t: x.t, show: [
            el('div', { class: 'passed' }, el('span', { class: 'label', text: `${labelOf(x.via)} ${x.ask ? 'asked' : 'told'} ${name(x.to)}` }), el('div', { class: 'said', text: x.text }),
              x.inTalk ? el('div', { class: 'muted small', text: 'It went into their conversation.' }) : null),
            (x.replies || []).map(answer),
            waits(x),
          ] })),
        ].sort((a, b) => a.t - b.t).map((p) => p.show),
        n.did && n.did.wrapped ? el('div', { class: 'chatnote muted small', text: 'The judge is bringing the agents\' conversation to a close.' }) : null,
        n.did && n.did.stopped ? el('div', { class: 'chatnote muted small', text: 'The judge stopped the run, as you asked.' }) : null,
        n.answered ? el('div', { class: 'chatnote muted small', text: 'Taken as your answer to the judge\'s questions.' }) : null,
        waits(n),
        quiet ? el('div', { class: 'chatnote muted small', text: n.seenBy.length ? 'Read by ' + n.seenBy.map(labelOf).join(', ') + '.' : live ? 'Not read by anyone yet.' : 'The run ended before anyone read it.' }) : null,
      ];
    }).flat(4).filter(Boolean)));
  }

  /** How this run was set up, in a few lines. */
  function setupOf(state) {
    const rows = [
      ['What it is', state.kind === 'talk' ? 'A discussion: the agents talk, nothing is built' : state.mode === 'solve' ? 'The agents change code, each on its own' : 'The agents only answer'],
      state.looks !== undefined ? ['While they work', 'They look at each other, and speak up when one goes off course'] : null,
      ['Where they work', state.shared ? 'In the project folder itself, each one\'s changes kept apart' : 'Each in its own copy of the project'],
      state.mode === 'solve' && state.kind !== 'talk' ? ['Checked with', state.testCommand || 'no command; the agents and the judge decide by reading'] : null,
      ['Who', state.agents.map((a) => `${a.label}${a.using || a.model ? ` (${a.using || a.model})` : ''}`).join(', ')],
    ].filter(Boolean);
    return el('div', { class: 'kv' }, ...rows.flatMap(([k, v]) => [el('span', { class: 'muted', text: k }), el('span', { text: v })]));
  }

  function runView(state) {
    const live = state.status === 'running';
    const end = state.endedAt || Date.now();
    const pill = state.pending ? ['warn', 'Needs your answer'] : { done: ['good', 'Done'], failed: ['bad', 'Could not finish'], stopped: ['warn', 'Stopped'], running: ['live', 'Working'] }[state.status] || ['', state.status];
    const details = [
      scoreboard(state), candidates(state), discussion(state), modelsUsed(state),
      state.log.length ? fold('log', `Notes from the run (${state.log.length})`, { class: 'card' }, state.log.map((l) => el('div', { class: 'item ' + (l.level === 'info' ? 'info' : 'error'), text: l.text }))) : null,
    ].filter(Boolean);
    return [
      el('div', { class: 'row topbar' },
        el('button', { class: 'secondary', text: '← New task', title: live ? 'Start another task in a new tab: this run keeps going here' : 'Back to the start screen', onclick: () => vscode.postMessage({ type: 'newRun' }) }),
        el('span', { class: 'spacer' }),
        el('span', { class: 'tag big ' + pill[0] }, live && !state.pending ? el('span', { class: 'spinner' }) : null, pill[1]),
        el('span', { class: 'muted small', id: 'elapsed', text: duration(end - state.startedAt) }),
        newTabButton(),
        settingsButton('How this run was set up, and its details: scores, results, reviews, models, notes'),
        live ? el('button', { class: 'danger', text: stopping === state.id ? 'Stopping…' : 'Stop', disabled: stopping === state.id, title: stopping === state.id ? 'The agents are being stopped; their work so far is kept' : 'Stop the run. A follow-up carries on from where it was.', onclick: () => { stopping = state.id; render(); vscode.postMessage({ type: 'stop' }); } }) : null),
      settingsOpen ? el('section', { class: 'card settings rundetails' }, settingsHead('Settings and details of this run'), setupOf(state), details) : null,
      (host.thread || []).map(exchangeView),
      el('div', { class: 'bubble you' }, el('span', { class: 'label', text: 'You' }), prose(state.prompt.trim()),
        (state.attachments || []).length ? el('div', { class: 'row attached' }, state.attachments.map((a) => el('span', { class: 'attchip', title: a.where || 'in the task', text: '📎 ' + a.name }))) : null),
      live ? el('div', { class: 'now' }, el('div', { class: 'nowline', text: nowLine(state) }), stepper(state)) : null,
      liveChatCard(state),
      watchCard(state),
      talkCard(state),
      state.route && state.route.handle === 'one' && state.route.agent ? el('div', { class: 'muted small routed', text: state.route.by === 'user' ? `You gave this to ${labelOf(state.route.agent)} alone.` : `The judge gave this to ${labelOf(state.route.agent)} alone${state.route.why ? ': ' + state.route.why : '.'}` }) : null,
      agentsSection(state),
      // The conversation is shown in full, under the agents and right above where you write.
      chat(state),
      // The result is the newest thing in the conversation: last, right above the message box.
      el('div', { class: 'result' }, replyCard(state), pickCard(state), verdictCard(state), outcomeCard(state)),
      // Docked: the judge's questions and the message box are in view wherever the page is scrolled.
      // While the judge asks, its questions take the message box's place, as a dialog.
      el('div', { class: 'dock' }, state.pending ? questionCard(state) : [
        optsOpen && host.runOptions ? optionsCard(host.runOptions,
          { judge: state.agents.some((a) => a.role === 'judge'), agents: state.agents.filter((a) => a.role === 'contestant').length, solve: state.mode === 'solve', test: !!state.testCommand },
          (key, v) => { host.runOptions = Object.assign({}, host.runOptions, { [key]: v }); render(); vscode.postMessage({ type: 'options', id: state.id, options: { [key]: v } }); },
          'Options', live ? 'Changes count for the rest of this run, and for what you send next.' : 'For what you send next.',
          () => { optsOpen = false; render(); }) : null,
        sayBox(state),
      ]),
    ];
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
    // At the bottom of the page, where the conversation ends: stay there as it grows.
    const follow = chatJump || (page && page.scrollHeight - page.scrollTop - page.clientHeight < 60);
    const active = document.activeElement;
    const focusKey = active && active.getAttribute ? active.getAttribute('aria-label') : null;
    const caret = active && typeof active.selectionStart === 'number' ? active.selectionStart : null;
    for (const lane of lanes.values()) {
      if (lane.body.isConnected) lane.keep = { bottom: lane.body.scrollHeight - lane.body.scrollTop - lane.body.clientHeight < 80, top: lane.body.scrollTop };
    }
    // Boxes that scroll on their own (the conversation with the team, the agents' talk) keep their
    // place across a re-render, and stay at the newest message when they were there.
    const keep = {};
    for (const n of app.querySelectorAll('[data-keep]')) keep[n.dataset.keep] = { bottom: n.scrollHeight - n.scrollTop - n.clientHeight < 40, top: n.scrollTop };
    const jump = chatJump;
    chatJump = false;
    const body = host.state ? runView(host.state) : [composer()];
    const chatting = host.state && chatOpen && (host.state.notes || []).some((n) => !n.via && !n.inTalk);
    app.className = host.state ? 'run' + (laneView === 'all' ? ' wide' : '') + (chatting ? ' chatting' : '') : 'compose';
    app.replaceChildren(...[notice ? el('div', { class: 'notice ' + notice.level, role: 'status', text: notice.text }) : null, ...body].flat(3).filter(Boolean));
    // Taking a lane out of the page and putting it back resets its scroll; put it where it was.
    for (const lane of lanes.values()) {
      if (lane.body.isConnected) lane.body.scrollTop = lane.keep.bottom ? lane.body.scrollHeight : lane.keep.top;
    }
    for (const n of app.querySelectorAll('[data-keep]')) {
      const k = keep[n.dataset.keep];
      n.scrollTop = !k || k.bottom || jump ? n.scrollHeight : k.top;
    }
    if (page) page.scrollTop = follow && host.state ? page.scrollHeight : scroll;
    // A re-render must not take the keyboard away from the field being typed in.
    if (focusKey) {
      const again = [...app.querySelectorAll('[aria-label]')].find((n) => n.getAttribute('aria-label') === focusKey && n.tagName === active.tagName && n.value === active.value);
      if (again) {
        again.focus();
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

  document.addEventListener('click', () => { if (menu) { menu = null; render(); } });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && menu) { menu = null; render(); } });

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
        transcripts = m.transcripts || {};
        for (const k of Object.keys(latest)) delete latest[k];
        for (const [id, items] of Object.entries(transcripts)) remember(id, items);
        showAllCases = false;
        expanded.clear();
        menu = null;
        sayText = '';
        sayTo = null;
        followTo = null;
        settingsOpen = false;
        chatOpen = true;
        sayAttachments = [];
        sayTalk = null;
        talkOpen = null;
        watchOpen = null;
      }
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
        appendToLane(id, items);
      }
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
  }, 1000);

  vscode.postMessage({ type: 'ready' });
})();
