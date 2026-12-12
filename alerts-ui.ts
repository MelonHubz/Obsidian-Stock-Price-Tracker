import { App, MarkdownRenderChild, Modal, Notice, setIcon } from 'obsidian';
import type { AlertKind, AlertsView, PriceAlert } from './alert-types';

const DELETE_CONFIRM_MS = 3000;
const CLOCK_TICK_MS = 60 * 1000;

const EXAMPLES = [
	'$ALERT AAPL ABOVE 250',
	'$ALERT TSLA DOWN 5%',
	'$ALERT NVDA 52W HIGH',
	'$ALERT AMD VOLUME 2X',
	'$ALERT AAPL EARNINGS',
];

/** How the panel attaches DOM listeners (the block uses registerDomEvent, the modal plain listeners). */
interface ListenerHost {
	onClick(el: HTMLElement, cb: (evt: MouseEvent) => void): void;
	onKeydown(el: HTMLElement, cb: (evt: KeyboardEvent) => void): void;
	onInput(el: HTMLElement, cb: () => void): void;
}

export interface AlertsPanelOptions {
	/** Uppercase tickers to show; null = all. */
	symbols: string[] | null;
	/** Note the alerts are added from, if any. */
	sourcePath?: string;
	host: ListenerHost;
}

/**
 * Header (title, active count, "check now"), input row and the alert list.
 * `render()` only rebuilds the count and the list, so the input keeps its text and focus.
 */
class AlertsPanel {
	private countEl: HTMLElement;
	private checkBtn: HTMLButtonElement;
	private inputEl: HTMLInputElement;
	private addBtn: HTMLButtonElement;
	private msgEl: HTMLElement;
	private listEl: HTMLElement;

	/** Buttons in the list -> what they do (one delegated listener on the list). */
	private actions = new Map<EventTarget, () => void>();
	/** Alerts whose delete button is waiting for the second click. */
	private pendingDelete = new Map<string, number>();
	private busy = false;
	private disposed = false;

	constructor(root: HTMLElement, private view: AlertsView, private opts: AlertsPanelOptions) {
		root.addClass('stp-alerts');

		const head = root.createDiv({ cls: 'stp-alert-head' });
		const titleWrap = head.createDiv({ cls: 'stp-alert-title-wrap' });
		titleWrap.createSpan({ cls: 'stp-alert-title', text: 'Price alerts' });
		if (opts.symbols) {
			titleWrap.createSpan({ cls: 'stp-alert-filter', text: opts.symbols.join(', ') });
		}
		this.countEl = titleWrap.createSpan({ cls: 'stp-alert-count' });
		this.checkBtn = head.createEl('button', {
			cls: 'clickable-icon stp-alert-check',
			attr: { 'aria-label': 'Check now', type: 'button' },
		});
		setIcon(this.checkBtn, 'refresh-cw');
		opts.host.onClick(this.checkBtn, () => void this.checkNow());

		const form = root.createDiv({ cls: 'stp-alert-form' });
		const placeholder = opts.symbols && opts.symbols.length === 1 ? `${opts.symbols[0]} ABOVE 250` : 'AAPL ABOVE 250';
		this.inputEl = form.createEl('input', {
			cls: 'stp-alert-input',
			attr: { type: 'text', placeholder, 'aria-label': 'New alert', spellcheck: 'false', autocapitalize: 'characters' },
		});
		this.addBtn = form.createEl('button', { cls: 'mod-cta stp-alert-add', text: 'Add', attr: { type: 'button' } });
		this.msgEl = root.createDiv({ cls: 'stp-alert-msg' });
		this.msgEl.hide();
		opts.host.onClick(this.addBtn, () => void this.submit());
		opts.host.onKeydown(this.inputEl, (evt) => {
			if (evt.key === 'Enter' && !evt.isComposing) {
				evt.preventDefault();
				void this.submit();
			}
		});
		opts.host.onInput(this.inputEl, () => this.showMessage(null));

		this.listEl = root.createDiv({ cls: 'stp-alert-list' });
		opts.host.onClick(this.listEl, (evt) => {
			for (const target of evt.composedPath()) {
				const action = this.actions.get(target);
				if (action) {
					evt.preventDefault();
					action();
					return;
				}
			}
		});

		this.render();
	}

	focusInput() {
		this.inputEl.focus();
	}

	dispose() {
		this.disposed = true;
		for (const timer of this.pendingDelete.values()) window.clearTimeout(timer);
		this.pendingDelete.clear();
		this.actions.clear();
	}

	render() {
		if (this.disposed) return;
		const all = this.view.list().filter((a) => this.matches(a));
		const active = all.filter((a) => a.status === 'active');
		const triggered = all
			.filter((a) => a.status === 'triggered')
			.sort((a, b) => (b.triggeredAt ?? 0) - (a.triggeredAt ?? 0));

		this.countEl.setText(active.length === 1 ? '1 active' : `${active.length} active`);

		// Forget pending deletes for alerts that no longer exist.
		const ids = new Set(all.map((a) => a.id));
		for (const [id, timer] of this.pendingDelete) {
			if (!ids.has(id)) {
				window.clearTimeout(timer);
				this.pendingDelete.delete(id);
			}
		}

		this.actions.clear();
		this.listEl.empty();

		if (all.length === 0) {
			this.renderEmpty();
			return;
		}

		const now = new Date();
		const activeGroup = this.listEl.createDiv({ cls: 'stp-alert-group' });
		activeGroup.createDiv({ cls: 'stp-alert-group-label', text: 'Active' });
		if (active.length === 0) {
			activeGroup.createDiv({ cls: 'stp-alert-none', text: 'No active alerts.' });
		}
		for (const alert of active) this.renderRow(activeGroup, alert, now);

		if (triggered.length > 0) {
			const trigGroup = this.listEl.createDiv({ cls: 'stp-alert-group' });
			trigGroup.createDiv({ cls: 'stp-alert-group-label', text: 'Triggered' });
			for (const alert of triggered) this.renderRow(trigGroup, alert, now);
		}
	}

	private matches(alert: PriceAlert): boolean {
		const symbols = this.opts.symbols;
		if (!symbols) return true;
		return symbols.includes(alert.symbol.toUpperCase()) || symbols.includes(alert.apiSymbol.toUpperCase());
	}

	private renderEmpty() {
		const empty = this.listEl.createDiv({ cls: 'stp-alert-empty' });
		const symbols = this.opts.symbols;
		empty.createDiv({
			cls: 'stp-alert-empty-title',
			text: symbols ? `No alerts for ${symbols.join(', ')} yet.` : 'No price alerts yet.',
		});
		empty.createDiv({
			text: 'Type an alert above, or type one in any note followed by a space, for example:',
		});
		const ul = empty.createEl('ul', { cls: 'stp-alert-examples' });
		for (const example of EXAMPLES) ul.createEl('li').createEl('code', { text: example });
		empty.createDiv({
			cls: 'stp-alert-note',
			text: 'Alerts are checked about once a minute while Obsidian is open.',
		});
	}

	private renderRow(parent: HTMLElement, alert: PriceAlert, now: Date) {
		const triggered = alert.status === 'triggered';
		const row = parent.createDiv({
			cls: ['stp-alert-row', triggered ? 'stp-alert-is-triggered' : 'stp-alert-is-active', toneClass(alert.kind)],
		});

		const main = row.createDiv({ cls: 'stp-alert-main' });
		const top = main.createDiv({ cls: 'stp-alert-top' });
		top.createSpan({ cls: 'stp-alert-badge', text: alert.symbol });
		top.createSpan({ cls: 'stp-alert-desc', text: this.view.describe(alert) });

		const meta = main.createDiv({ cls: 'stp-alert-meta' });
		meta.createSpan({ text: `Created ${formatDay(alert.created, now)}` });
		if (triggered && alert.triggeredAt !== undefined) {
			meta.createSpan({ cls: 'stp-alert-when', text: `Triggered ${formatWhen(alert.triggeredAt, now)}` });
		}
		if (triggered && alert.message) {
			main.createDiv({ cls: 'stp-alert-message', text: alert.message });
		}

		const actions = row.createDiv({ cls: 'stp-alert-actions' });
		if (triggered) {
			const rearm = actions.createEl('button', {
				cls: 'clickable-icon stp-alert-rearm',
				attr: { 'aria-label': 'Re-arm alert', type: 'button' },
			});
			setIcon(rearm, 'rotate-ccw');
			this.actions.set(rearm, () => void this.run(() => this.view.rearm(alert.id), 'Could not re-arm the alert'));
		}

		const pending = this.pendingDelete.has(alert.id);
		const del = actions.createEl('button', {
			cls: pending ? 'stp-alert-delete stp-alert-confirm mod-warning' : 'clickable-icon stp-alert-delete',
			attr: { 'aria-label': pending ? 'Click again to delete' : 'Delete alert', type: 'button' },
		});
		if (pending) del.setText('Delete?');
		else setIcon(del, 'trash-2');
		this.actions.set(del, () => this.onDelete(alert.id));
	}

	private onDelete(id: string) {
		const timer = this.pendingDelete.get(id);
		if (timer !== undefined) {
			window.clearTimeout(timer);
			this.pendingDelete.delete(id);
			void this.run(() => this.view.remove(id), 'Could not delete the alert');
			return;
		}
		this.pendingDelete.set(
			id,
			window.setTimeout(() => {
				this.pendingDelete.delete(id);
				this.render();
			}, DELETE_CONFIRM_MS)
		);
		this.render();
	}

	private async run(task: () => Promise<void>, failure: string) {
		try {
			await task();
		} catch (e) {
			new Notice(`${failure}: ${errorText(e)}`);
		}
		// The manager normally fires onChange; render anyway in case it did not.
		this.render();
	}

	private async checkNow() {
		if (this.checkBtn.hasClass('stp-alert-spinning')) return;
		this.checkBtn.addClass('stp-alert-spinning');
		this.checkBtn.disabled = true;
		try {
			await this.view.checkNow();
		} catch (e) {
			new Notice(`Could not check alerts: ${errorText(e)}`);
		} finally {
			this.checkBtn.removeClass('stp-alert-spinning');
			this.checkBtn.disabled = false;
		}
		this.render();
	}

	private async submit() {
		const text = this.inputEl.value.trim().replace(/^\$ALERT\s+/i, '');
		if (!text || this.busy) return;
		this.busy = true;
		this.addBtn.disabled = true;
		try {
			const result = await this.view.add(text, this.opts.sourcePath);
			if (typeof result === 'string') {
				this.showMessage(result, true);
			} else {
				this.inputEl.value = '';
				const hidden = !this.matches(result);
				this.showMessage(
					`Added: ${this.view.describe(result)}${hidden ? ' (not shown here because of the symbol filter)' : ''}`,
					false
				);
			}
		} catch (e) {
			const msg = errorText(e);
			this.showMessage(msg, true);
			new Notice(`Could not add the alert: ${msg}`);
		} finally {
			this.busy = false;
			this.addBtn.disabled = false;
		}
		this.render();
	}

	private showMessage(text: string | null, isError = false) {
		if (this.disposed) return;
		if (text === null) {
			this.msgEl.hide();
			this.msgEl.empty();
			return;
		}
		this.msgEl.setText(text);
		this.msgEl.toggleClass('stp-alert-error', isError);
		this.msgEl.setAttr('role', isError ? 'alert' : 'status');
		this.msgEl.show();
	}
}

/** Shared renderer for the code block and the modal. Call `dispose()` when done. */
export function renderAlerts(container: HTMLElement, view: AlertsView, options: AlertsPanelOptions) {
	const panel = new AlertsPanel(container, view, options);
	return {
		render: () => panel.render(),
		focus: () => panel.focusInput(),
		dispose: () => panel.dispose(),
	};
}

/** Parses `symbol: AAPL` / `symbols: AAPL, TSLA` lines in the block source; null = no filter. */
export function parseAlertsSource(source: string): string[] | null {
	const symbols: string[] = [];
	for (const line of source.split(/\r?\n/)) {
		const m = /^\s*symbols?\s*:\s*(.*)$/i.exec(line);
		if (!m) continue;
		for (const part of m[1].split(/[\s,]+/)) {
			const s = part.trim().replace(/^\$/, '').toUpperCase();
			if (s && !symbols.includes(s)) symbols.push(s);
		}
	}
	return symbols.length ? symbols : null;
}

/** ```stock-alerts code block. */
export class StockAlertsBlock extends MarkdownRenderChild {
	private panel: ReturnType<typeof renderAlerts> | null = null;
	private symbols: string[] | null;

	constructor(containerEl: HTMLElement, private view: AlertsView, private sourcePath: string, source = '') {
		super(containerEl);
		this.symbols = parseAlertsSource(source);
	}

	onload() {
		this.containerEl.empty();
		this.panel = renderAlerts(this.containerEl, this.view, {
			symbols: this.symbols,
			sourcePath: this.sourcePath,
			host: {
				onClick: (el, cb) => this.registerDomEvent(el, 'click', cb),
				onKeydown: (el, cb) => this.registerDomEvent(el, 'keydown', cb),
				onInput: (el, cb) => this.registerDomEvent(el, 'input', cb),
			},
		});
		this.register(this.view.onChange(() => this.panel?.render()));
		// Keep "Today 3:42 PM" style times current.
		this.registerInterval(
			window.setInterval(() => {
				if (this.containerEl.isConnected) this.panel?.render();
			}, CLOCK_TICK_MS)
		);
	}

	onunload() {
		this.panel?.dispose();
		this.panel = null;
	}
}

/** Window listing all alerts, with the same input row. */
export class AlertsModal extends Modal {
	private panel: ReturnType<typeof renderAlerts> | null = null;
	private unsubscribe: (() => void) | null = null;
	private clock: number | null = null;

	constructor(app: App, private view: AlertsView) {
		super(app);
	}

	onOpen() {
		this.titleEl.setText('Price alerts');
		this.modalEl.addClass('stp-alerts-modal');
		this.contentEl.empty();
		this.panel = renderAlerts(this.contentEl, this.view, {
			symbols: null,
			host: {
				onClick: (el, cb) => el.addEventListener('click', cb),
				onKeydown: (el, cb) => el.addEventListener('keydown', cb),
				onInput: (el, cb) => el.addEventListener('input', cb),
			},
		});
		this.unsubscribe = this.view.onChange(() => this.panel?.render());
		this.clock = window.setInterval(() => this.panel?.render(), CLOCK_TICK_MS);
		this.panel.focus();
	}

	onClose() {
		this.unsubscribe?.();
		this.unsubscribe = null;
		if (this.clock !== null) window.clearInterval(this.clock);
		this.clock = null;
		this.panel?.dispose();
		this.panel = null;
		this.contentEl.empty();
	}
}

function toneClass(kind: AlertKind): string {
	switch (kind) {
		case 'above':
		case 'up':
		case 'high52':
			return 'stp-up';
		case 'below':
		case 'down':
		case 'low52':
			return 'stp-down';
		default:
			return 'stp-alert-neutral';
	}
}

function sameDay(a: Date, b: Date): boolean {
	return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** "Dec 11", or "Dec 11, 2025" for another year. */
function formatDay(ms: number, now: Date): string {
	const d = new Date(ms);
	const opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };
	if (d.getFullYear() !== now.getFullYear()) opts.year = 'numeric';
	return d.toLocaleDateString(undefined, opts);
}

/** "Today 3:42 PM", "Yesterday 9:30 AM", "Dec 9, 10:05 AM". */
function formatWhen(ms: number, now: Date): string {
	const d = new Date(ms);
	const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
	if (sameDay(d, now)) return `today ${time}`;
	const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
	if (sameDay(d, yesterday)) return `yesterday ${time}`;
	return `${formatDay(ms, now)}, ${time}`;
}

function errorText(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}
