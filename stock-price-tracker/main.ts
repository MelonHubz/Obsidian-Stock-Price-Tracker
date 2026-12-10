import { Plugin, Editor, MarkdownView, Notice, requestUrl } from 'obsidian';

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

export default class StockPricePlugin extends Plugin {
    private stockCache: Map<string, { data: StockData; timestamp: number }> = new Map();
    private trackedStocks: Map<string, StockLineInfo[]> = new Map();
    private updateInterval: number | null = null;
    private readonly CACHE_DURATION = 60000; // 1 minute
    private readonly UPDATE_INTERVAL = 60000; // Update every 1 minute

    async onload() {
        console.log('Loading Stock Price Plugin');

        this.registerDomEvent(document, 'keydown', (evt: KeyboardEvent) => {
            if (evt.key === ' ') {
                const view = this.app.workspace.getActiveViewOfType(MarkdownView);
                if (view) {
                    this.handleKeyPress(view.editor);
                }
            }
        });

        // Start auto-update interval
        this.startAutoUpdate();
        
        // Initial scan when file is opened
        this.registerEvent(
            this.app.workspace.on('file-open', () => {
                setTimeout(() => this.updateAllStocks(), 1000);
            })
        );
        
        // Initial scan on plugin load
        setTimeout(() => this.updateAllStocks(), 2000);
    }

    private startAutoUpdate() {
        this.updateInterval = window.setInterval(() => {
            this.updateAllStocks();
        }, this.UPDATE_INTERVAL);

        this.registerInterval(this.updateInterval);
    }

    private async updateAllStocks() {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (!view) return;

        const editor = view.editor;
        
        // Find all stock symbols in the current document
        const totalLines = editor.lineCount();
        const stocksToUpdate: StockLineInfo[] = [];

        for (let i = 0; i < totalLines; i++) {
            const line = editor.getLine(i);
            const match = line.match(/\$([A-Z\-]{1,10})\b/);
            
            if (match) {
                const displaySymbol = match[1];
                const apiSymbol = this.normalizeSymbol(displaySymbol);
                const nextLine = i + 1;
                const nextLineText = editor.getLine(nextLine);
                
                // Check if there's already stock data on the next line
                if (nextLineText && (nextLineText.includes('🟢') || nextLineText.includes('🔴'))) {
                    stocksToUpdate.push({ symbol: apiSymbol, line: i });
                }
            }
        }

        // Update each stock
        for (const stockInfo of stocksToUpdate) {
            await this.updateStockDisplay(editor, stockInfo.symbol, stockInfo.line);
        }
    }

    private normalizeSymbol(symbol: string): string {
        // Convert common crypto symbols to Yahoo Finance format
        const cryptoMap: { [key: string]: string } = {
            'BTC': 'BTC-USD',
            'ETH': 'ETH-USD',
            'DOGE': 'DOGE-USD',
            'ADA': 'ADA-USD',
            'SOL': 'SOL-USD',
            'XRP': 'XRP-USD'
        };
        
        return cryptoMap[symbol] || symbol;
    }

    private async handleKeyPress(editor: Editor) {
        const cursor = editor.getCursor();
        const line = editor.getLine(cursor.line);
        
        const textBeforeCursor = line.substring(0, cursor.ch);
        const match = textBeforeCursor.match(/\$([A-Z\-]{1,10})$/);
        
        if (match) {
            const displaySymbol = match[1];
            const apiSymbol = this.normalizeSymbol(displaySymbol);
            
            const nextLine = cursor.line + 1;
            const nextLineText = editor.getLine(nextLine);
            
            if (nextLineText && nextLineText.includes('Ask:')) {
                return;
            }
            
            await this.fetchAndDisplayStock(editor, displaySymbol, apiSymbol, cursor.line);
        }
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

    private async fetchAndDisplayStock(editor: Editor, displaySymbol: string, apiSymbol: string, line: number) {
        try {
            const stockData = await this.fetchStockData(apiSymbol);
            
            if (stockData) {
                const changeSign = stockData.change >= 0 ? '+' : '';
                const changeEmoji = stockData.change >= 0 ? '🟢' : '🔴';
                const timestamp = this.getTimestamp();
                const stockInfo = `${changeEmoji} **${displaySymbol}**: $${stockData.price.toFixed(2)} | Bid: $${stockData.bid.toFixed(2)} | Ask: $${stockData.ask.toFixed(2)} | ${changeSign}${stockData.change.toFixed(2)} (${changeSign}${stockData.changePercent.toFixed(2)}%) | ⏰ ${timestamp}`;
                
                const nextLine = line + 1;
                const nextLineText = editor.getLine(nextLine);
                
                if (!nextLineText || !nextLineText.includes('Ask:')) {
                    editor.replaceRange('\n' + stockInfo, { line: line, ch: editor.getLine(line).length });
                }
            }
        } catch (error) {
            new Notice(`Failed to fetch stock data for ${displaySymbol}`);
            console.error('Stock fetch error:', error);
        }
    }

    private async updateStockDisplay(editor: Editor, apiSymbol: string, line: number) {
        try {
            // Clear cache to force fresh data
            this.stockCache.delete(apiSymbol);
            
            const stockData = await this.fetchStockData(apiSymbol);
            
            if (stockData) {
                // Get the display symbol from the line
                const lineText = editor.getLine(line);
                const match = lineText.match(/\$([A-Z\-]{1,10})\b/);
                const displaySymbol = match ? match[1] : apiSymbol;
                
                const changeSign = stockData.change >= 0 ? '+' : '';
                const changeEmoji = stockData.change >= 0 ? '🟢' : '🔴';
                const timestamp = this.getTimestamp();
                const stockInfo = `${changeEmoji} **${displaySymbol}**: $${stockData.price.toFixed(2)} | Bid: $${stockData.bid.toFixed(2)} | Ask: $${stockData.ask.toFixed(2)} | ${changeSign}${stockData.change.toFixed(2)} (${changeSign}${stockData.changePercent.toFixed(2)}%) | ⏰ ${timestamp}`;
                
                const nextLine = line + 1;
                const currentNextLine = editor.getLine(nextLine);
                
                // Replace the existing stock info line
                if (currentNextLine && currentNextLine.includes('🟢') || currentNextLine && currentNextLine.includes('🔴')) {
                    editor.replaceRange(stockInfo, 
                        { line: nextLine, ch: 0 },
                        { line: nextLine, ch: currentNextLine.length }
                    );
                }
            }
        } catch (error) {
            console.error('Stock update error:', error);
        }
    }

    private async fetchStockData(symbol: string): Promise<StockData | null> {
        const cached = this.stockCache.get(symbol);
        if (cached && Date.now() - cached.timestamp < this.CACHE_DURATION) {
            return cached.data;
        }

        try {
            const url = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}`;
            
            const response = await requestUrl({
                url: url,
                method: 'GET',
                headers: {
                    'User-Agent': 'Mozilla/5.0'
                }
            });
            
            const data = response.json;
            
            if (data.chart.error) {
                throw new Error(data.chart.error.description);
            }
            
            const quote = data.chart.result[0].meta;
            
            const stockData: StockData = {
                symbol: symbol,
                price: quote.regularMarketPrice,
                bid: quote.bid || quote.regularMarketPrice,
                ask: quote.ask || quote.regularMarketPrice,
                change: quote.regularMarketPrice - quote.previousClose,
                changePercent: ((quote.regularMarketPrice - quote.previousClose) / quote.previousClose) * 100
            };
            
            this.stockCache.set(symbol, {
                data: stockData,
                timestamp: Date.now()
            });
            
            return stockData;
        } catch (error) {
            console.error(`Error fetching ${symbol}:`, error);
            return null;
        }
    }

    onunload() {
        console.log('Unloading Stock Price Plugin');
        if (this.updateInterval) {
            window.clearInterval(this.updateInterval);
        }
    }
}