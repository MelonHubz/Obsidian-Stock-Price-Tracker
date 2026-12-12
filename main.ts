import {
	App,
	DropdownComponent,
	Editor,
	MarkdownPostProcessorContext,
	MarkdownRenderChild,
	MarkdownView,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	SettingDefinitionItem,
	TFile,
	ToggleComponent,
	editorInfoField,
	editorLivePreviewField,
	requestUrl,
	setIcon,
} from 'obsidian';
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate } from '@codemirror/view';
import { RangeSetBuilder, Transaction } from '@codemirror/state';
import { StockEarningsBlock, nextEarnings } from './earnings';
import { TickerSuggest } from './suggest';
import { TICKER } from './ticker';
import type { MarketSnapshot } from './market';
import { StockPortfolioBlock } from './portfolio';
import { AlertManager } from './alerts';
import { AlertsModal, StockAlertsBlock } from './alerts-ui';
import type { PriceAlert } from './alert-types';

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

type RangeKey = '24H' | '1D' | '5D' | '1M' | '3M' | '6M' | 'YTD' | '1Y' | '5Y' | 'MAX';
type ChartType = 'line' | 'area' | 'candle';
type Session = 'pre' | 'regular' | 'post';

interface RangeSpec {
	range: string;
	interval: string;
	intraday: boolean;
	hours?: number;
}

interface StockData {
	symbol: string;
	price: number;
	bid: number;
	ask: number;
	change: number;
	changePercent: number;
}

interface StockLineInfo {
	symbol: string;
	line: number;
}

interface YahooMeta {
	symbol?: string;
	currency?: string;
	longName?: string;
	shortName?: string;
	instrumentType?: string;
	exchangeTimezoneName?: string;
	gmtoffset?: number;
	currentTradingPeriod?: {
		pre?: TradingPeriod;
		regular?: TradingPeriod;
		post?: TradingPeriod;
	};
	regularMarketPrice?: number;
	regularMarketTime?: number;
	regularMarketVolume?: number;
	regularMarketDayHigh?: number;
	regularMarketDayLow?: number;
	fiftyTwoWeekHigh?: number;
	fiftyTwoWeekLow?: number;
	previousClose?: number;
	chartPreviousClose?: number;
	bid?: number;
	ask?: number;
}

interface TradingPeriod {
	start: number;
	end: number;
	gmtoffset?: number;
}

interface YahooQuoteArrays {
	open?: (number | null)[];
	high?: (number | null)[];
	low?: (number | null)[];
	close?: (number | null)[];
	volume?: (number | null)[];
}

interface YahooResult {
	meta: YahooMeta;
	timestamp?: number[];
	indicators?: { quote?: YahooQuoteArrays[] };
}

interface YahooChartResponse {
	chart: {
		result: YahooResult[] | null;
		error: { code?: string; description?: string } | null;
	};
}

interface ChartPoint {
	t: number;
	o: number;
	h: number;
	l: number;
	c: number;
	v: number;
	s: Session;
}

interface ChartData {
	meta: YahooMeta;
	points: ChartPoint[];
}

interface ChartConfig {
	displaySymbol: string;
	apiSymbol: string;
	range: RangeKey;
	ranges: RangeKey[];
	type: ChartType;
	volume: boolean;
	/** From the block's `extended:` line; null = follow the "Show pre-market and after-hours" setting. */
	extended: boolean | null;
	height: number;
}

interface StockPluginSettings {
	showQuotes: boolean;
	autoChart: boolean;
	defaultRange: RangeKey;
	defaultType: ChartType;
	showExtended: boolean;
	tickerAutocomplete: boolean;
	alertSystemNotifications: boolean;
	alerts: PriceAlert[];
	watchlistCondensed: boolean;
	watchlistSort: WatchSort;
}

interface SparkConfig {
	symbols: string[];
	range: RangeKey;
}

type WatchSort = 'note' | 'symbol' | 'change-desc' | 'change-asc' | 'price-desc' | 'volume-desc';
type MarketStatus = 'open' | 'pre' | 'post' | 'closed';

/** One row of a watchlist, as shown in the block. */
interface WatchData {
	name: string;
	currency?: string;
	last: number;
	change: number;
	pct: number;
	volume: number;
	avgVolume: number;
	dayLow?: number;
	dayHigh?: number;
	yearLow?: number;
	yearHigh?: number;
	status: MarketStatus;
}

interface WatchItem {
	display: string;
	api: string;
	data?: WatchData;
	error?: boolean;
}

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

const YAHOO_CHART_URL = 'https://query1.finance.yahoo.com/v8/finance/chart/';
const CACHE_DURATION = 60000; // quotes: 1 minute
const UPDATE_INTERVAL = 60000; // refresh every minute

const RANGE_SPECS: Record<RangeKey, RangeSpec> = {
	'24H': { range: '1d', interval: '5m', intraday: true, hours: 24 },
	'1D': { range: '1d', interval: '5m', intraday: true },
	'5D': { range: '5d', interval: '15m', intraday: true },
	'1M': { range: '1mo', interval: '1d', intraday: false },
	'3M': { range: '3mo', interval: '1d', intraday: false },
	'6M': { range: '6mo', interval: '1d', intraday: false },
	'YTD': { range: 'ytd', interval: '1d', intraday: false },
	'1Y': { range: '1y', interval: '1d', intraday: false },
	'5Y': { range: '5y', interval: '1wk', intraday: false },
	'MAX': { range: 'max', interval: '1mo', intraday: false },
};

const DEFAULT_RANGES: RangeKey[] = ['1D', '5D', '1M', '3M', '6M', 'YTD', '1Y', '5Y', 'MAX'];

const RANGE_ALIASES: Record<string, RangeKey> = {
	'24H': '24H', '24HR': '24H', '24HRS': '24H', '24HOURS': '24H',
	'1D': '1D', 'D': '1D', 'DAY': '1D', 'TODAY': '1D',
	'5D': '5D', '1W': '5D', 'WEEK': '5D',
	'1M': '1M', '1MO': '1M', 'MONTH': '1M',
	'3M': '3M', '3MO': '3M',
	'6M': '6M', '6MO': '6M',
	'YTD': 'YTD',
	'1Y': '1Y', 'YEAR': '1Y',
	'5Y': '5Y',
	'MAX': 'MAX', 'ALL': 'MAX',
};

const CRYPTO_MAP: Record<string, string> = {
	BTC: 'BTC-USD',
	ETH: 'ETH-USD',
	DOGE: 'DOGE-USD',
	ADA: 'ADA-USD',
	SOL: 'SOL-USD',
	XRP: 'XRP-USD',
};

const DEFAULT_SETTINGS: StockPluginSettings = {
	showQuotes: true,
	autoChart: true,
	defaultRange: '1D',
	defaultType: 'area',
	showExtended: true,
	tickerAutocomplete: true,
	alertSystemNotifications: true,
	alerts: [],
	watchlistCondensed: false,
	watchlistSort: 'note',
};

const WATCH_SORTS: [WatchSort, string][] = [
	['note', 'Note order'],
	['symbol', 'Symbol (A–Z)'],
	['change-desc', '% change: high to low'],
	['change-asc', '% change: low to high'],
	['price-desc', 'Price: high to low'],
	['volume-desc', 'Volume: high to low'],
];

const WATCH_STATUS: Record<MarketStatus, { label: string; icon: string }> = {
	open: { label: 'Open', icon: 'sun' },
	pre: { label: 'Pre-market', icon: 'sunrise' },
	post: { label: 'After hours', icon: 'sunset' },
	closed: { label: 'Closed', icon: 'moon' },
};

/** The word that inserts a watchlist; never treated as a ticker. */
const WATCHLIST_WORD = 'WATCHLIST';
const EARNINGS_WORD = 'EARNINGS';
const PORTFOLIO_WORD = 'PORTFOLIO';
const ALERT_WORD = 'ALERT';
const PORTFOLIO_BLOCK = '```stock-portfolio\ntitle: My portfolio\n```';
const ALERTS_BLOCK = '```stock-alerts\n```';
/** How often price alerts are checked while Obsidian is open. */
const ALERT_INTERVAL = 60 * 1000;
const EARNINGS_COUNT = 8;

/** "$TICKER" anywhere on a line (the first one, or all with the global version). */
const TICKER_ON_LINE = new RegExp(`\\$(${TICKER})(?![A-Za-z0-9])`);
const TICKER_ON_LINE_G = new RegExp(TICKER_ON_LINE.source, 'g');
/** "$TICKER" right before the cursor, spaces allowed after it. */
const TICKER_AT_END = new RegExp(`\\$(${TICKER})\\s*$`);

/** True for words that turn into blocks ($WATCHLIST, $EARNINGS), not tickers. */
function isKeyword(symbol: string): boolean {
	return symbol === WATCHLIST_WORD || symbol === EARNINGS_WORD || symbol === PORTFOLIO_WORD || symbol === ALERT_WORD;
}
const WATCHLIST_BLOCK = '```stock-watchlist\n```';
const MAX_WATCH_SYMBOLS = 50;

const SVG_NS = 'http://www.w3.org/2000/svg';
let gradientCounter = 0;

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function rangeLabel(r: RangeKey): string {
	return r === 'MAX' ? 'Max' : r;
}

function parseRange(raw: string | undefined): RangeKey | undefined {
	if (!raw) return undefined;
	const key = raw.trim().toUpperCase().replace(/\s+/g, '');
	return RANGE_ALIASES[key];
}

function parseKeyValues(source: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const rawLine of source.split('\n')) {
		const idx = rawLine.indexOf(':');
		if (idx < 1) continue;
		const key = rawLine.slice(0, idx).trim().toLowerCase();
		const value = rawLine.slice(idx + 1).trim();
		if (key) out[key] = value;
	}
	return out;
}

/** Returns the text of a line, or '' if the line doesn't exist (e.g. the line below the last one). */
function lineAt(editor: Editor, n: number): string {
	return n >= 0 && n < editor.lineCount() ? editor.getLine(n) : '';
}

/** True when this editor change is the user typing a single space (not a paste, undo or plugin edit). */
function isTypedSpace(tr: Transaction): boolean {
	if (!tr.isUserEvent('input.type')) return false;
	let space = false;
	tr.changes.iterChanges((_fromA, _toA, _fromB, _toB, inserted) => {
		if (inserted.toString() === ' ') space = true;
	});
	return space;
}

/** True when this editor change is the user pressing Enter (a new line typed, not pasted). */
function isTypedEnter(tr: Transaction): boolean {
	if (!tr.isUserEvent('input')) return false;
	if (tr.isUserEvent('input.paste') || tr.isUserEvent('input.drop')) return false;
	let enter = false;
	tr.changes.iterChanges((_fromA, _toA, _fromB, _toB, inserted) => {
		if (inserted.lines === 2 && inserted.line(1).text.trim() === '' ) enter = true;
		else if (inserted.lines === 2 && /^[\s>*+\-\d.[\]x]*$/.test(inserted.line(2).text)) enter = true;
	});
	return enter;
}

function cleanSymbol(raw: string): string {
	return raw.replace(/^\$/, '').trim().toUpperCase();
}

function isValidSymbol(sym: string): boolean {
	return /^[A-Z0-9.^=-]{1,15}$/.test(sym);
}

function normalizeSymbol(symbol: string): string {
	return CRYPTO_MAP[symbol] ?? symbol;
}

function fmtNumber(v: number): string {
	const abs = Math.abs(v);
	const digits = abs >= 1000 ? 0 : abs >= 1 ? 2 : 4;
	return v.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function fmtMoney(v: number, currency: string | undefined): string {
	const digits = Math.abs(v) < 1 ? 4 : 2;
	try {
		return new Intl.NumberFormat(undefined, {
			style: 'currency',
			currency: currency ?? 'USD',
			minimumFractionDigits: digits,
			maximumFractionDigits: digits,
		}).format(v);
	} catch {
		return fmtNumber(v);
	}
}

function fmtVolume(v: number): string {
	return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 2 }).format(v);
}

function fmtDate(ts: number, range: RangeKey, tz: string | undefined, full: boolean): string {
	const d = new Date(ts * 1000);
	let opts: Intl.DateTimeFormatOptions;
	if (range === '1D' || range === '24H') {
		opts = full
			? { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }
			: { hour: 'numeric', minute: '2-digit' };
	} else if (range === '5D') {
		opts = full
			? { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }
			: { weekday: 'short', hour: 'numeric' };
	} else if (range === '5Y' || range === 'MAX') {
		opts = full
			? { month: 'short', day: 'numeric', year: 'numeric' }
			: { month: 'short', year: 'numeric' };
	} else {
		opts = full
			? { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }
			: { month: 'short', day: 'numeric' };
	}
	try {
		return new Intl.DateTimeFormat(undefined, { ...opts, timeZone: tz }).format(d);
	} catch {
		return new Intl.DateTimeFormat(undefined, opts).format(d);
	}
}

function chartTimeZone(meta: YahooMeta): string | undefined {
	// Crypto trades 24/7, so local time is more useful than the exchange zone.
	if (meta.instrumentType === 'CRYPTOCURRENCY') return undefined;
	return meta.exchangeTimezoneName;
}

function svgEl<K extends keyof SVGElementTagNameMap>(
	parent: Element,
	tag: K,
	attrs: Record<string, string | number> = {},
	cls?: string
): SVGElementTagNameMap[K] {
	const el = parent.ownerDocument.createElementNS(SVG_NS, tag);
	for (const [k, v] of Object.entries(attrs)) {
		el.setAttribute(k, String(v));
	}
	if (cls) el.setAttribute('class', cls);
	parent.appendChild(el);
	return el;
}

function computeChange(data: ChartData, range: RangeKey) {
	const pts = data.points;
	const last = data.meta.regularMarketPrice ?? pts[pts.length - 1].c;
	const base =
		range === '1D'
			? data.meta.chartPreviousClose ?? data.meta.previousClose ?? pts[0].c
			: pts[0].c;
	const change = last - base;
	const pct = base !== 0 ? (change / base) * 100 : 0;
	return { last, base, change, pct };
}

function parseChartConfig(source: string): ChartConfig | string {
	const kv = parseKeyValues(source);
	const symbol = cleanSymbol(kv['symbol'] ?? kv['ticker'] ?? '');
	if (!isValidSymbol(symbol)) {
		return 'Add a line like "symbol: AAPL" to show a chart.';
	}
	const apiSymbol = normalizeSymbol(symbol);
	const isCrypto = apiSymbol.endsWith('-USD');

	const range = parseRange(kv['range']) ?? '1D';

	let ranges: RangeKey[] = isCrypto ? ['24H', ...DEFAULT_RANGES] : [...DEFAULT_RANGES];
	if (kv['ranges']) {
		const parsed = kv['ranges']
			.split(/[,\s]+/)
			.map((r) => parseRange(r))
			.filter((r): r is RangeKey => r !== undefined);
		if (parsed.length > 0) ranges = parsed;
	}
	if (!ranges.includes(range)) ranges = [range, ...ranges];

	const typeRaw = (kv['type'] ?? 'area').toLowerCase();
	const type: ChartType = typeRaw.startsWith('candle') ? 'candle' : typeRaw === 'line' ? 'line' : 'area';

	const heightRaw = parseInt(kv['height'] ?? '', 10);
	const height = Number.isFinite(heightRaw) ? Math.min(500, Math.max(120, heightRaw)) : 220;

	return {
		displaySymbol: symbol,
		apiSymbol,
		range,
		ranges,
		type,
		volume: (kv['volume'] ?? 'true').toLowerCase() !== 'false',
		extended: kv['extended'] === undefined ? null : kv['extended'].toLowerCase() !== 'false',
		height,
	};
}

function parseSparkConfig(source: string): SparkConfig | string {
	const kv = parseKeyValues(source);
	const symbols = (kv['symbols'] ?? kv['symbol'] ?? '')
		.split(/[,\s]+/)
		.map(cleanSymbol)
		.filter((s) => isValidSymbol(s))
		.slice(0, 25);
	if (symbols.length === 0) {
		return 'Add a line like "symbols: AAPL, MSFT, BTC" to show sparklines.';
	}
	return { symbols, range: parseRange(kv['range']) ?? '1D' };
}

/**
 * Every ticker in a note, in the order it first appears: $TICKER mentions in the text,
 * plus the symbols of stock-chart and stock-sparkline blocks. Other code blocks are skipped.
 */
function extractNoteTickers(text: string): string[] {
	const out: string[] = [];
	const add = (raw: string) => {
		const sym = cleanSymbol(raw);
		if (sym && !isKeyword(sym) && isValidSymbol(sym) && !out.includes(sym)) {
			out.push(sym);
		}
	};
	let fence: string | null = null; // language of the code block we're inside, or null
	for (const line of text.split('\n')) {
		const f = line.match(/^\s*(?:```|~~~)\s*([\w-]*)/);
		if (f) {
			fence = fence === null ? f[1].toLowerCase() : null;
			continue;
		}
		if (fence === null) {
			// $TSLA, $BRK-B, $RY.TO ... but not $350.22, US$ or $WATCHLIST
			const re = new RegExp(`(?:^|[^\\w$])\\$(${TICKER})(?![A-Za-z0-9])`, 'g');
			let m: RegExpExecArray | null;
			while ((m = re.exec(line)) !== null) add(m[1]);
		} else if (fence === 'stock-chart' || fence === 'stock-earnings') {
			const m = line.match(/^\s*(?:symbol|ticker)\s*:\s*(\S+)/i);
			if (m) add(m[1]);
		} else if (fence === 'stock-sparkline') {
			const m = line.match(/^\s*symbols?\s*:\s*(.+)$/i);
			if (m) m[1].split(/[,\s]+/).forEach(add);
		}
		if (out.length >= MAX_WATCH_SYMBOLS) break;
	}
	return out;
}

/** Body classes that hide quote lines and the charts under them (see applyDisplaySettings). */
const HIDE_QUOTES_CLASS = 'stp-hide-quotes';
const HIDE_QUOTE_CHARTS_CLASS = 'stp-hide-quote-charts';
/** Class on a stock-chart block that sits directly under a quote line. */
const QUOTE_CHART_CLASS = 'stp-quote-chart';
/** Class on the element Obsidian wraps that chart in, so the gap it leaves can be hidden too. */
const QUOTE_CHART_WRAP_CLASS = 'stp-quote-chart-wrap';

/**
 * Marks the wrapper around a quote's chart: the editor's embed block, or the reading-view section.
 * Returns false while the chart isn't in place yet, so the caller can try again.
 */
function markQuoteChartWrapper(el: HTMLElement): boolean {
	const parent = el.parentElement;
	if (!parent) return false;
	if (parent.hasClass('cm-embed-block')) {
		parent.addClass(QUOTE_CHART_WRAP_CLASS);
		return true;
	}
	const grandparent = parent.parentElement;
	if (!grandparent) return false; // reading view builds sections first and adds them to the page after
	if (grandparent.hasClass('markdown-preview-section')) parent.addClass(QUOTE_CHART_WRAP_CLASS);
	return true;
}
/** Class on a quote line, in the editor and in reading view. */
const QUOTE_LINE_CLASS = 'stp-quote-line';

/** The ticker of a quote line like "🟢 **TSLA**: $250.00 | Bid: ...", or null if it isn't one. */
function quoteLineSymbol(text: string): string | null {
	const m = text.match(/^\s*(?:🟢|🔴)\s*\*\*([A-Z0-9.^=-]{1,15})\*\*:/u);
	return m ? m[1] : null;
}

const QUOTE_LINE_DECO = Decoration.line({ class: QUOTE_LINE_CLASS });

/** Line decorations that mark every quote line in the visible part of the editor. */
function buildQuoteLineDecos(view: EditorView): DecorationSet {
	const builder = new RangeSetBuilder<Decoration>();
	let last = -1;
	for (const { from, to } of view.visibleRanges) {
		let pos = from;
		while (pos <= to) {
			const line = view.state.doc.lineAt(pos);
			if (line.from > last && quoteLineSymbol(line.text)) {
				builder.add(line.from, line.from, QUOTE_LINE_DECO);
				last = line.from;
			}
			pos = line.to + 1;
		}
	}
	return builder.finish();
}

/**
 * While quote lines are hidden (Live Preview only), the cursor skips over them, so you can't
 * end up typing into a line you can't see.
 */
/**
 * True if a stock-chart block for `symbol` right under `prevLine` belongs to a ticker: the line
 * above is that ticker's quote line, or the $TICKER line itself (when quotes are turned off).
 */
function isTickerChart(prevLine: string, symbol: string): boolean {
	if (quoteLineSymbol(prevLine)) return true;
	const wanted = symbol.toUpperCase();
	for (const m of prevLine.toUpperCase().matchAll(TICKER_ON_LINE_G)) {
		if (m[1].toUpperCase() === wanted) return true;
	}
	return false;
}

/**
 * While quote lines or ticker charts are hidden (Live Preview only), the cursor skips over them,
 * so you can't end up typing into something you can't see.
 */
function hiddenQuoteRanges(view: EditorView): DecorationSet {
	// The editor's own window: notes can be open in pop-out windows too.
	const body = view.dom.ownerDocument.body;
	const hideQuotes = body.hasClass(HIDE_QUOTES_CLASS);
	const hideCharts = body.hasClass(HIDE_QUOTE_CHARTS_CLASS);
	if ((!hideQuotes && !hideCharts) || !view.state.field(editorLivePreviewField, false)) {
		return Decoration.none;
	}
	const doc = view.state.doc;
	const builder = new RangeSetBuilder<Decoration>();
	const add = (from: number, end: number) => {
		const to = end < doc.length ? end + 1 : end;
		if (to > from) builder.add(from, to, Decoration.mark({}));
	};
	let lastLine = 0;
	for (const { from, to } of view.visibleRanges) {
		let n = Math.max(doc.lineAt(from).number, lastLine + 1);
		const last = doc.lineAt(to).number;
		while (n <= last) {
			const line = doc.line(n);
			lastLine = n;
			if (hideQuotes && quoteLineSymbol(line.text)) {
				// From the end of the ticker line to the start of the next line.
				add(Math.max(0, line.from - 1), line.to);
			} else if (hideCharts && n > 1 && line.text.trim().startsWith('```stock-chart')) {
				let symbol = '';
				let close = -1;
				for (let k = n + 1; k <= Math.min(doc.lines, n + 30); k++) {
					const text = doc.line(k).text.trim();
					const m = text.match(/^symbol:\s*(\S+)/i);
					if (m) symbol = m[1];
					if (text.startsWith('```')) {
						close = k;
						break;
					}
				}
				const prev = doc.line(n - 1);
				if (close > 0 && symbol && isTickerChart(prev.text, symbol)) {
					// From the end of the line above to the start of the line after the block.
					add(prev.to, doc.line(close).to);
					n = close;
					lastLine = close;
				}
			}
			n++;
		}
	}
	return builder.finish();
}

/**
 * Reading view: wraps each quote line ("🟢 **TSLA**: $250.00 | ...") in a span, so the
 * "Show quotes under tickers" setting can hide it.
 */
/** Node type checks that also work in pop-out windows (no instanceof). */
function isTextNode(node: Node | null): node is Text {
	return node !== null && node.nodeType === Node.TEXT_NODE;
}
function isLineBreak(node: Node | null): node is HTMLElement {
	return node !== null && node.nodeName === 'BR';
}

function markQuoteLines(el: HTMLElement) {
	for (const strong of Array.from(el.querySelectorAll('strong'))) {
		const prev = strong.previousSibling;
		const next = strong.nextSibling;
		if (!isTextNode(prev) || !isTextNode(next)) continue;
		if (!/^[A-Z0-9.^=-]{1,15}$/.test(strong.textContent ?? '') || !/^: \$/.test(next.data)) continue;
		const emoji = prev.data.match(/(?:🟢|🔴) $/u);
		if (!emoji || emoji.index === undefined) continue;
		// The emoji must start a line.
		const before = prev.data.slice(0, emoji.index);
		if (before.trim() !== '' && !/\n[ \t]*$/.test(before)) continue;
		if (before.trim() === '' && !/\n/.test(before)) {
			const lead = prev.previousSibling;
			if (lead && !isLineBreak(lead)) continue;
		}
		const head = emoji.index > 0 ? prev.splitText(emoji.index) : prev;
		const nl = next.data.indexOf('\n');
		if (nl >= 0) next.splitText(nl);
		const span = createSpan({ cls: QUOTE_LINE_CLASS });
		head.before(span);
		span.append(head, strong, next);
		let lead = span.previousSibling;
		while (isTextNode(lead) && lead.data.trim() === '') lead = lead.previousSibling;
		if (isLineBreak(lead)) lead.addClass('stp-quote-br');
		const parent = span.parentElement;
		if (parent && parent.tagName === 'P' && (parent.textContent ?? '').trim() === (span.textContent ?? '').trim()) {
			parent.addClass('stp-quote-only');
		}
	}
}

/** Calendar day of a timestamp in the exchange's time zone, e.g. "2026-12-10". */
function exchangeDay(ts: number, tz: string | undefined): string {
	const opts: Intl.DateTimeFormatOptions = { year: 'numeric', month: '2-digit', day: '2-digit' };
	try {
		return new Intl.DateTimeFormat('en-CA', { ...opts, timeZone: tz }).format(new Date(ts * 1000));
	} catch {
		return new Intl.DateTimeFormat('en-CA', opts).format(new Date(ts * 1000));
	}
}

function marketStatus(meta: YahooMeta, nowSec: number): MarketStatus {
	if (meta.instrumentType === 'CRYPTOCURRENCY') return 'open';
	const p = meta.currentTradingPeriod;
	const inside = (t?: TradingPeriod) => t !== undefined && nowSec >= t.start && nowSec < t.end;
	if (!p) return 'closed';
	if (inside(p.regular)) return 'open';
	if (inside(p.pre)) return 'pre';
	if (inside(p.post)) return 'post';
	return 'closed';
}

/** Signed price change, with decimals based on the share price (4 below $1, otherwise 2). */
function fmtSigned(v: number, price: number): string {
	const digits = Math.abs(price) < 1 ? 4 : 2;
	const s = Math.abs(v).toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });
	return `${v >= 0 ? '+' : '-'}${s}`;
}

/** Volume with two decimals, e.g. 251.13M, 6.90M, 248.41K. */
function fmtVolume2(v: number): string {
	return new Intl.NumberFormat(undefined, {
		notation: 'compact',
		minimumFractionDigits: 2,
		maximumFractionDigits: 2,
	}).format(v);
}

function fmtPct(v: number): string {
	return `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;
}

function clamp01(v: number): number {
	return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
}

/* ------------------------------------------------------------------ */
/* Full interactive chart block                                        */
/* ------------------------------------------------------------------ */

class StockChartBlock extends MarkdownRenderChild {
	private range: RangeKey;
	private type: ChartType;
	private data: ChartData | null = null;
	private loading = false;
	private reloadPending = false;

	private nameEl!: HTMLElement;
	private priceEl!: HTMLElement;
	private changeEl!: HTMLElement;
	private extEl!: HTMLElement;
	private bodyEl!: HTMLElement;
	private footEl!: HTMLElement;
	private rangeBtns = new Map<RangeKey, HTMLButtonElement>();
	private typeBtns = new Map<ChartType, HTMLButtonElement>();

	constructor(
		containerEl: HTMLElement,
		private plugin: StockPricePlugin,
		private cfg: ChartConfig
	) {
		super(containerEl);
		this.range = cfg.range;
		this.type = cfg.type;
	}

	onload() {
		const el = this.containerEl;
		el.addClass('stp-chart');

		const head = el.createDiv({ cls: 'stp-head' });
		const titleWrap = head.createDiv({ cls: 'stp-title-wrap' });
		titleWrap.createSpan({ cls: 'stp-symbol', text: this.cfg.displaySymbol });
		this.nameEl = titleWrap.createSpan({ cls: 'stp-name' });
		const priceWrap = head.createDiv({ cls: 'stp-price-wrap' });
		this.priceEl = priceWrap.createSpan({ cls: 'stp-price', text: '…' });
		this.changeEl = priceWrap.createSpan({ cls: 'stp-change' });

		this.extEl = el.createDiv({ cls: 'stp-ext-note' });

		const bar = el.createDiv({ cls: 'stp-bar' });
		const rangeWrap = bar.createDiv({ cls: 'stp-ranges' });
		for (const r of this.cfg.ranges) {
			const btn = rangeWrap.createEl('button', { cls: 'stp-btn', text: rangeLabel(r) });
			this.registerDomEvent(btn, 'click', () => {
				this.range = r;
				this.syncButtons();
				void this.loadData();
			});
			this.rangeBtns.set(r, btn);
		}
		const typeWrap = bar.createDiv({ cls: 'stp-types' });
		const types: [ChartType, string][] = [['line', 'Line'], ['area', 'Area'], ['candle', 'Candles']];
		for (const [t, label] of types) {
			const btn = typeWrap.createEl('button', { cls: 'stp-btn', text: label });
			this.registerDomEvent(btn, 'click', () => {
				this.type = t;
				this.syncButtons();
				this.draw();
			});
			this.typeBtns.set(t, btn);
		}

		this.bodyEl = el.createDiv({ cls: 'stp-body' });
		this.footEl = el.createDiv({ cls: 'stp-foot' });
		this.syncButtons();
		this.plugin.chartBlocks.add(this);
		void this.loadData();

		this.registerInterval(
			window.setInterval(() => {
				// Skip while hidden: a background tab, or a chart hidden by the settings.
				if (this.containerEl.isConnected && this.containerEl.offsetParent !== null) {
					void this.loadData();
				}
			}, UPDATE_INTERVAL)
		);
	}

	onunload() {
		this.plugin.chartBlocks.delete(this);
	}

	/** True if this chart uses the "Show pre-market and after-hours" setting (no `extended:` line of its own). */
	followsExtendedSetting(): boolean {
		return this.cfg.extended === null;
	}

	/** Loads the chart again, e.g. after the extended-hours setting changed. */
	reload() {
		void this.loadData();
	}

	private syncButtons() {
		this.rangeBtns.forEach((btn, key) => btn.toggleClass('is-active', key === this.range));
		this.typeBtns.forEach((btn, key) => btn.toggleClass('is-active', key === this.type));
	}

	private async loadData() {
		if (this.loading) {
			// Load again once this one finishes, so a setting changed meanwhile isn't lost.
			this.reloadPending = true;
			return;
		}
		this.loading = true;
		this.bodyEl.addClass('stp-loading');
		try {
			const extended = this.cfg.extended ?? this.plugin.settings.showExtended;
			this.data = await this.plugin.fetchChart(this.cfg.apiSymbol, this.range, extended);
			this.draw();
			const hasExt = this.data.points.some((p) => p.s !== 'regular');
			this.footEl.setText(
				`Yahoo Finance · may be delayed${hasExt ? ' · gray = pre-market / after hours' : ''} · updated ${new Date().toLocaleTimeString()}`
			);
		} catch (error) {
			console.error(`Chart error for ${this.cfg.apiSymbol}:`, error);
			this.data = null;
			this.bodyEl.empty();
			this.bodyEl.createDiv({
				cls: 'stp-msg',
				text: `Couldn't load ${this.cfg.displaySymbol}. Check the symbol and your connection.`,
			});
			this.priceEl.setText('—');
			this.changeEl.setText('');
		} finally {
			this.loading = false;
			this.bodyEl.removeClass('stp-loading');
			if (this.reloadPending) {
				this.reloadPending = false;
				void this.loadData();
			}
		}
	}

	private draw() {
		const d = this.data;
		if (!d) return;
		const pts = d.points;
		const n = pts.length;
		const body = this.bodyEl;
		body.empty();

		this.nameEl.setText(d.meta.longName ?? d.meta.shortName ?? '');

		if (n < 2) {
			this.extEl.setText('');
			this.priceEl.setText('—');
			this.changeEl.setText('');
			body.createDiv({
				cls: 'stp-msg',
				text: 'No chart data for this range. The market may be closed.',
			});
			return;
		}

		const currency = d.meta.currency;
		const { last, base, change, pct } = computeChange(d, this.range);
		const up = change >= 0;
		this.containerEl.toggleClass('stp-up', up);
		this.containerEl.toggleClass('stp-down', !up);
		this.priceEl.setText(fmtMoney(last, currency));
		const sign = up ? '+' : '';
		this.changeEl.setText(`${sign}${fmtNumber(change)} (${sign}${pct.toFixed(2)}%)`);
		const lastPt = pts[n - 1];
		if (lastPt.s !== 'regular') {
			const diff = lastPt.c - last;
			const dp = last !== 0 ? (diff / last) * 100 : 0;
			const sg = diff >= 0 ? '+' : '';
			this.extEl.setText(
				`${lastPt.s === 'pre' ? 'Pre-market' : 'After hours'}: ${fmtMoney(lastPt.c, currency)}  ${sg}${diff.toFixed(2)} (${sg}${dp.toFixed(2)}%)`
			);
		} else {
			this.extEl.setText('');
		}

		/* ---- geometry ---- */
		const W = 640;
		const left = 6;
		const right = 58;
		const top = 8;
		const priceH = this.cfg.height;
		const maxVol = pts.reduce((m, p) => Math.max(m, p.v), 0);
		const showVol = this.cfg.volume && maxVol > 0;
		const gap = showVol ? 8 : 0;
		const volH = showVol ? 44 : 0;
		const axisH = 22;
		const H = top + priceH + gap + volH + axisH;
		const plotW = W - left - right;
		const candle = this.type === 'candle';

		let lo = Infinity;
		let hi = -Infinity;
		for (const p of pts) {
			lo = Math.min(lo, candle ? p.l : p.c);
			hi = Math.max(hi, candle ? p.h : p.c);
		}
		if (this.range === '1D') {
			lo = Math.min(lo, base);
			hi = Math.max(hi, base);
		}
		if (hi === lo) {
			hi += 1;
			lo -= 1;
		}
		const pad = (hi - lo) * 0.06;
		lo -= pad;
		hi += pad;

		const x = (i: number) => left + (plotW * (i + 0.5)) / n;
		const y = (v: number) => top + priceH * (1 - (v - lo) / (hi - lo));
		const volTop = top + priceH + gap;

		const root = svgEl(body, 'svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'xMidYMid meet' }, 'stp-svg');

		/* ---- grid + y labels ---- */
		for (let k = 0; k <= 4; k++) {
			const v = lo + ((hi - lo) * k) / 4;
			const gy = y(v);
			svgEl(root, 'line', { x1: left, x2: W - right, y1: gy, y2: gy }, 'stp-grid');
			const t = svgEl(root, 'text', { x: W - right + 6, y: gy + 4 }, 'stp-axis');
			t.textContent = fmtNumber(v);
		}

		/* ---- previous close baseline (1D) ---- */
		if (this.range === '1D') {
			const by = y(base);
			svgEl(root, 'line', { x1: left, x2: W - right, y1: by, y2: by }, 'stp-base');
		}

		/* ---- extended-hours shading (pre-market / after hours) ---- */
		const isExt = (i: number) => pts[i].s !== 'regular';
		const step = plotW / n;
		let runStart = -1;
		for (let i = 0; i <= n; i++) {
			const e = i < n && isExt(i);
			if (e && runStart < 0) runStart = i;
			if (!e && runStart >= 0) {
				const x0 = x(runStart) - step / 2;
				const x1 = x(i - 1) + step / 2;
				svgEl(root, 'rect', { x: x0, y: top, width: x1 - x0, height: priceH + gap + volH }, 'stp-ext-bg');
				runStart = -1;
			}
		}

		/* ---- volume ---- */
		if (showVol) {
			const bw = Math.max(1, (plotW / n) * 0.7);
			pts.forEach((p, i) => {
				if (p.v <= 0) return;
				const h = Math.max(1, (volH * p.v) / maxVol);
				const volCls = isExt(i) ? 'stp-vol stp-vol-ext' : p.c >= p.o ? 'stp-vol stp-vol-up' : 'stp-vol stp-vol-down';
				svgEl(root, 'rect', { x: x(i) - bw / 2, y: volTop + volH - h, width: bw, height: h }, volCls);
			});
		}

		/* ---- price series ---- */
		if (candle) {
			const bw = Math.max(1, Math.min(10, (plotW / n) * 0.7));
			pts.forEach((p, i) => {
				const cls = isExt(i) ? 'stp-c-ext' : p.c >= p.o ? 'stp-c-up' : 'stp-c-down';
				const cx = x(i);
				svgEl(root, 'line', { x1: cx, x2: cx, y1: y(p.h), y2: y(p.l) }, `stp-wick ${cls}`);
				const yo = y(p.o);
				const yc = y(p.c);
				svgEl(root, 'rect', {
					x: cx - bw / 2,
					y: Math.min(yo, yc),
					width: bw,
					height: Math.max(1, Math.abs(yo - yc)),
				}, `stp-body-c ${cls}`);
			});
		} else {
			const pathFor = (from: number, to: number) => {
				let d = '';
				for (let i = from; i <= to; i++) {
					d += `${i === from ? 'M' : 'L'}${x(i).toFixed(1)} ${y(pts[i].c).toFixed(1)} `;
				}
				return d.trim();
			};
			// split into runs of regular vs extended-hours points
			const segs: { ext: boolean; from: number; to: number }[] = [];
			let segStart = 0;
			for (let i = 1; i <= n; i++) {
				if (i === n || isExt(i) !== isExt(segStart)) {
					segs.push({ ext: isExt(segStart), from: segStart === 0 ? 0 : segStart - 1, to: i - 1 });
					segStart = i;
				}
			}
			let gradReg = '';
			let gradExt = '';
			if (this.type === 'area') {
				const defs = svgEl(root, 'defs');
				const makeGrad = (cls: string) => {
					const id = `stp-grad-${++gradientCounter}`;
					const g = svgEl(defs, 'linearGradient', { id, x1: 0, y1: 0, x2: 0, y2: 1 });
					svgEl(g, 'stop', { offset: '0%' }, `${cls}-top`);
					svgEl(g, 'stop', { offset: '100%' }, `${cls}-bottom`);
					return id;
				};
				gradReg = makeGrad('stp-grad');
				gradExt = makeGrad('stp-grad-ext');
			}
			const bottom = top + priceH;
			for (const sg of segs) {
				const d = pathFor(sg.from, sg.to);
				if (this.type === 'area') {
					svgEl(root, 'path', {
						d: `${d} L${x(sg.to).toFixed(1)} ${bottom} L${x(sg.from).toFixed(1)} ${bottom} Z`,
						fill: `url(#${sg.ext ? gradExt : gradReg})`,
					}, 'stp-area');
				}
				svgEl(root, 'path', { d }, sg.ext ? 'stp-line stp-ext' : 'stp-line');
			}
		}

		/* ---- x labels ---- */
		const tz = chartTimeZone(d.meta);
		for (let k = 0; k < 5; k++) {
			const i = Math.round((k * (n - 1)) / 4);
			const anchor = k === 0 ? 'start' : k === 4 ? 'end' : 'middle';
			const tx = k === 0 ? left : k === 4 ? W - right : x(i);
			const t = svgEl(root, 'text', { x: tx, y: H - 6, 'text-anchor': anchor }, 'stp-axis');
			t.textContent = fmtDate(pts[i].t, this.range, tz, false);
		}

		/* ---- hover ---- */
		const cross = svgEl(root, 'line', { y1: top, y2: top + priceH }, 'stp-cross stp-hidden');
		const dot = svgEl(root, 'circle', { r: 4 }, 'stp-dot stp-hidden');
		const tip = svgEl(root, 'g', {}, 'stp-tip stp-hidden');
		const tipBg = svgEl(tip, 'rect', { width: 178, height: 60, rx: 4 }, 'stp-tip-bg');
		const tipLines = [0, 1, 2, 3].map((k) => svgEl(tip, 'text', { x: 8, y: 16 + k * 14 }, 'stp-tip-text'));
		const hit = svgEl(root, 'rect', {
			x: left,
			y: top,
			width: plotW,
			height: priceH + gap + volH,
		}, 'stp-hit');

		const show = (i: number) => {
			const p = pts[i];
			const cx = x(i);
			cross.setAttribute('x1', String(cx));
			cross.setAttribute('x2', String(cx));
			dot.setAttribute('cx', String(cx));
			dot.setAttribute('cy', String(y(p.c)));

			const sessionLabel = p.s === 'pre' ? ' · Pre-market' : p.s === 'post' ? ' · After hours' : '';
			const lines: string[] = [fmtDate(p.t, this.range, tz, true) + sessionLabel];
			if (candle) {
				lines.push(`O ${fmtNumber(p.o)}   H ${fmtNumber(p.h)}`);
				lines.push(`L ${fmtNumber(p.l)}   C ${fmtNumber(p.c)}`);
			} else {
				lines.push(`Price ${fmtNumber(p.c)}`);
			}
			if (p.v > 0) lines.push(`Vol ${fmtVolume(p.v)}`);

			tipLines.forEach((t, k) => {
				t.textContent = lines[k] ?? '';
			});
			tipBg.setAttribute('height', String(10 + lines.length * 14));
			const tx = cx + 12 + 178 > W - right ? cx - 12 - 178 : cx + 12;
			tip.setAttribute('transform', `translate(${tx.toFixed(1)} ${top + 4})`);

			cross.classList.remove('stp-hidden');
			dot.classList.remove('stp-hidden');
			tip.classList.remove('stp-hidden');
		};
		const hide = () => {
			cross.classList.add('stp-hidden');
			dot.classList.add('stp-hidden');
			tip.classList.add('stp-hidden');
		};
		const onMove = (evt: PointerEvent) => {
			const box = root.getBoundingClientRect();
			if (box.width === 0) return;
			const px = (evt.clientX - box.left) * (W / box.width);
			const i = Math.min(n - 1, Math.max(0, Math.floor(((px - left) / plotW) * n)));
			show(i);
		};
		hit.addEventListener('pointermove', onMove);
		hit.addEventListener('pointerdown', onMove);
		hit.addEventListener('pointerleave', hide);
	}
}

/* ------------------------------------------------------------------ */
/* Sparkline list block                                                */
/* ------------------------------------------------------------------ */

interface SparkRow {
	price: HTMLElement;
	change: HTMLElement;
	spark: HTMLElement;
}

class StockSparklineBlock extends MarkdownRenderChild {
	private rows: SparkRow[] = [];

	constructor(
		containerEl: HTMLElement,
		private plugin: StockPricePlugin,
		private cfg: SparkConfig
	) {
		super(containerEl);
	}

	onload() {
		const el = this.containerEl;
		el.addClass('stp-spark');
		const table = el.createEl('table', { cls: 'stp-table' });
		const head = table.createEl('thead').createEl('tr');
		head.createEl('th', { text: 'Symbol' });
		head.createEl('th', { text: 'Price', cls: 'stp-num' });
		head.createEl('th', { text: rangeLabel(this.cfg.range), cls: 'stp-num' });
		head.createEl('th', { text: '' });
		const tbody = table.createEl('tbody');
		for (const sym of this.cfg.symbols) {
			const tr = tbody.createEl('tr');
			tr.createEl('td', { text: sym, cls: 'stp-symbol' });
			this.rows.push({
				price: tr.createEl('td', { text: '…', cls: 'stp-num' }),
				change: tr.createEl('td', { cls: 'stp-num' }),
				spark: tr.createEl('td', { cls: 'stp-spark-cell' }),
			});
		}
		void this.refresh();

		this.registerInterval(
			window.setInterval(() => {
				if (this.containerEl.isConnected) {
					void this.refresh();
				}
			}, UPDATE_INTERVAL)
		);
	}

	private async refresh() {
		await Promise.all(
			this.cfg.symbols.map(async (sym, i) => {
				const row = this.rows[i];
				try {
					const d = await this.plugin.fetchChart(normalizeSymbol(sym), this.cfg.range, false);
					if (d.points.length < 2) {
						row.price.setText('—');
						row.change.setText('');
						row.spark.empty();
						return;
					}
					const { last, change, pct } = computeChange(d, this.cfg.range);
					const up = change >= 0;
					row.price.setText(fmtMoney(last, d.meta.currency));
					row.change.setText(`${up ? '+' : ''}${pct.toFixed(2)}%`);
					row.change.toggleClass('stp-pos', up);
					row.change.toggleClass('stp-neg', !up);
					this.drawSpark(row.spark, d.points, up);
				} catch (error) {
					console.error(`Sparkline error for ${sym}:`, error);
					row.price.setText('n/a');
					row.change.setText('');
					row.spark.empty();
				}
			})
		);
	}

	private drawSpark(cell: HTMLElement, pts: ChartPoint[], up: boolean) {
		cell.empty();
		const W = 120;
		const H = 30;
		const closes = pts.map((p) => p.c);
		let lo = Math.min(...closes);
		let hi = Math.max(...closes);
		if (hi === lo) {
			hi += 1;
			lo -= 1;
		}
		const root = svgEl(cell, 'svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H }, up ? 'stp-mini stp-up' : 'stp-mini stp-down');
		const d = closes
			.map((c, i) => {
				const px = (W * i) / (closes.length - 1);
				const py = 2 + (H - 4) * (1 - (c - lo) / (hi - lo));
				return `${i === 0 ? 'M' : 'L'}${px.toFixed(1)} ${py.toFixed(1)}`;
			})
			.join(' ');
		svgEl(root, 'path', { d }, 'stp-line');
	}
}

/* ------------------------------------------------------------------ */
/* Watchlist block                                                     */
/* ------------------------------------------------------------------ */

class StockWatchlistBlock extends MarkdownRenderChild {
	private items: WatchItem[] = [];
	private symbolsKey: string | null = null;
	private asOf: number | null = null;
	private rescanTimer: number | null = null;

	private asOfEl!: HTMLElement;
	private listEl!: HTMLElement;
	private toggle!: ToggleComponent;
	private dropdown!: DropdownComponent;

	constructor(
		containerEl: HTMLElement,
		private plugin: StockPricePlugin,
		private sourcePath: string,
		private fixedSymbols: string[] | null
	) {
		super(containerEl);
	}

	onload() {
		const el = this.containerEl;
		el.addClass('stp-watch');

		const head = el.createDiv({ cls: 'stp-watch-head' });
		this.asOfEl = head.createDiv({ cls: 'stp-watch-asof' });
		const viewWrap = head.createDiv({ cls: 'stp-watch-view' });
		viewWrap.createSpan({ text: 'Expanded/Condensed' });
		this.toggle = new ToggleComponent(viewWrap)
			.setValue(this.plugin.settings.watchlistCondensed)
			.onChange(async (value) => {
				this.plugin.settings.watchlistCondensed = value;
				this.render();
				await this.plugin.saveSettings();
			});
		this.toggle.toggleEl.setAttr('aria-label', 'Condensed view');

		const sortRow = el.createDiv({ cls: 'stp-watch-sort' });
		sortRow.createSpan({ cls: 'stp-watch-sort-label', text: 'Sort list' });
		this.dropdown = new DropdownComponent(sortRow);
		for (const [value, label] of WATCH_SORTS) this.dropdown.addOption(value, label);
		this.dropdown.setValue(this.plugin.settings.watchlistSort).onChange(async (value) => {
			this.plugin.settings.watchlistSort = value as WatchSort;
			this.render();
			await this.plugin.saveSettings();
		});

		this.listEl = el.createDiv({ cls: 'stp-watch-list' });
		this.render();
		void this.rescan();

		// Pick up tickers added to or removed from the note.
		if (!this.fixedSymbols) {
			this.registerEvent(
				this.plugin.app.vault.on('modify', (file) => {
					if (file.path === this.sourcePath) this.scheduleRescan();
				})
			);
		}

		this.registerInterval(
			window.setInterval(() => {
				if (this.containerEl.isConnected) void this.fetchAll();
			}, UPDATE_INTERVAL)
		);
	}

	onunload() {
		if (this.rescanTimer !== null) window.clearTimeout(this.rescanTimer);
	}

	private scheduleRescan() {
		if (this.rescanTimer !== null) window.clearTimeout(this.rescanTimer);
		this.rescanTimer = window.setTimeout(() => {
			this.rescanTimer = null;
			void this.rescan();
		}, 400);
	}

	private async readSymbols(): Promise<string[]> {
		if (this.fixedSymbols) return this.fixedSymbols;
		const file = this.plugin.app.vault.getAbstractFileByPath(this.sourcePath);
		if (!(file instanceof TFile)) return [];
		return extractNoteTickers(await this.plugin.app.vault.cachedRead(file));
	}

	private async rescan() {
		let symbols: string[];
		try {
			symbols = await this.readSymbols();
		} catch (error) {
			console.error('Watchlist: could not read the note', error);
			return;
		}
		const key = symbols.join(',');
		if (key === this.symbolsKey) return;
		this.symbolsKey = key;
		const known = new Map(this.items.map((it) => [it.display, it]));
		this.items = symbols.map((s) => known.get(s) ?? { display: s, api: normalizeSymbol(s) });
		this.render();
		await this.fetchAll();
	}

	private async fetchAll() {
		if (this.items.length === 0) return;
		this.listEl.addClass('stp-loading');
		await Promise.all(
			this.items.map(async (it) => {
				try {
					it.data = await this.plugin.fetchWatchData(it.api);
					it.error = false;
				} catch (error) {
					console.error(`Watchlist error for ${it.display}:`, error);
					it.error = true;
				}
			})
		);
		this.asOf = Date.now();
		this.listEl.removeClass('stp-loading');
		this.render();
	}

	private sorted(): WatchItem[] {
		const sort = this.plugin.settings.watchlistSort;
		if (sort === 'note') return [...this.items];
		if (sort === 'symbol') return [...this.items].sort((a, b) => a.display.localeCompare(b.display));
		const value = (it: WatchItem): number | undefined => {
			const d = it.data;
			if (!d || it.error) return undefined;
			if (sort === 'price-desc') return d.last;
			if (sort === 'volume-desc') return d.volume;
			return d.pct;
		};
		const dir = sort === 'change-asc' ? 1 : -1;
		return [...this.items].sort((a, b) => {
			const va = value(a);
			const vb = value(b);
			if (va === undefined) return vb === undefined ? 0 : 1; // rows without data go last
			if (vb === undefined) return -1;
			return (va - vb) * dir;
		});
	}

	private render() {
		const condensed = this.plugin.settings.watchlistCondensed;
		this.containerEl.toggleClass('is-condensed', condensed);
		if (this.toggle.getValue() !== condensed) this.toggle.setValue(condensed);
		if (this.dropdown.getValue() !== this.plugin.settings.watchlistSort) {
			this.dropdown.setValue(this.plugin.settings.watchlistSort);
		}

		this.asOfEl.setText(this.asOf === null ? 'Loading…' : `As of ${this.fmtAsOf(this.asOf)}`);

		this.listEl.empty();
		if (this.symbolsKey !== null && this.items.length === 0) {
			this.listEl.createDiv({
				cls: 'stp-msg',
				text: 'No tickers in this note yet. Type a ticker like $TSLA anywhere in the note and it shows up here.',
			});
			return;
		}
		for (const it of this.sorted()) this.renderRow(it);
	}

	private fmtAsOf(ms: number): string {
		const opts: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' };
		try {
			return `${new Intl.DateTimeFormat('en-US', { ...opts, timeZone: 'America/New_York' }).format(new Date(ms))} ET`;
		} catch {
			return new Intl.DateTimeFormat(undefined, opts).format(new Date(ms));
		}
	}

	private renderRow(it: WatchItem) {
		const d = it.error ? undefined : it.data;
		const row = this.listEl.createDiv({ cls: 'stp-watch-row' });
		if (d) row.addClass(d.change >= 0 ? 'stp-up' : 'stp-down');

		/* ---- top line: badge, name, market status (+ prices when condensed) ---- */
		const top = row.createDiv({ cls: 'stp-watch-top' });
		top.createSpan({ cls: 'stp-watch-badge', text: it.display });
		top.createSpan({ cls: 'stp-watch-name', text: d?.name || it.display });
		if (d) {
			const st = WATCH_STATUS[d.status];
			const status = top.createSpan({ cls: `stp-watch-status stp-status-${d.status}` });
			setIcon(status.createSpan({ cls: 'stp-watch-status-icon' }), st.icon);
			status.createSpan({ text: st.label });
		}
		const mini = top.createDiv({ cls: 'stp-watch-mini' });
		const missing = it.error ? 'n/a' : '…';
		mini.createSpan({ cls: 'stp-watch-value', text: d ? fmtMoney(d.last, d.currency) : missing });
		mini.createSpan({ cls: `stp-watch-value ${this.signCls(d)}`, text: d ? fmtSigned(d.change, d.last) : '' });
		mini.createSpan({ cls: `stp-watch-value ${this.signCls(d)}`, text: d ? fmtPct(d.pct) : '' });

		/* ---- expanded stats ---- */
		const stats = row.createDiv({ cls: 'stp-watch-stats' });
		if (it.error) {
			stats.createDiv({ cls: 'stp-watch-error', text: `Couldn't load ${it.display}. Check the symbol and your connection.` });
			return;
		}

		const quote = stats.createDiv({ cls: 'stp-watch-group stp-watch-quote' });
		this.cell(quote, 'Last', d ? fmtMoney(d.last, d.currency) : '…');
		this.cell(quote, 'Chg', d ? fmtSigned(d.change, d.last) : '', this.signCls(d), true);
		this.cell(quote, '% Chg', d ? fmtPct(d.pct) : '', this.signCls(d), true);

		const vol = stats.createDiv({ cls: 'stp-watch-group stp-watch-volume' });
		const volLabels = vol.createDiv({ cls: 'stp-watch-labels' });
		volLabels.createSpan({ cls: 'stp-watch-label', text: 'Volume' });
		volLabels.createSpan({ cls: 'stp-watch-label', text: 'Avg vol' });
		const volBar = vol.createDiv({ cls: 'stp-watch-volbar' });
		if (d && d.volume > 0) {
			const scale = Math.max(d.volume, d.avgVolume) * 1.1;
			volBar.createDiv({ cls: 'stp-watch-volfill' }).style.width = `${(clamp01(d.volume / scale) * 100).toFixed(1)}%`;
			if (d.avgVolume > 0) {
				volBar.createDiv({ cls: 'stp-watch-volmark' }).style.left = `${(clamp01(d.avgVolume / scale) * 100).toFixed(1)}%`;
			}
		}
		volBar.createSpan({ cls: 'stp-watch-voltext', text: d && d.volume > 0 ? fmtVolume2(d.volume) : '—' });
		volBar.createSpan({ cls: 'stp-watch-voltext stp-watch-avgtext', text: d && d.avgVolume > 0 ? fmtVolume2(d.avgVolume) : '—' });
		if (d) volBar.setAttr('aria-label', `Volume ${fmtVolume2(d.volume)}, average ${fmtVolume2(d.avgVolume)}`);

		const range = stats.createDiv({ cls: 'stp-watch-group stp-watch-range' });
		range.createDiv({ cls: 'stp-watch-label stp-watch-range-label', text: 'Year / day range' });
		const nums = range.createDiv({ cls: 'stp-watch-range-nums' });
		const lo = d?.yearLow;
		const hi = d?.yearHigh;
		nums.createSpan({ cls: 'stp-watch-value', text: lo !== undefined ? fmtNumber(lo) : '—' });
		nums.createSpan({ cls: 'stp-watch-yr', text: 'YR' });
		nums.createSpan({ cls: 'stp-watch-value', text: hi !== undefined ? fmtNumber(hi) : '—' });
		const track = range.createDiv({ cls: 'stp-watch-track' });
		if (d && lo !== undefined && hi !== undefined && hi > lo) {
			const pos = (v: number) => clamp01((v - lo) / (hi - lo)) * 100;
			if (d.dayLow !== undefined && d.dayHigh !== undefined) {
				const seg = track.createDiv({ cls: 'stp-watch-day' });
				seg.style.left = `${pos(d.dayLow).toFixed(1)}%`;
				seg.style.width = `${Math.max(0.8, pos(d.dayHigh) - pos(d.dayLow)).toFixed(1)}%`;
			}
			track.createDiv({ cls: 'stp-watch-dot' }).style.left = `${pos(d.last).toFixed(1)}%`;
			const dayText =
				d.dayLow !== undefined && d.dayHigh !== undefined
					? `Day range ${fmtNumber(d.dayLow)} – ${fmtNumber(d.dayHigh)} · `
					: '';
			track.setAttr('aria-label', `${dayText}52-week range ${fmtNumber(lo)} – ${fmtNumber(hi)}`);
		}
	}

	private signCls(d: WatchData | undefined): string {
		if (!d) return '';
		return d.change >= 0 ? 'stp-pos' : 'stp-neg';
	}

	private cell(parent: HTMLElement, label: string, value: string, cls = '', right = false) {
		const c = parent.createDiv({ cls: right ? 'stp-watch-cell stp-watch-right' : 'stp-watch-cell' });
		c.createDiv({ cls: 'stp-watch-label', text: label });
		c.createDiv({ cls: `stp-watch-value ${cls}`.trim(), text: value });
	}
}

/* ------------------------------------------------------------------ */
/* Settings tab                                                        */
/* ------------------------------------------------------------------ */

const ALERT_NOTIFY_DESC =
	'When a price alert goes off, also show a system notification, so you see it when Obsidian is in the background. A pop-up inside Obsidian is always shown. Alerts are checked about once a minute while Obsidian is open.';
const AUTOCOMPLETE_DESC =
	'When you type $ and a few letters, show matching tickers from Yahoo Finance, foreign listings like RY.TO included. Pick one to add it.';
const QUOTES_DESC =
	'When you type a $ticker and press space, add a live quote line below it. Also hides or shows the quote lines already in your notes.';
const CHART_DESC =
	'When you type a $ticker and press space, add a live chart below it (under the quote, if quotes are on). Also hides or shows the charts already under tickers in your notes. Turn both off to just type tickers, for example for a $WATCHLIST.';

class StockSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: StockPricePlugin) {
		super(app, plugin);
	}

	/**
	 * Describes the settings so Obsidian 1.13+ can include them in its settings search.
	 * The page itself is still drawn by display() below, which also covers older versions.
	 */
	getSettingDefinitions(): SettingDefinitionItem[] {
		const rangeOptions: Record<string, string> = {};
		for (const r of DEFAULT_RANGES) {
			rangeOptions[r] = rangeLabel(r);
		}
		return [
			{
				name: 'Show quotes under tickers',
				desc: QUOTES_DESC,
				control: { type: 'toggle', key: 'showQuotes' },
			},
			{
				name: 'Show chart under tickers',
				desc: CHART_DESC,
				control: { type: 'toggle', key: 'autoChart' },
			},
			{
				name: 'Suggest tickers as you type',
				desc: AUTOCOMPLETE_DESC,
				control: { type: 'toggle', key: 'tickerAutocomplete' },
			},
			{
				name: 'Price alert system notifications',
				desc: ALERT_NOTIFY_DESC,
				control: { type: 'toggle', key: 'alertSystemNotifications' },
			},
			{
				name: 'Show pre-market and after-hours',
				desc: 'Include extended-hours trading on 1D and 5D charts, shown in gray. Applies to all your charts right away, except a chart with its own "extended:" line.',
				control: { type: 'toggle', key: 'showExtended' },
			},
			{
				name: 'Default chart range',
				desc: 'The range new charts start on. You can still switch ranges on the chart itself.',
				control: { type: 'dropdown', key: 'defaultRange', options: rangeOptions },
			},
			{
				name: 'Default chart style',
				control: {
					type: 'dropdown',
					key: 'defaultType',
					options: { area: 'Area', line: 'Line', candle: 'Candles' },
				},
			},
		];
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl)
			.setName('Show quotes under tickers')
			.setDesc(QUOTES_DESC)
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.showQuotes).onChange(async (value) => {
					this.plugin.settings.showQuotes = value;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName('Show chart under tickers')
			.setDesc(CHART_DESC)
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.autoChart).onChange(async (value) => {
					this.plugin.settings.autoChart = value;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName('Suggest tickers as you type')
			.setDesc(AUTOCOMPLETE_DESC)
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.tickerAutocomplete).onChange(async (value) => {
					this.plugin.settings.tickerAutocomplete = value;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName('Price alert system notifications')
			.setDesc(ALERT_NOTIFY_DESC)
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.alertSystemNotifications).onChange(async (value) => {
					this.plugin.settings.alertSystemNotifications = value;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName('Show pre-market and after-hours')
			.setDesc('Include extended-hours trading on 1D and 5D charts, shown in gray. Applies to all your charts right away, except a chart with its own "extended:" line.')
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.showExtended).onChange(async (value) => {
					this.plugin.settings.showExtended = value;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName('Default chart range')
			.setDesc('The range new charts start on. You can still switch ranges on the chart itself.')
			.addDropdown((dropdown) => {
				for (const r of DEFAULT_RANGES) {
					dropdown.addOption(r, rangeLabel(r));
				}
				dropdown.setValue(this.plugin.settings.defaultRange).onChange(async (value) => {
					this.plugin.settings.defaultRange = value as RangeKey;
					await this.plugin.saveSettings();
				});
			});

		new Setting(containerEl)
			.setName('Default chart style')
			.addDropdown((dropdown) => {
				dropdown.addOption('area', 'Area');
				dropdown.addOption('line', 'Line');
				dropdown.addOption('candle', 'Candles');
				dropdown.setValue(this.plugin.settings.defaultType).onChange(async (value) => {
					this.plugin.settings.defaultType = value as ChartType;
					await this.plugin.saveSettings();
				});
			});
	}
}

/* ------------------------------------------------------------------ */
/* Plugin                                                              */
/* ------------------------------------------------------------------ */

export default class StockPricePlugin extends Plugin {
	private stockCache: Map<string, { data: StockData; timestamp: number }> = new Map();
	alerts: AlertManager | null = null;
	private chartCache: Map<string, { data: ChartData; timestamp: number }> = new Map();
	settings: StockPluginSettings = { ...DEFAULT_SETTINGS };
	/** Open editors, so quote refreshes can edit a note without scrolling it. */
	private editorViews = new Set<EditorView>();
	private quotesShown = true;
	/** Open charts, so a settings change can reload them. */
	chartBlocks = new Set<StockChartBlock>();
	private extendedShown: boolean | null = null;

	async onload() {
		// Core feature first: $TICKER + space quotes. Nothing below can stop this from loading.
		// Watch the editor itself for a typed space, instead of listening for keypresses on the
		// whole window: that listener could be lost after an in-app update, and mobile keyboards
		// don't always report the space key.
		this.registerEditorExtension(
			EditorView.updateListener.of((update: ViewUpdate) => {
				if (!update.docChanged || !update.transactions.some(isTypedSpace)) return;
				const editor =
					update.state.field(editorInfoField, false)?.editor ??
					this.app.workspace.getActiveViewOfType(MarkdownView)?.editor;
				if (editor) {
					// Run after this editor update has finished.
					window.setTimeout(() => void this.handleKeyPress(editor), 0);
				}
			})
		);
		// Enter at the end of "$ALERT AAPL ABOVE 250" sets the alert.
		this.registerEditorExtension(
			EditorView.updateListener.of((update: ViewUpdate) => {
				if (!update.docChanged || !update.transactions.some(isTypedEnter)) return;
				const editor =
					update.state.field(editorInfoField, false)?.editor ??
					this.app.workspace.getActiveViewOfType(MarkdownView)?.editor;
				if (editor) window.setTimeout(() => void this.handleEnter(editor), 0);
			})
		);

		// Mark quote lines in the editor, so "Show quotes under tickers" can hide them.
		const views = this.editorViews;
		this.registerEditorExtension(
			ViewPlugin.fromClass(
				class {
					decorations: DecorationSet;
					constructor(private view: EditorView) {
						this.decorations = buildQuoteLineDecos(view);
						views.add(view);
					}
					update(update: ViewUpdate) {
						if (update.docChanged || update.viewportChanged) {
							this.decorations = buildQuoteLineDecos(update.view);
						}
					}
					destroy() {
						views.delete(this.view);
					}
				},
				{
					decorations: (v) => v.decorations,
					provide: (p) =>
						EditorView.atomicRanges.of((view) => {
							return view.plugin(p) ? hiddenQuoteRanges(view) : Decoration.none;
						}),
				}
			)
		);
		// Same for reading view.
		this.registerMarkdownPostProcessor((el) => markQuoteLines(el));
		// Pop-out windows opened later get the same show/hide settings.
		this.registerEvent(this.app.workspace.on('window-open', (_win, win) => this.applyBodyClasses(win.document.body)));

		// Refresh inline quote lines every minute
		this.registerInterval(
			window.setInterval(() => {
				void this.updateAllStocks();
			}, UPDATE_INTERVAL)
		);

		// Refresh when a file is opened
		this.registerEvent(
			this.app.workspace.on('file-open', () => {
				window.setTimeout(() => {
					void this.updateAllStocks();
				}, 1000);
			})
		);

		// Initial scan on plugin load
		window.setTimeout(() => {
			void this.updateAllStocks();
		}, 2000);

		// Optional features start separately so one failure can't take the plugin down.
		await this.startOptional('settings', async () => {
			await this.loadSettings();
			this.applyDisplaySettings();
			this.addSettingTab(new StockSettingTab(this.app, this));
		});

		await this.startOptional('charts', () => {
			// ```stock-chart blocks
			this.registerMarkdownCodeBlockProcessor('stock-chart', (source, el, ctx) => {
				const cfg = parseChartConfig(source);
				if (typeof cfg === 'string') {
					el.createDiv({ cls: 'stp-msg', text: cfg });
					return;
				}
				// A chart right under a ticker (its quote line, or the $TICKER line itself) belongs to that
				// ticker: "Show chart under tickers" can hide it.
				const info = ctx.getSectionInfo(el);
				if (info && info.lineStart > 0 && isTickerChart(info.text.split('\n')[info.lineStart - 1] ?? '', cfg.displaySymbol)) {
					el.addClass(QUOTE_CHART_CLASS);
					// Obsidian puts the chart in its wrapper after this returns: mark the wrapper once it's there.
					// (A plain retry, because the chart may already be hidden, and hidden elements
					// don't fire Obsidian's "inserted" event.)
					let tries = 100;
					const mark = () => {
						if (!markQuoteChartWrapper(el) && tries-- > 0) window.setTimeout(mark, 100);
					};
					mark();
				}
				ctx.addChild(new StockChartBlock(el, this, cfg));
			});

			// ```stock-sparkline blocks
			this.registerMarkdownCodeBlockProcessor('stock-sparkline', (source, el, ctx) => {
				const cfg = parseSparkConfig(source);
				if (typeof cfg === 'string') {
					el.createDiv({ cls: 'stp-msg', text: cfg });
					return;
				}
				ctx.addChild(new StockSparklineBlock(el, this, cfg));
			});

			// ```stock-watchlist blocks: every ticker in the note, or an optional "symbols:" list
			this.registerMarkdownCodeBlockProcessor('stock-watchlist', (source, el, ctx) => {
				const listed = parseKeyValues(source)['symbols'];
				const fixed = listed
					? listed
							.split(/[,\s]+/)
							.map(cleanSymbol)
							.filter((s) => isValidSymbol(s) && !isKeyword(s))
							.filter((s, i, all) => all.indexOf(s) === i)
							.slice(0, MAX_WATCH_SYMBOLS)
					: null;
				ctx.addChild(new StockWatchlistBlock(el, this, ctx.sourcePath, fixed && fixed.length > 0 ? fixed : null));
			});

			// ```stock-earnings blocks: the last earnings reports and how the stock moved on each
			this.registerMarkdownCodeBlockProcessor('stock-earnings', (source, el, ctx) => {
				const kv = parseKeyValues(source);
				const symbol = cleanSymbol(kv['symbol'] ?? kv['ticker'] ?? '');
				if (!isValidSymbol(symbol)) {
					el.createDiv({ cls: 'stp-msg', text: 'Add a line like "symbol: TSLA" to this earnings block.' });
					return;
				}
				const countRaw = parseInt(kv['count'] ?? '', 10);
				const count = Number.isFinite(countRaw) ? Math.min(12, Math.max(1, countRaw)) : EARNINGS_COUNT;
				ctx.addChild(new StockEarningsBlock(el, symbol, normalizeSymbol(symbol), count));
			});
		});

		await this.startOptional('portfolio', () => {
			// ```stock-portfolio blocks: holdings, gains and a pie chart from transaction lines
			this.registerMarkdownCodeBlockProcessor('stock-portfolio', (source, el, ctx) => {
				ctx.addChild(
					new StockPortfolioBlock(el, source, {
						app: this.app,
						getQuote: (apiSymbol) => this.getSnapshot(apiSymbol),
						resolveSymbol: normalizeSymbol,
						appendLine: (line) => this.appendPortfolioLine(ctx.sourcePath, el, ctx, line),
						refreshMs: UPDATE_INTERVAL,
					})
				);
			});
		});

		await this.startOptional('alerts', () => {
			const alerts = new AlertManager({
				getQuote: (apiSymbol) => this.getSnapshot(apiSymbol),
				resolveSymbol: normalizeSymbol,
				getNextEarnings: async (apiSymbol) => (await nextEarnings(apiSymbol))?.date ?? null,
				load: () => this.settings.alerts ?? [],
				save: async (list) => {
					this.settings.alerts = list;
					await this.saveSettings();
				},
				notify: (alert, message) => this.showAlert(alert, message),
			});
			this.alerts = alerts;
			this.registerInterval(alerts.start(ALERT_INTERVAL));
			// ```stock-alerts blocks: the list of alerts, with a box to add one
			this.registerMarkdownCodeBlockProcessor('stock-alerts', (source, el, ctx) => {
				ctx.addChild(new StockAlertsBlock(el, alerts, ctx.sourcePath, source));
			});
			// Ask once for system notifications, so alerts can reach you when Obsidian is in the background.
			if (this.settings.alertSystemNotifications && typeof Notification !== 'undefined' && Notification.permission === 'default') {
				this.registerEvent(
					this.app.workspace.on('editor-change', () => {
						if (Notification.permission === 'default' && this.settings.alerts.length > 0) void Notification.requestPermission();
					})
				);
			}
		});

		await this.startOptional('autocomplete', () => {
			// $ + letters pops up matching tickers
			this.registerEditorSuggest(
				new TickerSuggest(this.app, {
					isEnabled: () => this.settings.tickerAutocomplete,
					onPicked: (editor) => void this.handleKeyPress(editor),
				})
			);
		});

		await this.startOptional('commands', () => {
			this.addCommand({
				id: 'get-quote-for-line',
				name: 'Get quote for this line',
				editorCallback: (editor: Editor) => {
					void this.quoteCurrentLine(editor);
				},
			});

			this.addCommand({
				id: 'insert-chart',
				name: 'Insert stock chart',
				editorCallback: (editor: Editor) => {
					const selected = cleanSymbol(editor.getSelection());
					const symbol = isValidSymbol(selected) ? selected : 'AAPL';
					editor.replaceSelection('```stock-chart\nsymbol: ' + symbol + '\nrange: 1D\ntype: area\n```\n');
				},
			});

			this.addCommand({
				id: 'insert-sparklines',
				name: 'Insert stock sparkline list',
				editorCallback: (editor: Editor) => {
					editor.replaceSelection('```stock-sparkline\nsymbols: AAPL, MSFT, BTC\nrange: 1D\n```\n');
				},
			});

			this.addCommand({
				id: 'insert-earnings',
				name: 'Insert earnings moves',
				editorCallback: (editor: Editor) => {
					const selected = cleanSymbol(editor.getSelection());
					const onLine = editor.getLine(editor.getCursor().line).match(TICKER_ON_LINE)?.[1];
					const symbol = isValidSymbol(selected) ? selected : onLine && !isKeyword(onLine) ? onLine : 'AAPL';
					editor.replaceSelection('```stock-earnings\nsymbol: ' + symbol + '\n```\n');
				},
			});

			this.addCommand({
				id: 'insert-portfolio',
				name: 'Insert portfolio',
				editorCallback: (editor: Editor) => {
					editor.replaceSelection(PORTFOLIO_BLOCK + '\n');
				},
			});

			this.addCommand({
				id: 'manage-alerts',
				name: 'Manage price alerts',
				callback: () => {
					if (this.alerts) new AlertsModal(this.app, this.alerts).open();
				},
			});

			this.addCommand({
				id: 'insert-alerts',
				name: 'Insert price alerts list',
				editorCallback: (editor: Editor) => {
					editor.replaceSelection(ALERTS_BLOCK + '\n');
				},
			});

			this.addCommand({
				id: 'check-alerts',
				name: 'Check price alerts now',
				callback: () => {
					if (this.alerts) void this.alerts.checkNow().then(() => new Notice('Stock Price Tracker: alerts checked.'));
				},
			});

			this.addCommand({
				id: 'insert-watchlist',
				name: 'Insert stock watchlist',
				editorCallback: (editor: Editor) => {
					editor.replaceSelection(WATCHLIST_BLOCK + '\n');
				},
			});
		});
	}

	private async startOptional(label: string, setup: () => void | Promise<void>) {
		try {
			await setup();
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			console.error(`Stock Price Tracker: ${label} failed to start`, error);
			new Notice(`Stock Price Tracker: ${label} failed to start (${reason}). Quotes still work.`);
		}
	}

	/* ---------------- portfolio & alerts ---------------- */

	private snapshotCache: Map<string, { data: MarketSnapshot; timestamp: number }> = new Map();

	/** Latest price, volume and 52-week range for a Yahoo symbol, cached for a minute. */
	async getSnapshot(apiSymbol: string): Promise<MarketSnapshot> {
		const cached = this.snapshotCache.get(apiSymbol);
		if (cached && Date.now() - cached.timestamp < CACHE_DURATION) return cached.data;
		const d = await this.fetchWatchData(apiSymbol);
		const data: MarketSnapshot = {
			symbol: apiSymbol,
			name: d.name,
			currency: d.currency,
			price: d.last,
			previousClose: d.last - d.change,
			change: d.change,
			changePercent: d.pct,
			volume: d.volume,
			avgVolume: d.avgVolume,
			dayHigh: d.dayHigh,
			dayLow: d.dayLow,
			yearHigh: d.yearHigh,
			yearLow: d.yearLow,
			status: d.status,
			time: Date.now(),
		};
		this.snapshotCache.set(apiSymbol, { data, timestamp: Date.now() });
		return data;
	}

	/** Adds a transaction line to the end of a portfolio block in a note. */
	async appendPortfolioLine(sourcePath: string, el: HTMLElement, ctx: MarkdownPostProcessorContext, line: string) {
		const file = this.app.vault.getAbstractFileByPath(sourcePath);
		if (!(file instanceof TFile)) throw new Error('Could not find the note for this portfolio.');
		const info = ctx.getSectionInfo(el);
		const text = await this.app.vault.read(file);
		{
			const lines = text.split('\n');
			let open = -1;
			let close = -1;
			if (info && /^\s*(```|~~~)/.test(lines[info.lineEnd] ?? '') && /stock-portfolio/.test(lines[info.lineStart] ?? '')) {
				open = info.lineStart;
				close = info.lineEnd;
			} else {
				// Fall back to the first portfolio block in the note.
				open = lines.findIndex((l) => /^\s*(```|~~~)\s*stock-portfolio\b/.test(l));
				if (open >= 0) close = lines.findIndex((l, i) => i > open && /^\s*(```|~~~)\s*$/.test(l));
			}
			if (close < 0) throw new Error('Could not find the portfolio block in the note.');
			// Keep the new line next to the last transaction, not after trailing blank lines.
			let at = close;
			while (at - 1 > open && lines[at - 1].trim() === '') at--;
			lines.splice(at, 0, line);
			await this.app.vault.modify(file, lines.join('\n'));
		}
	}

	/** "$PORTFOLIO" + space: a portfolio block in place of the word. */
	private insertPortfolio(editor: Editor, lineNo: number, from: number, to: number) {
		const line = editor.getLine(lineNo);
		const before = line.slice(0, from).trimEnd();
		const after = line.slice(to).trim();
		const block = PORTFOLIO_BLOCK;
		const text = (before ? before + '\n' : '') + block + (after ? '\n' + after : '');
		editor.replaceRange(text, { line: lineNo, ch: 0 }, { line: lineNo, ch: line.length });
		const blockStart = lineNo + (before ? 1 : 0);
		editor.setCursor({ line: blockStart + block.split('\n').length - 1 + (after ? 1 : 0), ch: 0 });
	}

	/** "$ALERT AAPL ABOVE 250" + Enter: saves the alert and turns the line into a confirmation. */
	async createAlertFromLine(editor: Editor, lineNo: number): Promise<boolean> {
		const line = editor.getLine(lineNo);
		const m = line.match(/\$alert\b[ \t]*(.*)$/i);
		if (!m || m.index === undefined || !this.alerts) return false;
		const spec = m[1].trim();
		if (!spec) {
			new Notice('Stock Price Tracker: write the alert after $ALERT, like "$ALERT AAPL ABOVE 250".');
			return true;
		}
		const file = this.app.workspace.getActiveFile();
		const result = await this.alerts.add(spec, file?.path);
		if (typeof result === 'string') {
			new Notice(`Stock Price Tracker: ${result}`, 8000);
			return true;
		}
		const done = `Alert set: ${this.alerts.describe(result)}`;
		// The line may have moved while the alert was saved; find it again.
		const current = editor.getLine(lineNo) === line ? lineNo : this.findLine(editor, line);
		if (current < 0) return true;
		editor.replaceRange(line.slice(0, m.index) + done, { line: current, ch: 0 }, { line: current, ch: line.length });
		if (!/^\s*(```|~~~)\s*stock-alerts\b/m.test(editor.getValue())) {
			editor.replaceRange('\n' + ALERTS_BLOCK, { line: current, ch: editor.getLine(current).length });
		}
		new Notice(`Stock Price Tracker: ${done}`);
		return true;
	}

	private findLine(editor: Editor, text: string): number {
		for (let i = 0; i < editor.lineCount(); i++) if (editor.getLine(i) === text) return i;
		return -1;
	}

	/** Enter typed at the end of a "$ALERT ..." line. */
	private async handleEnter(editor: Editor) {
		try {
			const lineNo = editor.getCursor().line - 1;
			if (lineNo < 0) return;
			const prev = editor.getLine(lineNo);
			if (!/\$alert\b/i.test(prev)) return;
			// The new line Enter made stays: the user pressed Enter to move on.
			await this.createAlertFromLine(editor, lineNo);
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			console.error('Stock Price Tracker alert error:', error);
			new Notice(`Stock Price Tracker: could not set the alert (${reason})`);
		}
	}

	/** Shows a triggered alert: a pop-up that stays until clicked, and a system notification if allowed. */
	private showAlert(alert: PriceAlert, message: string) {
		const what = this.alerts ? this.alerts.describe(alert) : alert.symbol;
		const time = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
		const content = createFragment((frag) => {
			const box = frag.createDiv({ cls: 'stp-alert-notice' });
			const head = box.createDiv({ cls: 'stp-alert-notice-head' });
			setIcon(head.createSpan({ cls: 'stp-alert-notice-icon' }), 'bell-ring');
			head.createSpan({ cls: 'stp-alert-notice-title', text: 'Price alert' });
			head.createSpan({ cls: 'stp-alert-notice-time', text: time });
			box.createDiv({ cls: 'stp-alert-notice-what', text: what });
			box.createDiv({ cls: 'stp-alert-notice-msg', text: message });
			const actions = box.createDiv({ cls: 'stp-alert-notice-actions' });
			const view = actions.createEl('button', { cls: 'mod-cta', text: 'View alerts' });
			view.addEventListener('click', () => {
				if (this.alerts) new AlertsModal(this.app, this.alerts).open();
			});
			actions.createSpan({ cls: 'stp-alert-notice-hint', text: 'Click to dismiss' });
		});
		// Stays until clicked, so an alert isn't missed while you're away from the screen.
		new Notice(content, 0);
		if (this.settings.alertSystemNotifications && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
			try {
				new Notification(`Price alert: ${alert.symbol}`, { body: message, silent: false });
			} catch {
				// A system notification is extra; the pop-up above is enough.
			}
		}
	}

	async loadSettings() {
		const saved = (await this.loadData()) as Partial<StockPluginSettings> | null;
		this.settings = { ...DEFAULT_SETTINGS, ...saved };
		if (!Array.isArray(this.settings.alerts)) this.settings.alerts = [];
		if (!WATCH_SORTS.some(([value]) => value === this.settings.watchlistSort)) {
			this.settings.watchlistSort = DEFAULT_SETTINGS.watchlistSort;
		}
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	/**
	 * Every settings save goes through here, including the ones Obsidian 1.13+ makes itself from
	 * the settings page: apply them to open notes right away.
	 */
	async saveData(data: unknown) {
		await super.saveData(data);
		this.applyDisplaySettings();
	}

	onunload() {
		for (const body of this.windowBodies()) {
			body.removeClass(HIDE_QUOTES_CLASS, HIDE_QUOTE_CHARTS_CLASS);
		}
	}

	/** The <body> of the main window and of every pop-out window. */
	private windowBodies(): HTMLElement[] {
		const bodies = new Set<HTMLElement>([activeDocument.body]);
		this.app.workspace.iterateAllLeaves((leaf) => {
			bodies.add(leaf.view.containerEl.ownerDocument.body);
		});
		return Array.from(bodies);
	}

	/** Sets the classes that hide quote lines and the charts under them, on one window's <body>. */
	private applyBodyClasses(body: HTMLElement) {
		const { showQuotes, autoChart } = this.settings;
		body.toggleClass(HIDE_QUOTES_CLASS, !showQuotes);
		body.toggleClass(HIDE_QUOTE_CHARTS_CLASS, !autoChart);
	}

	/** Shows or hides quote lines and the charts under them in every open note, old notes included. */
	applyDisplaySettings() {
		const { showQuotes } = this.settings;
		for (const body of this.windowBodies()) {
			this.applyBodyClasses(body);
		}
		// Let editors re-measure the lines that just appeared or disappeared.
		this.editorViews.forEach((view) => view.requestMeasure());
		if (showQuotes && !this.quotesShown) {
			// Quotes weren't refreshed while hidden: bring them up to date now.
			window.setTimeout(() => void this.updateAllStocks(), 500);
		}
		this.quotesShown = showQuotes;

		// "Show pre-market and after-hours" changed: reload the charts that follow it.
		const { showExtended } = this.settings;
		if (this.extendedShown !== null && showExtended !== this.extendedShown) {
			this.chartBlocks.forEach((chart) => {
				if (chart.followsExtendedSetting()) chart.reload();
			});
		}
		this.extendedShown = showExtended;
	}

	/* ---------------- inline $TICKER quotes ---------------- */

	private async updateAllStocks() {
		if (!this.settings.showQuotes) return;
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!view) return;

		// Reading view: edits to the hidden editor aren't saved there, so update the file itself.
		if (view.getMode() === 'preview') {
			if (view.file) await this.updateQuotesInFile(view.file);
			return;
		}

		const editor = view.editor;
		const totalLines = editor.lineCount();
		const stocksToUpdate: StockLineInfo[] = [];

		for (let i = 0; i < totalLines; i++) {
			const line = editor.getLine(i);
			const match = line.match(TICKER_ON_LINE);

			if (match && !isKeyword(match[1])) {
				const nextLineText = lineAt(editor, i + 1);

				// Only refresh if stock data already exists on the next line
				if (nextLineText && (nextLineText.includes('🟢') || nextLineText.includes('🔴'))) {
					stocksToUpdate.push({ symbol: match[1], line: i });
				}
			}
		}

		for (const stockInfo of stocksToUpdate) {
			await this.updateStockDisplay(editor, stockInfo.line, stockInfo.symbol);
		}
	}

	/** Refreshes every quote line in a note by rewriting the file once (used in reading view). */
	private async updateQuotesInFile(file: TFile) {
		const lines = (await this.app.vault.cachedRead(file)).split('\n');
		const fresh = new Map<number, string>();
		for (let i = 0; i + 1 < lines.length; i++) {
			const match = lines[i].match(TICKER_ON_LINE);
			if (!match || isKeyword(match[1])) continue;
			const symbol = quoteLineSymbol(lines[i + 1]);
			if (!symbol) continue;
			try {
				const apiSymbol = normalizeSymbol(symbol);
				this.stockCache.delete(apiSymbol);
				fresh.set(i + 1, this.formatQuoteLine(symbol, await this.fetchStockData(apiSymbol)));
			} catch (error) {
				console.error('Stock update error:', error);
			}
		}
		if (fresh.size === 0) return;
		// Read the note again right before writing, in case it changed while prices were loading.
		const current = (await this.app.vault.read(file)).split('\n');
		let changed = false;
		fresh.forEach((text, n) => {
			// Only if that line is still the same ticker's quote.
			if (n < current.length && quoteLineSymbol(current[n]) === quoteLineSymbol(text)) {
				current[n] = text + (current[n].endsWith('\r') ? '\r' : '');
				changed = true;
			}
		});
		if (changed) await this.app.vault.modify(file, current.join('\n'));
	}

	async handleKeyPress(editor: Editor) {
		try {
			const cursor = editor.getCursor();
			const line = editor.getLine(cursor.line);

			const textBeforeCursor = line.substring(0, cursor.ch);

			// $WATCHLIST (any case) + space turns into a watchlist block.
			const watch = textBeforeCursor.match(/\$watchlist\s*$/i);
			if (watch && watch.index !== undefined) {
				this.insertWatchlist(editor, cursor.line, watch.index, cursor.ch);
				return;
			}

			// "$TSLA $EARNINGS" (any case) + space adds an earnings block for TSLA.
			const earn = textBeforeCursor.match(/\$earnings\s*$/i);
			if (earn && earn.index !== undefined) {
				this.insertEarnings(editor, cursor.line, earn.index, cursor.ch);
				return;
			}

			// $PORTFOLIO (any case) + space turns into a portfolio dashboard.
			const pf = textBeforeCursor.match(/\$portfolio\s*$/i);
			if (pf && pf.index !== undefined) {
				this.insertPortfolio(editor, cursor.line, pf.index, cursor.ch);
				return;
			}

			// "$ALERT AAPL ABOVE 250" is set with Enter (handleEnter), not with each space.
			if (/\$alert\b/i.test(textBeforeCursor)) return;

			// Both "Show quotes" and "Show chart" are off: tickers stay plain text.
			if (!this.settings.showQuotes && !this.settings.autoChart) return;

			// Allow spaces after the ticker, so pressing space again on "$TSLA " still works.
			const match = textBeforeCursor.match(TICKER_AT_END);

			if (match && !isKeyword(match[1])) {
				const displaySymbol = match[1];
				const apiSymbol = normalizeSymbol(displaySymbol);

				if (this.hasTickerInfo(editor, cursor.line)) return;

				await this.fetchAndDisplayStock(editor, displaySymbol, apiSymbol, cursor.line);
			}
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			console.error('Stock Price Tracker keypress error:', error);
			new Notice(`Stock Price Tracker: something went wrong (${reason})`);
		}
	}

	/** "Get quote for this line" command: adds a quote for the $TICKER on the cursor's line, or refreshes it. */
	private async quoteCurrentLine(editor: Editor) {
		const lineNo = editor.getCursor().line;
		const lineText = editor.getLine(lineNo);
		const watch = lineText.match(/\$watchlist\b/i);
		if (watch && watch.index !== undefined) {
			this.insertWatchlist(editor, lineNo, watch.index, watch.index + watch[0].length);
			return;
		}
		const earn = lineText.match(/\$earnings\b/i);
		if (earn && earn.index !== undefined) {
			this.insertEarnings(editor, lineNo, earn.index, earn.index + earn[0].length);
			return;
		}
		const pf = lineText.match(/\$portfolio\b/i);
		if (pf && pf.index !== undefined) {
			this.insertPortfolio(editor, lineNo, pf.index, pf.index + pf[0].length);
			return;
		}
		if (/\$alert\b/i.test(lineText)) {
			await this.createAlertFromLine(editor, lineNo);
			return;
		}
		const match = lineText.match(TICKER_ON_LINE);
		if (!match || isKeyword(match[1])) {
			new Notice('Stock Price Tracker: put a $TICKER (like $TSLA) on this line first.');
			return;
		}
		if (!this.settings.showQuotes && !this.settings.autoChart) {
			new Notice('Stock Price Tracker: quotes and charts are turned off. Turn one on in the plugin settings.');
			return;
		}
		const displaySymbol = match[1];
		const apiSymbol = normalizeSymbol(displaySymbol);
		if (lineAt(editor, lineNo + 1).includes('Ask:')) {
			if (this.settings.showQuotes) await this.updateStockDisplay(editor, lineNo, displaySymbol);
		} else if (!this.hasTickerInfo(editor, lineNo)) {
			await this.fetchAndDisplayStock(editor, displaySymbol, apiSymbol, lineNo);
		}
	}

	/**
	 * Replaces "$WATCHLIST" (characters from..to on the line) with a stock-watchlist block on its own
	 * lines. Text before or after it on the same line is kept, above and below the block.
	 */
	private insertWatchlist(editor: Editor, lineNo: number, from: number, to: number) {
		// On a ticker line that has its quote or chart below it ("$TSLA $WATCHLIST"): the block
		// goes below those, so they stay right under their ticker.
		if (this.tickerInfoEnd(editor, lineNo) > lineNo) {
			this.insertBlockBelowTicker(editor, lineNo, from, to, WATCHLIST_BLOCK);
			return;
		}
		const line = editor.getLine(lineNo);
		const before = line.slice(0, from).trimEnd();
		const after = line.slice(to).trim();
		const text = (before ? before + '\n' : '') + WATCHLIST_BLOCK + '\n' + after;
		editor.replaceRange(text, { line: lineNo, ch: 0 }, { line: lineNo, ch: line.length });
		// Cursor goes to the line below the block, so you can keep typing.
		editor.setCursor({ line: lineNo + (before ? 1 : 0) + 2, ch: 0 });
	}

	/**
	 * "$TSLA $EARNINGS": removes "$EARNINGS" (characters from..to on the line) and adds a
	 * stock-earnings block for the last $TICKER before it. The block goes below the ticker's
	 * quote line and chart, if it has them, so those stay right under the ticker.
	 */
	private insertEarnings(editor: Editor, lineNo: number, from: number, to: number) {
		const line = editor.getLine(lineNo);
		const tickers = [...line.slice(0, from).matchAll(TICKER_ON_LINE_G)]
			.map((m) => m[1])
			.filter((s) => !isKeyword(s));
		const symbol = tickers[tickers.length - 1];
		if (!symbol) {
			new Notice('Stock Price Tracker: put a ticker before $EARNINGS, like "$TSLA $EARNINGS".');
			return;
		}

		this.insertBlockBelowTicker(editor, lineNo, from, to, '```stock-earnings\nsymbol: ' + symbol + '\n```');
	}

	/** The last line of the quote line and chart under a ticker line (the line itself if it has neither). */
	private tickerInfoEnd(editor: Editor, lineNo: number): number {
		let end = lineNo;
		if (quoteLineSymbol(lineAt(editor, end + 1))) end++;
		if (lineAt(editor, end + 1).trim().startsWith('```stock-chart')) {
			for (let k = end + 2; k < Math.min(editor.lineCount(), end + 32); k++) {
				if (editor.getLine(k).trim().startsWith('```')) {
					end = k;
					break;
				}
			}
		}
		return end;
	}

	/**
	 * Removes a keyword (characters from..to on a ticker line) and puts `block` below the ticker's
	 * quote line and chart, with an empty line after it for the cursor.
	 */
	private insertBlockBelowTicker(editor: Editor, lineNo: number, from: number, to: number, block: string) {
		const line = editor.getLine(lineNo);
		const end = this.tickerInfoEnd(editor, lineNo);
		editor.replaceRange('\n' + block + '\n', { line: end, ch: editor.getLine(end).length });
		// Remove the keyword from the ticker line (after the insert: it's above, so positions hold).
		const kept = (line.slice(0, from).trimEnd() + ' ' + line.slice(to).trim()).trimEnd();
		editor.replaceRange(kept, { line: lineNo, ch: 0 }, { line: lineNo, ch: line.length });
		// Cursor goes to the empty line below the block, so you can keep typing.
		editor.setCursor({ line: end + block.split('\n').length + 1, ch: 0 });
	}

	private getTimestamp(): string {
		const now = new Date();
		const hours = now.getHours();
		const minutes = now.getMinutes().toString().padStart(2, '0');
		const seconds = now.getSeconds().toString().padStart(2, '0');
		const ampm = hours >= 12 ? 'PM' : 'AM';
		const displayHours = hours % 12 || 12;
		return `${displayHours}:${minutes}:${seconds} ${ampm}`;
	}

	private formatQuoteLine(displaySymbol: string, stockData: StockData): string {
		const changeSign = stockData.change >= 0 ? '+' : '';
		const changeEmoji = stockData.change >= 0 ? '🟢' : '🔴';
		const timestamp = this.getTimestamp();
		return `${changeEmoji} **${displaySymbol}**: $${stockData.price.toFixed(2)} | Bid: $${stockData.bid.toFixed(2)} | Ask: $${stockData.ask.toFixed(2)} | ${changeSign}${stockData.change.toFixed(2)} (${changeSign}${stockData.changePercent.toFixed(2)}%) | ⏰ ${timestamp}`;
	}

	/** True if the line below a ticker line already has its quote or chart. */
	private hasTickerInfo(editor: Editor, line: number): boolean {
		const next = lineAt(editor, line + 1);
		return next.includes('Ask:') || next.trim().startsWith('```stock-chart');
	}

	/** Adds what the settings ask for under a ticker line: the quote line, the chart, or both. */
	private async fetchAndDisplayStock(editor: Editor, displaySymbol: string, apiSymbol: string, line: number) {
		try {
			let insert = '';
			if (this.settings.showQuotes) {
				const stockData = await this.fetchStockData(apiSymbol);
				insert += '\n' + this.formatQuoteLine(displaySymbol, stockData);
			}

			if (!this.hasTickerInfo(editor, line)) {
				if (this.settings.autoChart) {
					insert +=
						'\n```stock-chart\nsymbol: ' + displaySymbol +
						'\nrange: ' + this.settings.defaultRange +
						'\ntype: ' + this.settings.defaultType + '\n```';
				}
				if (insert) editor.replaceRange(insert, { line: line, ch: editor.getLine(line).length });
			}
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			new Notice(`Stock Price Tracker: couldn't get ${displaySymbol} (${reason})`);
			console.error('Stock fetch error:', error);
		}
	}

	/**
	 * Refreshes the quote line under `line`. The ticker comes from the quote line itself
	 * ("🟢 **BTC**: ..."), so a line with several $TICKERs keeps the one that was quoted.
	 * `fallbackSymbol` is used only if the quote line can't be read.
	 */
	private async updateStockDisplay(editor: Editor, line: number, fallbackSymbol: string) {
		try {
			const displaySymbol = quoteLineSymbol(lineAt(editor, line + 1)) ?? fallbackSymbol;
			const apiSymbol = normalizeSymbol(displaySymbol);

			// Clear cache to force fresh data
			this.stockCache.delete(apiSymbol);

			const stockData = await this.fetchStockData(apiSymbol);

			if (stockData) {
				const stockInfo = this.formatQuoteLine(displaySymbol, stockData);

				const nextLine = line + 1;
				const currentNextLine = lineAt(editor, nextLine);

				// Replace the existing stock info line, if it's still the same ticker's quote
				const stillSame = (quoteLineSymbol(currentNextLine) ?? fallbackSymbol) === displaySymbol;
				if (stillSame && currentNextLine && (currentNextLine.includes('🟢') || currentNextLine.includes('🔴'))) {
					this.replaceLineQuietly(editor, nextLine, stockInfo);
				}
			}
		} catch (error) {
			console.error('Stock update error:', error);
		}
	}

	/**
	 * Replaces one line without moving the cursor or scrolling the note. (editor.replaceRange
	 * scrolls back to the cursor, which jumped the note to the top on every refresh.) The
	 * refresh is also kept out of undo history, so Ctrl+Z only undoes your own typing.
	 */
	private replaceLineQuietly(editor: Editor, lineNo: number, text: string) {
		let cm: EditorView | undefined;
		this.editorViews.forEach((view) => {
			if (!cm && view.state.field(editorInfoField, false)?.editor === editor) cm = view;
		});
		if (cm && lineNo + 1 <= cm.state.doc.lines) {
			const line = cm.state.doc.line(lineNo + 1);
			if (line.text === text) return;
			cm.dispatch({
				changes: { from: line.from, to: line.to, insert: text },
				annotations: Transaction.addToHistory.of(false),
			});
			return;
		}
		// Fallback: no editor view found. Keep the scroll position by hand.
		const scroll = editor.getScrollInfo();
		editor.replaceRange(text, { line: lineNo, ch: 0 }, { line: lineNo, ch: editor.getLine(lineNo).length });
		editor.scrollTo(scroll.left, scroll.top);
	}

	private async fetchStockData(symbol: string): Promise<StockData> {
		const cached = this.stockCache.get(symbol);
		if (cached && Date.now() - cached.timestamp < CACHE_DURATION) {
			return cached.data;
		}

		try {
			const response = await requestUrl({
				url: `${YAHOO_CHART_URL}${symbol}`,
				method: 'GET',
				headers: { 'User-Agent': 'Mozilla/5.0' },
			});

			const data = response.json as YahooChartResponse;

			if (data.chart.error) {
				throw new Error(data.chart.error.description ?? 'Yahoo Finance error');
			}

			const quote = data.chart.result?.[0]?.meta;
			if (!quote || quote.regularMarketPrice === undefined) {
				throw new Error('No quote data returned');
			}

			const price = quote.regularMarketPrice;
			const previous = quote.previousClose ?? quote.chartPreviousClose ?? price;

			const stockData: StockData = {
				symbol: symbol,
				price: price,
				bid: quote.bid || price,
				ask: quote.ask || price,
				change: price - previous,
				changePercent: previous !== 0 ? ((price - previous) / previous) * 100 : 0,
			};

			this.stockCache.set(symbol, { data: stockData, timestamp: Date.now() });

			return stockData;
		} catch (error) {
			console.error(`Error fetching ${symbol}:`, error);
			throw error;
		}
	}

	/* ---------------- chart data ---------------- */

	async fetchChart(apiSymbol: string, range: RangeKey, extended: boolean): Promise<ChartData> {
		const spec = RANGE_SPECS[range];
		const key = `${apiSymbol}|${range}|${extended}`;
		const ttl = 55000;
		const cached = this.chartCache.get(key);
		if (cached && Date.now() - cached.timestamp < ttl) {
			return cached.data;
		}

		let url = `${YAHOO_CHART_URL}${encodeURIComponent(apiSymbol)}?interval=${spec.interval}&includePrePost=${spec.intraday && extended}`;
		if (spec.hours) {
			const now = Math.floor(Date.now() / 1000);
			url += `&period1=${now - spec.hours * 3600}&period2=${now}`;
		} else {
			url += `&range=${spec.range}`;
		}

		const response = await requestUrl({
			url,
			method: 'GET',
			headers: { 'User-Agent': 'Mozilla/5.0' },
		});
		const json = response.json as YahooChartResponse;

		if (json.chart.error) {
			throw new Error(json.chart.error.description ?? 'Yahoo Finance error');
		}
		const result = json.chart.result?.[0];
		if (!result) {
			throw new Error('No data returned');
		}

		const q = result.indicators?.quote?.[0];
		const reg = result.meta.currentTradingPeriod?.regular;
		const offset = reg?.gmtoffset ?? result.meta.gmtoffset ?? 0;
		const DAY = 86400;
		const secOfDay = (t: number) => (((t + offset) % DAY) + DAY) % DAY;
		const regStart = reg ? secOfDay(reg.start) : 0;
		const regEnd = reg ? secOfDay(reg.end) : 0;
		const canClassify =
			spec.intraday && extended && reg !== undefined &&
			result.meta.instrumentType !== 'CRYPTOCURRENCY' && regStart < regEnd;
		const sessionOf = (t: number): Session => {
			if (!canClassify) return 'regular';
			const sod = secOfDay(t);
			if (sod >= regStart && sod < regEnd) return 'regular';
			return sod < regStart ? 'pre' : 'post';
		};
		const stamps = result.timestamp ?? [];
		const points: ChartPoint[] = [];
		for (let i = 0; i < stamps.length; i++) {
			const c = q?.close?.[i];
			if (c === null || c === undefined || !Number.isFinite(c)) continue;
			const o = q?.open?.[i] ?? c;
			points.push({
				t: stamps[i],
				o,
				h: q?.high?.[i] ?? Math.max(o, c),
				l: q?.low?.[i] ?? Math.min(o, c),
				c,
				v: q?.volume?.[i] ?? 0,
				s: sessionOf(stamps[i]),
			});
		}

		const data: ChartData = { meta: result.meta, points };
		this.chartCache.set(key, { data, timestamp: Date.now() });
		return data;
	}

	/** Everything a watchlist row needs, from one 3-month daily request (cached for a minute). */
	async fetchWatchData(apiSymbol: string): Promise<WatchData> {
		const { meta, points } = await this.fetchChart(apiSymbol, '3M', false);
		const lastPt = points.length > 0 ? points[points.length - 1] : undefined;
		const last = meta.regularMarketPrice ?? lastPt?.c;
		if (last === undefined) throw new Error('No quote data returned');

		// Is the newest daily bar today's session? Then yesterday's close is the bar before it.
		const tz = meta.exchangeTimezoneName;
		const lastIsSession =
			lastPt !== undefined &&
			(meta.regularMarketTime === undefined ||
				exchangeDay(lastPt.t, tz) === exchangeDay(meta.regularMarketTime, tz));
		const history = lastIsSession ? points.slice(0, -1) : points;
		const prevClose =
			history.length > 0 ? history[history.length - 1].c : meta.previousClose ?? meta.chartPreviousClose ?? last;
		const change = last - prevClose;

		// Average daily volume over the previous 65 sessions (about 3 months).
		const vols = history.slice(-65).map((p) => p.v).filter((v) => v > 0);
		const avgVolume = vols.length > 0 ? vols.reduce((a, b) => a + b, 0) / vols.length : 0;

		return {
			name: meta.longName ?? meta.shortName ?? apiSymbol,
			currency: meta.currency,
			last,
			change,
			pct: prevClose !== 0 ? (change / prevClose) * 100 : 0,
			volume: meta.regularMarketVolume ?? (lastIsSession && lastPt ? lastPt.v : 0),
			avgVolume,
			dayLow: meta.regularMarketDayLow,
			dayHigh: meta.regularMarketDayHigh,
			yearLow: meta.fiftyTwoWeekLow,
			yearHigh: meta.fiftyTwoWeekHigh,
			status: marketStatus(meta, Date.now() / 1000),
		};
	}
}
