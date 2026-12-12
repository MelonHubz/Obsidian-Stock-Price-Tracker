import {
	App,
	Editor,
	EditorPosition,
	EditorSuggest,
	EditorSuggestContext,
	EditorSuggestTriggerInfo,
	TFile,
	requestUrl,
} from 'obsidian';
import { TICKER, TICKER_EXACT } from './ticker';

export interface TickerSuggestion {
	symbol: string; // e.g. 'AAPL', 'RY.TO', 'BTC-USD', or 'EARNINGS' / 'WATCHLIST' for special items
	name: string;
	exchange: string; // e.g. 'NASDAQ', 'Toronto'
	type: string; // e.g. 'Equity', 'ETF', 'Cryptocurrency'
	special?: 'earnings' | 'watchlist' | 'portfolio' | 'alert';
}

interface YahooSearchQuote {
	symbol?: unknown;
	shortname?: unknown;
	longname?: unknown;
	exchDisp?: unknown;
	typeDisp?: unknown;
	quoteType?: unknown;
}

const MAX_RESULTS = 8;
const DEBOUNCE_MS = 250;
const searchCache = new Map<string, TickerSuggestion[]>();

function str(v: unknown): string {
	return typeof v === 'string' ? v.trim() : '';
}

function parseQuotes(json: unknown, upperQuery: string): TickerSuggestion[] {
	if (typeof json !== 'object' || json === null) return [];
	const quotes = (json as { quotes?: unknown }).quotes;
	if (!Array.isArray(quotes)) return [];
	const out: TickerSuggestion[] = [];
	const seen = new Set<string>();
	for (const raw of quotes as unknown[]) {
		if (typeof raw !== 'object' || raw === null) continue;
		const q = raw as YahooSearchQuote;
		const symbol = str(q.symbol).toUpperCase();
		const name = str(q.longname) || str(q.shortname);
		if (!symbol || !name || seen.has(symbol) || !TICKER_EXACT.test(symbol)) continue;
		seen.add(symbol);
		out.push({
			symbol,
			name,
			exchange: str(q.exchDisp),
			type: str(q.typeDisp) || str(q.quoteType),
		});
	}
	const exact = out.findIndex((s) => s.symbol === upperQuery);
	if (exact > 0) out.unshift(out.splice(exact, 1)[0]);
	return out.slice(0, MAX_RESULTS);
}

/** Search Yahoo Finance for tickers matching `query`. Never throws; errors yield []. */
export async function searchTickers(query: string): Promise<TickerSuggestion[]> {
	const q = query.trim();
	if (!q) return [];
	const key = q.toUpperCase();
	const cached = searchCache.get(key);
	if (cached) return cached;
	try {
		const url =
			'https://query1.finance.yahoo.com/v1/finance/search?q=' +
			encodeURIComponent(q) +
			'&quotesCount=10&newsCount=0&listsCount=0';
		const res = await requestUrl({ url, headers: { 'User-Agent': 'Mozilla/5.0' }, throw: false });
		if (res.status < 200 || res.status >= 300) return [];
		const results = parseQuotes(res.json as unknown, key);
		searchCache.set(key, results);
		return results;
	} catch (e) {
		console.error('Stock Price Tracker: ticker search failed', e);
		return [];
	}
}

/** `$` at line start or after whitespace / ( [ { > * _ ~ " ', then a letter + up to 14 of [A-Za-z0-9.-]. */
const TRIGGER_RE = /(?:^|[\s([{>*_~"'])\$([A-Za-z][A-Za-z0-9.-]{0,14})$/;
const FENCE_RE = /^\s{0,3}(```|~~~)/;

function isInFenceOrFrontmatter(editor: Editor, line: number): boolean {
	if (line > 0 && editor.getLine(0).trim() === '---') {
		let closed = false;
		for (let i = 1; i < line; i++) {
			if (editor.getLine(i).trim() === '---') {
				closed = true;
				break;
			}
		}
		if (!closed) return true;
	}
	let fences = 0;
	for (let i = 0; i < line; i++) {
		if (FENCE_RE.test(editor.getLine(i))) fences++;
	}
	return fences % 2 === 1;
}

interface PendingSearch {
	timer: number;
	resolve: (items: TickerSuggestion[]) => void;
}

export class TickerSuggest extends EditorSuggest<TickerSuggestion> {
	private readonly opts: { isEnabled: () => boolean; onPicked: (editor: Editor) => void };
	private pending: PendingSearch | null = null;
	private lastShown: TickerSuggestion[] = [];
	private seq = 0;

	constructor(app: App, opts: { isEnabled: () => boolean; onPicked: (editor: Editor) => void }) {
		super(app);
		this.opts = opts;
		this.limit = 10;
	}

	onTrigger(cursor: EditorPosition, editor: Editor, _file: TFile | null): EditorSuggestTriggerInfo | null {
		if (!this.opts.isEnabled()) return null;
		const before = editor.getLine(cursor.line).slice(0, cursor.ch);
		if (before.indexOf('$') === -1) return null;
		const m = TRIGGER_RE.exec(before);
		if (!m) return null;
		if (isInFenceOrFrontmatter(editor, cursor.line)) return null;
		const query = m[1];
		return {
			start: { line: cursor.line, ch: cursor.ch - query.length - 1 },
			end: cursor,
			query,
		};
	}

	getSuggestions(context: EditorSuggestContext): Promise<TickerSuggestion[]> {
		const query = context.query;
		const upper = query.toUpperCase();
		const specials = this.specialItems(context, upper);

		// Supersede any pending debounced search: resolve it with the last list to avoid flicker.
		this.cancelPending();
		const mySeq = ++this.seq;

		const cached = searchCache.get(upper);
		if (cached) {
			const items = specials.concat(cached);
			this.lastShown = items;
			return Promise.resolve(items);
		}

		return new Promise<TickerSuggestion[]>((resolve) => {
			const timer = window.setTimeout(() => {
				if (this.pending && this.pending.timer === timer) this.pending = null;
				void searchTickers(query).then((results) => {
					// A newer keystroke arrived while this request was in flight.
					if (mySeq !== this.seq) {
						resolve(this.lastShown);
						return;
					}
					const items = specials.concat(results);
					this.lastShown = items;
					resolve(items);
				});
			}, DEBOUNCE_MS);
			this.pending = { timer, resolve };
		});
	}

	renderSuggestion(item: TickerSuggestion, el: HTMLElement): void {
		const row = el.createDiv({ cls: 'stp-suggest' });
		row.createSpan({ cls: 'stp-suggest-symbol', text: '$' + item.symbol });
		row.createSpan({ cls: 'stp-suggest-name', text: item.name });
		const meta = item.special
			? 'Stock Price Tracker'
			: [item.exchange, item.type].filter((s) => s.length > 0).join(' · ');
		if (meta) row.createSpan({ cls: 'stp-suggest-meta', text: meta });
	}

	selectSuggestion(item: TickerSuggestion, _evt: MouseEvent | KeyboardEvent): void {
		const ctx = this.context;
		if (!ctx) return;
		const editor = ctx.editor;
		const text = '$' + item.symbol + ' ';
		editor.replaceRange(text, ctx.start, ctx.end);
		editor.setCursor({ line: ctx.start.line, ch: ctx.start.ch + text.length });
		this.cancelPending();
		this.close();
		this.opts.onPicked(editor);
	}

	private cancelPending(): void {
		if (!this.pending) return;
		window.clearTimeout(this.pending.timer);
		this.pending.resolve(this.lastShown);
		this.pending = null;
	}

	private specialItems(context: EditorSuggestContext, upper: string): TickerSuggestion[] {
		const out: TickerSuggestion[] = [];
		if (upper.length >= 2 && 'EARNINGS'.startsWith(upper)) {
			const lineBefore = context.editor.getLine(context.start.line).slice(0, context.start.ch);
			const re = new RegExp('\\$(' + TICKER + ')', 'g');
			let last: string | null = null;
			let m: RegExpExecArray | null;
			while ((m = re.exec(lineBefore)) !== null) {
				if (!['EARNINGS', 'WATCHLIST', 'PORTFOLIO', 'ALERT'].includes(m[1])) last = m[1];
			}
			if (last) {
				out.push({
					symbol: 'EARNINGS',
					name: `Earnings moves for ${last}`,
					exchange: '',
					type: '',
					special: 'earnings',
				});
			}
		}
		if (upper.length >= 3 && 'WATCHLIST'.startsWith(upper)) {
			out.push({
				symbol: 'WATCHLIST',
				name: 'Watchlist of every ticker in this note',
				exchange: '',
				type: '',
				special: 'watchlist',
			});
		}
		if (upper.length >= 3 && 'PORTFOLIO'.startsWith(upper)) {
			out.push({
				symbol: 'PORTFOLIO',
				name: 'Portfolio dashboard with a pie chart',
				exchange: '',
				type: '',
				special: 'portfolio',
			});
		}
		if (upper.length >= 3 && 'ALERT'.startsWith(upper)) {
			out.push({
				symbol: 'ALERT',
				name: 'Price alert: then type e.g. AAPL ABOVE 250 and press Enter',
				exchange: '',
				type: '',
				special: 'alert',
			});
		}
		return out;
	}
}
