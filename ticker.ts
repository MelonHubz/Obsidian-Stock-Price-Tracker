/**
 * A ticker as written after "$" in a note: AAPL, BRK-B, BTC-USD, RY.TO, VWRA.L, 0700.HK.
 * (Not $350.22, and a sentence's final period isn't part of the ticker: "$AAPL." is AAPL.)
 */
export const TICKER = '(?:[A-Z][A-Z0-9]{0,9}(?:[.-][A-Z0-9]{1,4})?|[0-9]{1,6}\\.[A-Z]{1,3})';

/** Matches a whole string that is a ticker in that form. */
export const TICKER_EXACT = new RegExp(`^${TICKER}$`);
