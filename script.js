// script.js — 首頁程式使用次數（比照主站 w1798 的 fetchStats 寫法）
// 卡片以 data-stats-id / data-stats-url 標記，次數顯示在卡片右邊的「使用：N 次」。
// 資料來源：Vercount https://events.vercount.one/log?url=<程式網址> 回傳的 page_pv。
// 快取：localStorage vc_cache_<id>，60 分鐘內不重抓；請求間隔 500ms 避免頻率限制。

async function fetchStats() {
    const CACHE_KEY_PREFIX = 'vc_cache_';
    const CACHE_TIME = 60 * 60 * 1000; // 60 分鐘 (毫秒)
    const now = Date.now();
    const cards = document.querySelectorAll('[data-stats-url]');

    for (const card of cards) {
        const id = card.dataset.statsId;
        const el = document.getElementById(`count-${id}`);
        if (!el) continue;

        // 嘗試從 localStorage 讀取快取
        const cachedData = localStorage.getItem(CACHE_KEY_PREFIX + id);
        if (cachedData) {
            const { value, timestamp } = JSON.parse(cachedData);
            // 檢查是否在 60 分鐘內
            if (now - timestamp < CACHE_TIME) {
                el.innerText = value.toLocaleString();
                continue; // 跳過這次 fetch，直接處理下一個
            }
        }

        try {
            // 增加延遲時間至 500ms，避免 GitHub Origin 的頻率限制
            await new Promise(resolve => setTimeout(resolve, 500));

            let statsUrl = card.dataset.statsUrl;

            // 規則：如果最後一個字不是 /，且網址最後一段不包含「點 (.)」
            // (有「點」通常代表是檔案，例如 backup.html 或 image.png)
            const urlParts = statsUrl.split('/');
            const lastPart = urlParts[urlParts.length - 1];

            // 補上結尾斜線 /，因為 GitHub Pages 的目錄追蹤通常帶斜線
            if (!statsUrl.endsWith('/') && !lastPart.includes('.')) {
                statsUrl += '/';
            }

            // 抓取 Vercount 資料
            const response = await fetch(`https://events.vercount.one/log?url=${statsUrl}`);

            if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);

            const data = await response.json();

            // 由於 Vercount 可能因為頻率限制回傳空物件，這裡做個檢查
            const num = (data && data.page_pv !== undefined) ? data.page_pv : 0;

            // 更新顯示
            el.innerText = num.toLocaleString();

            // 存入快取
            localStorage.setItem(CACHE_KEY_PREFIX + id, JSON.stringify({
                value: num,
                timestamp: now
            }));
        } catch (error) {
            console.error('抓取失敗:', id, error);
            el.innerText = '0'; // 失敗時顯示 0
        }
    }
}

fetchStats();
