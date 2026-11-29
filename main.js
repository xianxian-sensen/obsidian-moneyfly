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
  Platform, moment, normalizePath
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
  uiTab: 'record',   // record | report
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

  const m = /([¥￥]?)\s*(\d+(?:[.,]\d+)?)\s*(?:元|块)?/.exec(body);
  if (!m) return { ok: false, err: '金额呢' };
  const numText = String(m[2]);
  // 1,299 当千分位；12,5 当小数点
  const amount = Number(/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(numText)
    ? numText.replace(/,/g, '')
    : numText.replace(',', '.'));
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, err: '金额不对' };
  if (amount > 100000) return { ok: false, err: '金额太大了' };

  const rest = `${body.slice(0, m.index)} ${body.slice(m.index + m[0].length)}`;
  const item = rest.trim().replace(/\s+/g, ' ');
  if (!item) return { ok: false, err: '项目写一个' };

  if (cat && Array.isArray(categories) && categories.length && categories.indexOf(cat) === -1) {
    // 输入里写了个还没建的分类：直接用，顺手加进清单
    return { ok: true, amount, item, cat, catIsNew: true };
  }
  return { ok: true, amount, item, cat };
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
    if (this.settings.uiTab !== 'report') this.settings.uiTab = 'record';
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
    if (isDayKey(v) && monthOf(v) === month) return v;
    const t = todayKey();
    return monthOf(t) === month ? t : `${month}-01`;
  }

  async setTab(tab) {
    this.settings.uiTab = tab === 'report' ? 'report' : 'record';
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
function previewText(parsed, cat, currency) {
  const cur = currency || '¥';
  if (!parsed || !parsed.ok) return (parsed && parsed.err) || '';
  const c = normalizeCategoryName(parsed.cat) || normalizeCategoryName(cat);
  return `${cur}${fmtMoney(parsed.amount)} · ${parsed.item}${c ? ` · ${c}` : ''}`;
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

    if (o.backdate) {
      contentEl.createDiv({ cls: 'mf-modal-day', text: dayLabel(o.day || todayKey()) });
    }

    const cats = normCategories(this.plugin.settings.categories);
    let activeCat = normalizeCategoryName(o.cat) || this.plugin.settings.lastCat || cats[0];

    const input = contentEl.createEl('input', {
      type: 'text',
      cls: 'mf-modal-input',
      attr: { placeholder: '12.9 一点点' }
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
        preview.setText(previewText(p, activeCat, this.plugin.settings.currency));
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
      await this.plugin.addEntry({
        day: o.day || todayKey(),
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

    const quick = contentEl.createDiv({ cls: 'mf-dayquick' });
    const today = todayKey();
    [['今天', today], ['昨天', shiftDay(today, -1)], ['前天', shiftDay(today, -2)]].forEach(([label, day]) => {
      const b = quick.createEl('button', { cls: `mf-chip${day === cur ? ' is-on' : ''}`, text: label });
      b.onclick = async () => { this.close(); await this.opts.onPick(day); };
    });

    const row = contentEl.createDiv({ cls: 'mf-modal-row' });
    row.createSpan({ cls: 'mf-modal-cap', text: '别的日子' });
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

/* ---------------- 渲染 ---------------- */

function fmtMoneyShort(n, currency) {
  const v = Number(n) || 0;
  const c = currency == null ? '¥' : currency;
  if (v >= 10000) return `${c}${(v / 10000).toFixed(1)}万`;
  if (v >= 1000) return `${c}${Math.round(v)}`;
  return `${c}${Number.isInteger(v) ? v : v.toFixed(1)}`;
}

async function renderMoneyUI(container, plugin, opts) {
  const o = opts || {};
  const tab = o.tab || plugin.settings.uiTab || 'record';

  // 正在打字就别重建
  const active = document.activeElement;
  if (active && container.contains(active) && /^(INPUT|TEXTAREA)$/.test(active.tagName)) return;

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

  if (!o.compact) {
    const seg = container.createDiv({ cls: 'mf-seg' });
    const go = async (target) => {
      await plugin.setTab(target);
      if (o.refresh) o.refresh();
    };
    [['record', '记一笔'], ['report', '账本']].forEach(([key, label]) => {
      const b = seg.createEl('button', { text: label, cls: tab === key ? 'is-on' : '' });
      b.onclick = () => go(key);
    });
  }

  if (tab === 'report' && !o.compact) {
    await renderReportPane(container, plugin, o);
    container.scrollTop = prevScroll;
    return;
  }

  renderRecordPane(container, plugin, status, o);
  container.scrollTop = prevScroll;
}

/* ---- 记一笔 ---- */

function renderRecordPane(container, plugin, status, o) {
  const day = status.day;
  const today = todayKey();
  const cur = plugin.settings.currency;

  /* 日期 + 当天合计 */
  const bar = container.createDiv({ cls: 'mf-datebar' });
  const left = bar.createDiv({ cls: 'mf-date' });
  const dateBtn = left.createEl('button', { cls: 'mf-date-btn', text: dayLabel(day) });
  dateBtn.onclick = () => new DayPickerModal(plugin.app, plugin, {
    day,
    onPick: (d) => plugin.setEditorDay(d)
  }).open();
  if (day !== today) {
    const back = left.createEl('button', { cls: 'mf-backtoday', text: '回今天' });
    back.onclick = () => plugin.setEditorDay(today);
  }

  const right = bar.createDiv({ cls: 'mf-total' });
  right.createSpan({ cls: 'mf-total-num', text: moneyLabel(status.total.total, cur) });
  right.createSpan({ cls: 'mf-total-cap', text: `${status.total.count} 笔` });

  /* 输入 */
  const form = container.createDiv({ cls: 'mf-form' });
  const input = form.createEl('input', {
    type: 'text', cls: 'mf-input',
    attr: { placeholder: '12.9 一点点', enterkeyhint: 'done', autocomplete: 'off' }
  });
  let activeCat = status.lastCat;
  const chipWrap = form.createDiv({ cls: 'mf-catwrap' });
  const paintChips = () => {
    chipWrap.empty();
    renderCatChips(chipWrap, plugin, activeCat, (c) => {
      activeCat = c;
      paintChips();
      update();
    });
  };
  paintChips();

  const preview = form.createDiv({ cls: 'mf-preview' });
  const go = form.createEl('button', { cls: 'mf-go', text: '记下' });

  const parsedNow = () => parseQuickEntry(input.value, normCategories(plugin.settings.categories));
  const update = () => {
    const p = parsedNow();
    if (!p.ok) {
      preview.setText(p.err);
      preview.addClass('is-err');
      go.disabled = true;
      go.addClass('is-off');
    } else {
      preview.setText(previewText(p, activeCat, cur));
      preview.removeClass('is-err');
      go.disabled = false;
      go.removeClass('is-off');
    }
  };

  const submit = async () => {
    const p = parsedNow();
    if (!p.ok) { new Notice(p.err); input.focus(); return; }
    const cat = normalizeCategoryName(p.cat) || normalizeCategoryName(activeCat);
    if (p.catIsNew && cat) await plugin.addCategory(cat);
    const line = await plugin.addEntry({ day, amount: p.amount, item: p.item, cat });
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

  /* 最近项目 */
  if (status.recent.length) {
    const recent = container.createDiv({ cls: 'mf-recent' });
    recent.createSpan({ cls: 'mf-recent-cap', text: '最近' });
    for (const item of status.recent) {
      const b = recent.createEl('button', { cls: 'mf-chip mf-chip-soft', text: item });
      b.onclick = () => {
        input.value = item;
        input.dispatchEvent(new Event('input'));
        input.focus();
      };
    }
  }

  /* 当天流水 */
  const list = container.createDiv({ cls: 'mf-list' });
  if (!status.entries.length) {
    list.createDiv({ cls: 'mf-empty', text: day === today ? '今天还没记' : '这一天还没有账' });
  } else {
    for (const e of status.entries) {
      const row = list.createDiv({ cls: 'mf-row' });
      const dot = row.createEl('i', { cls: 'mf-dot' });
      dot.style.background = colorForCategory(e.cat);
      const main = row.createDiv({ cls: 'mf-row-main' });
      main.createSpan({ cls: 'mf-row-item', text: e.item });
      main.createSpan({ cls: 'mf-row-cat', text: e.cat || '未分类' });
      row.createSpan({ cls: 'mf-row-amt', text: moneyLabel(e.amount, cur) });
      row.setAttribute('title', `${e.date} ${e.raw}`);
      row.onclick = () => new EditEntryModal(plugin.app, plugin, e).open();
    }
  }

  /* 撤销 */
  const foot = container.createDiv({ cls: 'mf-foot' });
  const undoBtn = foot.createEl('button', {
    cls: `mf-undo${status.undo ? '' : ' is-off'}`,
    text: status.undo ? `撤销上一步（${status.undo}）` : '撤销上一步'
  });
  undoBtn.disabled = !status.undo;
  undoBtn.onclick = () => plugin.undo();
  if (o.compact) return;
}

/* ---- 账本 ---- */

async function renderReportPane(container, plugin, o) {
  const rep = await plugin.buildReport();
  const { month, entries, stats } = rep;
  const cur = plugin.settings.currency;
  const nowMonth = moment().format('YYYY-MM');

  /* 月份切换 */
  const nav = container.createDiv({ cls: 'mf-monthbar' });
  const prev = nav.createEl('button', { cls: 'mf-arrow', text: '‹' });
  prev.onclick = () => plugin.setReportMonth(shiftMonth(month, -1));
  nav.createSpan({ cls: 'mf-monthlabel', text: monthLabel(month) });
  const next = nav.createEl('button', { cls: 'mf-arrow', text: '›' });
  next.onclick = () => { if (month < nowMonth) plugin.setReportMonth(shiftMonth(month, 1)); };
  if (month >= nowMonth) next.addClass('is-off');

  /* 三个数 */
  const mets = container.createDiv({ cls: 'mf-mets' });
  const met = (label, value, caption) => {
    const box = mets.createDiv({ cls: 'mf-met' });
    box.createSpan({ cls: 'mf-met-cap', text: label });
    box.createSpan({ cls: 'mf-met-num', text: value });
    if (caption) box.createSpan({ cls: 'mf-met-sub', text: caption });
  };
  met('本月合计', moneyLabel(stats.total, cur), `${stats.count} 笔`);
  met('有账的天数', String(stats.activeDays), `共 ${monthDays(month).length} 天`);
  met('日均', moneyLabel(stats.avg, cur), '按有账的天算');

  if (!stats.count) {
    const empty = container.createDiv({ cls: 'mf-empty mf-empty-big' });
    empty.setText(month === nowMonth ? '这个月还没记，回「记一笔」' : '这个月没有账');
    container.scrollTop = o && o.prevScroll ? o.prevScroll : 0;
    return;
  }

  /* 分类环形图 */
  renderDonut(container, stats, cur);

  /* 每天一根柱 */
  const barTitle = container.createDiv({ cls: 'mf-secttl' });
  barTitle.createSpan({ text: '每天花了多少' });
  renderDayBars(container, plugin, stats, month);

  /* 选中那天的流水 */
  const day = plugin.reportDay();
  const dayEntries = entries.filter((e) => e.date === day);
  const dayHead = container.createDiv({ cls: 'mf-secttl' });
  dayHead.createSpan({ text: dayLabel(day) });
  dayHead.createSpan({
    cls: 'mf-secttl-sub',
    text: dayEntries.length ? moneyLabel(dayTotals(dayEntries).total, cur) : '没记'
  });
  const list = container.createDiv({ cls: 'mf-list' });
  if (!dayEntries.length) {
    list.createDiv({ cls: 'mf-empty', text: '这一天没有账' });
  } else {
    for (const e of dayEntries) {
      const row = list.createDiv({ cls: 'mf-row' });
      const dot = row.createEl('i', { cls: 'mf-dot' });
      dot.style.background = colorForCategory(e.cat);
      const main = row.createDiv({ cls: 'mf-row-main' });
      main.createSpan({ cls: 'mf-row-item', text: e.item });
      main.createSpan({ cls: 'mf-row-cat', text: e.cat || '未分类' });
      row.createSpan({ cls: 'mf-row-amt', text: moneyLabel(e.amount, cur) });
      row.onclick = () => new EditEntryModal(plugin.app, plugin, e).open();
    }
  }
}

function renderDonut(container, stats, currency) {
  const parts = topParts(stats.cats, 6);
  const total = stats.total;
  const wrap = container.createDiv({ cls: 'mf-donut-wrap' });

  const cx = 56;
  const cy = 56;
  const r = 42;
  const sw = 15;
  const C = 2 * Math.PI * r;
  let off = 0;
  let circles = '';
  for (const p of parts) {
    const share = total ? p.sum / total : 0;
    const len = share * C;
    circles += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${escapeXml(colorForCategory(p.cat))}" `
      + `stroke-width="${sw}" stroke-dasharray="${len.toFixed(2)} ${(C - len).toFixed(2)}" `
      + `stroke-dashoffset="${(-off).toFixed(2)}" transform="rotate(-90 ${cx} ${cy})">`
      + `<title>${escapeXml(p.cat)} ${fmtMoney(p.sum)}（${fmtPct(share)}）</title></circle>`;
    off += len;
  }
  const donut = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  donut.setAttribute('class', 'mf-donut');
  donut.setAttribute('width', '112');
  donut.setAttribute('height', '112');
  donut.setAttribute('viewBox', '0 0 112 112');
  donut.innerHTML = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="rgba(148,163,184,.16)" stroke-width="${sw}"/>`
    + circles
    + `<text x="${cx}" y="${cy - 1}" text-anchor="middle" class="mf-donut-num">${escapeXml(fmtMoneyShort(total, currency))}</text>`
    + `<text x="${cx}" y="${cy + 13}" text-anchor="middle" class="mf-donut-cap">合计</text>`;
  wrap.appendChild(donut);

  const legend = wrap.createDiv({ cls: 'mf-legend' });
  const rows = stats.cats.length > 7 ? topParts(stats.cats, 8) : stats.cats;
  for (const p of rows) {
    const row = legend.createDiv({ cls: 'mf-leg' });
    const dot = row.createEl('i');
    dot.style.background = colorForCategory(p.cat);
    row.createSpan({ cls: 'mf-leg-nm', text: p.cat });
    row.createSpan({ cls: 'mf-leg-pct', text: fmtPct(pctOf(p.sum, total)) });
    row.createSpan({ cls: 'mf-leg-vl', text: moneyLabel(p.sum, currency) });
  }
}

function renderDayBars(container, plugin, stats, month) {
  const byDay = new Map(stats.days.map((d) => [d.day, d.sum]));
  const max = stats.days.reduce((a, d) => Math.max(a, d.sum), 0) || 1;
  const sel = plugin.reportDay();
  const wrap = container.createDiv({ cls: 'mf-bars' });
  for (const day of monthDays(month)) {
    const sum = byDay.get(day) || 0;
    const cell = wrap.createDiv({ cls: `mf-bar${day === sel ? ' is-sel' : ''}` });
    cell.setAttribute('title', `${day} ${moneyLabel(sum, plugin.settings.currency)}`);
    const track = cell.createDiv({ cls: 'mf-bar-track' });
    const fill = track.createDiv({ cls: 'mf-bar-fill' });
    fill.style.height = sum ? `${Math.max(8, (sum / max) * 100)}%` : '2px';
    if (!sum) fill.style.opacity = '.18';
    cell.createSpan({ cls: 'mf-bar-num', text: String(Number(day.slice(8))) });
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
    if (active && this.contentEl.contains(active) && /^(INPUT|TEXTAREA)$/.test(active.tagName)) {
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
    let key;
    if (tab === 'report') {
      const rep = await this.plugin.buildReport();
      extra.month = rep.month;
      extra.reportDay = this.plugin.reportDay();
      key = `${statusKey({ entries: rep.entries }, extra)}\u0003${rep.stats.count}:${fmtMoney(rep.stats.total)}`;
    } else {
      key = statusKey(status, extra);
    }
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

    new Setting(containerEl)
      .setName('最近项目显示几个')
      .setDesc('记完一笔，项目名会进「最近」那一排，点一下就能复用')
      .addText((t) => t.setValue(String(this.plugin.settings.recentCount))
        .onChange(async (v) => {
          const n = parseInt(v, 10);
          if (Number.isFinite(n) && n > 0 && n <= 16) {
            this.plugin.settings.recentCount = n;
            await this.plugin.saveSettings();
            this.plugin.refreshPanels();
          }
        }));

    const hint = containerEl.createDiv({ cls: 'mf-setting-hint' });
    hint.createEl('p', { text: '格式：- 2026-11-29  一点点  ¥12.90  #餐饮；老行没有分类标签就按「未分类」算。' });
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
  previewText
};

module.exports = MoneyFlyPlugin;
