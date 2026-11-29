'use strict';

/*
 * MoneyFly v0.1.0 —— 一行文字就是一笔账
 *
 * 设计上认三件事：
 *   1. 记账的痛点不是算账，是"懒得开表格"——所以入口是一根输入框：金额和项目打完，
 *      点一下确认，一行落进月度账本。
 *   2. 账本是纯文本，卸了插件照样能读——格式还是 `- 日期  项目  ¥金额`，只在行尾
 *      多一个 `#分类`，老行一个都不改。
 *   3. 分类是"自己选的"，不是关键词猜的。点一下 chip 就行；没标签的老行按「未分类」算。
 */

const {
  Plugin, ItemView, Modal, Notice, Setting, PluginSettingTab, MarkdownRenderChild,
  Platform, moment, normalizePath, setIcon
} = require('obsidian');

const VIEW_TYPE = 'moneyfly-panel';
const PROTOCOL = 'moneyfly';

const DEFAULT_CATEGORIES = ['餐饮', '购物', '学习', '游戏', '订阅', '通讯', '其他'];

const DEFAULT_SETTINGS = {
  ledgerFolder: '记录/账本',
  monthFormat: 'YYYY-MM',
  currency: '¥',
  categories: DEFAULT_CATEGORIES.slice(),
  catPrefix: '#',
  recentCount: 8,
  uiTab: 'record',   // record | flow | stats
  editorDay: null,   // 记页选中的日期，空就是今天
  lastCat: '餐饮',   // 上次选的分类，打开时默认选中
  recentItems: [],   // 最近用过的项目名
  reportMonth: null, // 账页停在哪个月（'YYYY-MM'）
  reportDay: null    // 账页展开的那一天
};

/* ---------------- 纯函数 ---------------- */

const pad2 = (n) => String(n).padStart(2, '0');
const todayKey = () => moment().format('YYYY-MM-DD');
const monthOf = (day) => String(day == null ? '' : day).slice(0, 7);
const isDayKey = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const isMonthKey = (v) => /^\d{4}-\d{2}$/.test(String(v || ''));

const WD = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const MONTH_NAMES = ['一月', '二月', '三月', '四月', '五月', '六月',
  '七月', '八月', '九月', '十月', '十一月', '十二月'];

/* 一行账：- 2026-11-29  一点点  ¥12.90  #餐饮
 * 金额允许 ¥30.00+¥6.00 这种多段；分类可省（老行就没有）。 */
const LEDGER_RE = /^(\s*)-\s*(\d{4}-\d{2}-\d{2})\s+(\S.*?)\s+([¥￥])\s*([\d.]+(?:\s*\+\s*[¥￥]?\s*[\d.]+)*)\s*(?:[#＃]([^\s#]+))?\s*$/;

/** 分类名：去 #、去空白、限长 */
function normalizeCategoryName(v) {
  let s = String(v == null ? '' : v).trim().replace(/^[#＃]+/, '');
  s = s.replace(/\s+/g, '');
  return s.slice(0, 12);
}

/** 分类清单：去空、去重，坏了回默认 */
function normCategories(list) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const c = normalizeCategoryName(raw);
    if (c && out.indexOf(c) === -1) out.push(c);
  }
  return out.length ? out : DEFAULT_CATEGORIES.slice();
}

/** ¥30.00+¥6.00 → 36 */
function sumAmounts(s) {
  const parts = String(s == null ? '' : s)
    .split('+')
    .map((x) => {
      const t = String(x).replace(/[¥￥\s]/g, '');
      return t === '' ? NaN : Number(t);
    })
    .filter((n) => Number.isFinite(n));
  if (!parts.length) return null;
  return parts.reduce((a, b) => a + b, 0);
}

/** 拆一行账，不是账行就 null */
function parseLedgerLine(line) {
  const m = LEDGER_RE.exec(String(line == null ? '' : line));
  if (!m) return null;
  const amount = sumAmounts(m[5]);
  if (amount == null) return null;
  return {
    date: m[2],
    item: m[3].trim(),
    amount,
    amountText: m[4] + m[5].replace(/\s+/g, ''),
    cat: m[6] ? normalizeCategoryName(m[6]) : '',
    raw: line,
    indent: m[1] || ''
  };
}

/** 整份月账本 → 条目数组（跳过表头、空行、说明） */
function parseLedgerContent(content) {
  const out = [];
  for (const line of String(content == null ? '' : content).split('\n')) {
    const e = parseLedgerLine(line);
    if (e) out.push(e);
  }
  return out;
}

function fmtMoney(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '0.00';
  return v.toFixed(2);
}

/** 金额显示：¥12.90 */
function moneyLabel(n, currency) {
  return `${currency == null ? '¥' : currency}${fmtMoney(n)}`;
}

/** 短一点的金额：¥1.2万 / ¥1299 / ¥12.9 */
function fmtMoneyShort(n, currency) {
  const v = Number(n) || 0;
  const c = currency == null ? '¥' : currency;
  if (v >= 10000) return `${c}${(v / 10000).toFixed(1)}万`;
  if (v >= 1000) return `${c}${Math.round(v)}`;
  return `${c}${Number.isInteger(v) ? v : v.toFixed(1)}`;
}

/** 新行标准形 */
function ledgerLine(e, opts) {
  const o = opts || {};
  const cat = normalizeCategoryName(e.cat);
  const item = String(e.item == null ? '' : e.item).trim().replace(/\s+/g, ' ');
  const cur = o.currency == null ? '¥' : o.currency;
  const prefix = o.catPrefix == null ? '#' : o.catPrefix;
  return `- ${e.date}  ${item}  ${cur}${fmtMoney(e.amount)}${cat ? `  ${prefix}${cat}` : ''}`;
}

/** 只动行尾的分类标签，中间的原文一个字不碰 */
function setLineCategory(raw, cat, prefix) {
  const base = String(raw == null ? '' : raw).replace(/\s*(?:[#＃][^\s#]+)\s*$/, '').replace(/\s+$/, '');
  const c = normalizeCategoryName(cat);
  return c ? `${base}  ${prefix == null ? '#' : prefix}${c}` : base;
}

/** 按日期有序插入；同一天接在当天末尾；文件里没账行就追加到末尾 */
function insertLedgerLine(content, line, date) {
  const lines = String(content == null ? '' : content).split('\n');
  let firstLedger = -1;
  let lastBefore = -1;
  for (let i = 0; i < lines.length; i++) {
    const p = parseLedgerLine(lines[i]);
    if (!p) continue;
    if (firstLedger === -1) firstLedger = i;
    if (p.date <= date) lastBefore = i;
  }
  if (lastBefore >= 0) {
    lines.splice(lastBefore + 1, 0, line);
  } else if (firstLedger >= 0) {
    lines.splice(firstLedger, 0, line);
  } else {
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    lines.push(line);
    lines.push('');
  }
  return lines.join('\n');
}

/** 删掉一模一样的那一行；找不到就 null */
function removeLedgerLine(content, raw) {
  const lines = String(content == null ? '' : content).split('\n');
  const i = lines.indexOf(raw);
  if (i === -1) return null;
  lines.splice(i, 1);
  return lines.join('\n');
}

/** 把某一行换成新的一行；找不到就 null */
function replaceLedgerLine(content, raw, next) {
  const lines = String(content == null ? '' : content).split('\n');
  const i = lines.indexOf(raw);
  if (i === -1) return null;
  lines[i] = next;
  return lines.join('\n');
}

/* ---------------- 快速输入 ---------------- */

/**
 * 「金额 + 项目」一起打：12.9 一点点 / 一点点 12.9 / ¥12.9 一点点 / 12.9元 一点点
 * 行尾 #分类 会被剥出来。
 */
/** 输入行开头的日期：今天 / 昨天 / 前天 / 11-28 / 11/28 / 11.28 / 11月28日 / 2026-11-28 */
function parseDatePrefix(text) {
  const s = String(text == null ? '' : text);
  const today = todayKey();

  const rel = /^(今天|昨天|前天)(?:\s+|$)/.exec(s);
  if (rel) {
    const delta = rel[1] === '昨天' ? -1 : rel[1] === '前天' ? -2 : 0;
    return { day: shiftDay(today, delta), rest: s.slice(rel[0].length).trim() };
  }

  const full = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:\s+|$)/.exec(s);
  if (full) {
    const day = `${full[1]}-${pad2(Number(full[2]))}-${pad2(Number(full[3]))}`;
    return checkDay(day, s.slice(full[0].length).trim());
  }

  const cn = /^(\d{1,2})月(\d{1,2})日?(?:\s+|$)/.exec(s);
  if (cn) {
    const day = `${today.slice(0, 4)}-${pad2(Number(cn[1]))}-${pad2(Number(cn[2]))}`;
    return checkDay(day, s.slice(cn[0].length).trim());
  }

  const md = /^(\d{1,2})[-/](\d{1,2})(?:\s+|$)/.exec(s);
  if (md) {
    const day = `${today.slice(0, 4)}-${pad2(Number(md[1]))}-${pad2(Number(md[2]))}`;
    return checkDay(day, s.slice(md[0].length).trim());
  }
  return null;
}

function checkDay(day, rest) {
  const d = new Date(`${day}T00:00:00`);
  if (Number.isNaN(d.getTime())) return { err: '日期不对' };
  // 把 2 月 31 号这种滚到下个月的情况挡掉
  if (moment(d).format('YYYY-MM-DD') !== day) return { err: '日期不对' };
  if (day > todayKey()) return { err: '还没到那天' };
  return { day, rest };
}

function parseQuickEntry(text, categories) {
  const raw = String(text == null ? '' : text).trim();
  if (!raw) return { ok: false, err: '写点什么' };

  let body = raw;
  let cat = '';
  const tagM = /[#＃]\s*([^\s#]+)\s*$/.exec(body);
  if (tagM) {
    cat = normalizeCategoryName(tagM[1]);
    body = body.slice(0, tagM.index).trim();
  }

  const dp = parseDatePrefix(body);
  if (dp && dp.err) return { ok: false, err: dp.err };
  const day = dp ? dp.day : '';
  if (dp) body = dp.rest;
  if (!body) return { ok: false, err: '金额呢' };

  const tokens = body.split(/\s+/).filter(Boolean);
  const numOf = (txt) => {
    const t = String(txt).replace(/,/g, '');
    const v = Number(t.replace(',', '.'));
    return Number.isFinite(v) ? v : NaN;
  };

  /* 1. 先找「独立成一个词」的金额：10 孤独摇滚2 / 孤独摇滚2 10 都认 */
  const hits = [];
  tokens.forEach((tok, i) => {
    const m = /^([¥￥]?)(\d+(?:[.,]\d+)?)(元|块)?$/.exec(tok);
    if (m) hits.push({ i, tok, num: m[2], marked: /^[¥￥]/.test(tok) || /(元|块)$/.test(tok) });
  });

  let amount = NaN;
  let item = '';
  if (hits.length) {
    const pick = hits.find((h) => h.marked) || hits[0];
    amount = numOf(pick.num);
    item = tokens.filter((_, j) => j !== pick.i).join(' ');
  } else {
    /* 2. 没有独立词：认带 ¥/元/块 的，或者贴着开头/空白的第一个数字（12.9一点点） */
    const re = /([¥￥]?)\s*(\d+(?:[.,]\d+)?)\s*(?:元|块)?/g;
    let m;
    let chosen = null;
    while ((m = re.exec(body))) {
      const before = body.slice(0, m.index);
      const marked = /[¥￥]/.test(m[0]) || /(元|块)\s*$/.test(m[0]);
      const atStart = m.index === 0;
      const afterSpace = /\s$/.test(before);
      if (marked || atStart || afterSpace) { chosen = m; break; }
    }
    if (!chosen) return { ok: false, err: '金额呢' };
    amount = numOf(chosen[2]);
    item = `${body.slice(0, chosen.index)} ${body.slice(chosen.index + chosen[0].length)}`
      .trim().replace(/\s+/g, ' ');
  }

  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, err: '金额不对' };
  if (amount > 100000) return { ok: false, err: '金额太大了' };
  item = item.trim().replace(/\s+/g, ' ');
  if (!item) return { ok: false, err: '项目写一个' };

  if (cat && Array.isArray(categories) && categories.length && categories.indexOf(cat) === -1) {
    return { ok: true, amount, item, cat, day, catIsNew: true };
  }
  return { ok: true, amount, item, cat, day };
}

/* ---------------- 日期 ---------------- */

function weekdayOf(day) {
  const d = new Date(`${day}T00:00:00`);
  return Number.isNaN(d.getTime()) ? '' : WD[d.getDay()];
}

/** 11月29日 周日（今天/昨天会给个前缀） */
function dayLabel(day, today) {
  const t = today || todayKey();
  const base = `${Number(day.slice(5, 7))}月${Number(day.slice(8, 10))}日`;
  const wd = weekdayOf(day);
  if (day === t) return `今天 · ${base} ${wd}`;
  const y = new Date(`${t}T00:00:00`);
  y.setDate(y.getDate() - 1);
  const yKey = moment(y).format('YYYY-MM-DD');
  if (day === yKey) return `昨天 · ${base} ${wd}`;
  return `${base} ${wd}`;
}

function monthLabel(key) {
  const y = String(key).slice(0, 4);
  const mo = Number(String(key).slice(5, 7));
  return `${y} 年 ${MONTH_NAMES[mo - 1] || `${mo}月`}`;
}

function shiftDay(day, delta) {
  const d = new Date(`${day}T00:00:00`);
  d.setDate(d.getDate() + (Number(delta) || 0));
  return moment(d).format('YYYY-MM-DD');
}

function shiftMonth(key, delta) {
  const y = Number(String(key).slice(0, 4));
  const mo = Number(String(key).slice(5, 7));
  const d = new Date(y, mo - 1 + (Number(delta) || 0), 1);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}

/** 这个月每一天的 key，从 1 号到月末 */
function monthDays(key) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(key || ''));
  if (!m) return [];
  const total = new Date(Number(m[1]), Number(m[2]), 0).getDate();
  const out = [];
  for (let d = 1; d <= total; d++) out.push(`${m[1]}-${m[2]}-${pad2(d)}`);
  return out;
}

/* ---------------- 统计 ---------------- */

function dayTotals(entries) {
  const list = Array.isArray(entries) ? entries : [];
  let total = 0;
  for (const e of list) total += Number(e.amount) || 0;
  return { total, count: list.length };
}

function monthStats(entries, month) {
  const list = (Array.isArray(entries) ? entries : [])
    .filter((e) => !month || monthOf(e.date) === month);
  const byCat = new Map();
  const byDay = new Map();
  let total = 0;
  for (const e of list) {
    const amt = Number(e.amount) || 0;
    total += amt;
    const cat = e.cat || '未分类';
    const c = byCat.get(cat) || { cat, sum: 0, count: 0 };
    c.sum += amt;
    c.count += 1;
    byCat.set(cat, c);
    byDay.set(e.date, (byDay.get(e.date) || 0) + amt);
  }
  const cats = [...byCat.values()].sort((a, b) => b.sum - a.sum);
  const days = [...byDay.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([day, sum]) => ({ day, sum }));
  const activeDays = days.length;
  return {
    total,
    count: list.length,
    cats,
    days,
    activeDays,
    avg: activeDays ? total / activeDays : 0
  };
}

/** 超过 max 个分类时，尾巴并成「其他」 */
function topParts(cats, max) {
  const n = max == null ? 6 : max;
  const list = (Array.isArray(cats) ? cats : []).slice().sort((a, b) => b.sum - a.sum);
  if (list.length <= n) return list;
  const rest = list.slice(n - 1);
  const restSum = rest.reduce((a, x) => a + x.sum, 0);
  const restCount = rest.reduce((a, x) => a + x.count, 0);
  const head = list.slice(0, n - 1).filter((x) => x.cat !== '其他');
  const exist = head.find((x) => x.cat === '其他');
  if (exist) {
    exist.sum += restSum;
    exist.count += restCount;
    return head;
  }
  return head.concat([{ cat: '其他', sum: restSum, count: restCount, merged: true }]);
}

function pctOf(part, whole) {
  const w = Number(whole) || 0;
  if (!w) return 0;
  return (Number(part) || 0) / w;
}

function fmtPct(v) {
  const p = (Number(v) || 0) * 100;
  if (p > 0 && p < 1) return '<1%';
  return `${Math.round(p)}%`;
}

/* ---------------- 上色：同一分类永远同一个颜色 ---------------- */

const PALETTE = [
  '#3b82f6', '#6366f1', '#8b5cf6', '#14b8a6', '#f59e0b', '#ef4444',
  '#0ea5e9', '#f97316', '#22d3ee', '#7c3aed', '#84cc16', '#e11d48'
];

function colorForCategory(cat) {
  const t = normalizeCategoryName(cat);
  if (!t || t === '未分类') return '#94a3b8';
  let h = 0;
  for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

function escapeXml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ---------------- 视图指纹 ---------------- */

function statusKey(status, extra) {
  const s = status || {};
  const e = extra || {};
  return [
    e.tab || '',
    e.day || '',
    e.month || '',
    e.reportDay || '',
    e.cat || '',
    e.cats || '',
    e.undo == null ? '' : e.undo,
    e.err ? 1 : 0,
    (s.entries || []).map((x) => x.raw).join('\u0001')
  ].join('\u0002');
}

/* ---------------- 插件 ---------------- */

class MoneyFlyPlugin extends Plugin {
  async onload() {
    await this.loadSettings();
    this.undoStack = [];
    this.lastWriteError = null;
    this._cache = new Map();
    this._search = '';
    this._refreshTimer = null;

    this.registerView(VIEW_TYPE, (leaf) => new MoneyFlyView(leaf, this));
    this.addRibbonIcon('wallet', 'MoneyFly 记账', () => this.openPanel());

    this.addCommand({ id: 'open-panel', name: '打开记账面板', callback: () => this.openPanel() });
    this.addCommand({ id: 'quick-add', name: '记一笔…', callback: () => new QuickAddModal(this.app, this).open() });
    this.addCommand({ id: 'add-past', name: '补记一笔…', callback: () => new QuickAddModal(this.app, this, { day: this.editorDay() }).open() });
    this.addCommand({ id: 'undo', name: '撤销上一步', callback: () => this.undo() });
    this.addCommand({ id: 'test-write', name: '测试写入（写一行再删掉）', callback: () => this.testWrite() });

    this.registerMarkdownCodeBlockProcessor('moneyfly', (source, el, ctx) => {
      const child = new MoneyFlyBlock(el, this, source);
      ctx.addChild(child);
    });

    this.registerObsidianProtocolHandler(PROTOCOL, (params) => this.handleUri(params));

    this.addSettingTab(new MoneyFlySettingTab(this.app, this));

    this.app.workspace.onLayoutReady(() => {
      window.setTimeout(() => {
        try {
          const maybe = (f) => this.onLedgerMaybe(f);
          this.registerEvent(this.app.vault.on('modify', maybe));
          this.registerEvent(this.app.vault.on('create', maybe));
          this.registerEvent(this.app.vault.on('delete', maybe));
        } catch (e) {
          console.error('[moneyfly] ready failed', e);
        }
      }, 0);
    });
  }

  onunload() {
    this.app.workspace.detachLeavesOfType(VIEW_TYPE);
  }

  async loadSettings() {
    const data = (await this.loadData()) || {};
    this.settings = Object.assign({}, DEFAULT_SETTINGS, data);
    this.settings.ledgerFolder = String(this.settings.ledgerFolder || '记录/账本').trim() || '记录/账本';
    this.settings.currency = String(this.settings.currency || '¥').trim() || '¥';
    this.settings.catPrefix = String(this.settings.catPrefix == null ? '#' : this.settings.catPrefix).trim() || '#';
    this.settings.categories = normCategories(this.settings.categories);
    this.settings.recentItems = Array.isArray(this.settings.recentItems)
      ? this.settings.recentItems.filter((x) => typeof x === 'string' && x.trim()).slice(0, 20)
      : [];
    const n = parseInt(this.settings.recentCount, 10);
    this.settings.recentCount = Number.isFinite(n) && n > 0 ? Math.min(n, 16) : 8;
    if (this.settings.categories.indexOf(this.settings.lastCat) === -1) {
      this.settings.lastCat = this.settings.categories[0];
    }
    if (this.settings.uiTab === 'home') this.settings.uiTab = 'record';
    if (this.settings.uiTab === 'report') this.settings.uiTab = 'stats';
    if (['record', 'flow', 'stats'].indexOf(this.settings.uiTab) === -1) this.settings.uiTab = 'record';
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  lineOpts() {
    return { currency: this.settings.currency, catPrefix: this.settings.catPrefix };
  }

  /* ----- 路径 ----- */

  ledgerFolder() {
    return normalizePath(String(this.settings.ledgerFolder || '记录/账本').replace(/^\/+|\/+$/g, ''));
  }

  ledgerPath(monthKey) {
    return normalizePath(`${this.ledgerFolder()}/${monthKey}.md`);
  }

  async ensureFolder(path) {
    const parts = String(path).split('/').filter(Boolean);
    let cur = '';
    for (const part of parts) {
      cur = cur ? `${cur}/${part}` : part;
      if (this.app.vault.getAbstractFileByPath(cur)) continue;
      try {
        await this.app.vault.createFolder(cur);
      } catch (e) {
        // 已存在就算了，别的错留给写入时报
      }
    }
  }

  async ensureFile(monthKey) {
    const path = this.ledgerPath(monthKey);
    let file = this.app.vault.getAbstractFileByPath(path);
    if (file) return file;
    await this.ensureFolder(this.ledgerFolder());
    try {
      file = await this.app.vault.create(path, '');
    } catch (e) {
      console.error('[moneyfly] create failed', e);
      this.lastWriteError = '建不了这个月的账本';
      new Notice('建不了这个月的账本');
      return null;
    }
    return file;
  }

  /* ----- 读 ----- */

  async readMonth(monthKey) {
    const path = this.ledgerPath(monthKey);
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!file) {
      return { month: monthKey, path, file: null, content: '', entries: [], mtime: 0, size: 0 };
    }
    const stat = file.stat || {};
    const hit = this._cache.get(monthKey);
    if (hit && hit.path === path && hit.mtime === (stat.mtime || 0) && hit.size === (stat.size || 0)) {
      return hit;
    }
    let content = '';
    try {
      content = await this.app.vault.read(file);
    } catch (e) {
      console.error('[moneyfly] read failed', e);
      this.lastWriteError = '账本读不出来';
      return { month: monthKey, path, file, content: '', entries: [], mtime: 0, size: 0 };
    }
    const rec = {
      month: monthKey,
      path,
      file,
      content,
      entries: parseLedgerContent(content),
      mtime: stat.mtime || 0,
      size: stat.size || 0
    };
    this._cache.set(monthKey, rec);
    while (this._cache.size > 12) this._cache.delete(this._cache.keys().next().value);
    return rec;
  }

  /** 账本文件夹里所有月份文件，新的在前 */
  ledgerFiles() {
    const folder = this.ledgerFolder();
    const all = typeof this.app.vault.getFiles === 'function' ? this.app.vault.getFiles() : [];
    return all
      .filter((f) => {
        const name = f.name || String(f.path || '').split('/').pop();
        return f.path && f.path.startsWith(`${folder}/`) && /^\d{4}-\d{2}\.md$/.test(name);
      })
      .sort((a, b) => {
        const an = a.name || String(a.path).split('/').pop();
        const bn = b.name || String(b.path).split('/').pop();
        return an < bn ? 1 : an > bn ? -1 : 0;
      });
  }

  /** 所有月份的账，按日期新的在前 */
  async readAllEntries() {
    const out = [];
    for (const f of this.ledgerFiles()) {
      const name = f.name || String(f.path).split('/').pop();
      const rec = await this.readMonth(name.replace(/\.md$/, ''));
      for (const e of rec.entries) out.push(e);
    }
    return out;
  }

  /** 搜项目名和分类，跨所有月份 */
  async searchEntries(query, limit) {
    const q = String(query == null ? '' : query).trim().toLowerCase();
    if (!q) return { matches: [], total: 0, count: 0 };
    const all = await this.readAllEntries();
    const hits = all.filter((e) => `${e.item} ${e.cat || ''}`.toLowerCase().indexOf(q) !== -1);
    hits.sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? 1 : -1));
    const total = hits.reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
    return { matches: hits.slice(0, limit || 80), total, count: hits.length };
  }

  async readDay(day) {
    const rec = await this.readMonth(monthOf(day));
    return Object.assign({}, rec, { entries: rec.entries.filter((e) => e.date === day) });
  }

  dropCache(path) {
    const name = String(path || '').split('/').pop().replace(/\.md$/, '');
    if (isMonthKey(name)) this._cache.delete(name);
  }

  onLedgerMaybe(file) {
    if (!file || !file.path) return;
    const name = file.path.split('/').pop();
    if (!/\.md$/.test(name)) return;
    const folder = this.ledgerFolder();
    if (file.path !== folder && !file.path.startsWith(`${folder}/`)) return;
    this.dropCache(file.path);
    this.refreshPanels();
  }

  /* ----- 写 ----- */

  pushUndo(action) {
    this.undoStack.push(action);
    while (this.undoStack.length > 10) this.undoStack.shift();
  }

  async addEntry(entry) {
    const day = isDayKey(entry && entry.day) ? entry.day : todayKey();
    const amount = Number(entry && entry.amount);
    const item = String((entry && entry.item) || '').trim().replace(/\s+/g, ' ');
    if (!Number.isFinite(amount) || amount <= 0) { new Notice('金额不对'); return null; }
    if (!item) { new Notice('项目写一个'); return null; }
    const cat = normalizeCategoryName(entry.cat);
    const monthKey = monthOf(day);
    const file = await this.ensureFile(monthKey);
    if (!file) return null;

    const line = ledgerLine({ date: day, item, amount, cat }, this.lineOpts());
    let before = '';
    let after = '';
    try {
      await this.app.vault.process(file, (data) => {
        before = data;
        after = insertLedgerLine(data, line, day);
        return after;
      });
    } catch (e) {
      console.error('[moneyfly] write failed', e);
      this.lastWriteError = String((e && e.message) || e);
      new Notice(`没写进去：${this.lastWriteError}`);
      this.refreshPanels(true);
      return null;
    }
    this.lastWriteError = null;
    this.dropCache(file.path);
    this.pushUndo({ type: 'add', path: file.path, before, after });
    this.rememberItem(item);
    if (cat && cat !== this.settings.lastCat) {
      this.settings.lastCat = cat;
      await this.saveSettings();
    }
    new Notice(`已记 ${moneyLabel(amount, this.settings.currency)} · ${item}`);
    this.refreshPanels(true);
    return line;
  }

  async updateEntry(oldRaw, patch) {
    const p = parseLedgerLine(oldRaw);
    if (!p) { new Notice('这行认不出来'); return false; }
    const q = patch || {};
    const amount = q.amount == null ? p.amount : Number(q.amount);
    const item = q.item == null ? p.item : String(q.item).trim().replace(/\s+/g, ' ');
    const day = isDayKey(q.date) ? q.date : p.date;
    const cat = q.cat == null ? p.cat : normalizeCategoryName(q.cat);
    if (!Number.isFinite(amount) || amount <= 0) { new Notice('金额不对'); return false; }
    if (!item) { new Notice('项目写一个'); return false; }

    const onlyCat = amount === p.amount && item === p.item && day === p.date;
    const next = onlyCat
      ? setLineCategory(oldRaw, cat, this.settings.catPrefix)
      : ledgerLine({ date: day, item, amount, cat }, this.lineOpts());
    if (next === oldRaw) return true;

    const oldMonth = monthOf(p.date);
    const newMonth = monthOf(day);
    const oldFile = this.app.vault.getAbstractFileByPath(this.ledgerPath(oldMonth));
    if (!oldFile) { new Notice('那个月的账本找不到了'); return false; }

    if (oldMonth === newMonth) {
      let before = '';
      let after = null;
      try {
        await this.app.vault.process(oldFile, (data) => {
          before = data;
          after = replaceLedgerLine(data, oldRaw, next);
          return after == null ? data : after;
        });
      } catch (e) {
        console.error('[moneyfly] update failed', e);
        new Notice('改不进去');
        return false;
      }
      if (after == null) { new Notice('那行没找到'); return false; }
      this.dropCache(oldFile.path);
      this.pushUndo({ type: 'edit', path: oldFile.path, before, after });
    } else {
      const newFile = await this.ensureFile(newMonth);
      if (!newFile) return false;
      let beforeOld = '';
      let afterOld = null;
      try {
        await this.app.vault.process(oldFile, (data) => {
          beforeOld = data;
          afterOld = removeLedgerLine(data, oldRaw);
          return afterOld == null ? data : afterOld;
        });
      } catch (e) {
        console.error('[moneyfly] move-out failed', e);
        new Notice('改不进去');
        return false;
      }
      if (afterOld == null) { new Notice('那行没找到'); return false; }
      let beforeNew = '';
      try {
        await this.app.vault.process(newFile, (data) => {
          beforeNew = data;
          return insertLedgerLine(data, next, day);
        });
      } catch (e) {
        console.error('[moneyfly] move-in failed', e);
        new Notice('换月没写进去，原来那行已经删了，去补一下');
        this.dropCache(oldFile.path);
        this.refreshPanels(true);
        return false;
      }
      this.dropCache(oldFile.path);
      this.dropCache(newFile.path);
      this.pushUndo({
        type: 'multi',
        items: [{ path: oldFile.path, before: beforeOld }, { path: newFile.path, before: beforeNew }]
      });
    }
    this.lastWriteError = null;
    this.rememberItem(item);
    this.refreshPanels(true);
    return true;
  }

  async deleteEntry(raw) {
    const p = parseLedgerLine(raw);
    if (!p) { new Notice('这行认不出来'); return false; }
    const file = this.app.vault.getAbstractFileByPath(this.ledgerPath(monthOf(p.date)));
    if (!file) { new Notice('那个月的账本找不到了'); return false; }
    let before = '';
    let after = null;
    try {
      await this.app.vault.process(file, (data) => {
        before = data;
        after = removeLedgerLine(data, raw);
        return after == null ? data : after;
      });
    } catch (e) {
      console.error('[moneyfly] delete failed', e);
      new Notice('删不掉');
      return false;
    }
    if (after == null) { new Notice('那行没找到'); return false; }
    this.dropCache(file.path);
    this.pushUndo({ type: 'del', path: file.path, before, after });
    new Notice('删掉了');
    this.refreshPanels(true);
    return true;
  }

  async undo() {
    const a = this.undoStack.pop();
    if (!a) { new Notice('没得撤了'); return false; }
    const restore = async (path, before) => {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (!file) return false;
      await this.app.vault.process(file, () => before);
      this.dropCache(path);
      return true;
    };
    try {
      if (a.type === 'multi') {
        for (const it of a.items) await restore(it.path, it.before);
      } else {
        await restore(a.path, a.before);
      }
    } catch (e) {
      console.error('[moneyfly] undo failed', e);
      new Notice('撤销没成功');
      return false;
    }
    new Notice('撤销了');
    this.refreshPanels(true);
    return true;
  }

  async testWrite() {
    const day = todayKey();
    const monthKey = monthOf(day);
    const file = await this.ensureFile(monthKey);
    if (!file) return;
    const line = ledgerLine({ date: day, item: '测试一笔', amount: 0.01, cat: '' }, this.lineOpts());
    try {
      await this.app.vault.process(file, (data) => insertLedgerLine(data, line, day));
      await this.app.vault.process(file, (data) => {
        const next = removeLedgerLine(data, line);
        return next == null ? data : next;
      });
      this.lastWriteError = null;
      this.dropCache(file.path);
      new Notice('写入正常，测试行已经删掉');
    } catch (e) {
      console.error('[moneyfly] test write failed', e);
      this.lastWriteError = String((e && e.message) || e);
      new Notice(`写入失败：${this.lastWriteError}`);
    }
    this.refreshPanels(true);
  }

  rememberItem(item) {
    const list = [item].concat((this.settings.recentItems || []).filter((x) => x !== item));
    this.settings.recentItems = list.slice(0, 20);
    this.saveSettings();
  }

  /* ----- 视图状态 ----- */

  editorDay() {
    const v = this.settings.editorDay;
    if (!isDayKey(v)) return todayKey();
    const t = todayKey();
    return v > t ? t : v;
  }

  reportMonth() {
    const v = this.settings.reportMonth;
    const t = moment().format('YYYY-MM');
    return isMonthKey(v) && v <= t ? v : t;
  }

  reportDay() {
    const month = this.reportMonth();
    const v = this.settings.reportDay;
    return isDayKey(v) && monthOf(v) === month ? v : null;
  }

  async setTab(tab) {
    this.settings.uiTab = ['record', 'flow', 'stats'].indexOf(tab) === -1 ? 'record' : tab;
    await this.saveSettings();
    this.refreshPanels();
  }

  async setEditorDay(day) {
    this.settings.editorDay = isDayKey(day) ? day : todayKey();
    await this.saveSettings();
    this.refreshPanels();
  }

  async setReportMonth(key) {
    this.settings.reportMonth = isMonthKey(key) ? key : moment().format('YYYY-MM');
    await this.saveSettings();
    this.refreshPanels();
  }

  async setReportDay(day) {
    this.settings.reportDay = day || null;
    await this.saveSettings();
    this.refreshPanels();
  }

  async setLastCat(cat) {
    this.settings.lastCat = cat;
    await this.saveSettings();
  }

  async addCategory(name) {
    const c = normalizeCategoryName(name);
    if (!c) return false;
    if (this.settings.categories.indexOf(c) !== -1) { new Notice('这个分类已经有了'); return false; }
    this.settings.categories.push(c);
    await this.saveSettings();
    this.refreshPanels();
    return true;
  }

  async renameCategory(oldName, name) {
    const next = normalizeCategoryName(name);
    if (!next) return false;
    const i = this.settings.categories.indexOf(oldName);
    if (i === -1) return false;
    if (next !== oldName && this.settings.categories.indexOf(next) !== -1) {
      new Notice('这个名字已经有了');
      return false;
    }
    this.settings.categories[i] = next;
    if (this.settings.lastCat === oldName) this.settings.lastCat = next;
    await this.saveSettings();
    this.refreshPanels();
    return true;
  }

  async removeCategory(name) {
    const i = this.settings.categories.indexOf(name);
    if (i === -1) return false;
    if (this.settings.categories.length <= 1) { new Notice('至少留一个分类'); return false; }
    this.settings.categories.splice(i, 1);
    if (this.settings.lastCat === name) this.settings.lastCat = this.settings.categories[0];
    await this.saveSettings();
    this.refreshPanels();
    return true;
  }

  /* ----- 面板 ----- */

  async openPanel() {
    const found = this.app.workspace.getLeavesOfType(VIEW_TYPE);
    if (found.length) {
      this.app.workspace.revealLeaf(found[0]);
      return;
    }
    const mobile = Platform.isMobileApp || Platform.isMobile;
    let leaf = null;
    if (!mobile && this.app.workspace.getRightLeaf) leaf = this.app.workspace.getRightLeaf(false);
    if (!leaf) leaf = this.app.workspace.getLeaf(true);
    await leaf.setViewState({ type: VIEW_TYPE, active: true });
    this.app.workspace.revealLeaf(leaf);
  }

  refreshPanels(immediate) {
    if (immediate) {
      if (this._refreshTimer) { window.clearTimeout(this._refreshTimer); this._refreshTimer = null; }
      this.flushPanels();
      return;
    }
    if (this._refreshTimer) return;
    this._refreshTimer = window.setTimeout(() => {
      this._refreshTimer = null;
      this.flushPanels();
    }, 30);
  }

  flushPanels() {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      if (leaf.view && typeof leaf.view.refresh === 'function') leaf.view.refresh();
    }
  }

  async buildStatus() {
    const day = this.editorDay();
    const today = todayKey();
    const rec = await this.readDay(day);
    const todayRec = day === today ? rec : await this.readDay(today);
    const cats = normCategories(this.settings.categories);
    return {
      day,
      entries: rec.entries,
      total: dayTotals(rec.entries),
      todayTotal: dayTotals(todayRec.entries),
      recent: (this.settings.recentItems || []).slice(0, this.settings.recentCount),
      cats,
      lastCat: cats.indexOf(this.settings.lastCat) === -1 ? cats[0] : this.settings.lastCat,
      undo: this.undoStack.length,
      err: this.lastWriteError
    };
  }

  async buildReport() {
    const month = this.reportMonth();
    const rec = await this.readMonth(month);
    return {
      month,
      entries: rec.entries,
      stats: monthStats(rec.entries, month)
    };
  }

  /* ----- 外部入口 ----- */

  async handleUri(params) {
    const q = params || {};
    try {
      const amount = Number(String(q.amount || q.money || '').replace(/[^\d.]/g, ''));
      const item = String(q.item || q.name || q.text || '').trim();
      const cat = normalizeCategoryName(q.cat || q.category || '');
      const day = isDayKey(q.date) ? q.date : todayKey();
      if (amount > 0 && item) {
        await this.addEntry({ day, amount, item, cat });
        return;
      }
      new QuickAddModal(this.app, this, {
        day,
        text: amount > 0 ? `${amount} ${item}`.trim() : item,
        cat,
        backdate: day !== todayKey()
      }).open();
    } catch (e) {
      console.error('[moneyfly] uri failed', e);
      new Notice('MoneyFly：这个链接没处理成');
    }
  }
}

/* ---------------- 共用小部件 ---------------- */

/** 点一下，长按改/删 */
function bindTapAndHold(el, onTap, onHold) {
  let timer = null;
  let held = false;
  const clear = () => { if (timer) { window.clearTimeout(timer); timer = null; } };
  el.addEventListener('pointerdown', () => {
    held = false;
    clear();
    timer = window.setTimeout(() => {
      held = true;
      timer = null;
      if (onHold) onHold();
    }, 480);
  });
  el.addEventListener('pointerup', clear);
  el.addEventListener('pointercancel', clear);
  el.addEventListener('pointerleave', clear);
  el.addEventListener('click', (ev) => {
    if (held) { held = false; ev.preventDefault(); return; }
    if (onTap) onTap(ev);
  });
}

/** 分类 chip 一排；长按改/删，+ 新增 */
function renderCatChips(container, plugin, active, onPick) {
  const row = container.createDiv({ cls: 'mf-cats' });
  const cats = normCategories(plugin.settings.categories);
  for (const c of cats) {
    const b = row.createEl('button', { cls: `mf-chip${c === active ? ' is-on' : ''}`, text: c });
    b.style.setProperty('--mf-cat', colorForCategory(c));
    b.setAttribute('title', '长按改名字或删掉');
    bindTapAndHold(
      b,
      () => onPick(c),
      () => new CategoryModal(plugin.app, plugin, { cat: c }).open()
    );
  }
  const add = row.createEl('button', { cls: 'mf-chip mf-chip-add', text: '+' });
  add.setAttribute('title', '加一个分类');
  add.onclick = () => new CategoryModal(plugin.app, plugin).open();
  return row;
}

/** 预览那句：¥12.90 · 一点点 · #餐饮 */
function previewText(parsed, cat, currency, refDay) {
  const cur = currency || '¥';
  if (!parsed || !parsed.ok) return (parsed && parsed.err) || '';
  const c = normalizeCategoryName(parsed.cat) || normalizeCategoryName(cat);
  const d = parsed.day || refDay || '';
  const dayPart = d ? `${Number(d.slice(5, 7))}月${Number(d.slice(8, 10))}日 · ` : '';
  return `${dayPart}${cur}${fmtMoney(parsed.amount)} · ${parsed.item}${c ? ` · ${c}` : ''}`;
}

/** 空输入时那行提示：记到哪天 */
function targetDayText(day) {
  const today = todayKey();
  const base = `${Number(day.slice(5, 7))}月${Number(day.slice(8, 10))}日`;
  if (day === today) return `记到 ${base} · 今天`;
  if (day === shiftDay(today, -1)) return `记到 ${base} · 昨天`;
  return `记到 ${base}`;
}

/** 直接调系统的日期选择器（Android/iOS 都走原生），不支持时返回 false */
function openNativeDatePicker(day, onPick) {
  let input;
  try {
    input = document.createElement('input');
    input.type = 'date';
    input.value = day || todayKey();
    input.style.position = 'fixed';
    input.style.left = '-9999px';
    input.style.top = '0';
    input.style.width = '1px';
    input.style.height = '1px';
    input.style.opacity = '0';
    document.body.appendChild(input);
  } catch (e) {
    return false;
  }
  let done = false;
  const finish = (v) => {
    if (done) return;
    done = true;
    window.setTimeout(() => { if (input.parentNode) input.parentNode.removeChild(input); }, 0);
    const next = isDayKey(v) ? v : null;
    if (next && onPick) onPick(next);
  };
  input.addEventListener('change', () => finish(input.value));
  input.addEventListener('blur', () => window.setTimeout(() => finish(input.value), 400));

  if (typeof input.showPicker === 'function') {
    try {
      input.showPicker();
      return true;
    } catch (e) {
      // 没有用户手势之类，退回下面的兜底
    }
  }
  window.setTimeout(() => {
    if (input.parentNode) input.parentNode.removeChild(input);
  }, 60000);
  try { input.focus(); input.click(); } catch (e) { /* ignore */ }
  return true;
}

/* ---------------- 弹窗：记一笔 ---------------- */

class QuickAddModal extends Modal {
  constructor(app, plugin, opts) {
    super(app);
    this.plugin = plugin;
    this.opts = opts || {};
  }

  onOpen() {
    const { contentEl } = this;
    const o = this.opts;
    contentEl.addClass('mf-modal');
    contentEl.createEl('h3', { text: '记一笔' });

    /* 日期直接用原生日期框，不再套一层弹窗 */
    const dayRow = contentEl.createDiv({ cls: 'mf-modal-row' });
    dayRow.createSpan({ cls: 'mf-modal-cap', text: '日期' });
    const dayInput = dayRow.createEl('input', { type: 'date', cls: 'mf-modal-input mf-modal-date' });
    dayInput.value = o.day || todayKey();

    const cats = normCategories(this.plugin.settings.categories);
    let activeCat = normalizeCategoryName(o.cat) || this.plugin.settings.lastCat || cats[0];

    const input = contentEl.createEl('input', {
      type: 'text',
      cls: 'mf-modal-input',
      attr: { placeholder: '12.9 一点点，前面可加日期' }
    });
    if (o.text) input.value = o.text;

    const chipWrap = contentEl.createDiv({ cls: 'mf-modal-cats' });
    const paintChips = () => {
      chipWrap.empty();
      renderCatChips(chipWrap, this.plugin, activeCat, (c) => {
        activeCat = c;
        paintChips();
        update();
      });
    };
    paintChips();

    const preview = contentEl.createDiv({ cls: 'mf-modal-preview' });
    const row = contentEl.createDiv({ cls: 'mf-modal-actions' });
    const cancel = row.createEl('button', { text: '算了' });
    const ok = row.createEl('button', { cls: 'mod-cta', text: '记下' });

    const parsed = () => parseQuickEntry(input.value, normCategories(this.plugin.settings.categories));
    const update = () => {
      const p = parsed();
      if (!p.ok) {
        preview.setText(p.err);
        preview.addClass('is-err');
        ok.disabled = true;
      } else {
        preview.setText(previewText(p, activeCat, this.plugin.settings.currency, dayInput.value || todayKey()));
        preview.removeClass('is-err');
        ok.disabled = false;
      }
    };

    const submit = async () => {
      const p = parsed();
      if (!p.ok) { new Notice(p.err); return; }
      const cat = normalizeCategoryName(p.cat) || normalizeCategoryName(activeCat);
      this.close();
      if (p.catIsNew && cat) await this.plugin.addCategory(cat);
      const pickedDay = isDayKey(dayInput.value) ? dayInput.value : todayKey();
      await this.plugin.addEntry({
        day: p.day || pickedDay,
        amount: p.amount,
        item: p.item,
        cat
      });
    };

    input.addEventListener('input', update);
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); submit(); }
    });
    ok.onclick = submit;
    cancel.onclick = () => this.close();
    update();
    input.focus();
  }

  onClose() { this.contentEl.empty(); }
}

/* ---------------- 弹窗：改一笔 ---------------- */

class EditEntryModal extends Modal {
  constructor(app, plugin, entry) {
    super(app);
    this.plugin = plugin;
    this.entry = entry;
  }

  onOpen() {
    const { contentEl } = this;
    const e = this.entry;
    contentEl.addClass('mf-modal');
    contentEl.createEl('h3', { text: '改这一笔' });

    const amountWrap = contentEl.createDiv({ cls: 'mf-modal-row' });
    amountWrap.createSpan({ cls: 'mf-modal-cap', text: '金额' });
    const amountInput = amountWrap.createEl('input', {
      type: 'number', cls: 'mf-modal-input mf-modal-num', attr: { min: '0.01', step: '0.01', inputmode: 'decimal' }
    });
    amountInput.value = fmtMoney(e.amount);

    const itemWrap = contentEl.createDiv({ cls: 'mf-modal-row' });
    itemWrap.createSpan({ cls: 'mf-modal-cap', text: '项目' });
    const itemInput = itemWrap.createEl('input', { type: 'text', cls: 'mf-modal-input', attr: { placeholder: '买了什么' } });
    itemInput.value = e.item;

    const dayWrap = contentEl.createDiv({ cls: 'mf-modal-row' });
    dayWrap.createSpan({ cls: 'mf-modal-cap', text: '日期' });
    const dayInput = dayWrap.createEl('input', { type: 'date', cls: 'mf-modal-input' });
    dayInput.value = e.date;

    let activeCat = e.cat || '';
    const chipWrap = contentEl.createDiv({ cls: 'mf-modal-cats' });
    const paintChips = () => {
      chipWrap.empty();
      renderCatChips(chipWrap, this.plugin, activeCat, (c) => {
        activeCat = c;
        paintChips();
      });
    };
    paintChips();

    const actions = contentEl.createDiv({ cls: 'mf-modal-actions' });
    const del = actions.createEl('button', { cls: 'mf-modal-del', text: '删掉' });
    const cancel = actions.createEl('button', { text: '算了' });
    const ok = actions.createEl('button', { cls: 'mod-cta', text: '存下' });

    const submit = async () => {
      const amount = Number(amountInput.value);
      if (!Number.isFinite(amount) || amount <= 0) { new Notice('金额不对'); return; }
      const item = itemInput.value.trim();
      if (!item) { new Notice('项目写一个'); return; }
      const day = isDayKey(dayInput.value) ? dayInput.value : e.date;
      const done = await this.plugin.updateEntry(e.raw, { amount, item, date: day, cat: activeCat });
      if (done) this.close();
    };

    ok.onclick = submit;
    cancel.onclick = () => this.close();
    itemInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); submit(); }
    });
    del.onclick = async () => {
      this.close();
      await this.plugin.deleteEntry(e.raw);
    };
    itemInput.focus();
  }

  onClose() { this.contentEl.empty(); }
}

/* ---------------- 弹窗：挑日期 ---------------- */

class DayPickerModal extends Modal {
  constructor(app, plugin, opts) {
    super(app);
    this.plugin = plugin;
    this.opts = opts || {};
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.addClass('mf-modal');
    contentEl.createEl('h3', { text: '记到哪一天' });
    const cur = this.opts.day || todayKey();

    const today = todayKey();
    const row = contentEl.createDiv({ cls: 'mf-modal-row' });
    row.createSpan({ cls: 'mf-modal-cap', text: '日期' });
    const input = row.createEl('input', { type: 'date', cls: 'mf-modal-input' });
    input.value = cur;

    const actions = contentEl.createDiv({ cls: 'mf-modal-actions' });
    const cancel = actions.createEl('button', { text: '算了' });
    const ok = actions.createEl('button', { cls: 'mod-cta', text: '用这一天' });
    ok.onclick = async () => {
      const day = isDayKey(input.value) ? input.value : today;
      this.close();
      await this.opts.onPick(day);
    };
    cancel.onclick = () => this.close();
  }

  onClose() { this.contentEl.empty(); }
}

/* ---------------- 弹窗：分类 ---------------- */

class CategoryModal extends Modal {
  constructor(app, plugin, opts) {
    super(app);
    this.plugin = plugin;
    this.opts = opts || {};
  }

  onOpen() {
    const { contentEl } = this;
    const editing = !!this.opts.cat;
    contentEl.addClass('mf-modal');
    contentEl.createEl('h3', { text: editing ? '改这个分类' : '加一个分类' });

    const input = contentEl.createEl('input', {
      type: 'text', cls: 'mf-modal-input', attr: { placeholder: '分类名，比如 交通' }
    });
    input.value = this.opts.cat || '';

    const actions = contentEl.createDiv({ cls: 'mf-modal-actions' });
    if (editing) {
      const del = actions.createEl('button', { cls: 'mf-modal-del', text: '删掉' });
      del.onclick = async () => {
        this.close();
        await this.plugin.removeCategory(this.opts.cat);
      };
    }
    const cancel = actions.createEl('button', { text: '算了' });
    const ok = actions.createEl('button', { cls: 'mod-cta', text: '存下' });

    const submit = async () => {
      const name = normalizeCategoryName(input.value);
      if (!name) { new Notice('写个名字'); return; }
      const done = editing
        ? await this.plugin.renameCategory(this.opts.cat, name)
        : await this.plugin.addCategory(name);
      if (done) this.close();
    };
    ok.onclick = submit;
    cancel.onclick = () => this.close();
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); submit(); }
    });
    input.focus();
  }

  onClose() { this.contentEl.empty(); }
}

/* 正在打字：输入框里有内容才拦刷新。空输入框不该挡住列表更新 */
function isTyping(el) {
  return !!el && /^(INPUT|TEXTAREA)$/.test(el.tagName || '')
    && String(el.value == null ? '' : el.value).trim() !== '';
}

/* ---------------- 渲染：卡片式首页 / 流水 / 统计 ---------------- */

const CAT_ICONS = [
  ['餐饮', 'utensils'], ['奶茶', 'cup-soda'], ['外卖', 'bike'], ['零食', 'cookie'],
  ['购物', 'shopping-bag'], ['学习', 'book-open'], ['游戏', 'gamepad-2'],
  ['订阅', 'tv'], ['通讯', 'smartphone'], ['交通', 'bus'], ['医疗', 'heart-pulse'],
  ['房租', 'house'], ['其他', 'receipt'], ['未分类', 'circle-help']
];

/** 分类对应的 Lucide 图标名 */
function iconForCategory(cat) {
  const c = normalizeCategoryName(cat);
  if (!c) return 'receipt';
  for (const pair of CAT_ICONS) {
    if (c.indexOf(pair[0]) !== -1) return pair[1];
  }
  return 'tag';
}

/** 画一个图标，取不到就留空（不写字） */
function paintIcon(el, name) {
  const fn = resolveSetIcon();
  if (fn) {
    try {
      fn(el, name);
      if (el.querySelector && el.querySelector('svg')) return;
    } catch (e) { /* 留空 */ }
  }
  el.setText('');
}

/** 找到 Obsidian 的 setIcon：模块导出没有就看全局 */
function resolveSetIcon() {
  try {
    if (typeof setIcon === 'function') return setIcon;
  } catch (e) { /* 没这个导出 */ }
  const g = typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : null);
  if (g && typeof g.setIcon === 'function') return g.setIcon;
  return null;
}

/** 把图标画进元素；真拿不到图标就退化成分类的第一个字，绝不打图标名 */
function paintCategoryIcon(el, cat) {
  const name = iconForCategory(cat);
  el.style.color = colorForCategory(cat);
  const fn = resolveSetIcon();
  if (fn) {
    try {
      fn(el, name);
      if (el.querySelector && el.querySelector('svg')) return;
    } catch (e) { /* 往下走兜底 */ }
  }
  // 最终兜底：不写字，画一个分类色的小圆点
  el.empty();
  el.classList.add('is-dot');
}

function monthTitle(key) {
  return `${String(key).slice(0, 4)}年${Number(String(key).slice(5, 7))}月`;
}

/** 最近几笔：先按日期倒序，同一天后记的在前 */
function recentEntries(entries, n) {
  const limit = n || 5;
  const list = (Array.isArray(entries) ? entries : []).slice();
  list.sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? -1 : 1));
  const out = [];
  for (let i = list.length - 1; i >= 0 && out.length < limit; i--) out.push(list[i]);
  return out;
}

/** 按天分组，新的在上面 */
function groupByDay(entries) {
  const map = new Map();
  for (const e of entries) {
    const g = map.get(e.date) || { day: e.date, total: 0, items: [] };
    g.total += Number(e.amount) || 0;
    g.items.push(e);
    map.set(e.date, g);
  }
  return [...map.values()].sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
}

/* 月份切换条 */
function renderMonthNav(container, plugin, month, nowMonth) {
  const nav = container.createDiv({ cls: 'mf-top' });
  const left = nav.createDiv({ cls: 'mf-topnav' });
  const prev = left.createEl('button', { cls: 'mf-iconbtn', text: '‹' });
  prev.onclick = () => plugin.setReportMonth(shiftMonth(month, -1));
  const label = left.createEl('button', { cls: 'mf-monthbtn', text: monthTitle(month) });
  label.onclick = () => plugin.setReportMonth(nowMonth);
  const next = left.createEl('button', { cls: 'mf-iconbtn', text: '›' });
  next.onclick = () => { if (month < nowMonth) plugin.setReportMonth(shiftMonth(month, 1)); };
  if (month >= nowMonth) next.addClass('is-off');
  return nav;
}

function renderTabs(container, plugin, tab, refresh) {
  const seg = container.createDiv({ cls: 'mf-seg' });
  [['record', '记一笔'], ['flow', '流水'], ['stats', '统计']].forEach(([key, label]) => {
    const b = seg.createEl('button', { text: label, cls: tab === key ? 'is-on' : '' });
    b.onclick = async () => {
      await plugin.setTab(key);
      if (refresh) refresh();
    };
  });
}

/** 一笔交易那行：圆形图标 + 名称/分类 + 金额 */
function tradeRow(parent, plugin, e) {
  const cur = plugin.settings.currency;
  const row = parent.createDiv({ cls: 'mf-trade' });
  const ic = row.createDiv({ cls: 'mf-ic' });
  ic.style.background = `color-mix(in srgb, ${colorForCategory(e.cat)} 18%, transparent)`;
  paintCategoryIcon(ic, e.cat);
  const main = row.createDiv({ cls: 'mf-trade-main' });
  main.createSpan({ cls: 'mf-trade-name', text: e.item });
  main.createSpan({ cls: 'mf-trade-sub', text: `${e.cat || '未分类'} · ${Number(e.date.slice(5, 7))}月${Number(e.date.slice(8, 10))}日` });
  row.createSpan({ cls: 'mf-trade-amt', text: moneyLabel(e.amount, cur) });
  row.onclick = () => new EditEntryModal(plugin.app, plugin, e).open();
  return row;
}

function emptyState(container, title, sub) {
  const box = container.createDiv({ cls: 'mf-empty' });
  box.createDiv({ cls: 'mf-empty-t', text: title });
  if (sub) box.createDiv({ cls: 'mf-empty-s', text: sub });
  return box;
}

async function renderMoneyUI(container, plugin, opts) {
  const o = opts || {};
  const tab = o.tab || plugin.settings.uiTab || 'record';

  const active = document.activeElement;
  if (isTyping(active) && container.contains(active)) return;

  const status = o.status || await plugin.buildStatus();
  const prevScroll = container.scrollTop || 0;
  container.empty();
  container.addClass('mf-view');

  if (plugin.lastWriteError) {
    const err = container.createDiv({ cls: 'mf-err' });
    err.createSpan({ text: `写不进账本：${plugin.lastWriteError}` });
    const close = err.createEl('button', { text: '✕' });
    close.onclick = () => { plugin.lastWriteError = null; plugin.refreshPanels(); };
  }

  if (!o.compact) renderTabs(container, plugin, tab, o.refresh);

  if (tab === 'flow') await renderFlowPane(container, plugin);
  else if (tab === 'stats') await renderStatsPane(container, plugin, status);
  else await renderRecordPane(container, plugin, status);

  container.scrollTop = prevScroll;
}

/* ---- 记一笔（首页） ---- */
async function renderRecordPane(container, plugin, status) {
  const day = status.day;
  const today = todayKey();
  const cur = plugin.settings.currency;

  /* 日期 + 当天合计 */
  const head = container.createDiv({ cls: 'mf-top' });
  const left = head.createDiv({ cls: 'mf-topnav' });
  const dateBtn = left.createEl('button', { cls: 'mf-monthbtn', text: dayLabel(day) });
  dateBtn.onclick = () => {
    const ok = openNativeDatePicker(day, (d) => plugin.setEditorDay(d));
    if (!ok) {
      new DayPickerModal(plugin.app, plugin, {
        day,
        onPick: (d) => plugin.setEditorDay(d)
      }).open();
    }
  };
  if (day !== today) {
    const back = left.createEl('button', { cls: 'mf-link', text: '回今天' });
    back.onclick = () => plugin.setEditorDay(today);
  }
  const total = head.createDiv({ cls: 'mf-rechead-total' });
  total.createSpan({ cls: 'mf-rechead-num', text: moneyLabel(status.total.total, cur) });
  total.createSpan({ cls: 'mf-rechead-cap', text: `${status.total.count} 笔` });

  /* 输入：金额 + 项目 + （可选日期） */
  const entry = container.createDiv({ cls: 'mf-entry' });
  const input = entry.createEl('input', {
    type: 'text', cls: 'mf-input',
    attr: { placeholder: '12.9 一点点', enterkeyhint: 'done', autocomplete: 'off' }
  });
  const go = entry.createEl('button', { cls: 'mf-go', text: '记下' });

  const hint = container.createDiv({ cls: 'mf-hint' });

  let activeCat = status.lastCat;
  const chipWrap = container.createDiv({ cls: 'mf-catchips' });
  const paintChips = () => {
    chipWrap.empty();
    renderCatChips(chipWrap, plugin, activeCat, (c) => {
      activeCat = c;
      paintChips();
      update();
    });
  };
  paintChips();

  const parsedNow = () => parseQuickEntry(input.value, normCategories(plugin.settings.categories));
  const update = () => {
    const p = parsedNow();
    if (!String(input.value || '').trim()) {
      hint.setText(targetDayText(day));
      hint.removeClass('is-err');
      go.disabled = true;
      go.addClass('is-off');
      return;
    }
    if (!p.ok) {
      hint.setText(p.err);
      hint.addClass('is-err');
      go.disabled = true;
      go.addClass('is-off');
    } else {
      hint.setText(previewText(p, activeCat, cur, day));
      hint.removeClass('is-err');
      go.disabled = false;
      go.removeClass('is-off');
    }
  };

  const submit = async () => {
    const p = parsedNow();
    if (!p.ok) { new Notice(p.err); input.focus(); return; }
    const cat = normalizeCategoryName(p.cat) || normalizeCategoryName(activeCat);
    if (p.catIsNew && cat) await plugin.addCategory(cat);
    const line = await plugin.addEntry({ day: p.day || day, amount: p.amount, item: p.item, cat });
    if (line) {
      input.value = '';
      update();
      window.setTimeout(() => {
        const el = container.querySelector('.mf-input');
        if (el && el.focus) el.focus();
      }, 0);
    }
  };

  input.addEventListener('input', update);
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); submit(); }
  });
  go.onclick = submit;
  update();

  /* 当天的账 */
  const sec = container.createDiv({ cls: 'mf-sec' });
  sec.createSpan({ text: day === today ? '今天' : '这一天' });
  const card = container.createDiv({ cls: 'mf-card mf-trades' });
  if (!status.entries.length) {
    emptyState(card, '还没记', '上面打「金额 + 项目」，按记下');
  } else {
    for (let i = status.entries.length - 1; i >= 0; i--) tradeRow(card, plugin, status.entries[i]);
  }

  /* 撤销 */
  const foot = container.createDiv({ cls: 'mf-foot' });
  const undoBtn = foot.createEl('button', {
    cls: `mf-undo${status.undo ? '' : ' is-off'}`,
    text: status.undo ? `撤销上一步（${status.undo}）` : '撤销上一步'
  });
  undoBtn.disabled = !status.undo;
  undoBtn.onclick = () => plugin.undo();
}

/* ---- 流水 ---- */
async function renderFlowPane(container, plugin) {
  const rep = await plugin.buildReport();
  const cur = plugin.settings.currency;
  const nowMonth = moment().format('YYYY-MM');
  renderMonthNav(container, plugin, rep.month, nowMonth);

  /* 搜索：跨所有月份 */
  const search = container.createDiv({ cls: 'mf-search' });
  const searchIc = search.createDiv({ cls: 'mf-search-ic' });
  paintIcon(searchIc, 'search');
  const input = search.createEl('input', {
    type: 'search', cls: 'mf-search-input',
    attr: { placeholder: '搜项目或分类，跨所有月份', autocomplete: 'off', enterkeyhint: 'search' }
  });
  input.value = plugin._search || '';

  const results = container.createDiv({ cls: 'mf-search-results' });
  const monthBox = container.createDiv({ cls: 'mf-flowbox' });

  const runSearch = async () => {
    const q = input.value.trim();
    plugin._search = q;
    if (!q) {
      results.style.display = 'none';
      monthBox.style.display = '';
      return;
    }
    monthBox.style.display = 'none';
    results.style.display = '';
    const r = await plugin.searchEntries(q);
    results.empty();
    const head = results.createDiv({ cls: 'mf-search-head' });
    head.createSpan({ text: `${r.count} 笔` });
    head.createSpan({ text: moneyLabel(r.total, cur) });
    if (!r.count) {
      emptyState(results, '没搜到', '换个词，比如「湿巾」「会员」');
      return;
    }
    const card = results.createDiv({ cls: 'mf-card mf-trades' });
    for (const e of r.matches) tradeRow(card, plugin, e);
    if (r.count > r.matches.length) {
      results.createDiv({ cls: 'mf-search-more', text: `只显示最近的 ${r.matches.length} 笔` });
    }
  };

  let timer = null;
  input.addEventListener('input', () => {
    if (timer) window.clearTimeout(timer);
    timer = window.setTimeout(runSearch, 160);
  });
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); runSearch(); }
  });

  /* 本月流水 */
  const totalLine = monthBox.createDiv({ cls: 'mf-flowtotal' });
  totalLine.createSpan({ cls: 'mf-flowtotal-cap', text: '本月支出' });
  totalLine.createSpan({ cls: 'mf-flowtotal-num', text: moneyLabel(rep.stats.total, cur) });
  totalLine.createSpan({ cls: 'mf-flowtotal-cap', text: `· ${rep.stats.count} 笔` });

  if (!rep.entries.length) {
    emptyState(monthBox, '这个月还没有账', '回「记一笔」记第一笔');
  } else {
    for (const g of groupByDay(rep.entries)) {
      const head = monthBox.createDiv({ cls: 'mf-dayhead' });
      head.createSpan({ cls: 'mf-dayhead-t', text: dayLabel(g.day) });
      head.createSpan({ cls: 'mf-dayhead-v', text: moneyLabel(g.total, cur) });
      const card = monthBox.createDiv({ cls: 'mf-card mf-trades' });
      for (const e of g.items) tradeRow(card, plugin, e);
    }
  }

  runSearch();
}

/* ---- 统计 ---- */
async function renderStatsPane(container, plugin, status) {
  const rep = await plugin.buildReport();
  const cur = plugin.settings.currency;
  const stats = rep.stats;
  const nowMonth = moment().format('YYYY-MM');
  renderMonthNav(container, plugin, rep.month, nowMonth);

  const hero = container.createDiv({ cls: 'mf-card mf-hero' });
  hero.createDiv({ cls: 'mf-hero-cap', text: '本月支出' });
  hero.createDiv({ cls: 'mf-hero-num', text: moneyLabel(stats.total, cur) });
  const row = hero.createDiv({ cls: 'mf-hero-row' });
  const cell = (cap, val) => {
    const c = row.createDiv({ cls: 'mf-hero-cell' });
    c.createSpan({ cls: 'mf-hero-cell-cap', text: cap });
    c.createSpan({ cls: 'mf-hero-cell-val', text: val });
  };
  cell('今天', moneyLabel(status ? status.todayTotal.total : 0, cur));
  cell('笔数', String(stats.count));
  cell('日均', moneyLabel(stats.avg, cur));

  if (!stats.count) {
    emptyState(container, rep.month === nowMonth ? '这个月还没记' : '这个月没有账', '数据攒起来这里才有图');
    return;
  }

  const catCard = container.createDiv({ cls: 'mf-card mf-catcard' });
  for (const p of topParts(stats.cats, 6)) {
    const catRow = catCard.createDiv({ cls: 'mf-catrow' });
    const ic = catRow.createDiv({ cls: 'mf-ic' });
    ic.style.background = `color-mix(in srgb, ${colorForCategory(p.cat)} 18%, transparent)`;
    paintCategoryIcon(ic, p.cat);
    const mid = catRow.createDiv({ cls: 'mf-catmid' });
    const line = mid.createDiv({ cls: 'mf-catline' });
    line.createSpan({ cls: 'mf-catname', text: p.cat });
    line.createSpan({ cls: 'mf-catamt', text: moneyLabel(p.sum, cur) });
    line.createSpan({ cls: 'mf-catpct', text: fmtPct(pctOf(p.sum, stats.total)) });
    const bar = mid.createDiv({ cls: 'mf-prog' });
    const fill = bar.createDiv({ cls: 'mf-prog-fill' });
    fill.style.width = `${Math.max(3, pctOf(p.sum, stats.total) * 100)}%`;
    fill.style.background = colorForCategory(p.cat);
  }

  const sec = container.createDiv({ cls: 'mf-sec' });
  sec.createSpan({ text: '每天' });
  sec.createSpan({ cls: 'mf-sec-sub', text: '点一根看那天' });
  const barCard = container.createDiv({ cls: 'mf-card' });
  renderDayBars(barCard, plugin, stats, rep.month);

  const day = plugin.reportDay();
  const dayEntries = day ? rep.entries.filter((e) => e.date === day) : [];
  if (day && dayEntries.length) {
    const head = container.createDiv({ cls: 'mf-sec' });
    head.createSpan({ text: dayLabel(day) });
    head.createSpan({ cls: 'mf-sec-sub', text: moneyLabel(dayTotals(dayEntries).total, cur) });
    const card = container.createDiv({ cls: 'mf-card mf-trades' });
    for (const e of dayEntries) tradeRow(card, plugin, e);
  }
}

function renderDayBars(container, plugin, stats, month) {
  const byDay = new Map(stats.days.map((d) => [d.day, d.sum]));
  const max = stats.days.reduce((a, d) => Math.max(a, d.sum), 0) || 1;
  const sel = plugin.reportDay();
  const days = monthDays(month);
  const wrap = container.createDiv({ cls: 'mf-bars' });
  for (const day of days) {
    const sum = byDay.get(day) || 0;
    const num = Number(day.slice(8));
    const cell = wrap.createDiv({ cls: `mf-bar${day === sel ? ' is-sel' : ''}` });
    cell.setAttribute('title', `${num} 日 ${moneyLabel(sum, plugin.settings.currency)}`);
    const track = cell.createDiv({ cls: 'mf-bar-track' });
    const fill = track.createDiv({ cls: 'mf-bar-fill' });
    fill.style.height = sum ? `${Math.max(6, (sum / max) * 100)}%` : '2px';
    if (!sum) fill.style.opacity = '.12';
    if (num === 1 || num % 5 === 0 || day === days[days.length - 1]) {
      cell.createSpan({ cls: 'mf-bar-num', text: String(num) });
    } else {
      cell.createSpan({ cls: 'mf-bar-num', text: '' });
    }
    cell.onclick = () => plugin.setReportDay(day === sel ? null : day);
  }
}

/* ---------------- 面板视图 ---------------- */

class MoneyFlyView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this._seq = 0;
    this._lastKey = '';
  }

  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return 'MoneyFly'; }
  getIcon() { return 'wallet'; }

  async onOpen() {
    await this.refresh();
  }

  async refresh() {
    const active = document.activeElement;
    if (isTyping(active) && this.contentEl.contains(active)) {
      this._lastKey = '';
      return;
    }
    const seq = ++this._seq;
    const tab = this.plugin.settings.uiTab || 'record';
    const status = await this.plugin.buildStatus();
    const extra = {
      tab,
      day: status.day,
      undo: status.undo,
      err: status.err ? 1 : 0,
      cat: status.lastCat,
      cats: status.cats.join(',')
    };
    const rep = await this.plugin.buildReport();
    extra.month = rep.month;
    if (tab === 'stats') extra.reportDay = this.plugin.reportDay();
    const key = `${statusKey({ entries: rep.entries }, extra)}\u0003${rep.stats.count}:${fmtMoney(rep.stats.total)}`;
    if (key === this._lastKey && this.contentEl.firstChild) return;
    this._lastKey = key;

    await renderMoneyUI(this.contentEl, this.plugin, {
      tab,
      status,
      refresh: () => this.refresh()
    });
    if (seq !== this._seq) return;
  }
}

/* ---------------- 笔记内嵌块 ---------------- */

class MoneyFlyBlock extends MarkdownRenderChild {
  constructor(el, plugin, source) {
    super(el);
    this.plugin = plugin;
    this.source = source || '';
  }

  async onload() {
    this.containerEl.addClass('mf-block');
    await this.renderAgain();
  }

  async renderAgain() {
    if (this._busy) return;
    this._busy = true;
    try {
      await renderMoneyUI(this.containerEl, this.plugin, {
        compact: true,
        tab: 'record',
        refresh: () => this.renderAgain()
      });
    } finally {
      this._busy = false;
    }
  }

  onunload() {}
}

/* ---------------- 设置 ---------------- */

class MoneyFlySettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName('账本文件夹')
      .setDesc('放在这个文件夹里，一个月一个文件')
      .addText((t) => t.setValue(this.plugin.settings.ledgerFolder)
        .onChange(async (v) => {
          this.plugin.settings.ledgerFolder = v.trim() || '记录/账本';
          await this.plugin.saveSettings();
          this.plugin._cache.clear();
          this.plugin.refreshPanels();
        }));

    new Setting(containerEl)
      .setName('货币符号')
      .setDesc('新写的行用这个符号，读的时候 ¥ 和 ￥ 都认')
      .addText((t) => t.setValue(this.plugin.settings.currency)
        .onChange(async (v) => {
          this.plugin.settings.currency = v.trim() || '¥';
          await this.plugin.saveSettings();
          this.plugin.refreshPanels();
        }));

    new Setting(containerEl)
      .setName('分类标签前缀')
      .setDesc('行尾用哪个符号带分类，默认 #。嫌 Obsidian 把账本算进标签可以改成 ·')
      .addText((t) => t.setValue(this.plugin.settings.catPrefix)
        .onChange(async (v) => {
          this.plugin.settings.catPrefix = v.trim() || '#';
          await this.plugin.saveSettings();
          this.plugin.refreshPanels();
        }));

    new Setting(containerEl)
      .setName('分类')
      .setDesc('用逗号隔开；面板里长按 chip 也能改或删')
      .addTextArea((t) => {
        t.setValue(this.plugin.settings.categories.join(', '));
        t.inputEl.rows = 2;
        t.onChange(async (v) => {
          const list = String(v).split(/[,，\s]+/).map((x) => normalizeCategoryName(x)).filter(Boolean);
          if (!list.length) return;
          this.plugin.settings.categories = normCategories(list);
          if (this.plugin.settings.categories.indexOf(this.plugin.settings.lastCat) === -1) {
            this.plugin.settings.lastCat = this.plugin.settings.categories[0];
          }
          await this.plugin.saveSettings();
          this.plugin.refreshPanels();
        });
      });

    const hint = containerEl.createDiv({ cls: 'mf-setting-hint' });
    hint.createEl('p', { text: '格式：- 2026-11-29  一点点  ¥12.90  #餐饮；老行没有分类标签就按「未分类」算。' });
hint.createEl('p', { text: '面板右上角的 ＋ 记一笔，输入框里可以带日期：11-28 12.9 一点点。' });
    hint.createEl('p', { text: '外部一步记账：obsidian://moneyfly?amount=12.9&item=一点点&cat=餐饮' });
    hint.createEl('p', { text: '在任意笔记里写一行 ```moneyfly 就能内嵌这个面板。' });
  }
}

/* 给测试用的内部函数；插件本身不依赖它 */
MoneyFlyPlugin.__internals = {
  LEDGER_RE,
  normalizeCategoryName,
  normCategories,
  sumAmounts,
  parseLedgerLine,
  parseLedgerContent,
  fmtMoney,
  moneyLabel,
  ledgerLine,
  setLineCategory,
  insertLedgerLine,
  removeLedgerLine,
  replaceLedgerLine,
  parseQuickEntry,
  parseDatePrefix,
  dayLabel,
  monthLabel,
  shiftDay,
  shiftMonth,
  monthDays,
  dayTotals,
  monthStats,
  topParts,
  pctOf,
  fmtPct,
  colorForCategory,
  statusKey,
  fmtMoneyShort,
  previewText,
  targetDayText,
  monthTitle,
  iconForCategory,
  recentEntries,
  groupByDay
};

module.exports = MoneyFlyPlugin;
