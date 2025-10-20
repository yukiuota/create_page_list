const https = require('https');
const http = require('http');
const {
    URL
} = require('url');
const {
    JSDOM
} = require('jsdom');
const fs = require('fs');

class WebCrawler {
    constructor(startUrl, excludeDirs = []) {
        this.startUrl = startUrl;
        this.baseUrl = new URL(startUrl);
        this.visited = new Set();
        this.queue = [startUrl];
        this.results = [];
        this.excludeDirs = excludeDirs;
        this.requestDelay = 1000; // 1秒に1リクエスト
    }

    // 除外ディレクトリに該当するかチェック
    isExcluded(url) {
        const urlPath = new URL(url).pathname;
        return this.excludeDirs.some(dir => {
            const normalizedDir = dir.startsWith('/') ? dir : '/' + dir;
            return urlPath.startsWith(normalizedDir);
        });
    }

    // 同一ドメインかチェック
    isSameDomain(url) {
        try {
            const targetUrl = new URL(url, this.baseUrl);
            return targetUrl.hostname === this.baseUrl.hostname;
        } catch (e) {
            return false;
        }
    }

    // 開始URLより上の階層かチェック
    isUpperHierarchy(url) {
        try {
            const targetUrl = new URL(url, this.baseUrl);
            const startPath = this.baseUrl.pathname;
            const targetPath = targetUrl.pathname;
            
            // 開始URLのパスが "/" の場合は、すべて同じか下の階層
            if (startPath === '/' || startPath === '') {
                return false;
            }
            
            // 開始URLがディレクトリで終わっている場合（/で終わる）
            const basePath = startPath.endsWith('/') ? startPath : startPath.substring(0, startPath.lastIndexOf('/') + 1);
            
            // ターゲットパスが開始パスで始まらない場合は上の階層
            return !targetPath.startsWith(basePath);
        } catch (e) {
            return false;
        }
    }

    // URLを正規化
    normalizeUrl(url) {
        try {
            const urlObj = new URL(url, this.baseUrl);
            // ハッシュを除去
            urlObj.hash = '';
            return urlObj.href;
        } catch (e) {
            return null;
        }
    }

    // HTMLを取得
    fetchPage(url) {
        return new Promise((resolve, reject) => {
            const urlObj = new URL(url);
            const protocol = urlObj.protocol === 'https:' ? https : http;

            const options = {
                hostname: urlObj.hostname,
                port: urlObj.port,
                path: urlObj.pathname + urlObj.search,
                method: 'GET',
                headers: {
                    'User-Agent': 'Mozilla/5.0 (compatible; WebCrawler/1.0)'
                }
            };

            const req = protocol.request(options, (res) => {
                // リダイレクトの処理
                if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                    const redirectUrl = new URL(res.headers.location, url).href;
                    resolve({
                        redirectUrl,
                        html: null,
                        statusCode: res.statusCode
                    });
                    return;
                }

                if (res.statusCode !== 200) {
                    resolve({
                        html: null,
                        statusCode: res.statusCode
                    });
                    return;
                }

                // Content-Typeがtext/htmlでない場合はスキップ
                const contentType = res.headers['content-type'] || '';
                if (!contentType.includes('text/html')) {
                    resolve({
                        html: null,
                        statusCode: res.statusCode
                    });
                    return;
                }

                let data = '';
                res.on('data', (chunk) => {
                    data += chunk;
                });

                res.on('end', () => {
                    resolve({
                        html: data,
                        statusCode: res.statusCode
                    });
                });
            });

            req.on('error', (e) => {
                reject(e);
            });

            req.setTimeout(10000, () => {
                req.abort();
                reject(new Error('Request timeout'));
            });

            req.end();
        });
    }

    // HTMLからリンクとタイトルを抽出
    extractLinksAndTitle(html, currentUrl) {
        const dom = new JSDOM(html);
        const document = dom.window.document;

        // タイトルを取得
        const title = document.querySelector('title') ?.textContent ?.trim() || '';

        // リンクを抽出
        const links = [];
        const anchorTags = document.querySelectorAll('a[href]');

        anchorTags.forEach(anchor => {
            const href = anchor.getAttribute('href');
            if (href) {
                const normalizedUrl = this.normalizeUrl(href);
                if (normalizedUrl &&
                    this.isSameDomain(normalizedUrl) &&
                    !this.isUpperHierarchy(normalizedUrl) &&
                    !this.isExcluded(normalizedUrl)) {
                    links.push(normalizedUrl);
                }
            }
        });

        return {
            title,
            links
        };
    }

    // 待機
    async sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    // クロール実行
    async crawl() {
        console.log(`クロール開始: ${this.startUrl}`);
        if (this.excludeDirs.length > 0) {
            console.log(`除外ディレクトリ: ${this.excludeDirs.join(', ')}`);
        }
        console.log('---');

        while (this.queue.length > 0) {
            const url = this.queue.shift();

            // すでに訪問済みの場合はスキップ
            if (this.visited.has(url)) {
                continue;
            }

            this.visited.add(url);

            try {
                console.log(`取得中 (${this.visited.size}): ${url}`);

                const {
                    html,
                    redirectUrl,
                    statusCode
                } = await this.fetchPage(url);

                // リダイレクトの処理
                if (redirectUrl) {
                    const normalizedRedirectUrl = this.normalizeUrl(redirectUrl);
                    if (normalizedRedirectUrl &&
                        this.isSameDomain(normalizedRedirectUrl) &&
                        !this.isUpperHierarchy(normalizedRedirectUrl) &&
                        !this.visited.has(normalizedRedirectUrl) &&
                        !this.isExcluded(normalizedRedirectUrl)) {
                        this.queue.unshift(normalizedRedirectUrl);
                    }
                    await this.sleep(this.requestDelay);
                    continue;
                }

                if (!html) {
                    console.log(`  スキップ (ステータス: ${statusCode})`);
                    await this.sleep(this.requestDelay);
                    continue;
                }

                const {
                    title,
                    links
                } = this.extractLinksAndTitle(html, url);

                // 結果に追加
                this.results.push({
                    url,
                    title
                });
                console.log(`  タイトル: ${title}`);
                console.log(`  リンク数: ${links.length}`);

                // 新しいリンクをキューに追加
                links.forEach(link => {
                    if (!this.visited.has(link) && !this.queue.includes(link)) {
                        this.queue.push(link);
                    }
                });

            } catch (error) {
                console.error(`  エラー: ${error.message}`);
            }

            // レート制限のため待機
            await this.sleep(this.requestDelay);
        }

        console.log('---');
        console.log(`クロール完了: ${this.visited.size}ページ`);
        return this.results;
    }

    // CSV形式で保存
    saveToCSV(filename = 'pages.csv') {
        // CSVヘッダー
        let csvContent = '\uFEFF'; // BOM for Excel
        csvContent += 'タイトル,URL\n';

        // データ行
        this.results.forEach(({
            title,
            url
        }) => {
            // CSVエスケープ処理
            const escapedTitle = `"${title.replace(/"/g, '""')}"`;
            const escapedUrl = `"${url.replace(/"/g, '""')}"`;
            csvContent += `${escapedTitle},${escapedUrl}\n`;
        });

        fs.writeFileSync(filename, csvContent, 'utf8');
        console.log(`CSV保存完了: ${filename}`);
    }
}

// メイン処理
async function main() {
    const args = process.argv.slice(2);

    if (args.length === 0) {
        console.log('使用方法: node crawler.js <URL> [除外ディレクトリ1] [除外ディレクトリ2] ...');
        console.log('例: node crawler.js https://example.com /admin /api');
        process.exit(1);
    }

    const startUrl = args[0];
    const excludeDirs = args.slice(1);

    try {
        const crawler = new WebCrawler(startUrl, excludeDirs);
        await crawler.crawl();
        crawler.saveToCSV('pages.csv');
    } catch (error) {
        console.error('エラーが発生しました:', error);
        process.exit(1);
    }
}

// スクリプトとして実行された場合
if (require.main === module) {
    main();
}

module.exports = WebCrawler;