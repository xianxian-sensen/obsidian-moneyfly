# MoneyFly

A one-line expense tracker for Obsidian, modeled after the same idea as **Time River**:
type, tap once, done. The entry lands in your monthly ledger as one plain line of
Markdown — no tables, no database, no sync service.

```markdown
- 2026-11-29  一点点 四季奶青  ¥12.90  #餐饮
- 2026-11-29  话费  ¥29.94  #通讯
- 2026-11-28  谷子  ¥25  #游戏
```

Type the amount and what you bought in the same box — `12.9 一点点` or `一点点 12.9` both
work — pick a category, and press **记下**. That's the whole flow.

## Features

- **One input, then confirm.** Amount and item go in together (`12.9 一点点`, `¥12.9 一点点`,
  `12.9元 一点点`, `12.9一点点`). A live preview shows what will be written:
  `11月29日 · ¥12.90 · 一点点 · 餐饮` — the date is part of the line, so you always see where it lands.
- **Date in the same line.** Start with `11-28`, `11/28`, `11月28日`, `2026-11-28`, `昨天` or
  `前天`. Without one it goes to the day shown at the top. Tapping that day opens the system
  date picker directly.
- **Categories you pick, not guessed.** A row of chips above the input; the one you used last
  is pre-selected. Long-press a chip to rename or delete it, tap **+** to add one. Type `#餐饮`
  at the end of the input as a shortcut.
- **Old lines are never touched.** Your existing ledgers keep their exact text; a line with no
  `#category` simply counts as **未分类**.
- **Three tabs.** 记一笔 is the input plus today's entries; 流水 is the whole month grouped
  by day; 统计 has the month total, today / count / daily average, per-category share with a
  progress bar, and one bar per day (tap a bar to see that day's entries).
- **iOS-flavoured.** Typography follows Apple's type scale, every control is at least 44 pt,
  icons are inline SVG (Lucide) with a coloured dot as fallback, and colours come from the
  theme so light and dark both work.
- **Backdate.** Tap the date in the header to log something for yesterday, the day before, or
  any date. Entries are inserted in date order, and cross-month dates land in the right file.
- **Undo.** Add, edit, delete and cross-month moves can all be undone — 10 steps.
- **Plain text, same format as before.** `- YYYY-MM-DD  item  ¥amount  #category`. The
  `¥`-based Dataview summaries people already use keep working; the trailing tag is just a
  tag.
- **External entry point.** `obsidian://moneyfly?amount=12.9&item=奶茶&cat=餐饮` writes one
  entry from a shortcut, a script or another app.
- **Embeddable.** Put a ` ```moneyfly ` block in any note to get the panel inline.
- **Light.** No timers at all; the panel redraws only when the data actually changes; monthly
  files are cached by mtime, so switching tabs costs nothing.
- **Write-check.** A red banner if a write fails, plus a *Test write* command that writes and
  immediately removes a line.

## Data format

One file per month, under the folder you configure (default `记录/账本`):

```
记录/账本/2026-11.md
```

Each line:

```
- 2026-11-29  一点点 四季奶青  ¥12.90  #餐饮
```

- Date is `YYYY-MM-DD`, then two spaces, the item, two spaces, the amount, then an optional
  `#category`.
- Amounts are read tolerantly: `¥10`, `¥30.00+¥6.00` (the total counts as ¥36.00), full-width
  `￥`, and indented lines are all understood.
- Files whose name is not `YYYY-MM.md` (a summary note, for example) are never parsed.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| Ledger folder | `记录/账本` | Where the monthly files live |
| Currency symbol | `¥` | Used on new lines (both `¥` and `￥` are read) |
| Category tag prefix | `#` | Change it to `·` if you don't want the ledger to feed Obsidian's tag pane |
| Categories | 餐饮, 购物, 学习, 游戏, 订阅, 通讯, 其他 | Comma-separated; chips can be edited in the panel |
| Recent items | 8 | How many item names show under the input |

## Commands

- **打开记账面板**
- **记一笔…** — quick input without opening the panel
- **补记一笔…** — same, but logged to the day the panel is currently showing
- **撤销上一步**
- **测试写入（写一行再删掉）**

## Changelog

**1.0.0 — 2026-11-29 16:26** (first stable release, published as [release 1.0.0](https://github.com/xianxian-sensen/obsidian-moneyfly/releases/tag/1.0.0))

- Search across every month on the 流水 tab: type part of an item or category, results show a total and open straight into editing.

**0.1.1 — 2026-11-29**

- Redesigned to Apple's type scale with 44 pt targets, segmented control, Lucide line icons (colour dot as fallback), and cards.
- Date can be typed at the start of the input (`11-28`, `昨天`, `前天`, `2026-11-28`); tapping the date opens the system date picker.
- Merged the old home page into 记一笔, and dropped the duplicate donut from the statistics tab.

**0.1.0 — 2026-11-29**

- First release: one input for amount and item, categories as chips, three tabs (记一笔 / 流水 / 统计), backdate, undo (10 steps), cross-month files, plain-text lines with a trailing `#category`.

## Development

There is no build step: `main.js` is the plugin itself, written in plain CommonJS.
Edit it, copy the three files into a test vault, reload Obsidian.

```bash
npm test    # node --test, no dependencies
```

## License

MIT — see [LICENSE](LICENSE).

---

## 中文

给 Obsidian 用的「一行一账」记账插件，跟河流打点一个骨架：**打完就确认，确认完就是一行纯文本**。

```markdown
- 2026-11-29  一点点 四季奶青  ¥12.90  #餐饮
```

- **一根输入框**：金额和项目一起打，`12.9 一点点` 和 `一点点 12.9` 都认（带 ¥、元、块、
  黏在一起也行）。开头还能带日期（`11-28`、`昨天`、`11月28日`），下面实时显示
  `11月29日 · ¥12.90 · 一点点 · 餐饮`，按「记下」或回车才落盘
- **三个页签**：记一笔（输入＋当天流水）、流水（整月按天分组）、统计（本月支出、分类占比、
  每天柱状，点柱子看那天）
- **分类自己选**：输入框下面一排 chip，默认选上次用的那个；长按 chip 改名字或删掉，
  按「＋」加一个，也可以在输入末尾直接打 `#餐饮`
- **老账一行都不改**：没 `#分类` 的行按「未分类」统计；只有在面板里编辑那一行时才会动它，
  而且只增删行尾标签，中间的原文（比如 `¥10`）一个字不碰
- **账本页**：本月合计、笔数、有账天数的日均、分类环形图、每天一根柱。点哪天看那天的流水，
  点一条能改金额/项目/日期/分类，或者删掉
- **补记**：点顶部日期就能记到昨天、前天或任意一天；按日期有序插入，跨月自动进对应文件
- **撤销**：新增、修改、删除、跨月移动都能退，最多 10 步
- **格式没变**：还是 `- 日期  项目  ¥金额`，行尾多一个 `#分类`；你已经写好的 Dataview
  汇总脚本照常能用
- **外部一步记账**：`obsidian://moneyfly?amount=12.9&item=奶茶&cat=餐饮`
- **内嵌**：笔记里写 ` ```moneyfly ` 就出面板
- **省电**：不起任何定时器，数据没变就不重绘，月度文件按修改时间缓存

数据全是纯 Markdown，卸载插件也能读。

## 更新记录

**1.0.0 — 2026-11-29 16:26**（首个正式版，发布记录见 [release 1.0.0](https://github.com/xianxian-sensen/obsidian-moneyfly/releases/tag/1.0.0)）

- 流水页加了跨月搜索：打项目或分类的一部分就能搜，结果头显示合计，点一条直接进编辑。

**0.1.1 — 2026-11-29**

- 界面按苹果字阶重做：可点区 ≥44pt、分段控件、Lucide 线性图标（取不到图标名时退回分类色小圆点）、卡片式排版。
- 输入框开头可以直接写日期（`11-28`、`昨天`、`前天`、`2026-11-28`）；点顶部日期直接调系统日历。
- 首页并进「记一笔」，统计页去掉和首页重复的环形图。

**0.1.0 — 2026-11-29**

- 第一个版本：一根输入框记金额和项目、分类 chip、三页签（记一笔／流水／统计）、补记、撤销 10 步、跨月自动进对应文件、行尾 `#分类` 的纯文本记录。

