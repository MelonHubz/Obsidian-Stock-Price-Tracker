/**
 * Price alerts. Created by typing e.g. "$ALERT AAPL ABOVE 250" + space in a note, or in the
 * alerts window. Stored in the plugin's data, checked about once a minute while Obsidian is open.
 *
 *   above / below : price crosses a target price          AAPL ABOVE 250, AAPL BELOW 200 (also > and <)
 *   up / down     : today's % change reaches a percentage AAPL UP 5%, AAPL DOWN 3%
 *   high52/low52  : a new 52-week high / low                AAPL 52W HIGH, AAPL 52W LOW
 *   volume        : today's volume reaches N x average      AAPL VOLUME 2X  (N defaults to 2)
 *   earnings      : N days before the next earnings date    AAPL EARNINGS, AAPL EARNINGS 3D (N defaults to 1)
 */
export type AlertKind = 'above' | 'below' | 'up' | 'down' | 'high52' | 'low52' | 'volume' | 'earnings';

export interface AlertSpec {
	symbol: string; // uppercase ticker as typed, e.g. 'AAPL', 'BTC', 'RY.TO'
	kind: AlertKind;
	value?: number; // price (above/below), percent (up/down), multiple (volume), days (earnings)
}

export interface PriceAlert extends AlertSpec {
	id: string;
	apiSymbol: string; // Yahoo symbol, e.g. 'BTC-USD'
	created: number; // ms since epoch
	status: 'active' | 'triggered';
	triggeredAt?: number;
	triggeredPrice?: number;
	message?: string; // what was shown when it triggered
	sourcePath?: string; // note it was created in, if any
}

/** What the alerts UI needs; implemented by the alert manager. */
export interface AlertsView {
	list(): PriceAlert[]; // newest first
	describe(alert: AlertSpec): string; // e.g. 'AAPL above $250.00'
	add(text: string, sourcePath?: string): Promise<PriceAlert | string>; // text like 'AAPL ABOVE 250'; string = error message
	remove(id: string): Promise<void>;
	rearm(id: string): Promise<void>; // triggered -> active again
	checkNow(): Promise<void>;
	onChange(callback: () => void): () => void; // returns an unsubscribe function
}
