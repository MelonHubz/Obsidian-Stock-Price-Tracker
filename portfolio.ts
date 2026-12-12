import { App, MarkdownRenderChild, Modal, Notice, Setting, setIcon } from 'obsidian';
import { MarketSnapshot, QuoteProvider, SymbolResolver } from './market';
import {
	ParsedPortfolio,
	PortfolioState,
	PortfolioSummary,
	PricedHolding,
	QuoteMap,
	Transaction,
	TxType,
} from './portfolio-types';
import { buildState, formatTransaction, parsePortfolio, priceState, today } from './portfolio-data';

export interface PortfolioDeps {
	app: App;
	getQuote: QuoteProvider;
	resolveSymbol: SymbolResolver; // ticker as written -> Yahoo symbol
	appendLine: (line: string) => Promise<void>; // appends a transaction line to this block in the note
	refreshMs: number;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const CASH_KEY = '$cash'; // '$' can't appear in a ticker, so this never collides
const PIE_COLORS = 10;
const PIE = { c: 100, outer: 88, inner: 56, pop: 7 };
const TITLE_RE = /^\s*title\s*:\s*(.*)$/i;
const EXAMPLE = [
	'title: My portfolio',
	'2026-01-05 deposit 10000',
	'2026-01-06 buy AAPL 10 @ 150 fee 1',
	'2026-03-01 sell AAPL 5 @ 180',
	'2026-04-01 dividend AAPL 12.50',
].join('\n');

/* ---------- formatting ---------- */

function fmtMoney(v: number, currency: string | undefined, digits = 2): string {
	try {
		return new Intl.NumberFormat(undefined, {
			style: 'currency',
			currency: currency || 'USD',
			minimumFractionDigits: digits,
			maximumFractionDigits: digits,
		}).format(v);
	} catch {
		return v.toFixed(digits);
	}
}

/** Per-share prices: more decimals for penny stocks and small crypto. */
function fmtPrice(v: number, currency: string | undefined): string {
	return fmtMoney(v, currency, Math.abs(v) > 0 && Math.abs(v) < 1 ? 4 : 2);
}

function sign(v: number): string {
	return v > 0 ? '+' : v < 0 ? '−' : '';
}

function fmtSignedMoney(v: number, currency: string | undefined): string {
	return sign(v) + fmtMoney(Math.abs(v), currency);
}

function fmtSignedPct(v: number): string {
	return `${sign(v)}${Math.abs(v).toFixed(2)}%`;
}

function fmtWeight(w: number): string {
	return `${(w * 100).toFixed(1)}%`;
}

function fmtShares(n: number): string {
	return n.toLocaleString(undefined, { maximumFractionDigits: 6 });
}

function trendCls(v: number | null | undefined): string {
	if (v === null || v === undefined || v === 0) return 'stp-flat';
	return v > 0 ? 'stp-up' : 'stp-down';
}

const DASH = '—';

/* ---------- SVG geometry ---------- */

function polar(r: number, angle: number): [number, number] {
	return [PIE.c + r * Math.cos(angle), PIE.c + r * Math.sin(angle)];
}

function n2(v: number): string {
	return (Math.round(v * 1000) / 1000).toString();
}

/**
 * Path for one ring segment between angles a0 and a1 (radians, 0 = 3 o'clock, clockwise).
 * A (near-)full circle is drawn as two half arcs per edge, since one SVG arc can't close a circle.
 */
function ringPath(a0: number, a1: number, R: number, r: number): string {
	const span = a1 - a0;
	if (span >= Math.PI * 2 - 1e-6) {
		const [ox0, oy0] = polar(R, a0);
		const [ox1, oy1] = polar(R, a0 + Math.PI);
		const [ix0, iy0] = polar(r, a0);
		const [ix1, iy1] = polar(r, a0 + Math.PI);
		return (
			`M${n2(ox0)} ${n2(oy0)}A${R} ${R} 0 1 1 ${n2(ox1)} ${n2(oy1)}A${R} ${R} 0 1 1 ${n2(ox0)} ${n2(oy0)}Z` +
			`M${n2(ix0)} ${n2(iy0)}A${r} ${r} 0 1 0 ${n2(ix1)} ${n2(iy1)}A${r} ${r} 0 1 0 ${n2(ix0)} ${n2(iy0)}Z`
		);
	}
	const large = span > Math.PI ? 1 : 0;
	const [ox0, oy0] = polar(R, a0);
	const [ox1, oy1] = polar(R, a1);
	const [ix1, iy1] = polar(r, a1);
	const [ix0, iy0] = polar(r, a0);
	return (
		`M${n2(ox0)} ${n2(oy0)}A${R} ${R} 0 ${large} 1 ${n2(ox1)} ${n2(oy1)}` +
		`L${n2(ix1)} ${n2(iy1)}A${r} ${r} 0 ${large} 0 ${n2(ix0)} ${n2(iy0)}Z`
	);
}

function svgEl<K extends keyof SVGElementTagNameMap>(
	parent: Element,
	tag: K,
	attrs: Record<string, string | number> = {},
	cls?: string
): SVGElementTagNameMap[K] {
	const el = parent.ownerDocument.createElementNS(SVG_NS, tag);
	for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
	if (cls) el.setAttribute('class', cls);
	parent.appendChild(el);
	return el;
}

/* ---------- block ---------- */

interface Slice {
	key: string;
	label: string;
	value: number;
	frac: number;
	color: number;
	a0: number;
	a1: number;
}

interface Keyed {
	slice?: SVGPathElement;
	legend?: HTMLElement;
	row?: HTMLElement;
}

type Detail = { kind: 'holding'; h: PricedHolding } | { kind: 'cash'; value: number; weight: number | null };

export class StockPortfolioBlock extends MarkdownRenderChild {
	private alive = false;
	private title = 'Portfolio';
	private parsed: ParsedPortfolio = { transactions: [], issues: [] };
	private state: PortfolioState | null = null;
	private summary: PortfolioSummary | null = null;
	private currency = 'USD';
	private updatedAt: number | null = null;
	private loading = false;
	private loadError: string | null = null;

	// highlight state: hover (mouse/pen), keyboard focus, tap/Enter pin
	private hoverKey: string | null = null;
	private hoverOnSlice = false;
	private focusKey: string | null = null;
	private pinnedKey: string | null = null;
	private pinOnSlice = false;
	private lastPointer = 'mouse';
	private tipAt: { x: number; y: number } | null = null; // pointer position inside the pie area

	private keyed = new Map<string, Keyed>();
	private slices = new Map<string, Slice>();
	private details = new Map<string, Detail>();
	private pieAreaEl: HTMLElement | null = null;
	private svgEl: SVGSVGElement | null = null;
	private centerEl: HTMLElement | null = null;
	private tipEl: HTMLElement | null = null;
	private refreshBtn: HTMLElement | null = null;
	private updatedEl: HTMLElement | null = null;

	constructor(containerEl: HTMLElement, private source: string, private deps: PortfolioDeps) {
		super(containerEl);
	}

	onload() {
		this.alive = true;
		this.containerEl.addClass('stp-portfolio');
		try {
			this.title = parseTitle(this.source) ?? 'Portfolio';
			this.parsed = parsePortfolio(this.source);
			this.parsed.issues = this.parsed.issues.filter((i) => !TITLE_RE.test(i.text));
			if (this.parsed.transactions.length > 0) {
				this.state = buildState(this.parsed.transactions);
				this.summary = priceState(this.state, new Map());
				this.currency = pickCurrency(this.summary);
			}
			this.registerInteractions();
			this.render();
			if (this.state && this.state.holdings.length > 0) void this.refresh();
			if (this.deps.refreshMs > 0) {
				this.registerInterval(
					window.setInterval(() => {
						if (this.containerEl.offsetParent === null || this.loading) return;
						if (this.state && this.state.holdings.length > 0) void this.refresh();
					}, this.deps.refreshMs)
				);
			}
		} catch (error) {
			this.showError(error);
		}
	}

	onunload() {
		this.alive = false;
	}

	private async refresh() {
		const state = this.state;
		if (!state || this.loading) return;
		this.loading = true;
		this.refreshBtn?.addClass('stp-pf-spinning');
		this.containerEl.addClass('stp-pf-loading');
		try {
			const symbols = Array.from(new Set(state.holdings.map((h) => h.symbol)));
			const results = await Promise.all(
				symbols.map(async (sym): Promise<[string, MarketSnapshot] | null> => {
					try {
						return [sym, await this.deps.getQuote(this.deps.resolveSymbol(sym))];
					} catch {
						return null;
					}
				})
			);
			if (!this.alive) return;
			const quotes: QuoteMap = new Map();
			for (const r of results) if (r) quotes.set(r[0], r[1]);
			this.summary = priceState(state, quotes);
			this.currency = pickCurrency(this.summary);
			this.updatedAt = Date.now();
			this.loadError = null;
		} catch (error) {
			this.loadError = error instanceof Error ? error.message : String(error);
		} finally {
			this.loading = false;
			this.containerEl.removeClass('stp-pf-loading');
		}
		if (!this.alive) return;
		try {
			this.render();
		} catch (error) {
			this.showError(error);
		}
	}

	private showError(error: unknown) {
		const el = this.containerEl;
		el.empty();
		el.addClass('stp-portfolio');
		const box = el.createDiv({ cls: 'stp-pf-error' });
		box.createDiv({ cls: 'stp-pf-error-title', text: 'Could not show this portfolio' });
		box.createDiv({ text: error instanceof Error ? error.message : String(error) });
	}

	/* ----- rendering ----- */

	private render() {
		const root = this.containerEl;
		root.empty();
		this.keyed.clear();
		this.slices.clear();
		this.details.clear();
		this.pieAreaEl = this.svgEl = this.centerEl = this.tipEl = null;

		this.renderHeader(root);
		const summary = this.summary;
		if (!summary || this.parsed.transactions.length === 0) {
			this.renderEmpty(root);
			this.renderIssues(root, null);
			return;
		}
		for (const h of summary.holdings) this.details.set(h.symbol, { kind: 'holding', h });
		if (summary.tracksCash) {
			this.details.set(CASH_KEY, { kind: 'cash', value: summary.cash, weight: summary.cashWeight });
		}
		this.renderPie(root, summary);
		this.renderTiles(root, summary);
		this.renderTable(root, summary);
		this.renderClosed(root, summary);
		this.renderIssues(root, summary);
		root.createDiv({
			cls: 'stp-pf-foot',
			text: 'Average-cost method · prices from Yahoo Finance, may be delayed',
		});
		// Drop highlight state for keys that no longer exist.
		if (this.hoverKey && !this.details.has(this.hoverKey)) this.hoverKey = null;
		if (this.focusKey && !this.details.has(this.focusKey)) this.focusKey = null;
		if (this.pinnedKey && !this.details.has(this.pinnedKey)) this.pinnedKey = null;
		this.applyHighlight();
	}

	private renderHeader(root: HTMLElement) {
		const head = root.createDiv({ cls: 'stp-pf-head' });
		head.createDiv({ cls: 'stp-pf-title', text: this.title });
		const actions = head.createDiv({ cls: 'stp-pf-actions' });
		this.updatedEl = actions.createSpan({ cls: 'stp-pf-updated' });
		if (this.loadError) this.updatedEl.setText('could not update prices');
		else if (this.updatedAt !== null) {
			this.updatedEl.setText(
				`updated ${new Date(this.updatedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
			);
		} else if (this.state && this.state.holdings.length > 0) this.updatedEl.setText('loading prices…');

		if (this.state && this.state.holdings.length > 0) {
			const refresh = actions.createEl('button', {
				cls: 'clickable-icon stp-pf-refresh',
				attr: { 'aria-label': 'Refresh prices', type: 'button' },
			});
			setIcon(refresh, 'refresh-cw');
			if (this.loading) refresh.addClass('stp-pf-spinning');
			this.registerDomEvent(refresh, 'click', () => void this.refresh());
			this.refreshBtn = refresh;
		}
		this.addButton(actions);
	}

	private addButton(parent: HTMLElement): HTMLButtonElement {
		const btn = parent.createEl('button', { cls: 'stp-pf-add', attr: { type: 'button' } });
		setIcon(btn.createSpan({ cls: 'stp-pf-add-icon' }), 'plus');
		btn.createSpan({ text: 'Add transaction' });
		this.registerDomEvent(btn, 'click', () => {
			new AddTransactionModal(this.deps.app, this.deps.appendLine).open();
		});
		return btn;
	}

	private renderEmpty(root: HTMLElement) {
		const box = root.createDiv({ cls: 'stp-pf-empty' });
		box.createDiv({ cls: 'stp-pf-empty-title', text: 'No transactions yet' });
		box.createEl('p', {
			text:
				'Write one transaction per line in this block: buy, sell, deposit, withdraw or dividend. ' +
				'The date is optional; lines starting with # are ignored. For example:',
		});
		box.createEl('pre', { cls: 'stp-pf-example' }).createEl('code', { text: EXAMPLE });
		box.createEl('p', { text: 'Or use the button to add one without typing the syntax.' });
		this.addButton(box);
	}

	private renderPie(root: HTMLElement, s: PortfolioSummary) {
		const section = root.createDiv({ cls: 'stp-pie-section' });
		const area = section.createDiv({ cls: 'stp-pie-area' });
		this.pieAreaEl = area;

		// slices: priced holdings, then cash
		const parts: Omit<Slice, 'frac' | 'a0' | 'a1'>[] = [];
		s.holdings.forEach((h, i) => {
			if (h.value !== null && h.value > 0) {
				parts.push({ key: h.symbol, label: h.symbol, value: h.value, color: i % PIE_COLORS });
			}
		});
		if (s.tracksCash && s.cash > 0) parts.push({ key: CASH_KEY, label: 'Cash', value: s.cash, color: -1 });
		const total = parts.reduce((a, p) => a + p.value, 0);

		const svg = svgEl(area, 'svg', { viewBox: '0 0 200 200', role: 'group' }, 'stp-pie-svg');
		svg.setAttribute('aria-roledescription', 'pie chart of holdings by value');
		const centerId = `stp-pie-center-${Math.random().toString(36).slice(2, 10)}`;
		this.svgEl = svg;
		svgEl(svg, 'circle', { cx: PIE.c, cy: PIE.c, r: (PIE.outer + PIE.inner) / 2, 'stroke-width': PIE.outer - PIE.inner }, 'stp-pie-track');

		let angle = -Math.PI / 2;
		for (const p of parts) {
			if (total <= 0) break;
			const frac = p.value / total;
			const span = frac * Math.PI * 2;
			const slice: Slice = { ...p, frac, a0: angle, a1: angle + span };
			angle += span;
			if (frac < 0.0005) continue; // invisible sliver; still listed in the legend
			const colorCls = slice.color < 0 ? 'stp-pie-cash' : `stp-pie-c${slice.color}`;
			const path = svgEl(svg, 'path', { d: ringPath(slice.a0, slice.a1, PIE.outer, PIE.inner) }, `stp-pie-slice ${colorCls}`);
			path.setAttribute('tabindex', '0');
			path.setAttribute('role', 'button');
			path.setAttribute('data-stp-key', slice.key);
			// Named by the donut's center, which shows this slice while it has focus. Not aria-label (Obsidian's
			// tooltips throw on SVG elements with one) and not <title> (its native tooltip covers ours).
			path.setAttribute('aria-labelledby', centerId);
			const mid = (slice.a0 + slice.a1) / 2;
			const pop = frac >= 0.9999 ? 0 : PIE.pop;
			path.style.setProperty('--stp-pop-x', `${n2(Math.cos(mid) * pop)}px`);
			path.style.setProperty('--stp-pop-y', `${n2(Math.sin(mid) * pop)}px`);
			this.slices.set(slice.key, slice);
			this.keyedFor(slice.key).slice = path;
		}

		this.centerEl = area.createDiv({ cls: 'stp-pie-center', attr: { id: centerId, 'aria-live': 'polite' } });
		this.tipEl = area.createDiv({ cls: 'stp-pie-tip' });
		this.tipEl.setAttr('aria-hidden', 'true');

		const legend = section.createDiv({ cls: 'stp-pie-legend' });
		if (parts.length === 0) {
			legend.createDiv({
				cls: 'stp-pie-legend-empty',
				text: this.loading || this.updatedAt === null ? 'Loading prices…' : 'No prices available right now.',
			});
		}
		for (const p of parts) {
			const row = legend.createDiv({ cls: 'stp-pie-legend-row', attr: { 'data-stp-key': p.key } });
			row.createSpan({ cls: `stp-pie-dot ${p.color < 0 ? 'stp-pie-cash' : `stp-pie-c${p.color}`}` });
			row.createSpan({ cls: 'stp-pie-legend-sym', text: p.label });
			const d = this.details.get(p.key);
			if (d && d.kind === 'holding' && d.h.name && d.h.name !== d.h.symbol) {
				row.createSpan({ cls: 'stp-pie-legend-name', text: d.h.name });
			}
			row.createSpan({ cls: 'stp-pie-legend-pct', text: total > 0 ? fmtWeight(p.value / total) : DASH });
			this.keyedFor(p.key).legend = row;
		}
	}

	private renderTiles(root: HTMLElement, s: PortfolioSummary) {
		const tiles = root.createDiv({ cls: 'stp-pf-tiles' });
		const cur = this.currency;
		const priced = s.holdings.length === 0 || s.holdings.some((h) => h.price !== null);
		const tile = (label: string, value: string, sub?: string, trend?: number | null) => {
			const t = tiles.createDiv({ cls: `stp-pf-tile ${trend === undefined ? '' : trendCls(trend)}` });
			t.createDiv({ cls: 'stp-pf-tile-label', text: label });
			t.createDiv({ cls: `stp-pf-tile-value${trend === undefined ? '' : ' stp-pf-delta'}`, text: value });
			if (sub) t.createDiv({ cls: `stp-pf-tile-sub${trend === undefined ? '' : ' stp-pf-delta'}`, text: sub });
		};
		tile('Total value', priced ? fmtMoney(s.totalValue, cur) : DASH);
		if (priced) {
			tile('Today', fmtSignedMoney(s.dayChange, cur), fmtSignedPct(s.dayChangePct), s.dayChange);
			tile(
				'Total return',
				fmtSignedMoney(s.totalReturn, cur),
				s.totalReturnPct === null ? undefined : fmtSignedPct(s.totalReturnPct),
				s.totalReturn
			);
			const basis = s.holdings.reduce((a, h) => a + (h.value !== null ? h.costBasis : 0), 0);
			tile('Unrealized', fmtSignedMoney(s.unrealized, cur), basis > 0 ? fmtSignedPct((s.unrealized / basis) * 100) : undefined, s.unrealized);
		} else {
			tile('Today', DASH);
			tile('Total return', DASH);
			tile('Unrealized', DASH);
		}
		tile('Realized', fmtSignedMoney(s.realized, cur), undefined, s.realized);
		if (s.dividends !== 0) tile('Dividends', fmtMoney(s.dividends, cur));
		if (s.tracksCash) {
			tile('Cash', fmtMoney(s.cash, cur), s.cashWeight === null ? undefined : `${fmtWeight(s.cashWeight)} of portfolio`);
		}
	}

	private renderTable(root: HTMLElement, s: PortfolioSummary) {
		if (s.holdings.length === 0 && !s.tracksCash) return;
		const wrap = root.createDiv({ cls: 'stp-pf-table-wrap' });
		const table = wrap.createEl('table', { cls: 'stp-pf-table' });
		const hr = table.createEl('thead').createEl('tr');
		const cols: [string, string][] = [
			['Symbol', 'stp-pf-col-sym'],
			['Shares', 'stp-pf-num stp-pf-col-shares'],
			['Avg cost', 'stp-pf-num stp-pf-col-avg'],
			['Price', 'stp-pf-num stp-pf-col-price'],
			['Value', 'stp-pf-num stp-pf-col-value'],
			['Today', 'stp-pf-num stp-pf-col-today'],
			['Unrealized', 'stp-pf-num stp-pf-col-unreal'],
			['Weight', 'stp-pf-num stp-pf-col-weight'],
		];
		for (const [label, cls] of cols) hr.createEl('th', { cls, text: label });
		const body = table.createEl('tbody');

		s.holdings.forEach((h) => {
			const cur = h.currency;
			const slice = this.slices.get(h.symbol);
			const tr = body.createEl('tr', { cls: 'stp-pf-row', attr: { 'data-stp-key': h.symbol } });
			const symTd = tr.createEl('td', { cls: 'stp-pf-col-sym' });
			const symLine = symTd.createDiv({ cls: 'stp-pf-sym' });
			symLine.createSpan({ cls: `stp-pie-dot ${slice ? `stp-pie-c${slice.color}` : 'stp-pie-none'}` });
			symLine.createSpan({ text: h.symbol });
			if (h.name && h.name !== h.symbol) symTd.createDiv({ cls: 'stp-pf-name', text: h.name });
			tr.createEl('td', { cls: 'stp-pf-num stp-pf-col-shares', text: fmtShares(h.shares) });
			tr.createEl('td', { cls: 'stp-pf-num stp-pf-col-avg', text: fmtPrice(h.avgCost, cur) });
			tr.createEl('td', { cls: 'stp-pf-num stp-pf-col-price', text: h.price === null ? DASH : fmtPrice(h.price, cur) });
			tr.createEl('td', { cls: 'stp-pf-num stp-pf-col-value', text: h.value === null ? DASH : fmtMoney(h.value, cur) });
			this.deltaCell(tr, 'stp-pf-col-today', h.dayChange, h.dayChangePct, cur);
			this.deltaCell(tr, 'stp-pf-col-unreal', h.unrealized, h.unrealizedPct, cur);
			tr.createEl('td', { cls: 'stp-pf-num stp-pf-col-weight', text: h.weight === null ? DASH : fmtWeight(h.weight) });
			this.keyedFor(h.symbol).row = tr;
		});

		if (s.tracksCash) {
			const tr = body.createEl('tr', { cls: 'stp-pf-row stp-pf-cash-row', attr: { 'data-stp-key': CASH_KEY } });
			const symLine = tr.createEl('td', { cls: 'stp-pf-col-sym' }).createDiv({ cls: 'stp-pf-sym' });
			symLine.createSpan({ cls: `stp-pie-dot ${this.slices.has(CASH_KEY) ? 'stp-pie-cash' : 'stp-pie-none'}` });
			symLine.createSpan({ text: 'Cash' });
			for (const c of ['stp-pf-col-shares', 'stp-pf-col-avg', 'stp-pf-col-price']) {
				tr.createEl('td', { cls: `stp-pf-num ${c}` });
			}
			tr.createEl('td', { cls: 'stp-pf-num stp-pf-col-value', text: fmtMoney(s.cash, this.currency) });
			tr.createEl('td', { cls: 'stp-pf-num stp-pf-col-today' });
			tr.createEl('td', { cls: 'stp-pf-num stp-pf-col-unreal' });
			tr.createEl('td', {
				cls: 'stp-pf-num stp-pf-col-weight',
				text: s.cashWeight === null ? DASH : fmtWeight(s.cashWeight),
			});
			this.keyedFor(CASH_KEY).row = tr;
		}
	}

	private deltaCell(tr: HTMLElement, col: string, amount: number | null, pct: number | null, cur: string | undefined) {
		const td = tr.createEl('td', { cls: `stp-pf-num ${col} ${trendCls(amount)}` });
		if (amount === null) {
			td.setText(DASH);
			return;
		}
		td.createDiv({ cls: 'stp-pf-delta', text: fmtSignedMoney(amount, cur) });
		if (pct !== null) td.createDiv({ cls: 'stp-pf-delta stp-pf-delta-pct', text: fmtSignedPct(pct) });
	}

	private renderClosed(root: HTMLElement, s: PortfolioSummary) {
		if (s.closed.length === 0) return;
		const details = root.createEl('details', { cls: 'stp-pf-closed' });
		details.createEl('summary', { text: `Closed positions (${s.closed.length})` });
		const table = details.createEl('table', { cls: 'stp-pf-table stp-pf-closed-table' });
		const hr = table.createEl('thead').createEl('tr');
		hr.createEl('th', { cls: 'stp-pf-col-sym', text: 'Symbol' });
		hr.createEl('th', { cls: 'stp-pf-num', text: 'Realized' });
		hr.createEl('th', { cls: 'stp-pf-num', text: 'Dividends' });
		const body = table.createEl('tbody');
		for (const h of s.closed) {
			const tr = body.createEl('tr');
			tr.createEl('td', { cls: 'stp-pf-col-sym', text: h.symbol });
			tr.createEl('td', { cls: `stp-pf-num ${trendCls(h.realized)}` }).createSpan({
				cls: 'stp-pf-delta',
				text: fmtSignedMoney(h.realized, this.currency),
			});
			tr.createEl('td', { cls: 'stp-pf-num', text: h.dividends ? fmtMoney(h.dividends, this.currency) : DASH });
		}
	}

	private renderIssues(root: HTMLElement, s: PortfolioSummary | null) {
		const lines: string[] = this.parsed.issues.map((i) => `Line ${i.line + 1}: ${i.message}`);
		if (s) {
			lines.push(...s.warnings);
			if (s.missing.length > 0 && this.updatedAt !== null) {
				lines.push(`Couldn't load a price for ${s.missing.join(', ')}.`);
			}
		}
		if (this.loadError) lines.push(`Prices could not be updated: ${this.loadError}`);
		if (lines.length === 0) return;
		const box = root.createDiv({ cls: 'stp-pf-issues' });
		box.createDiv({ cls: 'stp-pf-issues-title', text: lines.length === 1 ? '1 note' : `${lines.length} notes` });
		const ul = box.createEl('ul');
		for (const l of lines) ul.createEl('li', { text: l });
	}

	/* ----- details (donut center + tooltip) ----- */

	private currencyOf(key: string): string {
		const d = this.details.get(key);
		return (d && d.kind === 'holding' && d.h.currency) || this.currency;
	}

	private renderCenter(key: string | null) {
		const el = this.centerEl;
		const s = this.summary;
		if (!el || !s) return;
		el.empty();
		const d = key ? this.details.get(key) : undefined;
		if (!d) {
			el.removeClass('stp-pie-center-detail');
			el.createDiv({ cls: 'stp-pie-center-label', text: 'Total value' });
			const priced = s.holdings.length === 0 || s.holdings.some((h) => h.price !== null);
			el.createDiv({ cls: 'stp-pie-center-big', text: priced ? fmtMoney(s.totalValue, this.currency) : DASH });
			if (priced) {
				el.createDiv({
					cls: `stp-pie-center-line stp-pf-delta ${trendCls(s.dayChange)}`,
					text: `${fmtSignedMoney(s.dayChange, this.currency)} (${fmtSignedPct(s.dayChangePct)}) today`,
				});
			}
			return;
		}
		el.addClass('stp-pie-center-detail');
		if (d.kind === 'cash') {
			el.createDiv({ cls: 'stp-pie-center-sym', text: 'Cash' });
			el.createDiv({ cls: 'stp-pie-center-big', text: fmtMoney(d.value, this.currency) });
			if (d.weight !== null) el.createDiv({ cls: 'stp-pie-center-line', text: `${fmtWeight(d.weight)} of portfolio` });
			return;
		}
		const h = d.h;
		const cur = h.currency;
		el.createDiv({ cls: 'stp-pie-center-sym', text: h.symbol });
		if (h.name && h.name !== h.symbol) el.createDiv({ cls: 'stp-pie-center-name', text: h.name });
		el.createDiv({ cls: 'stp-pie-center-shares', text: `${fmtShares(h.shares)} ${h.shares === 1 ? 'share' : 'shares'}` });
		el.createDiv({ cls: 'stp-pie-center-big', text: h.value === null ? DASH : fmtMoney(h.value, cur) });
		el.createDiv({
			cls: 'stp-pie-center-line stp-pie-center-minor',
			text: `${h.weight === null ? DASH : fmtWeight(h.weight)} · avg ${fmtPrice(h.avgCost, cur)}`,
		});
		if (h.unrealized !== null) {
			el.createDiv({
				cls: `stp-pie-center-line stp-pf-delta ${trendCls(h.unrealized)}`,
				text: `${fmtSignedMoney(h.unrealized, cur)}${h.unrealizedPct === null ? '' : ` (${fmtSignedPct(h.unrealizedPct)})`}`,
			});
		}
		if (h.dayChangePct !== null) {
			el.createDiv({
				cls: `stp-pie-center-line stp-pie-center-minor stp-pf-delta ${trendCls(h.dayChangePct)}`,
				text: `${fmtSignedPct(h.dayChangePct)} today`,
			});
		}
	}

	private renderTip(key: string | null, fromSlice: boolean) {
		const tip = this.tipEl;
		const area = this.pieAreaEl;
		if (!tip || !area) return;
		const d = key ? this.details.get(key) : undefined;
		const slice = key ? this.slices.get(key) : undefined;
		if (!d || !slice || !fromSlice) {
			tip.removeClass('is-visible');
			return;
		}
		tip.empty();
		const head = tip.createDiv({ cls: 'stp-pie-tip-head' });
		head.createSpan({ cls: `stp-pie-dot ${slice.color < 0 ? 'stp-pie-cash' : `stp-pie-c${slice.color}`}` });
		const rows: [string, string, string?][] = [];
		if (d.kind === 'cash') {
			head.createSpan({ cls: 'stp-pie-tip-sym', text: 'Cash' });
			rows.push(['Value', fmtMoney(d.value, this.currency)]);
			rows.push(['Weight', d.weight === null ? DASH : fmtWeight(d.weight)]);
		} else {
			const h = d.h;
			const cur = h.currency;
			head.createSpan({ cls: 'stp-pie-tip-sym', text: h.symbol });
			if (h.name && h.name !== h.symbol) tip.createDiv({ cls: 'stp-pie-tip-name', text: h.name });
			rows.push(['Shares', fmtShares(h.shares), 'stp-pie-tip-strong']);
			rows.push(['Value', h.value === null ? DASH : fmtMoney(h.value, cur)]);
			rows.push(['Weight', h.weight === null ? DASH : fmtWeight(h.weight)]);
			rows.push(['Avg cost', fmtPrice(h.avgCost, cur)]);
			if (h.price !== null) rows.push(['Price', fmtPrice(h.price, cur)]);
			rows.push([
				'Unrealized',
				h.unrealized === null
					? DASH
					: `${fmtSignedMoney(h.unrealized, cur)}${h.unrealizedPct === null ? '' : ` (${fmtSignedPct(h.unrealizedPct)})`}`,
				`stp-pf-delta ${trendCls(h.unrealized)}`,
			]);
			rows.push([
				'Today',
				h.dayChangePct === null ? DASH : fmtSignedPct(h.dayChangePct),
				`stp-pf-delta ${trendCls(h.dayChangePct)}`,
			]);
		}
		const grid = tip.createDiv({ cls: 'stp-pie-tip-grid' });
		for (const [label, value, cls] of rows) {
			grid.createSpan({ cls: 'stp-pie-tip-label', text: label });
			grid.createSpan({ cls: `stp-pie-tip-value ${cls ?? ''}`, text: value });
		}

		// Position: at the pointer if hovering with a mouse, else at the slice's middle.
		const areaRect = area.getBoundingClientRect();
		let x: number;
		let y: number;
		if (this.hoverKey === key && this.tipAt) {
			x = this.tipAt.x;
			y = this.tipAt.y;
		} else {
			const svgRect = this.svgEl?.getBoundingClientRect() ?? areaRect;
			const scale = svgRect.width / 200;
			const mid = (slice.a0 + slice.a1) / 2;
			const [cx, cy] = polar((PIE.outer + PIE.inner) / 2, slice.frac >= 0.9999 ? -Math.PI / 2 : mid);
			x = svgRect.left - areaRect.left + cx * scale;
			y = svgRect.top - areaRect.top + cy * scale;
		}
		const rootRect = this.containerEl.getBoundingClientRect();
		tip.toggleClass('stp-pie-tip-left', areaRect.left + x + 240 > rootRect.right);
		tip.style.setProperty('--stp-tip-x', `${Math.round(x)}px`);
		tip.style.setProperty('--stp-tip-y', `${Math.round(y)}px`);
		tip.addClass('is-visible');
	}

	/* ----- interaction ----- */

	private keyedFor(key: string): Keyed {
		let k = this.keyed.get(key);
		if (!k) {
			k = {};
			this.keyed.set(key, k);
		}
		return k;
	}

	private activeKey(): string | null {
		return this.hoverKey ?? this.focusKey ?? this.pinnedKey;
	}

	private applyHighlight() {
		const key = this.activeKey();
		const hasSlice = key !== null && this.slices.has(key);
		this.containerEl.toggleClass('stp-pie-has-active', hasSlice);
		this.containerEl.toggleClass('stp-pf-has-active', key !== null && this.details.has(key));
		for (const [k, els] of this.keyed) {
			const on = k === key;
			els.slice?.classList.toggle('stp-pie-active', on);
			els.legend?.toggleClass('stp-pie-active', on);
			els.row?.toggleClass('stp-pie-active', on);
		}
		this.renderCenter(key);
		const fromSlice =
			this.hoverKey !== null
				? this.hoverOnSlice
				: this.focusKey !== null
					? true
					: this.pinnedKey !== null && this.pinOnSlice;
		this.renderTip(key, fromSlice);
	}

	private setTipFromPointer(e: PointerEvent) {
		const area = this.pieAreaEl;
		if (!area) return;
		const r = area.getBoundingClientRect();
		this.tipAt = { x: e.clientX - r.left, y: e.clientY - r.top };
	}

	/**
	 * Mouse over the block: which slice, legend row or table row is under it. Slices are found from
	 * the pointer's position (distance and angle from the center), because in Live Preview the editor
	 * doesn't always deliver pointer events to the SVG shapes themselves.
	 */
	private onPointer(e: PointerEvent) {
		if (e.pointerType === 'touch') return;
		const geo = this.pieHit(e);
		const hit = geo !== undefined ? geo : keyTarget(e.target);
		const key = hit ? hit.key : null;
		const onSlice = hit ? hit.isSlice : false;
		if (onSlice) this.setTipFromPointer(e);
		else this.tipAt = null;
		if (key !== this.hoverKey || onSlice !== this.hoverOnSlice) {
			this.hoverKey = key;
			this.hoverOnSlice = onSlice;
			this.applyHighlight();
		}
		if (onSlice) this.moveTip();
	}

	/** undefined: the pointer isn't over the pie. null: over the pie but not on a slice (the hole or a corner). */
	private pieHit(e: MouseEvent): { key: string; isSlice: boolean } | null | undefined {
		const area = this.pieAreaEl;
		if (!area) return undefined;
		const r = area.getBoundingClientRect();
		if (r.width <= 0 || e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) {
			return undefined;
		}
		const scale = (PIE.c * 2) / r.width;
		const x = (e.clientX - r.left) * scale - PIE.c;
		const y = (e.clientY - r.top) * scale - PIE.c;
		const dist = Math.hypot(x, y);
		if (dist < PIE.inner || dist > PIE.outer + PIE.pop) return null;
		let a = Math.atan2(y, x);
		if (a < -Math.PI / 2) a += Math.PI * 2;
		for (const [key, slice] of this.slices) {
			if (a >= slice.a0 && a < slice.a1) return { key, isSlice: true };
		}
		return null;
	}

	/** Keeps the floating tooltip next to the pointer. */
	private moveTip() {
		const tip = this.tipEl;
		const area = this.pieAreaEl;
		if (!tip || !area || !this.tipAt) return;
		const rootRect = this.containerEl.getBoundingClientRect();
		const areaRect = area.getBoundingClientRect();
		tip.toggleClass('stp-pie-tip-left', areaRect.left + this.tipAt.x + 240 > rootRect.right);
		tip.style.setProperty('--stp-tip-x', `${Math.round(this.tipAt.x)}px`);
		tip.style.setProperty('--stp-tip-y', `${Math.round(this.tipAt.y)}px`);
	}

	private registerInteractions() {
		const root = this.containerEl;
		this.registerDomEvent(root, 'pointerdown', (e) => {
			this.lastPointer = e.pointerType;
		});
		this.registerDomEvent(root, 'pointerover', (e) => this.onPointer(e));
		this.registerDomEvent(root, 'pointermove', (e) => this.onPointer(e));
		this.registerDomEvent(root, 'pointerleave', () => {
			if (this.hoverKey === null) return;
			this.hoverKey = null;
			this.hoverOnSlice = false;
			this.tipAt = null;
			this.applyHighlight();
		});
		this.registerDomEvent(root, 'click', (e) => {
			if (this.lastPointer === 'mouse') return; // mouse users get hover; taps toggle
			const geo = this.pieHit(e);
			const hit = geo !== undefined ? geo : keyTarget(e.target);
			if (hit) {
				const same = this.pinnedKey === hit.key;
				this.pinnedKey = same ? null : hit.key;
				this.pinOnSlice = !same && hit.isSlice;
			} else if (this.pinnedKey !== null) {
				this.pinnedKey = null;
			} else return;
			this.applyHighlight();
		});
		this.registerDomEvent(root, 'focusin', (e) => {
			const hit = keyTarget(e.target);
			// Mouse clicks also focus a slice; only keyboard focus (focus-visible) acts as hover.
			const node = e.target as Element | null;
			const visible = !!node && typeof node.matches === 'function' && node.matches(':focus-visible');
			const key = hit && hit.isSlice && visible ? hit.key : null;
			if (key === this.focusKey) return;
			this.focusKey = key;
			this.applyHighlight();
		});
		this.registerDomEvent(root, 'focusout', () => {
			if (this.focusKey === null) return;
			this.focusKey = null;
			// focusin on the next slice (if any) fires right after and sets it again
			this.applyHighlight();
		});
		this.registerDomEvent(root, 'keydown', (e) => {
			const hit = keyTarget(e.target);
			if (e.key === 'Escape' && (this.pinnedKey !== null || this.focusKey !== null)) {
				this.pinnedKey = null;
				const t = e.target as { blur?: () => void } | null;
				t?.blur?.();
				this.applyHighlight();
				return;
			}
			if (!hit || !hit.isSlice || (e.key !== 'Enter' && e.key !== ' ')) return;
			e.preventDefault();
			const same = this.pinnedKey === hit.key;
			this.pinnedKey = same ? null : hit.key;
			this.pinOnSlice = !same;
			this.applyHighlight();
		});
	}
}

/** Finds the nearest element tagged with data-stp-key (slice, legend row or table row). */
function keyTarget(target: EventTarget | null): { key: string; isSlice: boolean } | null {
	const node = target as Element | null;
	if (!node || typeof node.closest !== 'function') return null;
	const el = node.closest('[data-stp-key]');
	const key = el?.getAttribute('data-stp-key');
	if (!el || !key) return null;
	return { key, isSlice: el.classList.contains('stp-pie-slice') };
}

function parseTitle(source: string): string | null {
	for (const line of source.split('\n')) {
		const m = TITLE_RE.exec(line);
		if (m && m[1].trim()) return m[1].trim();
	}
	return null;
}

/** The currency for totals: shared by every holding, else USD. */
function pickCurrency(s: PortfolioSummary): string {
	const set = new Set(s.holdings.map((h) => h.currency).filter((c): c is string => !!c));
	return set.size === 1 ? Array.from(set)[0] : 'USD';
}

/* ---------- add transaction modal ---------- */

type Field = 'ticker' | 'shares' | 'price' | 'fee' | 'amount';

const TYPE_LABELS: [TxType, string][] = [
	['buy', 'Buy'],
	['sell', 'Sell'],
	['deposit', 'Deposit'],
	['withdraw', 'Withdraw'],
	['dividend', 'Dividend'],
];

const FIELDS_FOR: Record<TxType, Field[]> = {
	buy: ['ticker', 'shares', 'price', 'fee'],
	sell: ['ticker', 'shares', 'price', 'fee'],
	deposit: ['amount'],
	withdraw: ['amount'],
	dividend: ['ticker', 'amount'],
};

const TICKER_RE = /^[A-Z0-9^][A-Z0-9.\-=^]{0,19}$/;

function parseNumber(raw: string): number | null {
	const t = raw.trim().replace(/[,\s$]/g, '');
	if (!t) return null;
	const n = Number(t);
	return Number.isFinite(n) ? n : NaN;
}

function validDate(s: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
	const d = new Date(`${s}T00:00:00Z`);
	return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

class AddTransactionModal extends Modal {
	private type: TxType = 'buy';
	private values: Record<Field | 'date', string> = { date: today(), ticker: '', shares: '', price: '', fee: '', amount: '' };
	private settings = new Map<Field, Setting>();
	private errorEl: HTMLElement | null = null;
	private busy = false;

	constructor(app: App, private append: (line: string) => Promise<void>) {
		super(app);
	}

	onOpen() {
		const { contentEl } = this;
		this.modalEl.addClass('stp-pf-modal');
		this.titleEl.setText('Add transaction');

		new Setting(contentEl).setName('Type').addDropdown((d) => {
			for (const [value, label] of TYPE_LABELS) d.addOption(value, label);
			d.setValue(this.type).onChange((v) => {
				this.type = v as TxType;
				this.updateFields();
			});
		});
		new Setting(contentEl)
			.setName('Date')
			.setDesc('YYYY-MM-DD, leave empty for none.')
			.addText((t) => t.setPlaceholder('YYYY-MM-DD').setValue(this.values.date).onChange((v) => (this.values.date = v)));

		const text = (field: Field, name: string, placeholder: string, desc?: string) => {
			const s = new Setting(contentEl).setName(name).addText((t) => {
				t.setPlaceholder(placeholder).onChange((v) => (this.values[field] = v));
				if (field === 'ticker') {
					t.inputEl.autocapitalize = 'characters';
					t.inputEl.spellcheck = false;
				} else t.inputEl.inputMode = 'decimal';
			});
			if (desc) s.setDesc(desc);
			this.settings.set(field, s);
		};
		text('ticker', 'Ticker', 'AAPL');
		text('shares', 'Shares', '10');
		text('price', 'Price per share', '150.00');
		text('fee', 'Fee', '0', 'Optional.');
		text('amount', 'Amount', '1000.00');

		this.errorEl = contentEl.createDiv({ cls: 'stp-pf-modal-error' });
		new Setting(contentEl)
			.addButton((b) => b.setButtonText('Cancel').onClick(() => this.close()))
			.addButton((b) => b.setButtonText('Add').setCta().onClick(() => void this.submit()));

		this.scope.register([], 'Enter', () => {
			void this.submit();
			return false;
		});
		this.updateFields();
	}

	onClose() {
		this.contentEl.empty();
	}

	private updateFields() {
		const shown = FIELDS_FOR[this.type];
		for (const [field, s] of this.settings) s.settingEl.toggleClass('stp-pf-hidden', !shown.includes(field));
		const amount = this.settings.get('amount');
		amount?.setName(this.type === 'dividend' ? 'Amount received' : 'Amount');
		this.errorEl?.setText('');
	}

	private build(): Omit<Transaction, 'line'> | string {
		const type = this.type;
		const fields = FIELDS_FOR[type];
		const date = this.values.date.trim();
		if (date && !validDate(date)) return 'Enter the date as YYYY-MM-DD, or leave it empty.';
		const tx: Omit<Transaction, 'line'> = { date: date || null, type };
		if (fields.includes('ticker')) {
			const sym = this.values.ticker.trim().toUpperCase();
			if (!sym) return 'Enter a ticker.';
			if (!TICKER_RE.test(sym)) return 'Tickers use letters, digits, ".", "-", "=" or "^", e.g. AAPL, BRK-B, RY.TO.';
			tx.symbol = sym;
		}
		if (fields.includes('shares')) {
			const n = parseNumber(this.values.shares);
			if (n === null || isNaN(n) || n <= 0) return 'Shares must be a number greater than 0.';
			tx.shares = n;
		}
		if (fields.includes('price')) {
			const n = parseNumber(this.values.price);
			if (n === null || isNaN(n) || n <= 0) return 'Price must be a number greater than 0.';
			tx.price = n;
		}
		if (fields.includes('fee')) {
			const n = parseNumber(this.values.fee);
			if (n !== null && (isNaN(n) || n < 0)) return 'Fee must be a number of 0 or more, or empty.';
			if (n) tx.fee = n;
		}
		if (fields.includes('amount')) {
			const n = parseNumber(this.values.amount);
			if (n === null || isNaN(n) || n <= 0) return 'Amount must be a number greater than 0.';
			tx.amount = n;
		}
		return tx;
	}

	private async submit() {
		if (this.busy) return;
		const tx = this.build();
		if (typeof tx === 'string') {
			this.errorEl?.setText(tx);
			return;
		}
		this.busy = true;
		const line = formatTransaction(tx);
		try {
			await this.append(line);
			new Notice(`Added: ${line}`);
			this.close();
		} catch (error) {
			this.errorEl?.setText(`Could not add the line: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			this.busy = false;
		}
	}
}

