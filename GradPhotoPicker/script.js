"use strict";
/* sticky 工具列緊貼 topbar 下緣：動態量測 topbar 實際高度（換行時會變）寫入 CSS 變數 */
function syncTopbarHeight(){
  var bar=document.querySelector(".topbar");
  if(bar && bar.offsetHeight) document.documentElement.style.setProperty("--topbar-h", bar.offsetHeight+"px");
}
syncTopbarHeight();
window.addEventListener("resize", syncTopbarHeight);
if(typeof ResizeObserver==="function"){ var tb=document.querySelector(".topbar"); if(tb) new ResizeObserver(syncTopbarHeight).observe(tb); }
var SUPPORTED = ["jpg","jpeg","png","gif","bmp","webp","tif","tiff","heic","heif","avif"];
/* 能否整理 = 有 showDirectoryPicker（File System Access API）且不是手機/平板。
   Android Chrome 已有 showDirectoryPicker，只看 API 會誤判支援、橫幅不出現，
   但手機選資料夾整理仍受限，Dai 要求手機一進來就看到大字橫幅。
   手機判斷：userAgentData.mobile 或 UA 含 Android/iPhone/iPad/iPod/Mobile，
   或 iPad 偽裝 Macintosh 但有觸控（maxTouchPoints>1）。
   桌面觸控筆電 UA 是 Windows/Macintosh 且 userAgentData.mobile=false，不誤判。 */
var isMobileDevice = (function(){
  var ua = (navigator && navigator.userAgent) || "";
  if(navigator && navigator.userAgentData && navigator.userAgentData.mobile) return true;
  if(/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true;
  if(/Macintosh/i.test(ua) && navigator && navigator.maxTouchPoints > 1) return true;
  return false;
})();
var folderPickerSupported = typeof window.showDirectoryPicker === "function" && !isMobileDevice;
var HUES = [174, 24, 262, 96, 338, 205, 46, 140, 300, 12, 190, 70];
/* 三種模式：personal 證件照、salon 沙龍照（功能相同、進度分開）、group 生活照分組 */
function isPersonalMode(mode){ return mode === "personal" || mode === "salon"; }

var state = {
  mode: "personal",
  photos: [],
  dirHandle: null,
  dirName: "",
  splits: {},
  overrides: {},
  photoSeg: {},          // photoId -> segFrom（拖曳調整後的歸屬覆寫；無覆寫時依切分位置歸號）
  picks: {},             // segFrom -> photoId（證件照選定，每一號一張，綁座號）
  personalView: "split", // seats 座號清單 / seat 單一座號選片 / split 調整切分（載入後預設）
  splitDone: false,      // 按過「完成切分，進入選片」後，座號清單才是預設畫面
  zoomRatio: 100,        // 放大預覽佔視窗寬/高的比例上限（%），預設滿版
  uiScale: 100,          // 畫面大小（%）：整體介面縮放，解析度較小可調 80/90
  splitOrder: "unfinishedTop", // 切分顯示順序：unfinishedTop 未切分在上（預設）/ seatOrder 依座號順序
  sourceKind: "root",    // root 根目錄照片 / seatDirs 既有 01、02…座號目錄
  seatDirNames: [],      // 從座號目錄載入時的目錄名清單
  currentSeatFrom: null,
  seatViewIdx: null,     // 選片畫面目前檢視（放大過）的照片 index
  albumPicks: {},        // photoId -> true（分組照選入定案）
  albumMovedIds: {},     // photoId -> true（已移入定案）
  lastAlbumMove: null,   // 上次搬移紀錄 {dirName,movedAt,files:[{sourceName,destName,sourceDir,group,size,lastModified}]}，只記一批
  portraitOutputOnce: false,
  pendingStateDownload: null,   // {filename, text} 狀態檔自動保存失敗時的下載備援
  assignments: {},       // photoId -> {group}
  groupView: "adjust",   // adjust 雙視窗拉框 / groups 組別清單 / group 單一組別畫面
  currentGroupDetail: null,
  lastUnassignedCount: null, // 上次渲染的未分配張數（偵測「剛全部分配完」切到組別清單）
  currentGroup: 1,
  groupAutoAdvance: true, // 生活照點切分/圈選後自動跳下一組（預設開；證件/沙龍切分跳號不受影響）
  groupCountVal: 6,
  lastPoolAnchor: null,  // photo index for Shift+click range
  groupStatus: "",
  thumbPersonal: 190,
  thumbSalon: 190,
  thumbGroup: 110,
  running: false
};

function $(id){ return document.getElementById(id); }
function esc(s){
  return String(s == null ? "" : s).replace(/[&<>"']/g, function(c){
    return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];
  });
}
function extOf(name){
  var m = /\.([^.]+)$/.exec(name || "");
  return m ? m[1].toLowerCase() : "";
}
function isSupported(name){ return SUPPORTED.indexOf(extOf(name)) >= 0; }
function isHeic(name){ var e = extOf(name); return e === "heic" || e === "heif"; }
function heicTagHTML(photo){
  return isHeic(photo.name)
    ? '<span class="heic-tag" title="HEIC 檔：預覽由 heic-to 解碼顯示，輸出仍複製 HEIC 原檔">HEIC</span>'
    : "";
}
/* HEIC 預覽：heic-to 按需載入（CDN→libs 備援）。解碼縮圖（長邊960）快取在瀏覽器
   IndexedDB（300天/100MB LRU，全部格式共用）；放大直接解碼原圖真實大小顯示，不存大圖快取。
   （不寫入照片資料夾，避免被重複排進清單），重開網頁命中快取秒出、不載解碼器。
   鍵 = 檔名|大小|修改時間，檔案換了自動失效。Safari 原生支援時 img 直接顯示、不載 plugin；
   解碼失敗維持 HEIC 標籤與無法預覽佔位。輸出仍複製 HEIC 原檔，不轉檔。 */
var heicQueue = [], heicRunning = false, heicCurrentJob = null;
var HEIC_CACHE_DB = "gradphoto-heic-cache", HEIC_CACHE_STORE = "thumbs";
var HEIC_CACHE_EXPIRE_MS = 300 * 24 * 60 * 60 * 1000; /* 300 天未用自動清除 */
var HEIC_CACHE_MAX_BYTES = 100 * 1048576; /* 上限 100MB（2026-12-28 擴到全部格式，Dai 指定） */
var HEIC_CACHE_TARGET_BYTES = 90 * 1048576; /* 超限時刪最舊到 90MB，避免頻繁觸發 */
var heicCacheDbPromise = null, heicCacheCleanupStarted = false;
function heicCacheKey(photo){
  /* v2：縮圖長邊 400→960，舊 400px 快取不用（放大時太糊），靠過期/LRU 清掉。
     只快取縮圖；放大直接解碼原圖，不存大圖快取。 */
  return "v2|" + photo.name + "|" + (photo.size || 0) + "|" + (photo.lastModified || 0);
}
function heicCacheOpen(){
  if(heicCacheDbPromise) return heicCacheDbPromise;
  heicCacheDbPromise = new Promise(function(resolve, reject){
    if(typeof indexedDB === "undefined" || !indexedDB){ reject(new Error("no indexedDB")); return; }
    var req = indexedDB.open(HEIC_CACHE_DB, 1);
    req.onupgradeneeded = function(){
      if(!req.result.objectStoreNames.contains(HEIC_CACHE_STORE))
        req.result.createObjectStore(HEIC_CACHE_STORE);
    };
    req.onsuccess = function(){ resolve(req.result); };
    req.onerror = function(){ reject(req.error || new Error("idb open failed")); };
  });
  heicCacheDbPromise.catch(function(){ heicCacheDbPromise = null; });
  return heicCacheDbPromise;
}
function heicCacheOp(mode, fn){
  return heicCacheOpen().then(function(db){
    return new Promise(function(resolve, reject){
      var tx = db.transaction(HEIC_CACHE_STORE, mode);
      var req = fn(tx.objectStore(HEIC_CACHE_STORE));
      req.onsuccess = function(){ resolve(req.result); };
      req.onerror = function(){ reject(req.error); };
    });
  });
}
/* 快取記錄格式 {blob,lastUsed,size}；舊版直接存 Blob 的記錄相容讀取，
   無 lastUsed 視為當下時間（升級不誤刪），命中/清理時順手升級格式。 */
function heicRecBlob(rec){
  if(!rec) return null;
  if(rec.blob) return rec.blob;
  return (typeof Blob !== "undefined" && rec instanceof Blob) ? rec : null;
}
function heicRecSize(rec){
  if(rec && typeof rec.size === "number" && rec.blob) return rec.size;
  var b = heicRecBlob(rec); return (b && b.size) || 0;
}
function heicRecLastUsed(rec, now){
  return (rec && typeof rec.lastUsed === "number") ? rec.lastUsed : now;
}
function heicCacheGet(photo){
  heicCacheCleanupOnce();
  return heicCacheOp("readonly", function(s){ return s.get(heicCacheKey(photo)); })
    .then(function(rec){
      var blob = heicRecBlob(rec);
      if(!blob) return null;
      /* 命中更新 lastUsed（LRU 依據）；寫回失敗不影響顯示。 */
      return heicCacheOp("readwrite", function(s){
        return s.put({blob:blob, lastUsed:Date.now(), size:blob.size || 0}, heicCacheKey(photo));
      }).then(function(){ return blob; }, function(){ return blob; });
    })
    .catch(function(){ return null; });
}
function heicCachePut(photo, blob){
  heicCacheCleanupOnce();
  return heicCacheOp("readwrite", function(s){
    return s.put({blob:blob, lastUsed:Date.now(), size:(blob && blob.size) || 0}, heicCacheKey(photo));
  }).catch(function(){ return null; });
}
function clearHeicCache(){
  return heicCacheOp("readwrite", function(s){ return s.clear(); });
}
function heicCacheStats(){
  return heicCacheOp("readonly", function(s){ return s.getAll(); }).then(function(all){
    var bytes = 0; (all || []).forEach(function(rec){ bytes += heicRecSize(rec); });
    return {count:(all || []).length, bytes:bytes};
  }).catch(function(){ return {count:0, bytes:0}; });
}
/* 自動清理：300 天未用刪除；總量超 100MB 依 lastUsed 最舊先刪到 90MB。
   首次存取快取時背景執行一次，不卡 UI；失敗不影響功能。 */
function heicCacheCleanup(){
  return heicCacheOpen().then(function(db){
    return new Promise(function(resolve, reject){
      var tx = db.transaction(HEIC_CACHE_STORE, "readwrite");
      var store = tx.objectStore(HEIC_CACHE_STORE);
      var keysReq = store.getAllKeys(), valsReq = store.getAll(), pending = 2, failed = false;
      var finish = function(){
        if(--pending > 0) return;
        if(failed){ reject(new Error("cleanup read failed")); return; }
        try{
          var now = Date.now(), expireBefore = now - HEIC_CACHE_EXPIRE_MS;
          var keys = keysReq.result || [], vals = valsReq.result || [], entries = [], total = 0, deleted = 0;
          keys.forEach(function(key, i){
            /* 舊版大圖快取已取消：big1280 條目直接清掉，不再使用 */
            if(typeof key === "string" && key.indexOf("big1280|") === 0){ store.delete(key); deleted++; return; }
            var rec = vals[i], blob = heicRecBlob(rec);
            if(!blob){ store.delete(key); deleted++; return; }
            var entry = {key:key, blob:blob, size:heicRecSize(rec), lastUsed:heicRecLastUsed(rec, now)};
            if(!(rec && typeof rec.lastUsed === "number"))
              store.put({blob:blob, lastUsed:entry.lastUsed, size:entry.size}, key); /* 舊記錄升級 */
            entries.push(entry); total += entry.size;
          });
          entries = entries.filter(function(e){
            if(e.lastUsed < expireBefore){ store.delete(e.key); total -= e.size; deleted++; return false; }
            return true;
          });
          if(total > HEIC_CACHE_MAX_BYTES){
            entries.sort(function(a, b){ return a.lastUsed - b.lastUsed; });
            for(var i = 0; i < entries.length && total > HEIC_CACHE_TARGET_BYTES; i++){
              store.delete(entries[i].key); total -= entries[i].size; deleted++;
            }
          }
          resolve({deleted:deleted, bytes:total});
        }catch(e){ reject(e); }
      };
      keysReq.onsuccess = finish; valsReq.onsuccess = finish;
      keysReq.onerror = function(){ failed = true; finish(); };
      valsReq.onerror = function(){ failed = true; finish(); };
    });
  }).catch(function(){ return {deleted:0, count:0, bytes:0}; });
}
function heicCacheCleanupOnce(){
  if(heicCacheCleanupStarted) return;
  heicCacheCleanupStarted = true;
  heicCacheCleanup();
}
window.__clearHeicCache = clearHeicCache;
window.__heicCacheStats = heicCacheStats;
window.__heicCacheCleanup = heicCacheCleanup;
/* 解碼全圖縮成長邊 960px JPEG 縮圖再存快取；無法縮圖時存原解碼結果。
   長邊制：橫拍 960x720、直拍 720x960，放大等待全圖時先顯示也不至於太糊
   （舊版固定寬 400，橫拍只有 400x300，放大到滿版糊最明顯）。 */
function makeHeicScaled(blob, longEdge, quality){
  if(typeof createImageBitmap !== "function" || typeof document === "undefined")
    return Promise.resolve(blob);
  var bmpPromise;
  try{ bmpPromise = createImageBitmap(blob, {imageOrientation: "from-image"}); }
  catch(e){ bmpPromise = createImageBitmap(blob); }
  return bmpPromise.then(function(bmp){
    var scale = Math.min(1, longEdge / Math.max(bmp.width, bmp.height));
    if(scale >= 1){ if(bmp.close) bmp.close(); return blob; }
    var canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
    if(bmp.close) bmp.close();
    return new Promise(function(resolve){
      if(canvas.toBlob) canvas.toBlob(function(b){ resolve(b || blob); }, "image/jpeg", quality);
      else resolve(blob);
    });
  }).catch(function(){ return blob; });
}
function makeHeicThumb(blob){ return makeHeicScaled(blob, 960, 0.8); }
function photoPreviewUrl(photo){
  return (photo && photo.heicUrl) || (photo && photo.thumbUrl) || (photo && photo.url) || "";
}
/* 解碼佇列：逐張串行（libheif 單執行緒，並行只會搶 CPU/記憶體）。
   放大（full）優先插隊到佇列最前——舊版排在所有縮圖解碼之後，
   資料夾 HEIC 多時放大要等幾十張全圖解碼完，畫面一直停在糊縮圖。
   同一張照片的縮圖/放大需求合併成一個 job，不重複解碼。 */
function queueHeicJob(photo, full){
  return new Promise(function(resolve, reject){
    var existing = null;
    if(heicCurrentJob && heicCurrentJob.photo === photo && !heicCurrentJob.finished) existing = heicCurrentJob;
    else for(var i = 0; i < heicQueue.length; i++)
      if(heicQueue[i].photo === photo){ existing = heicQueue[i]; break; }
    if(existing){
      existing.waiters.push({resolve:resolve, reject:reject, full:full});
      if(full && !existing.full){
        existing.full = true; /* 升級：這張要全圖 */
        var idx = heicQueue.indexOf(existing);
        if(idx > 0){ heicQueue.splice(idx, 1); heicQueue.unshift(existing); }
      }
      return;
    }
    var job = {photo:photo, full:full, waiters:[{resolve:resolve, reject:reject, full:full}]};
    if(full) heicQueue.unshift(job); else heicQueue.push(job);
    pumpHeicQueue();
  });
}
function ensureHeicPreview(photo){
  if(!photo || !isHeic(photo.name)) return Promise.resolve(photoPreviewUrl(photo));
  if(photo.heicUrl) return Promise.resolve(photo.heicUrl);
  if(photo.heicFailed) return Promise.reject(new Error("heic decode failed"));
  if(photo.heicPromise) return photo.heicPromise;
  photo.heicPromise = queueHeicJob(photo, false);
  return photo.heicPromise;
}
/* 大圖：先用縮圖顯示，再直接解碼原圖真實大小換上（不縮放、不存大圖快取；
   同 session 同一張只解一次，靠 heicFullUrl 保留）。解碼失敗清掉 promise，
   下次放大可重試（舊版失敗後永遠停在糊縮圖）。 */
function ensureHeicFull(photo){
  if(!photo || !isHeic(photo.name)) return Promise.resolve(photoPreviewUrl(photo));
  if(photo.heicFullUrl) return Promise.resolve(photo.heicFullUrl);
  if(photo.heicFullPromise) return photo.heicFullPromise;
  var p = queueHeicJob(photo, true);
  photo.heicFullPromise = p;
  p.catch(function(){ if(photo.heicFullPromise === p) photo.heicFullPromise = null; });
  return p;
}
function pumpHeicQueue(){
  if(heicRunning) return;
  var job = heicQueue.shift();
  if(!job) return;
  heicRunning = true;
  heicCurrentJob = job;
  var photo = job.photo;
  var done = function(){ heicRunning = false; heicCurrentJob = null; pumpHeicQueue(); };
  var decodeFull = function(){
    var load = (typeof window !== "undefined" && window.loadPlugin)
      ? window.loadPlugin("heic-to") : Promise.reject(new Error("no plugin loader"));
    return load.then(function(){
      if(typeof HeicTo !== "function") throw new Error("HeicTo unavailable");
      return HeicTo({blob: photo.file, type: "image/jpeg", quality: 0.85});
    });
  };
  var ensureThumbFrom = function(blob){
    if(photo.heicUrl) return Promise.resolve(null);
    return makeHeicThumb(blob).then(function(thumb){
      photo.heicUrl = URL.createObjectURL(thumb);
      updateHeicImgs(photo);
      return heicCachePut(photo, thumb);
    });
  };
  var work = Promise.resolve().then(function(){
    /* 先查縮圖快取（放大時也先有縮圖可顯示，全圖解碼完成再換上） */
    if(photo.heicUrl) return null;
    return heicCacheGet(photo).then(function(cached){
      if(cached){
        photo.heicUrl = URL.createObjectURL(cached);
        updateHeicImgs(photo);
      }
    });
  }).then(function(){
    if(!job.full && photo.heicUrl) return null; /* 縮圖快取命中且沒人要全圖 */
    if(job.full && photo.heicFullUrl) return null;
    return decodeFull().then(function(blob){
      /* 放大直接用原圖解碼結果（真實大小、不縮放、不存大圖快取）；
         縮圖需求只做 960 縮圖存快取，全圖不保留（省記憶體）。
         job 在解碼中被升級為放大時，縮圖做完後再補上全圖。 */
      var applyFull = function(){
        if(job.full && !photo.heicFullUrl)
          photo.heicFullUrl = URL.createObjectURL(blob);
      };
      applyFull();
      return ensureThumbFrom(blob).then(applyFull);
    });
  });
  work.then(function(){
    job.finished = true;
    job.waiters.forEach(function(w){
      w.resolve(w.full ? (photo.heicFullUrl || photo.heicUrl) : photo.heicUrl);
    });
  }).catch(function(err){
    job.finished = true;
    if(job.waiters.some(function(w){ return !w.full; })) photo.heicFailed = true;
    job.waiters.forEach(function(w){ w.reject(err); });
  }).then(done, done);
}
function updateHeicImgs(photo){
  document.querySelectorAll('img[data-heic-id="' + photo.id + '"]').forEach(function(img){
    img.src = photo.heicUrl;
    img.style.display = "";
    if(img.nextElementSibling) img.nextElementSibling.style.display = "none";
  });
}
/* 全部格式縮圖快取（2026-12-28）：JPG 等卡片原本直接拿原檔當縮圖，
   捲動時瀏覽器逐張解碼全尺寸圖造成卡頓。改背景逐張產生長邊 960 小圖
   存同一快取（鍵=檔名|大小|修改時間），卡片換小圖顯示；點放大仍讀原檔。
   原圖本身不大（長邊<=960）不快取、直接顯示；產生失敗退回原檔。 */
var thumbQueue = [], thumbRunning = false;
function updateThumbImgs(photo){
  document.querySelectorAll('img[data-thumb-id="' + photo.id + '"]').forEach(function(img){
    if(photo.thumbUrl) img.src = photo.thumbUrl;
  });
}
function queueThumb(photo){
  if(!photo || isHeic(photo.name) || !photo.file) return;
  if(photo.thumbUrl || photo.thumbQueued || photo.thumbFailed || photo.thumbDone) return;
  photo.thumbQueued = true;
  thumbQueue.push(photo);
  pumpThumbQueue();
}
function pumpThumbQueue(){
  if(thumbRunning) return;
  var photo = thumbQueue.shift();
  if(!photo) return;
  thumbRunning = true;
  var done = function(){ thumbRunning = false; pumpThumbQueue(); };
  if(state.photos.indexOf(photo) < 0){ photo.thumbQueued = false; done(); return; }
  heicCacheGet(photo).then(function(cached){
    if(cached){
      photo.thumbUrl = URL.createObjectURL(cached);
      updateThumbImgs(photo);
      return null;
    }
    return makeHeicThumb(photo.file).then(function(thumb){
      if(!thumb || thumb === photo.file){ photo.thumbDone = true; return null; }
      photo.thumbUrl = URL.createObjectURL(thumb);
      updateThumbImgs(photo);
      return heicCachePut(photo, thumb);
    });
  }).catch(function(){ photo.thumbFailed = true; }).then(done, done);
}
window.__queueThumb = queueThumb;
window.__thumbQueueLength = function(){ return thumbQueue.length; };
/* render 後掃描 HEIC 縮圖：已快取直接換圖；未解碼排入佇列（逐張，非同步不卡捲動）。
   原生支援的瀏覽器（Safari）img 已能顯示，onerror 不觸發前不主動解碼：
   以 data-heic-pending 標記，img onerror 時才觸發解碼（見 thumb onerror 串接）。 */
function scanHeicThumbs(){
  state.photos.forEach(queueThumb);
  document.querySelectorAll("img[data-heic-id]").forEach(function(img){
    var photo = state.photos.find(function(p){ return String(p.id) === img.getAttribute("data-heic-id"); });
    if(!photo) return;
    if(photo.heicUrl){ img.src = photo.heicUrl; img.style.display=""; if(img.nextElementSibling) img.nextElementSibling.style.display="none"; }
  });
}
function heicImgError(img){
  var id = img.getAttribute("data-heic-id");
  var photo = state.photos.find(function(p){ return String(p.id) === id; });
  if(!photo){ img.style.display="none"; if(img.nextElementSibling) img.nextElementSibling.style.display="flex"; return; }
  ensureHeicPreview(photo).then(function(url){
    img.src = url; img.style.display = "";
    if(img.nextElementSibling) img.nextElementSibling.style.display = "none";
  }).catch(function(){
    img.style.display = "none";
    if(img.nextElementSibling) img.nextElementSibling.style.display = "flex";
  });
}
window.__heicImgError = heicImgError;
function naturalCompare(a, b){
  return a.localeCompare(b, "zh-Hant", {numeric:true, sensitivity:"base"});
}
function pad2(n){ n = String(n); return n.length < 2 ? "0" + n : n; }
function fmtTime(ts){
  if(!ts) return "時間不明";
  var d = new Date(ts);
  function p(x){ return (x < 10 ? "0" : "") + x; }
  return d.getFullYear() + "-" + p(d.getMonth()+1) + "-" + p(d.getDate()) + " " +
         p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
}
function fmtSize(bytes){
  if(bytes == null) return "";
  if(bytes < 1024) return bytes + " B";
  if(bytes < 1024*1024) return (bytes/1024).toFixed(0) + " KB";
  return (bytes/1024/1024).toFixed(1) + " MB";
}
function sanitizeName(s){
  return String(s).replace(/[\\/:*?"<>|]/g, "_").replace(/^\.+/, "").trim() || "_";
}
function hueForGroup(g){ return HUES[(g - 1) % HUES.length]; }
function showBanner(msg, kind){
  var b = $("banner");
  b.textContent = msg;
  b.className = "banner show " + (kind || "info");
}
function hideBanner(){ $("banner").className = "banner"; }

/* ---------------- settings ---------------- */
function startNumber(){
  /* 第一號號碼證件照與沙龍照共用同一個選項 */
  var v = parseInt($("startNumber").value, 10);
  return (isFinite(v) && v >= 1) ? v : 1;
}
function groupCount(){ return state.groupCountVal; }
function groupCounts(){
  var counts = {};
  Object.keys(state.assignments).forEach(function(id){
    var g = state.assignments[id].group;
    counts[g] = (counts[g] || 0) + 1;
  });
  return counts;
}
function assignedCount(){ return Object.keys(state.assignments).length; }
function unassignedPhotos(){
  /* 已移入定案的照片已離開來源資料夾，不算未分配、也不再出現在未分配區 */
  return state.photos.filter(function(p){
    return !state.assignments[p.id] && !state.albumMovedIds[p.id];
  });
}
function unassignedCount(){ return unassignedPhotos().length; }
function albumMovedCount(){
  return state.photos.filter(function(p){ return state.albumMovedIds[p.id]; }).length;
}
function allAssigned(){
  return state.photos.length > 0 && unassignedCount() === 0;
}

/* ---------------- portrait picks / album picks settings ---------------- */
function cleanPart(s){
  return String(s == null ? "" : s).replace(/[\\/:*?"<>|]/g, "_").replace(/^\.+/, "").trim();
}
function cleanFilePart(s){
  /* 更名後的檔名不含任何空白（含全形空白）：前置詞、姓名裡的空白全部移除 */
  return cleanPart(s).replace(/\s+/g, "");
}
function classPrefix(){ return cleanFilePart($("classPrefix").value); }
function studentNamesList(){
  return String($("studentNames").value || "").split(/\r\n|\r|\n/);
}
function studentNameFor(number){
  var lines = studentNamesList();
  var line = (number >= 1 && number <= lines.length) ? lines[number - 1] : "";
  return String(line || "").trim();
}
function dirNameSetting(id, fallback){
  var v = cleanPart($(id).value);
  return v || fallback;
}
function portraitDir(){
  return state.mode === "salon"
    ? dirNameSetting("salonDirName", "沙龍照定案")
    : dirNameSetting("portraitDirName", "證件照定案");
}
function albumDir(){ return dirNameSetting("albumDirName", "生活照定案"); }
function recordFileFor(mode){
  if(mode === "salon"){
    return cleanPart($("salonRecordFileName").value) || "沙龍照選擇紀錄.txt";
  }
  return cleanPart($("recordFileName").value) || "證件照選擇紀錄.txt";
}
function recordFile(){ return recordFileFor(state.mode); }
/* ---- 證件照／沙龍照各自的進度欄位（目前模式在 state，另一模式在 sessions） ---- */
function modeCap(mode){ return mode === "salon" ? "Salon" : "Personal"; }
function modeFields(mode){
  if(mode === state.mode) return state;
  return (sessions[mode] && sessions[mode].fields) ? sessions[mode].fields : null;
}
function modeLoadedFields(mode){
  var f = modeFields(mode);
  return (f && f.photos && f.photos.length) ? f : null;
}
/* 暫時把另一模式的欄位換進 state 計算（紀錄預覽、號數、狀態檔），算完還原；
   不切換畫面模式、不觸發 render。欄位物件本身是同一份，清除等修改會留在該模式。 */
function withModeFields(mode, fn){
  if(mode === state.mode) return fn();
  var f = modeFields(mode);
  if(!f) return null;
  var saved = {}, savedMode = state.mode;
  SESSION_FIELDS.forEach(function(k){ saved[k] = state[k]; state[k] = f[k]; });
  state.mode = mode;
  try{ return fn(); }
  finally{
    SESSION_FIELDS.forEach(function(k){ state[k] = saved[k]; });
    state.mode = savedMode;
  }
}
function modeSegmentInfo(mode){
  var f = modeLoadedFields(mode);
  if(!f) return null;
  return withModeFields(mode, function(){
    var segs = computeSegments();
    return {dirName:f.dirName, photos:f.photos.length, segs:segs.length,
            picked:pickedSegmentCount(segs),
            seatDirs:f.sourceKind === "seatDirs"};
  });
}
function portraitFileNameFor(number, photo){
  var dot = photo.name.lastIndexOf(".");
  var ext = dot > 0 ? photo.name.slice(dot).replace(/\s+/g, "") : "";
  var base = classPrefix() + pad2(number) + cleanFilePart(studentNameFor(number));
  return (base || pad2(number)) + ext;
}
function segPickPhoto(seg){
  var id = state.picks[seg.from];
  if(!id) return null;
  for(var i = 0; i < seg.photos.length; i++){
    if(seg.photos[i].id === id) return seg.photos[i];
  }
  return null;
}
function pickedSegmentCount(segs){
  return segs.filter(function(seg){ return !!segPickPhoto(seg); }).length;
}
function normalizePersonalPicks(){
  /* 選定綁座號：切分或拖曳改變後，選定照片若已不在原號（或該號已消失），清除選定並提示 */
  if(!state.photos.length) return 0;
  var segs = computeSegments();
  var validFrom = {};
  segs.forEach(function(seg){ validFrom[seg.from] = seg; });
  var cleared = 0;
  Object.keys(state.picks).forEach(function(fromKey){
    var seg = validFrom[fromKey];
    if(!seg || !segPickPhoto(seg)){
      delete state.picks[fromKey];
      cleared++;
    }
  });
  if(cleared){
    showBanner("切分或拖曳調整後，有 " + cleared +
      " 位學生的選定照片已不在原號，已清除該選定，請回座號清單重新選片。", "warn");
  }
  return cleared;
}
function segmentOfPhoto(idx){
  var found = null;
  computeSegments().forEach(function(s){
    if(s.photoIdxs.indexOf(idx) >= 0) found = s;
  });
  return found;
}
function setPersonalPick(idx){
  /* 選定這張：覆蓋該號舊選定，一號只能一張 */
  var photo = state.photos[idx];
  var seg = segmentOfPhoto(idx);
  if(!photo || !seg) return null;
  state.picks[seg.from] = photo.id;
  return {seg:seg, photo:photo, picked:true};
}
function clearPersonalPick(segFrom){
  delete state.picks[segFrom];
}
function sortedSegments(segs){
  return segs.slice().sort(function(a, b){
    return (a.number - b.number) || (a.index - b.index);
  });
}
function buildRecordText(segs){
  if(!state.photos.length) return "";
  var list = sortedSegments(segs || computeSegments());
  return list.map(function(seg){
    var name = studentNameFor(seg.number);
    var pick = segPickPhoto(seg);
    var head = pad2(seg.number) + (name ? " " + name : "");
    return head + " " + (pick ? pick.name : "未選");
  }).join("\n") + "\n";
}
function stripExtension(name){
  return String(name == null ? "" : name).replace(/\.[^.]+$/, "");
}
function buildFilenameListText(segs){
  /* 全班純檔名清單：依座號一行一個，不含座號、姓名、副檔名；未選定保留空行對齊座號 */
  if(!state.photos.length) return "";
  var list = sortedSegments(segs || computeSegments());
  return list.map(function(seg){
    var pick = segPickPhoto(seg);
    return pick ? stripExtension(pick.name) : "";
  }).join("\n");
}
var WORD_ROSTER_MAX_SEAT = 200; /* 名冊座號上限：防誤改號（如 9999）產出巨大名冊，超過截斷並提示 */
function buildWordRosterRows(segs){
  /* Word 名冊列：座號 01 連續到 max(30, 最大座號)，無空號，上限 200 號；
     姓名取共用名單，照片檔名取該號選定照片原檔名（含副檔名）。
     沒填姓名只空姓名，選定照片檔名照樣列出（2026-12-28 Dai 反應：無姓名時檔名也要出現）；
     未切分/未選定才空檔名。 */
  var list = segs || computeSegments();
  var byNumber = {};
  var maxNumber = 30;
  list.forEach(function(seg){
    if(seg.number > maxNumber) maxNumber = Math.min(seg.number, WORD_ROSTER_MAX_SEAT);
    var prev = byNumber[seg.number];
    if(!prev || (!segPickPhoto(prev) && segPickPhoto(seg))) byNumber[seg.number] = seg;
  });
  var rows = [];
  for(var n = 1; n <= maxNumber; n++){
    var name = studentNameFor(n);
    var seg = byNumber[n];
    var pick = seg ? segPickPhoto(seg) : null;
    rows.push({number:n, name:name, filename:pick ? pick.name : ""});
  }
  return rows;
}
var WORD_ROSTER_COL_WIDTHS = [1134, 1985, 4536]; /* twips：座號約2cm、姓名約3.5cm、照片檔名約8cm（照 Dai 截圖比例，總寬不滿版） */
function utf8Bytes(str){
  if(typeof TextEncoder !== "undefined") return new TextEncoder().encode(str);
  var bin = unescape(encodeURIComponent(str));
  var out = new Uint8Array(bin.length);
  for(var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i) & 0xff;
  return out;
}
var CRC32_TABLE = null;
function crc32(bytes){
  if(!CRC32_TABLE){
    CRC32_TABLE = [];
    for(var n = 0; n < 256; n++){
      var c = n;
      for(var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      CRC32_TABLE[n] = c >>> 0;
    }
  }
  var crc = 0xFFFFFFFF;
  for(var i = 0; i < bytes.length; i++)
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}
function zipStore(files){
  /* 最小 ZIP（stored 無壓縮）：files = [{name, data:Uint8Array}]，回傳 Uint8Array */
  var chunks = [], central = [], offset = 0;
  function u16(v){ return [v & 0xff, (v >>> 8) & 0xff]; }
  function u32(v){ return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]; }
  var dosDate = ((2024 - 1980) << 9) | (1 << 5) | 1, dosTime = 0;
  files.forEach(function(f){
    var nameBytes = utf8Bytes(f.name), crc = crc32(f.data), size = f.data.length;
    var local = [].concat(u32(0x04034b50), u16(20), u16(0x0800), u16(0),
      u16(dosTime), u16(dosDate), u32(crc), u32(size), u32(size),
      u16(nameBytes.length), u16(0));
    chunks.push(new Uint8Array(local), nameBytes, f.data);
    central.push({nameBytes:nameBytes, crc:crc, size:size, offset:offset});
    offset += local.length + nameBytes.length + size;
  });
  var centralStart = offset;
  central.forEach(function(c){
    var head = [].concat(u32(0x02014b50), u16(20), u16(20), u16(0x0800), u16(0),
      u16(dosTime), u16(dosDate), u32(c.crc), u32(c.size), u32(c.size),
      u16(c.nameBytes.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(c.offset));
    chunks.push(new Uint8Array(head), c.nameBytes);
    offset += head.length + c.nameBytes.length;
  });
  var end = [].concat(u32(0x06054b50), u16(0), u16(0), u16(files.length),
    u16(files.length), u32(offset - centralStart), u32(centralStart), u16(0));
  chunks.push(new Uint8Array(end));
  var total = chunks.reduce(function(s, c){ return s + c.length; }, 0);
  var out = new Uint8Array(total), pos = 0;
  chunks.forEach(function(c){ out.set(c, pos); pos += c.length; });
  return out;
}
function stripXmlIllegal(s){
  /* XML 1.0 非法字元（控制字元，除 tab/LF/CR 外，及 U+FFFE/U+FFFF）寫入 .docx 前移除，
     否則姓名/檔名貼入 VT/NUL/FF 等會讓 document.xml 不合法、Word 打不開 */
  return String(s == null ? "" : s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "");
}
function escXml(s){ return esc(stripXmlIllegal(s)); }
function wordRosterCellXml(text, width, isHeader){
  return "<w:tc><w:tcPr><w:tcW w:w=\"" + width + "\" w:type=\"dxa\"/>" +
    (isHeader ? "<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"E7E6E6\"/>" : "") +
    "<w:vAlign w:val=\"center\"/></w:tcPr>" +
    "<w:p><w:pPr><w:spacing w:before=\"40\" w:after=\"40\"/></w:pPr>" +
    "<w:r><w:rPr><w:rFonts w:ascii=\"Microsoft JhengHei\" w:hAnsi=\"Microsoft JhengHei\" " +
    "w:eastAsia=\"微軟正黑體\" w:cs=\"Microsoft JhengHei\"/>" +
    (isHeader ? "<w:b/>" : "") +
    "<w:sz w:val=\"24\"/><w:szCs w:val=\"24\"/></w:rPr>" +
    "<w:t xml:space=\"preserve\">" + escXml(text) + "</w:t></w:r></w:p></w:tc>";
}
function decodeClassPrefix(prefix){
  /* 班級前置詞解碼：純數字時第一位年級、其餘班號（去前導零），61/601→6年1班、612→6年12班；
     非純數字原樣回傳，空白回傳空字串 */
  var v = String(prefix == null ? "" : prefix).trim();
  if(!v) return "";
  /* 前導零先去掉再解碼：061→61→6年1班（不要產「0年61班」），0601→601 同理 */
  var digits = /^\d+$/.test(v) ? v.replace(/^0+/, "") : v;
  if(/^\d{2,}$/.test(digits)){
    var cls = parseInt(digits.slice(1), 10);
    if(cls > 0) return digits.charAt(0) + "年" + cls + "班";
  }
  return v;
}
function wordRosterTitle(mode){
  var cls = decodeClassPrefix(classPrefix());
  /* 標題同時進 document.xml 與下載檔名，非法控制字元先清掉 */
  return stripXmlIllegal(modeLabel(mode) + "名冊" + (cls ? "-" + cls : ""));
}
function wordRosterTitleXml(mode){
  return "<w:p><w:pPr><w:jc w:val=\"center\"/><w:spacing w:after=\"120\"/></w:pPr>" +
    "<w:r><w:rPr><w:rFonts w:ascii=\"Microsoft JhengHei\" w:hAnsi=\"Microsoft JhengHei\" " +
    "w:eastAsia=\"微軟正黑體\" w:cs=\"Microsoft JhengHei\"/><w:b/>" +
    "<w:sz w:val=\"32\"/><w:szCs w:val=\"32\"/></w:rPr>" +
    "<w:t xml:space=\"preserve\">" + escXml(wordRosterTitle(mode)) + "</w:t></w:r></w:p>";
}
function buildWordRosterDocumentXml(mode, segs){
  var widths = WORD_ROSTER_COL_WIDTHS;
  var total = widths[0] + widths[1] + widths[2];
  var border = function(edge){
    return "<w:" + edge + " w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"000000\"/>";
  };
  var header = "<w:tr><w:trPr><w:tblHeader w:val=\"true\"/></w:trPr>" +
    wordRosterCellXml("座號", widths[0], true) +
    wordRosterCellXml("姓名", widths[1], true) +
    wordRosterCellXml("照片檔名", widths[2], true) + "</w:tr>";
  var body = buildWordRosterRows(segs).map(function(r){
    return "<w:tr>" + wordRosterCellXml(pad2(r.number), widths[0], false) +
      wordRosterCellXml(r.name, widths[1], false) +
      wordRosterCellXml(r.filename, widths[2], false) + "</w:tr>";
  }).join("");
  return "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n" +
    "<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">" +
    "<w:body>" + wordRosterTitleXml(mode) + "<w:tbl><w:tblPr>" +
    "<w:tblW w:w=\"" + total + "\" w:type=\"dxa\"/>" +
    "<w:tblBorders>" + ["top","left","bottom","right","insideH","insideV"].map(border).join("") +
    "</w:tblBorders><w:tblLayout w:type=\"fixed\"/></w:tblPr>" +
    "<w:tblGrid>" + widths.map(function(w){ return "<w:gridCol w:w=\"" + w + "\"/>"; }).join("") +
    "</w:tblGrid>" + header + body + "</w:tbl>" +
    "<w:sectPr><w:pgSz w:w=\"11906\" w:h=\"16838\"/>" +
    "<w:pgMar w:top=\"1134\" w:right=\"1134\" w:bottom=\"1134\" w:left=\"1134\" " +
    "w:header=\"708\" w:footer=\"708\" w:gutter=\"0\"/></w:sectPr>" +
    "</w:body></w:document>";
}
function buildWordRosterDocx(mode, segs){
  /* 真 .docx（Office Open XML）：自寫最小 ZIP 打包，免外部函式庫 */
  var contentTypes = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n" +
    "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">" +
    "<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>" +
    "<Default Extension=\"xml\" ContentType=\"application/xml\"/>" +
    "<Override PartName=\"/word/document.xml\" " +
    "ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/>" +
    "</Types>";
  var rels = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n" +
    "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">" +
    "<Relationship Id=\"rId1\" " +
    "Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" " +
    "Target=\"word/document.xml\"/></Relationships>";
  return zipStore([
    {name:"[Content_Types].xml", data:utf8Bytes(contentTypes)},
    {name:"_rels/.rels", data:utf8Bytes(rels)},
    {name:"word/document.xml", data:utf8Bytes(buildWordRosterDocumentXml(mode, segs))}
  ]);
}
function exportWordRoster(){
  if(!isPersonalMode(state.mode) || !state.photos.length || state.running) return;
  var label = modeLabel(state.mode);
  var filename = wordRosterTitle(state.mode) + ".docx";
  var segs = computeSegments();
  var overCap = segs.some(function(seg){ return seg.number > WORD_ROSTER_MAX_SEAT; });
  downloadBlobFile(filename, buildWordRosterDocx(state.mode, segs),
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  showBanner("已下載" + label + " Word 名冊「" + filename +
    "」（座號 01 起無空號、姓名、選定照片原檔名；沒填姓名只空姓名，未選定才空檔名）。" +
    (overCap ? "座號超過 " + WORD_ROSTER_MAX_SEAT + " 號的部分未列入名冊（上限 " +
      WORD_ROSTER_MAX_SEAT + " 號），請檢查座號設定。" : ""), overCap ? "warn" : "info");
}
function pruneAlbumPicks(){
  Object.keys(state.albumPicks).forEach(function(id){
    if(!state.assignments[id] || state.albumMovedIds[id]) delete state.albumPicks[id];
  });
}
function albumSelectedPhotos(){
  return state.photos.filter(function(p){
    return state.assignments[p.id] && state.albumPicks[p.id] && !state.albumMovedIds[p.id];
  });
}
function albumCounts(){
  var counts = {}, total = 0;
  albumSelectedPhotos().forEach(function(p){
    var g = state.assignments[p.id].group;
    counts[g] = (counts[g] || 0) + 1;
    total++;
  });
  counts.total = total;
  return counts;
}
function toggleAlbumPick(idx){
  var photo = state.photos[idx];
  if(!photo || !state.assignments[photo.id]) return null;
  if(state.albumPicks[photo.id]) delete state.albumPicks[photo.id];
  else state.albumPicks[photo.id] = true;
  return {photo:photo, picked:!!state.albumPicks[photo.id],
          group:state.assignments[photo.id].group};
}

/* ---------------- personal segments ---------------- */
function segmentStarts(){
  var starts = [0];
  Object.keys(state.splits).forEach(function(k){
    var i = parseInt(k, 10);
    if(i > 0 && i < state.photos.length) starts.push(i);
  });
  starts.sort(function(a,b){ return a-b; });
  return starts;
}
function naturalSegmentFrom(idx){
  /* 依切分位置（檔名順序）原本歸屬的那一號的 segFrom */
  var starts = segmentStarts();
  var from = 0;
  starts.forEach(function(s){ if(s <= idx) from = s; });
  return from;
}
function prunePhotoSeg(){
  /* 清掉指向已消失座號、或與自然歸屬相同的拖曳覆寫，避免日後重新切分時舊歸屬復活 */
  if(!state.photos.length){ state.photoSeg = {}; return; }
  var starts = {};
  segmentStarts().forEach(function(s){ starts[s] = true; });
  state.photos.forEach(function(photo, idx){
    var target = state.photoSeg[photo.id];
    if(target == null) return;
    if(!starts[target] || target === naturalSegmentFrom(idx)){
      delete state.photoSeg[photo.id];
    }
  });
  Object.keys(state.photoSeg).forEach(function(id){
    var exists = state.photos.some(function(p){ return p.id === id; });
    if(!exists) delete state.photoSeg[id];
  });
}
function chainedSegmentNumbers(startNum, overrideNumbers){
  /* 手動改號成為新的編號基準：例原本 3 號改成 4 號（3 號缺號），
     之後切出的下一位自動接 5 號、再下一位 6 號，不會又變 4 號；
     改小號碼同理往後遞增，直到下一次手動改號再以新基準遞增。 */
  var next = startNum;
  return overrideNumbers.map(function(ov){
    var n = (ov != null && ov >= 1) ? ov : next;
    next = n + 1;
    return n;
  });
}
function nextSplitNumber(idx){
  /* 在 idx 切分後，該卡片將成為的號碼：把 idx 插入切分起點後
     依 chainedSegmentNumbers（含手動改號基準）算出新段落的號碼。
     例：目前只切成 1 號 → 2；已切到 2 號 → 3。 */
  var starts = segmentStarts();
  if(starts.indexOf(idx) >= 0) return null;
  starts.push(idx);
  starts.sort(function(a,b){ return a-b; });
  var numbers = chainedSegmentNumbers(startNumber(), starts.map(function(from){
    var ov = state.overrides[from] || {};
    return (ov.number != null && ov.number >= 1) ? ov.number : null;
  }));
  return numbers[starts.indexOf(idx)];
}
function computeSegments(){
  if(!state.photos.length) return [];
  var starts = segmentStarts();
  var numbers = chainedSegmentNumbers(startNumber(), starts.map(function(from){
    var ov = state.overrides[from] || {};
    return (ov.number != null && ov.number >= 1) ? ov.number : null;
  }));
  var segs = [];
  var segByFrom = {};
  for(var s = 0; s < starts.length; s++){
    var from = starts[s];
    var to = (s + 1 < starts.length) ? starts[s+1] : state.photos.length;
    var seg = { index:s, from:from, to:to, photos:[], photoIdxs:[],
                hue:HUES[s % HUES.length] };
    seg.number = numbers[s];
    seg.numberManual = !!((state.overrides[from] || {}).number != null &&
      state.overrides[from].number >= 1);
    seg.name = studentNameFor(seg.number);
    seg.title = seg.number + " 號" + (seg.name ? " " + seg.name : "");
    seg.dest = pad2(seg.number);
    segs.push(seg);
    segByFrom[from] = seg;
  }
  /* 拖曳覆寫允許單張照片改歸另一號（段落不要求連續）；號內依檔名排序 */
  var pairs = {};
  segs.forEach(function(seg){ pairs[seg.from] = []; });
  state.photos.forEach(function(photo, idx){
    var targetFrom = state.photoSeg[photo.id];
    var seg = (targetFrom != null && segByFrom[targetFrom])
      ? segByFrom[targetFrom] : segByFrom[naturalSegmentFrom(idx)];
    pairs[seg.from].push({photo:photo, idx:idx});
  });
  segs.forEach(function(seg){
    var list = pairs[seg.from].sort(function(a, b){
      return naturalCompare(a.photo.name, b.photo.name) || (a.idx - b.idx);
    });
    seg.photos = list.map(function(it){ return it.photo; });
    seg.photoIdxs = list.map(function(it){ return it.idx; });
  });
  return segs;
}
function movePhotoToSegment(idx, targetFrom){
  /* 拖曳卡片調整：把照片改歸 targetFrom 那一號（可拖回原號或未切分的那一號） */
  var photo = state.photos[idx];
  if(!photo || state.sourceKind === "seatDirs") return null;
  var segs = computeSegments();
  var fromSeg = null, toSeg = null;
  segs.forEach(function(seg){
    if(seg.photoIdxs.indexOf(idx) >= 0) fromSeg = seg;
    if(seg.from === targetFrom) toSeg = seg;
  });
  if(!fromSeg || !toSeg) return null;
  if(fromSeg.from === toSeg.from){
    return {moved:false, photo:photo, fromSeg:fromSeg, toSeg:toSeg};
  }
  var wasPick = state.picks[fromSeg.from] === photo.id;
  if(wasPick) delete state.picks[fromSeg.from];
  if(targetFrom === naturalSegmentFrom(idx)) delete state.photoSeg[photo.id];
  else state.photoSeg[photo.id] = targetFrom;
  prunePhotoSeg();
  var toCount = 0;
  computeSegments().forEach(function(seg){
    if(seg.from === targetFrom) toCount = seg.photos.length;
  });
  var result = {moved:true, photo:photo, fromSeg:fromSeg, toSeg:toSeg,
                wasPick:wasPick, toCount:toCount};
  render();
  showBanner("已將 " + photo.name + " 從 " + pad2(fromSeg.number) + " 號移到 " +
    pad2(toSeg.number) + " 號（" + pad2(toSeg.number) + " 號現有 " + toCount +
    " 張）。" + (wasPick
      ? "這張原本是 " + pad2(fromSeg.number) +
        " 號選定的" + modeLabel(state.mode) + "，拖到別號後已清除該號選定，請回座號清單重新選片。"
      : "進度已自動保存。"),
    wasPick ? "warn" : "info");
  return result;
}
function collectWarnings(segs){
  var warns = [];
  if(!state.photos.length || !isPersonalMode(state.mode)) return warns;
  var seen = {}, dup = [];
  segs.forEach(function(seg){
    if(seen[seg.dest] && dup.indexOf(seg.dest) < 0) dup.push(seg.dest);
    seen[seg.dest] = true;
  });
  if(dup.length){
    warns.push("座號 " + dup.join("、") + " 出現多次，座號清單會有同號，請確認各號號碼。");
  }
  var empty = segs.filter(function(seg){ return !seg.photos.length; });
  if(empty.length && state.sourceKind !== "seatDirs"){
    warns.push("有 " + empty.length + " 號目前沒有照片（" +
      empty.map(function(seg){ return pad2(seg.number) + " 號"; }).join("、") +
      "），可把卡片拖進去，或取消該號切分併入上一號。");
  }
  return warns;
}

/* ---------------- assignment actions ---------------- */
function applyAssignmentChanges(changes, label){
  var real = changes.filter(function(c){
    var prev = state.assignments[c.id] || null;
    c.prev = prev ? {group:prev.group} : null;
    if(!c.next && !prev) return false;
    if(c.next && prev && prev.group === c.next.group) return false;
    return true;
  });
  if(!real.length) return 0;
  real.forEach(function(c){
    if(c.next) state.assignments[c.id] = {group:c.next.group};
    else delete state.assignments[c.id];
  });
  return real.length;
}
function assignPhotos(photos, group, label, advanceAfter){
  var changes = photos.map(function(p){
    return {id:p.id, next:{group:group}};
  });
  var n = applyAssignmentChanges(changes, label);
  if(n){
    /* 雙軌分組：拉框/Shift 範圍分配成功後，
       目前組自動跳下一組（最後一組繞回第1組）；改組選單不跳。
       選項「分組後自動跳下一組」關閉時停在目前組，可繼續圈同一組。 */
    var jumped = !!(advanceAfter && state.groupAutoAdvance);
    if(jumped) state.currentGroup = group % groupCount() + 1;
    state.groupStatus = "已將 " + n + " 張歸入第" + group + "組。未分配剩 " +
      unassignedCount() + " 張。" +
      (advanceAfter && unassignedCount()
        ? jumped
          ? "目前已跳到第" + state.currentGroup + "組。"
          : "目前停在第" + state.currentGroup + "組（不自動跳，可繼續圈同一組，或在上方「先選組」換組）。"
        : "");
  }
  render();
  return n;
}
/* 下一組（最後一組繞回第1組；組數=1 繞回自己） */
function nextGroupAfter(g){ return g % groupCount() + 1; }
/* 生活照點選切分（比照證件照「這是N號開頭」）：第一張未分配是目前組起點，
   點「切到這裡（之前歸第N組）」→ 之前未分配全歸第N組、該張成第N+1組起點。
   到最後一組再點切分，之前歸最後一組、該張成第1組起點（第二輪循環）；
   不自動歸尾巴，按工具列「完成切分，進入選片」才把剩下全部歸目前選定組別。 */
function splitGroupAt(idx){
  var unassigned = state.photos.filter(function(p){ return !state.assignments[p.id]; });
  var pos = -1;
  for(var i = 0; i < unassigned.length; i++){
    if(state.photos.indexOf(unassigned[i]) === idx){ pos = i; break; }
  }
  if(pos <= 0) return 0; /* 起點按鈕停用，防呆 */
  var cur = state.currentGroup, total = groupCount();
  var before = unassigned.slice(0, pos);
  var changes = before.map(function(p){ return {id:p.id, next:{group:cur}}; });
  var n = applyAssignmentChanges(changes, "切分歸入第" + cur + "組");
  if(n){
    if(state.groupAutoAdvance){
      state.currentGroup = nextGroupAfter(cur);
      state.groupStatus = "已將 " + n + " 張歸入第" + cur + "組，未分配剩 " +
        unassignedCount() + " 張。目前是第" + state.currentGroup +
        "組，第一張是第" + state.currentGroup + "組起點。" +
        (cur >= total && total > 1
          ? "已繞回第1組（第二輪），繼續點「切到這裡（之前歸第1組）」切分，或按右上方「完成切分，進入選片」把剩下歸第1組。"
          : state.currentGroup >= total && total > 1
            ? "這是最後一組，再點切分就繞回第1組第二輪，或按右上方「完成切分，進入選片」把剩下全部歸第" + total + "組。"
            : "");
    } else {
      /* 不自動跳：停在目前組，繼續點切分仍歸同一組，換組由上方「先選組」手動選 */
      state.groupStatus = "已將 " + n + " 張歸入第" + cur + "組，未分配剩 " +
        unassignedCount() + " 張。目前停在第" + cur +
        "組（不自動跳），第一張是第" + cur +
        "組起點，可繼續點切分歸同一組，或在上方「先選組」換組。";
    }
  }
  render();
  return n;
}
/* 完成切分：剩下未分配全部歸目前選定組別，進入組別清單選片（任何階段可按） */
function finishGroupSplit(){
  var rest = state.photos.filter(function(p){ return !state.assignments[p.id]; });
  if(!rest.length) return 0;
  var cur = state.currentGroup;
  var changes = rest.map(function(p){ return {id:p.id, next:{group:cur}}; });
  var n = applyAssignmentChanges(changes, "完成切分歸入第" + cur + "組");
  if(n){
    state.groupView = "groups";
    state.currentGroupDetail = null;
    state.groupStatus = "完成切分：剩下 " + n + " 張全部歸入第" + cur +
      "組。點組別進入該組挑照片，或按「調整分組」回雙視窗。";
  }
  render();
  return n;
}
function returnPhotos(photos, label){
  var changes = photos.map(function(p){ return {id:p.id, next:null}; });
  var n = applyAssignmentChanges(changes, label);
  if(n){
    state.groupStatus = "已退回 " + n + " 張到未分配區。未分配共 " +
      unassignedCount() + " 張。";
  }
  render();
  return n;
}
async function clearAssignments(){
  if(state.running || state.mode !== "group") return;
  var photos = state.photos.filter(function(p){
    return state.assignments[p.id] && !state.albumMovedIds[p.id];
  });
  if(!photos.length){
    showBanner("目前組別裡沒有照片可退回。已移入定案的照片不受影響、也不會回來。", "warn");
    render();
    return;
  }
  var moved = albumMovedCount();
  var picked = albumSelectedPhotos().length;
  var body =
    "<p>將把還在組別裡的 <b>" + photos.length +
    " 張</b>照片全部退回「未分配」區，之後要重新拉框分組。</p>" +
    (picked
      ? "<p>其中勾選「選入定案」的 <b>" + picked +
        " 張</b>也會取消勾選；全部退回後需重新拉框分組，定案勾選不會自動恢復。</p>"
      : "") +
    '<div class="warnbox">已移入定案的 ' + moved +
    " 張不會回來、也不受影響，檔案仍在「" + esc(albumDir()) +
    "」目錄裡。這顆按鈕只退回還在組別裡的照片。</div>";
  var ok = await askConfirm("全部退回未分配", body, "確認全部退回");
  if(!ok) return;
  returnPhotos(photos, "全部退回未分配");
}

/* ---------------- rendering ---------------- */
var renderScrollY = 0;
var pendingAnchor = null;
function captureAnchor(el){
  /* 記住被操作元素在畫面上的位置，重新繪製後把同一張照片/段落拉回原位置，畫面不跳走 */
  if(!el || !el.getBoundingClientRect) return;
  pendingAnchor = {
    cardIdx: el.getAttribute("data-card-idx"),
    segFrom: el.getAttribute("data-seg-from"),
    top: el.getBoundingClientRect().top
  };
}
function syncGroupView(){
  /* 未分配>0 一律雙視窗拉框；剛從有未分配變成全部分配完，切到組別清單；
     使用者按「調整分組」停留在雙視窗時，不會被一般重繪彈回清單。 */
  if(state.mode !== "group" || !state.photos.length) return;
  var un = unassignedCount();
  if(un > 0){
    state.groupView = "adjust";
    state.currentGroupDetail = null;
  } else if(state.lastUnassignedCount != null &&
            state.lastUnassignedCount > 0 && state.groupView === "adjust"){
    state.groupView = "groups";
    state.currentGroupDetail = null;
    state.groupStatus = "全部都進到分組了。點組別進入該組挑照片，或按「調整分組」回雙視窗。";
  }
  if(state.groupView === "group" &&
     (state.currentGroupDetail == null ||
      state.currentGroupDetail < 1 ||
      state.currentGroupDetail > groupCount())){
    state.groupView = "groups";
    state.currentGroupDetail = null;
  }
  state.lastUnassignedCount = un;
}
function render(){
  renderScrollY = window.scrollY;
  prunePhotoSeg();
  normalizePersonalPicks();
  syncGroupView();
  pruneAlbumPicks();
  var segs = computeSegments();
  renderSummary(segs);
  renderWall(segs);
  updateRecordPreview(segs);
  updateButtons();
  updateTopbar();
  scheduleAutosaveCheck();
  scanHeicThumbs();
}
function updateRecordPreview(segs){
  /* 證件照、沙龍照兩個紀錄框各自顯示自己模式的紀錄，不混在一起 */
  ["personal", "salon"].forEach(function(mode){
    var cap = modeCap(mode);
    var preview = $("recordPreview" + cap);
    var listText = $("filenameListText" + cap);
    if(!modeLoadedFields(mode)){
      if(preview) preview.value = "";
      if(listText) listText.value = "";
      return;
    }
    var texts = (mode === state.mode && segs)
      ? {record:buildRecordText(segs), names:buildFilenameListText(segs)}
      : withModeFields(mode, function(){
          var list = computeSegments();
          return {record:buildRecordText(list), names:buildFilenameListText(list)};
        });
    if(preview) preview.value = texts.record;
    if(listText) listText.value = texts.names;
  });
}
function renderSummary(segs){
  var bb = $("bbSummary"), warnArea = $("warnArea");
  if(!state.photos.length){
    bb.textContent = !folderPickerSupported
      ? "此瀏覽器不支援選資料夾讀寫，請用電腦 Win11 Edge／Chrome 開啟操作"
      : state.dirName
        ? "資料夾「" + state.dirName + "」裡沒有支援的照片"
        : "尚未選擇資料夾";
    if(state.mode === "group" && state.lastAlbumMove &&
       state.lastAlbumMove.files.length){
      bb.textContent += "・可搬回上次搬移 " +
        state.lastAlbumMove.files.length + " 張";
    }
    warnArea.innerHTML = "";
    return;
  }
  if(state.mode === "group"){
    var moved = albumMovedCount();
    var stage = state.groupView === "groups" ? "組別清單"
      : state.groupView === "group"
        ? "第" + state.currentGroupDetail + "組畫面"
        : "已選第" + state.currentGroup + "組分組";
    bb.textContent = "「" + state.dirName + "」共 " + state.photos.length +
      " 張・已分配 " + assignedCount() + "・未分配 " + unassignedCount() +
      "・選入定案 " + albumCounts().total + " 張" +
      (moved ? "・已移入定案 " + moved + " 張" : "") +
      (state.lastAlbumMove && state.lastAlbumMove.files.length
        ? "・可搬回上次搬移 " + state.lastAlbumMove.files.length + " 張" : "") +
      "・" + stage;
  } else if(state.sourceKind === "seatDirs"){
    bb.textContent = "「" + state.dirName + "」座號目錄 " + segs.length +
      " 個・共 " + state.photos.length + " 張・" + modeLabel(state.mode) + "已選定 " +
      pickedSegmentCount(segs) + "／" + segs.length +
      " 人（從 01、02…目錄讀取，不用切分；選好按「輸出選定" + modeLabel(state.mode) + "」）";
  } else {
    bb.textContent = "「" + state.dirName + "」共 " + state.photos.length +
      " 張・" + segs.length + " 號・" + modeLabel(state.mode) + "已選定 " + pickedSegmentCount(segs) +
      "／" + segs.length + " 人";
  }
  var warns = collectWarnings(segs);
  warnArea.innerHTML = warns.map(function(w){
    return '<div class="warnbox">' + esc(w) + "</div>";
  }).join("");
}
function segHeadHTML(seg, isUnfinished){
  var range = seg.photos.length
    ? seg.photos[0].name +
      (seg.photos.length > 1 ? " ～ " + seg.photos[seg.photos.length-1].name : "")
    : "目前沒有照片，可把卡片拖到這一號";
  var controls = '<label>號碼 <input type="number" min="1" max="999" step="1" value="' + seg.number +
    '" data-override="number" data-from="' + seg.from + '" aria-label="本號號碼"' +
    (state.sourceKind === "seatDirs" ? " disabled" : "") + " /></label>";
  var pick = segPickPhoto(seg);
  var pickState = pick
    ? '<span class="pick-state">已選定：' + esc(pick.name) + " → " +
      esc(portraitFileNameFor(seg.number, pick)) + "</span>"
    : '<span class="pick-state none">尚未選定</span>';
  return '<div class="seg-head" style="--hue:' + seg.hue + '">' +
    '<span class="seg-title">' + esc(seg.title) + "</span>" +
    (isUnfinished
      ? '<span class="seg-state unfinished">未切分（繼續切下一號）</span>'
      : '<span class="seg-state finished">' +
        (state.sourceKind === "seatDirs"
          ? "座號目錄「" + esc(seg.dest) + "」" : "已切好") + "</span>") +
    controls +
    '<span class="meta">' + seg.photos.length + " 張・" + esc(range) + "</span>" +
    pickState +
    "</div>";
}
function cardHTML(photo, idx, seg){
  var isStart = idx > 0 && !!state.splits[idx];
  var adjusted = state.photoSeg[photo.id] != null;
  var splitBtn;
  if(state.sourceKind === "seatDirs"){
    splitBtn = '<button type="button" class="btn small split-btn" disabled>座號目錄（不用切分）</button>';
  } else if(idx === 0){
    splitBtn = '<button type="button" class="btn small split-btn" disabled>這是1號開頭</button>';
  } else if(isStart){
    splitBtn = '<button type="button" class="btn small split-btn active" data-split="' + idx +
      '">取消切分（併入上一號）</button>';
  } else {
    splitBtn = '<button type="button" class="btn small split-btn" data-split="' + idx +
      '">切到這裡（之前歸第' + seg.number + '號）</button>';
  }
  var done = state.albumMovedIds[photo.id]
    ? ' <span class="done-tag">已移入定案</span>' : "";
  var pickPhoto = segPickPhoto(seg);
  var picked = !!pickPhoto && pickPhoto.id === photo.id;
  var draggable = state.sourceKind !== "seatDirs";
  return '<article class="card' + (isStart ? " start" : "") + (picked ? " picked" : "") +
    '" style="--hue:' + seg.hue + '" data-card-idx="' + idx + '"' +
    (draggable
      ? ' data-drag-idx="' + idx +
        '" title="可用滑鼠拖曳這張卡片到另一號的區塊放開，改歸那一號"'
      : "") + ">" +
    splitBtn +
    '<button type="button" class="thumb-wrap" data-preview="' + idx + '" aria-label="放大預覽 ' + esc(photo.name) + '">' +
      '<img src="' + photoPreviewUrl(photo) + '" alt="' + esc(photo.name) + '" loading="lazy" decoding="async" draggable="false" data-thumb-id="' + photo.id + '" ' +
        (isHeic(photo.name) ? 'data-heic-id="' + photo.id + '" onerror="window.__heicImgError(this)" ' :
          'onerror="this.style.display=\'none\';this.nextElementSibling.style.display=\'flex\';" ') + '/>' +
      '<span class="thumb-fallback"><span class="ext">' + esc(extOf(photo.name).toUpperCase() || "檔案") +
        "</span><span>無法預覽</span></span>" +
      '<span class="seq">#' + (idx+1) + "</span>" + heicTagHTML(photo) +
      (isStart && !adjusted ? '<span class="start-tag">新一號起點</span>' : "") +
      (picked ? '<span class="picked-tag">✓ 已選定</span>' : "") +
      (adjusted ? '<span class="adjusted-tag">已拖曳調整</span>' : "") +
    "</button>" +
    '<button type="button" class="info info-btn" data-preview="' + idx +
      '" title="點這裡也可以放大檢視" aria-label="放大檢視 ' + esc(photo.name) + '">' +
      '<span class="fname">' + esc(photo.name) + done + "</span>" +
      '<span class="ftime">' + esc(fmtTime(photo.lastModified)) + "・" + esc(fmtSize(photo.size)) + "</span></button>" +
    (draggable ? '<div class="drag-hint">⠿ 可拖到另一號</div>' : "") +
    "</article>";
}
function miniThumbHTML(photo, idx){
  return '<div class="mini-thumb">' +
    '<img src="' + photoPreviewUrl(photo) + '" alt="' + esc(photo.name) + '" loading="lazy" decoding="async" draggable="false" data-thumb-id="' + photo.id + '" ' +
      (isHeic(photo.name) ? 'data-heic-id="' + photo.id + '" onerror="window.__heicImgError(this)" ' :
        'onerror="this.style.display=\'none\';this.nextElementSibling.style.display=\'flex\';" ') + '/>' +
    '<span class="thumb-fallback"><span class="ext">' + esc(extOf(photo.name).toUpperCase() || "檔案") +
      "</span><span>無法預覽</span></span>" +
    '<span class="seq">#' + (idx+1) + "</span>" + heicTagHTML(photo) +
    '<button type="button" class="zoom-btn" data-zoom="' + idx + '" aria-label="放大預覽 ' +
      esc(photo.name) + '">放大</button>' +
    "</div>";
}
function groupToolbarHTML(hideListBtn, detailActions){
  var counts = groupCounts();
  /* 組別詳情畫面：這排按鈕是「切換到該組看照片」；
     雙視窗拉框畫面：這排按鈕是「拉框圈到的分到哪一組」。兩者分開標示。 */
  var inDetail = state.groupView === "group" && allAssigned();
  var groupBtns = "";
  for(var g = 1; g <= groupCount(); g++){
    var pressed = inDetail ? (g === state.currentGroupDetail)
                           : (g === state.currentGroup);
    groupBtns += '<button type="button" class="group-btn" style="--hue:' + hueForGroup(g) +
      (inDetail ? '" data-switch-group="' + g + '" title="切換到第' + g + '組看照片"'
                : '" data-group-btn="' + g + '" title="目前選第' + g + '組：第一張未分配是第' + g + '組起點，' +
                  (state.groupAutoAdvance
                    ? '點「切到這裡（之前歸第' + g + '組）」切分' +
                      (g >= groupCount() && groupCount() > 1 ? '（繞回第1組第二輪）' : '')
                    : '點「切到這裡（之前歸第' + g + '組）」切分，切分後停在第' + g + '組') +
                  '，或拉框圈選進第' + g + '組"') +
      ' aria-pressed="' + pressed +
      '">第' + g + '組<span class="cnt">' + (counts[g] || 0) + " 張</span></button>";
  }
  return '<div class="group-toolbar" id="groupToolbar">' +
    '<div class="tb-row">' +
    (inDetail ? '<span class="tb-label">切換組別</span>'
              : '<span class="tb-label step-tag step-1">先選組</span>') + groupBtns +
    (!inDetail && !allAssigned()
      ? '<button type="button" class="btn nav-adjust finish-split-btn" data-finish-group-split="1" title="把剩下未分配照片全部歸入目前選定的第' + state.currentGroup + '組，進入組別清單選片">完成切分，進入選片 →</button>'
      : "") +
    (allAssigned() && !hideListBtn
      ? '<button type="button" class="btn nav-back" data-group-view="groups">組別清單</button>'
      : "") +
    (detailActions ? '<span class="tb-actions">' + detailActions + "</span>" : "") +
    "</div></div>";
}
function assignedCardHTML(it, g){
  var inAlbum = !!state.albumPicks[it.photo.id];
  var moveOptions = '<option value="">改到…組</option>';
  for(var mg = 1; mg <= groupCount(); mg++){
    if(mg === g) continue;
    moveOptions += '<option value="' + mg + '">改到第' + mg + "組</option>";
  }
  return '<article class="mini-card assigned-card' + (inAlbum ? " album-picked" : "") +
    '" style="--hue:' + hueForGroup(g) +
    '" data-assigned-idx="' + it.idx + '" title="點卡片直接放大預覽 ' + esc(it.photo.name) +
    '（上一張／下一張限同一組；要改組請用卡片下方的「改到…組」選單）">' +
    miniThumbHTML(it.photo, it.idx) +
    '<div class="mini-info"><div class="fname">' + esc(it.photo.name) + "</div></div>" +
    '<button type="button" class="btn album-btn' + (inAlbum ? " active" : "") +
      '" data-album-idx="' + it.idx + '" aria-pressed="' + inAlbum + '">' +
      (inAlbum ? "✓ 已選入定案" : "選入定案") + "</button>" +
    '<select class="move-select" data-move-group-idx="' + it.idx +
      '" aria-label="把 ' + esc(it.photo.name) + ' 改到哪一組">' +
      moveOptions + "</select>" +
    '<button type="button" class="btn return-btn" data-return-idx="' + it.idx + '">退回未分配</button>' +
    "</article>";
}
function groupBuckets(){
  var unassigned = [];
  var byGroup = {};
  state.photos.forEach(function(photo, idx){
    var a = state.assignments[photo.id];
    if(a){
      if(!byGroup[a.group]) byGroup[a.group] = [];
      byGroup[a.group].push({photo:photo, idx:idx});
    } else if(!state.albumMovedIds[photo.id]) {
      unassigned.push({photo:photo, idx:idx});
    }
  });
  return {unassigned:unassigned, byGroup:byGroup};
}
function groupListHTML(byGroup){
  var aCounts = albumCounts();
  var cards = "";
  for(var g = 1; g <= groupCount(); g++){
    var list = byGroup[g] || [];
    var albumN = aCounts[g] || 0;
    cards += '<button type="button" class="seat-card group-card" style="--hue:' +
      hueForGroup(g) + '" data-group-card="' + g +
      '" aria-label="進入第' + g + '組">' +
      '<span class="seat-no">第' + g + "組</span>" +
      '<span class="seat-count">' + list.length + " 張照片</span>" +
      '<span class="seat-status">' + (albumN
        ? "選入定案 " + albumN + " 張"
        : "尚未選入定案 — 點此挑照片") + "</span>" +
      "</button>";
  }
  var moved = albumMovedCount();
  return '<div class="personal-toolbar">' +
    '<span class="pt-title">組別清單</span>' +
    '<span class="pt-meta">全部都進到分組了・共 ' + assignedCount() +
    " 張・選入定案 " + aCounts.total + " 張" +
    (moved ? "・已移入定案 " + moved + " 張" : "") + "</span>" +
    '<details class="toolbar-help"><summary aria-label="組別清單說明" title="說明">？</summary>' +
    '<div class="help-body">點組別進入該組照片畫面，可選入定案、放大、退回未分配或改組；' +
    "按「調整分組」回雙視窗拉框畫面。只要有照片退回未分配，會自動回到雙視窗。" +
    "進度自動保存，關掉程式下次選同一資料夾接著做。</div></details>" +
    '<span class="spacer"></span>' +
    '<button type="button" class="btn nav-adjust" data-group-view="adjust">調整分組</button>' +
    "</div>" +
    '<div class="seat-grid">' + cards + "</div>";
}
function groupDetailHTML(g, list){
  var cards = list.map(function(it){ return assignedCardHTML(it, g); }).join("");
  /* 單組詳情：不再有上方列（組名/張數/小?），四顆操作鈕併入「切換組別」列右邊 */
  var actions = (list.length
      ? '<button type="button" class="btn" data-album-all="' + g + '">全選入定案</button>' +
        '<button type="button" class="btn" data-album-none="' + g + '">取消全選</button>' +
        '<button type="button" class="btn" data-return-group="' + g + '">全部退回</button>'
      : "") +
    '<button type="button" class="btn nav-back" data-group-view="groups">組別清單</button>';
  return groupToolbarHTML(true, actions) +
    '<section class="group-detail" data-group-detail="' + g + '">' +
    (list.length
      ? '<div class="assigned-grid">' + cards + "</div>"
      : '<div class="group-empty">這一組目前沒有照片。按上方「組別清單」繼續，或到組別清單按「調整分組」回雙視窗。</div>') +
    "</section>";
}
function groupWallHTML(){
  var buckets = groupBuckets();
  var unassigned = buckets.unassigned;
  var byGroup = buckets.byGroup;
  if(allAssigned() && state.groupView === "groups"){
    return groupListHTML(byGroup);
  }
  if(allAssigned() && state.groupView === "group"){
    var dg = state.currentGroupDetail;
    return groupDetailHTML(dg, byGroup[dg] || []);
  }
  var poolCards = unassigned.map(function(it, pos){
    var btn;
    if(pos === 0){
      btn = '<button type="button" class="btn assign-group-btn" disabled>這是第' +
        state.currentGroup + "組開頭</button>";
    } else {
      btn = '<button type="button" class="btn assign-group-btn" data-assign-group-idx="' +
        it.idx + '">切到這裡（之前歸第' + state.currentGroup + "組）</button>";
    }
    return '<article class="mini-card pool-card" data-pool-idx="' + it.idx +
      '" title="點縮圖直接放大預覽 ' + esc(it.photo.name) +
      '（不會分配）；點上方按鈕切分分組，或拖曳拉框圈選，Shift＋點選可範圍分配">' +
      btn +
      miniThumbHTML(it.photo, it.idx) +
      '<div class="mini-info"><div class="fname">' + esc(it.photo.name) + "</div></div>" +
      "</article>";
  }).join("");
  var doneAssign = allAssigned();
  var poolHelp = doneAssign
    ? "全部都進到分組了，按上方「組別清單」看第1組、第2組…；在右側退回任一張，這裡會再出現照片。"
    : "第一張是第" + state.currentGroup + "組起點，" +
      (state.groupAutoAdvance
        ? "點哪張「切到這裡（之前歸第" + state.currentGroup + "組）」，它之前就歸第" +
          state.currentGroup + "組、它成為第" + nextGroupAfter(state.currentGroup) +
          "組起點，上方自動跳下一組" +
          (state.currentGroup >= groupCount() && groupCount() > 1
            ? "（最後一組點下去繞回第1組第二輪）"
            : "；到最後一組再點切分就繞回第1組第二輪")
        : "點哪張「切到這裡（之前歸第" + state.currentGroup + "組）」，它之前就歸第" +
          state.currentGroup + "組、它成為第" + state.currentGroup +
          "組新起點（不自動跳，要換組在上方「先選組」手動選）") +
      "；不會自動歸尾巴，按右上方橘色「完成切分，進入選片」才把剩下歸目前選定組別；" +
      "也可拖曳拉框圈選，框到的進第" + state.currentGroup +
      "組，圈選成功後" + (state.groupAutoAdvance ? "上方自動跳下一組（最後一組繞回第1組）" : "停在目前組不自動跳（可在選項改回自動跳）") + "。" +
      "點縮圖直接放大、不會分配（避免誤觸）；" +
      "Shift 範圍分配：先單點第一張（放大後關閉），再 Shift＋點最後一張。全部都分配完時，會顯示組別清單。";
  var pool = '<section class="pool-panel" aria-label="再切組，未分配照片">' +
    '<div class="pane-head"><span class="pane-title step-tag step-2">再切組</span>' +
    '<details class="toolbar-help pool-help"><summary aria-label="再切組說明" title="說明">？</summary>' +
    '<div class="help-body">' + poolHelp + "</div></details>" +
    '<span class="pane-meta">' + unassigned.length + " 張</span></div>" +
    (doneAssign
      ? '<div class="pool-empty">未分配 0 張，全部都進到分組了。</div>'
      : '<div class="pool-grid" id="poolGrid">' + poolCards + "</div>") +
    "</section>";
  var aCounts = albumCounts();
  var groupsHTML = "";
  for(var g = 1; g <= groupCount(); g++){
    var list = byGroup[g] || [];
    var cards = list.map(function(it){ return assignedCardHTML(it, g); }).join("");
    groupsHTML += '<section class="assigned-group" aria-label="第' + g + '組">' +
      '<div class="assigned-head" style="--hue:' + hueForGroup(g) + '">' +
      '<span class="gname">第' + g + '組</span>' +
      '<span class="gcount">' + list.length + " 張・選入定案 " +
        (aCounts[g] || 0) + " 張</span>" +
      (list.length
        ? '<span class="head-actions">' +
          '<button type="button" class="btn" data-album-all="' + g + '">全選入定案</button>' +
          '<button type="button" class="btn" data-album-none="' + g + '">取消全選</button>' +
          '<button type="button" class="btn" data-return-group="' + g + '">全部退回</button></span>'
        : "") +
      "</div>" +
      (list.length
        ? '<div class="assigned-grid">' + cards + "</div>"
        : '<div class="group-empty">尚無照片</div>') +
      "</section>";
  }
  var assigned = '<aside class="assigned-panel" id="assignedPanel" aria-label="已分配照片">' +
    '<div class="pane-head"><span class="pane-title">已分配</span>' +
    '<span class="pane-meta">共 ' + assignedCount() + " 張・選入定案共 " + aCounts.total +
    " 張・點卡片直接放大（上一張／下一張限同一組），「選入定案」挑要進定案的，卡片下方「改到…組」可改組，「退回未分配」回左側；按按鈕不會放大</span></div>" +
    groupsHTML + "</aside>";
  return groupToolbarHTML() +
    '<div class="group-layout">' + pool + assigned + "</div>";
}
function seatListHTML(segs){
  var picked = pickedSegmentCount(segs);
  var cards = segs.map(function(seg){
    var pick = segPickPhoto(seg);
    return '<button type="button" class="seat-card' + (pick ? " picked" : "") +
      '" data-seat-from="' + seg.from + '" aria-label="進入 ' + seg.number + ' 號選片">' +
      '<span class="seat-no">' + pad2(seg.number) + " 號</span>" +
      '<span class="seat-name">' + esc(seg.name || "（未填姓名）") + "</span>" +
      '<span class="seat-count">' + seg.photos.length + " 張照片</span>" +
      '<span class="seat-status">' + (pick
        ? "✓ 已選定<br />" + esc(pick.name)
        : "未選定 — 點此選片") + "</span>" +
      "</button>";
  }).join("");
  return '<div class="personal-toolbar">' +
    '<span class="pt-title">座號清單</span>' +
    '<span class="pt-meta">已選定 ' + picked + "／" + segs.length + " 人</span>" +
    '<details class="toolbar-help"><summary aria-label="座號清單說明" title="說明">？</summary>' +
    '<div class="help-body">' +
    (state.sourceKind === "seatDirs"
      ? "已從既有座號目錄（" + esc(state.seatDirNames.join("、")) +
        "）讀取，不用切分；點座號進入該生選片，選好按「選定這張」回清單。"
      : "點座號進入該生選片，選好按「選定這張」回清單；座號或張數不對時，先按右邊「返回調整切分」，可用切分按鈕或拖曳卡片到另一號調整。") +
    "進度自動保存，關掉程式下次選同一資料夾接著做。</div></details>" +
    '<span class="spacer"></span>' +
    '<button type="button" class="btn nav-next" data-personal-view="split">返回調整切分</button>' +
    "</div>" +
    '<div class="seat-grid">' + cards + "</div>";
}
function seatDetailHTML(seg){
  var pick = segPickPhoto(seg);
  var cards = seg.photos.map(function(photo, j){
    var idx = seg.photoIdxs[j];
    var isPick = !!pick && pick.id === photo.id;
    var viewing = state.seatViewIdx === idx;
    var done = state.albumMovedIds[photo.id]
      ? ' <span class="done-tag">已移入定案</span>' : "";
    return '<article class="card' + (isPick ? " picked" : "") + (viewing ? " viewing" : "") +
      '" data-seat-card="' + idx + '">' +
      '<button type="button" class="thumb-wrap" data-seat-preview="' + idx +
        '" aria-label="放大檢視 ' + esc(photo.name) + '">' +
        '<img src="' + photoPreviewUrl(photo) + '" alt="' + esc(photo.name) + '" loading="lazy" decoding="async" draggable="false" data-thumb-id="' + photo.id + '" ' +
          (isHeic(photo.name) ? 'data-heic-id="' + photo.id + '" onerror="window.__heicImgError(this)" ' :
            'onerror="this.style.display=\'none\';this.nextElementSibling.style.display=\'flex\';" ') + '/>' +
        '<span class="thumb-fallback"><span class="ext">' + esc(extOf(photo.name).toUpperCase() || "檔案") +
          "</span><span>無法預覽</span></span>" +
        '<span class="seq">第 ' + (j+1) + "／" + seg.photos.length + " 張</span>" + heicTagHTML(photo) +
        (isPick ? '<span class="picked-tag">✓ 已選定</span>' : "") +
        (viewing ? '<span class="viewing-tag">檢視中</span>' : "") +
      "</button>" +
      '<button type="button" class="info info-btn" data-seat-preview="' + idx +
        '" title="點這裡也可以放大檢視" aria-label="放大檢視 ' + esc(photo.name) + '">' +
        '<span class="fname">' + esc(photo.name) + done + "</span>" +
        '<span class="ftime">' + esc(fmtTime(photo.lastModified)) + "・" + esc(fmtSize(photo.size)) + "</span></button>" +
      '<button type="button" class="btn small pick-btn' + (isPick ? " active" : "") +
        '" data-seat-pick="' + idx + '">' +
        (isPick ? "✓ 已選定這張" : "選定這張") + "</button>" +
      "</article>";
  }).join("");
  return '<div class="personal-toolbar">' +
    '<span class="pt-title">' + pad2(seg.number) + " 號" + (seg.name ? " " + esc(seg.name) : "") + "</span>" +
    '<span class="pt-meta">共 ' + seg.photos.length + " 張・" +
      (pick ? "已選定：" + esc(pick.name) : "尚未選定") + "</span>" +
    '<details class="toolbar-help"><summary aria-label="選片說明" title="說明">？</summary>' +
    '<div class="help-body">點照片或下方檔名區放大檢視，在大圖按「選定這張」，或直接按縮圖下方按鈕；一人一張，重新選定會覆蓋舊的，選定後自動保存。</div></details>' +
    '<span class="spacer"></span>' +
    (pick ? '<button type="button" class="btn" data-clear-seat-pick="' + seg.from + '">取消選定</button>' : "") +
    '<button type="button" class="btn nav-back" data-personal-view="seats">← 返回座號清單</button>' +
    "</div>" +
    '<section class="seat-detail"><div class="grid">' + cards + "</div></section>";
}
function splitViewHTML(segs){
  var unfinishedTop = state.splitOrder !== "seatOrder";
  var ordered = unfinishedTop ? segs.slice().reverse() : segs;
  var countLabel = state.sourceKind === "seatDirs"
    ? segs.length + " 個座號目錄"
    : "目前切成 " + segs.length + " 號";
  var orderNote = state.sourceKind === "seatDirs"
    ? "照片是從既有座號目錄（01、02…）讀取的，每一號就是一個座號目錄，不用再切分；回座號清單選片即可。"
    : (unfinishedTop
        ? "未切分的那一號固定在最上面、切好的往下放：在最上面那一號找到下一位學生的第一張按「切到這裡（之前歸第○號）」（○是目前這一號），切錯按「取消切分（併入上一號）」。也可以用滑鼠把照片卡片拖到另一號的區塊放開，該照片就改歸那一號（拖回原號或拖到未切分的那一號都可以），落點區塊會亮起提示。（順序可在「選項」切換）"
        : "目前依座號順序顯示（01、02…往下，未切分的那一號在最下面）；可在「選項」改回「未切分在上」。卡片可用滑鼠拖到另一號調整歸屬，落點區塊會亮起提示。");
  var shortStatus = state.sourceKind === "seatDirs"
    ? countLabel
    : countLabel + (unfinishedTop ? "・未切分在上" : "・依座號順序") +
      "・可拖曳卡片改號";
  var html = '<div class="personal-toolbar">' +
    '<span class="pt-title">調整切分</span>' +
    '<span class="pt-meta">' + shortStatus + "</span>" +
    '<details class="toolbar-help"><summary aria-label="切分說明" title="說明">？</summary>' +
    '<div class="help-body">' + orderNote +
    " 點照片或下方檔名區可放大檢視。切分或拖曳調整後，選定照片若不在原號會清除選定並提示。切分、拖曳歸屬與選定進度自動保存，做到一半關掉下次接著做。</div></details>" +
    '<span class="spacer"></span>' +
    '<button type="button" class="btn nav-adjust" data-personal-view="seats">完成切分，進入選片 →</button>' +
    "</div>";
  ordered.forEach(function(seg){
    var isUnfinished = state.sourceKind !== "seatDirs" &&
      seg.index === segs.length - 1;
    html += '<section class="segment' + (isUnfinished ? " unfinished" : "") +
      '" data-seg-from="' + seg.from + '">' +
      segHeadHTML(seg, isUnfinished) + '<div class="grid">';
    if(seg.photos.length){
      seg.photos.forEach(function(photo, j){
        html += cardHTML(photo, seg.photoIdxs[j], seg);
      });
    } else {
      html += '<div class="seg-empty">這一號目前沒有照片，可把卡片拖到這裡，' +
        "或取消這一號的切分併入上一號。</div>";
    }
    html += "</div></section>";
  });
  return html;
}
function renderWall(segs){
  var wall = $("wall");
  $("emptyState").style.display = state.photos.length ? "none" : "";
  if(!state.photos.length){ wall.innerHTML = ""; pendingAnchor = null; return; }
  var scrollY = renderScrollY;
  var assignedPanel = $("assignedPanel");
  var assignedScroll = assignedPanel ? assignedPanel.scrollTop : 0;
  if(state.mode === "group"){
    wall.innerHTML = groupWallHTML();
    var newPanel = $("assignedPanel");
    if(newPanel && assignedScroll) newPanel.scrollTop = assignedScroll;
  } else if(state.personalView === "seat"){
    var seg = null;
    segs.forEach(function(s){ if(s.from === state.currentSeatFrom) seg = s; });
    if(seg){
      wall.innerHTML = seatDetailHTML(seg);
    } else {
      state.personalView = "seats";
      state.currentSeatFrom = null;
      wall.innerHTML = seatListHTML(segs);
    }
  } else if(state.personalView === "split"){
    wall.innerHTML = splitViewHTML(segs);
  } else {
    wall.innerHTML = seatListHTML(segs);
  }
  if(pendingAnchor){
    var anchorEl = null;
    if(pendingAnchor.cardIdx != null){
      anchorEl = wall.querySelector(
        '[data-card-idx="' + pendingAnchor.cardIdx + '"]');
    }
    if(!anchorEl && pendingAnchor.segFrom != null){
      anchorEl = wall.querySelector(
        '[data-seg-from="' + pendingAnchor.segFrom + '"]');
    }
    if(anchorEl){
      window.scrollBy(0,
        anchorEl.getBoundingClientRect().top - pendingAnchor.top);
    } else if(scrollY){
      window.scrollTo(0, scrollY);
    }
    pendingAnchor = null;
  } else if(scrollY){
    window.scrollTo(0, scrollY);
  }
}
function updatePersonalOptionButtons(){
  var hints = [];
  ["personal", "salon"].forEach(function(mode){
    var cap = modeCap(mode), label = modeLabel(mode);
    var info = modeSegmentInfo(mode);
    var loaded = !!info;
    $("clear" + cap + "SplitsBtn").disabled =
      !loaded || state.running || info.seatDirs;
    $("copyRecord" + cap + "Btn").disabled = !loaded || state.running;
    $("downloadRecord" + cap + "Btn").disabled = !loaded || state.running;
    $("copyFilenames" + cap + "Btn").disabled = !loaded || state.running;
    $("clearPicks" + cap + "Btn").disabled =
      !loaded || state.running || !info.picked;
    var note = $("recordNote" + cap);
    if(note){
      note.textContent = loaded
        ? label + "資料夾「" + info.dirName + "」・共 " + info.segs +
          " 號・已選定 " + info.picked + " 人。複製全班檔名：一行一個純檔名，未選保留空行。"
        : "尚未載入" + label + "資料夾。";
    }
    hints.push(loaded
      ? (info.seatDirs
          ? label + "是座號目錄讀取，不用切分、不能清除切分"
          : label + "「" + info.dirName + "」共 " + info.segs + " 號、已選定 " + info.picked + " 人")
      : label + "尚未載入");
  });
  var hint = $("clearSplitsHint");
  if(hint){
    hint.textContent = hints.join("；") +
      "。清除只清該模式切分與選定，先跳確認，照片不刪。";
  }
}
function updateButtons(){
  var outBtn = $("outputBtn");
  outBtn.textContent = state.mode === "group" ? "搬移選定生活照"
    : "輸出選定" + modeLabel(state.mode);
  var outputReady = state.mode === "group"
    ? albumCounts().total > 0
    : pickedSegmentCount(computeSegments()) > 0;
  outBtn.disabled = !(state.photos.length > 0 && outputReady &&
    !!state.dirHandle && !state.running);
  $("copyFilenamesBtn").disabled = !isPersonalMode(state.mode) ||
    !state.photos.length || state.running;
  $("copyFilenamesBtn").style.display = state.mode === "group" ? "none" : "";
  $("exportWordRosterBtn").disabled = !isPersonalMode(state.mode) ||
    !state.photos.length || state.running;
  $("exportWordRosterBtn").style.display = state.mode === "group" ? "none" : "";
  /* 搬回上次搬移：只在生活照畫面顯示；無紀錄停用並在按鈕上寫明 */
  var returnBtn = $("returnAlbumBtn");
  var lastMove = state.lastAlbumMove;
  var lastMoveCount = (lastMove && lastMove.files) ? lastMove.files.length : 0;
  returnBtn.style.display = state.mode === "group" ? "" : "none";
  returnBtn.textContent = lastMoveCount
    ? "搬回上次搬移（" + lastMoveCount + " 張）"
    : "搬回上次搬移（無紀錄）";
  returnBtn.disabled = state.mode !== "group" || state.running ||
    !lastMoveCount || !state.dirHandle;
  returnBtn.title = lastMoveCount
    ? "把上次搬移的 " + lastMoveCount + " 張（" +
      fmtTime(Date.parse(lastMove.movedAt)) + " 移入「" + lastMove.dirName +
      "」）搬回原資料夾，回到原組別"
    : "目前沒有可搬回的搬移紀錄；「搬移選定生活照」成功後，這裡會顯示可搬回的張數（只記上次一批）";
  updatePersonalOptionButtons();
  /* 生活照兩顆按鈕：沒有可作用對象就停用，並在按鈕下寫明原因，不要按了沒反應。
     搬移選定生活照成功後該批勾選與分配已自動清除，這裡會即時反映。 */
  var albumPickCount = albumSelectedPhotos().length;
  var stillAssigned = state.photos.filter(function(p){
    return state.assignments[p.id] && !state.albumMovedIds[p.id];
  }).length;
  var movedCount = albumMovedCount();
  var notGroup = state.mode !== "group";
  $("clearAlbumPicksBtn").disabled =
    notGroup || state.running || !albumPickCount;
  $("clearAssignBtn").disabled = notGroup || state.running || !stillAssigned;
  $("clearAlbumPicksHint").textContent = notGroup
    ? "生活照分組模式才能用；只取消勾選。"
    : state.running ? "處理中，暫時不能按。"
    : albumPickCount ? "目前勾選 " + albumPickCount + " 張。按下只取消勾選，分組不變。"
    : movedCount ? "沒有勾選，所以不能按（已移入定案 " + movedCount + " 張）。"
    : "沒有勾選，所以不能按。先勾選「選入定案」。";
  $("clearAssignHint").textContent = notGroup
    ? "生活照分組模式才能用；已移入定案不受影響。"
    : state.running ? "處理中，暫時不能按。"
    : stillAssigned ? "組別裡還有 " + stillAssigned + " 張；按下先確認再退回。"
    : movedCount ? "組別裡沒有照片；已移入定案 " + movedCount + " 張不受影響。"
    : "沒有已分配照片，所以不能按。";
  /* 證件照／沙龍照選項按鈕各自依該模式是否已載入啟用，見 updatePersonalOptionButtons */
  $("exportStateBtn").disabled = !state.photos.length || state.running;
  $("importStateBtn").disabled = !state.dirHandle || !state.photos.length ||
    state.running;
  $("clearStateBtn").disabled = (!state.dirHandle && !state.photos.length) ||
    state.running;
  $("downloadStateBtn").disabled = !state.pendingStateDownload || state.running;
}

/* ---------------- loading photos ---------------- */
function isSeatDirName(name){
  /* 座號目錄：兩位或三位數字，如 01、02、…、30、100 */
  return /^\d{2,3}$/.test(name || "");
}
function buildSeatDirLoad(seatDirs){
  /* seatDirs: [{name, number, photos}] → 依座號排序串接，邊界即切分點、號碼以目錄數字為準 */
  var sorted = seatDirs.slice().sort(function(a, b){
    return (a.number - b.number) || naturalCompare(a.name, b.name);
  });
  var list = [], boundaries = [];
  sorted.forEach(function(dir){
    var photos = dir.photos.slice().sort(function(a, b){
      return naturalCompare(a.name, b.name);
    });
    boundaries.push({from:list.length, number:dir.number, dirName:dir.name});
    photos.forEach(function(p){ list.push(p); });
  });
  return {list:list, boundaries:boundaries,
          dirNames:sorted.map(function(d){ return d.name; })};
}
function loadSeatDirs(seatDirs, handle){
  var built = buildSeatDirLoad(seatDirs);
  var seen = {}, dup = [];
  built.boundaries.forEach(function(b){
    if(seen[b.number]) dup.push(pad2(b.number));
    seen[b.number] = true;
  });
  var msg = "已讀取既有座號目錄 " + built.dirNames.join("、") + "，共 " +
    built.boundaries.length + " 個座號、" + built.list.length +
    " 張照片，直接以座號清單選片，不用重新切分。點座號進入選片，選好後按下方輸出按鈕。";
  if(dup.length){
    msg += "注意：座號 " + dup.join("、") +
      " 有重複目錄（如 01 與 001），請確認。";
  }
  setPhotos(built.list, handle, handle.name, {
    sourceKind:"seatDirs", preserveOrder:true,
    boundaries:built.boundaries, seatDirNames:built.dirNames,
    bannerMsg:msg, bannerKind:dup.length ? "warn" : "info"
  });
}
function setPhotos(list, dirHandle, dirName, opts){
  opts = opts || {};
  state.photos.forEach(function(p){ if(p.url) URL.revokeObjectURL(p.url); });
  if(!opts.preserveOrder){
    list.sort(function(a,b){ return naturalCompare(a.name, b.name); });
  }
  list.forEach(function(p, i){
    p.id = (p.sourceDir ? p.sourceDir + "/" : "") + i + ":" + p.name;
    p.url = URL.createObjectURL(p.file);
    if(p.sourceDir == null) p.sourceDir = null;
    if(!p.parentHandle) p.parentHandle = dirHandle || null;
  });
  state.photos = list;
  state.dirHandle = dirHandle || null;
  state.dirName = dirName || "";
  state.sourceKind = opts.sourceKind || "root";
  state.seatDirNames = opts.seatDirNames || [];
  state.splits = {};
  state.overrides = {};
  state.photoSeg = {};
  (opts.boundaries || []).forEach(function(b){
    if(b.from > 0) state.splits[b.from] = true;
    state.overrides[b.from] = {number:b.number};
  });
  state.picks = {};
  state.albumPicks = {};
  state.albumMovedIds = {};
  state.lastAlbumMove = null;
  state.portraitOutputOnce = false;
  state.splitDone = state.sourceKind === "seatDirs";
  state.personalView = state.splitDone ? "seats" : "split";
  state.currentSeatFrom = null;
  state.seatViewIdx = null;
  state.assignments = {};
  state.groupView = "adjust";
  state.currentGroupDetail = null;
  state.lastUnassignedCount = null;
  state.lastPoolAnchor = null;
  state.groupStatus = "";
  if(state.currentGroup > groupCount()) state.currentGroup = groupCount();
  if(state.sourceKind === "seatDirs"){
    applyThumb();
    updateTopbar();
  }
  if(opts.bannerMsg){
    showBanner(opts.bannerMsg, opts.bannerKind || "info");
  } else if(!list.length){
    showBanner(opts.emptyMsg ||
      "這個資料夾裡沒有支援的照片檔（jpg、jpeg、png、gif、bmp、webp、tif、tiff、heic、heif、avif）。", "warn");
  } else if(state.mode === "group"){
    showBanner("已載入 " + list.length + " 張照片。先在上方「先選組」選好組別，再到左側「再切組」區：第一張是目前組起點，" + (state.groupAutoAdvance ? "點哪張「切到這裡（之前歸目前組）」它之前就歸目前組（到最後一組再點切分，繞回第1組第二輪；按右上方「完成切分，進入選片」才把剩下歸目前組），" : "點哪張「切到這裡（之前歸目前組）」它之前就歸目前組、切分後停在目前組（按右上方「完成切分，進入選片」才把剩下歸目前組），") + (state.groupAutoAdvance ? "或拖曳拉框圈選歸入目前組、成功後自動跳下一組（可在選項「生活照分組設定」改不自動跳）。" : "或拖曳拉框圈選歸入目前組、成功後停在目前組不自動跳（可在選項「生活照分組設定」改回自動跳）。") + "", "info");
  } else {
    showBanner("已載入 " + list.length + " 張照片。目前是「調整切分」畫面：未切分的那一號固定在最上面，在每位學生的第一張按「切到這裡（之前歸第○號）」（○是目前這一號），切好的往下放；卡片也可拖曳到另一號調整。切分好按上方「完成切分，進入選片」，再點座號選片。", "info");
  }
  render();
}
async function scanFolderPhotos(handle){
  var rootPhotos = [];
  var seatDirHandles = [];
  for await (var entry of handle.values()){
    if(entry.kind === "file"){
      if(entry.name === STATE_FILE_NAME) continue; /* 狀態檔不是照片 */
      if(!isSupported(entry.name)) continue;
      var file = await entry.getFile();
      rootPhotos.push({name:entry.name, file:file, handle:entry,
                 lastModified:file.lastModified, size:file.size,
                 sourceDir:null, parentHandle:handle});
    } else if(entry.kind === "directory" && isSeatDirName(entry.name)){
      seatDirHandles.push(entry);
    }
  }
  var seatDirs = [];
  for(var d = 0; d < seatDirHandles.length; d++){
    var dirEntry = seatDirHandles[d];
    var dirPhotos = [];
    for await (var sub of dirEntry.values()){
      if(sub.kind !== "file" || !isSupported(sub.name)) continue;
      var subFile = await sub.getFile();
      dirPhotos.push({name:sub.name, file:subFile, handle:sub,
                      lastModified:subFile.lastModified, size:subFile.size,
                      sourceDir:dirEntry.name, parentHandle:dirEntry});
    }
    seatDirs.push({name:dirEntry.name,
                   number:parseInt(dirEntry.name, 10),
                   photos:dirPhotos});
  }
  var nonEmptySeatDirs = seatDirs.filter(function(dir){
    return dir.photos.length > 0;
  });
  var seatPhotoCount = nonEmptySeatDirs.reduce(function(n, dir){
    return n + dir.photos.length;
  }, 0);
  return {rootPhotos:rootPhotos, seatDirs:seatDirs,
          nonEmptySeatDirs:nonEmptySeatDirs, seatPhotoCount:seatPhotoCount};
}
async function loadFolderIntoSession(handle, targetMode, opts){
  /* 掃描資料夾＋讀狀態檔＋依狀態來源回復進度。
     opts: allowPrompt（根目錄與座號目錄並存且無狀態時跳二選一）、
           bannerPrefix、preserveProgress（狀態檔不存在/較舊就保留目前進度）、
           fromRescan（以實際檔案為準修正已移入定案標記） */
  opts = opts || {};
  var scan = await scanFolderPhotos(handle);
  var rootPhotos = scan.rootPhotos;
  var seatDirs = scan.seatDirs;
  var nonEmptySeatDirs = scan.nonEmptySeatDirs;
  var seatPhotoCount = scan.seatPhotoCount;
  var stateRead = await readSavedStateFile(handle);
  var saved = stateRead.saved;
  var preservedNote = "";
  if(opts.preserveProgress){
    var dirty = state.photos.length &&
      lastSavedSnapshot != null && snapshotString() !== lastSavedSnapshot;
    if(!saved || dirty){
      saved = opts.preserveProgress;
      preservedNote = stateRead.error
        ? "狀態檔無法讀取（" + stateRead.error + "），已保留目前畫面進度並依實際檔案刷新。"
        : "已保留目前畫面進度並依實際檔案刷新。";
      stateRead = {saved:saved, error:null};
    }
  }
  var useSeat = null;
  var transitionNote = "";
  if(saved){
    if(saved.sourceKind === "seatDirs" && seatPhotoCount) useSeat = true;
    else if(saved.sourceKind === "root" && rootPhotos.length) useSeat = false;
    else if(saved.sourceKind === "root" && seatPhotoCount){
      useSeat = true;
      transitionNote = "根目錄已沒有照片，改從 01、02…座號目錄讀取並回復選定。";
    } else if(saved.sourceKind === "seatDirs" && rootPhotos.length){
      useSeat = false;
      transitionNote = "座號目錄裡已沒有照片，改讀根目錄照片並回復進度。";
    } else {
      useSeat = false;
    }
  } else if(!opts.allowPrompt){
    /* 重讀不跳提示：沿用目前來源方式，實際檔案為準 */
    if(state.sourceKind === "seatDirs" && seatPhotoCount) useSeat = true;
    else if(rootPhotos.length) useSeat = false;
    else if(seatPhotoCount) useSeat = true;
    else useSeat = false;
  }
  suppressAutosave++;
  try{
    if(useSeat === true){
      loadSeatDirs(nonEmptySeatDirs, handle);
    } else if(useSeat === false){
      setPhotos(rootPhotos, handle, handle.name, seatDirs.length && !rootPhotos.length ? {
        emptyMsg:"這個資料夾根目錄沒有支援的照片，偵測到的座號目錄（" +
          seatDirs.map(function(dir){ return dir.name; }).join("、") +
          "）裡也沒有照片。請確認選的是照片所在資料夾。"
      } : {});
    } else if(rootPhotos.length && seatPhotoCount){
      suppressAutosave--;
      var rows = nonEmptySeatDirs.slice().sort(function(a, b){
        return (a.number - b.number) || naturalCompare(a.name, b.name);
      }).map(function(dir){
        return "<tr><td>" + esc(dir.name) + "</td><td>" +
          dir.photos.length + " 張</td></tr>";
      }).join("");
      var useSeatChoice = await askConfirm("偵測到既有座號目錄",
        "<p>資料夾「<b>" + esc(handle.name) + "</b>」根目錄有 <b>" +
        rootPhotos.length + "</b> 張照片，同時也有既有座號目錄（共 <b>" +
        seatPhotoCount + "</b> 張）：</p>" +
        "<table><tr><th>座號目錄</th><th>張數</th></tr>" + rows + "</table>" +
        "<p>要<b>讀取既有座號目錄</b>直接選片（不用重新切分），還是<b>用根目錄照片重新切分</b>（座號目錄不會被動到）？兩種不會混在一起。按 Esc 等同選根目錄照片。</p>",
        "讀取座號目錄選片", "用根目錄照片重新切分");
      suppressAutosave++;
      if(useSeatChoice){
        loadSeatDirs(nonEmptySeatDirs, handle);
      } else {
        setPhotos(rootPhotos, handle, handle.name, {
          bannerMsg:"已用根目錄 " + rootPhotos.length +
            " 張照片載入，進入調整切分（未切分的那一號在最上面）；既有座號目錄 " +
            nonEmptySeatDirs.map(function(dir){ return dir.name; }).join("、") +
            " 未讀取、不受影響。",
          bannerKind:"info"
        });
      }
    } else if(seatPhotoCount){
      loadSeatDirs(nonEmptySeatDirs, handle);
    } else {
      setPhotos(rootPhotos, handle, handle.name, seatDirs.length ? {
        emptyMsg:"這個資料夾根目錄沒有支援的照片，偵測到的座號目錄（" +
          seatDirs.map(function(dir){ return dir.name; }).join("、") +
          "）裡也沒有照片。請確認選的是照片所在資料夾。"
      } : {});
    }
    /* 按哪顆按鈕就進哪種模式（狀態檔裡兩種進度都回復，模式以按鈕為準） */
    state.mode = targetMode;
    var prefix = opts.bannerPrefix ? opts.bannerPrefix + " " : "";
    if(saved){
      /* 每次載入都是重新掃描：已移入定案的照片若被手動移回來源資料夾，
         以實際檔案為準清除已移入標記，照片回到未分配區可重新分組 */
      var summary = applySavedState(saved, {fromRescan:true});
      state.mode = targetMode;
      if(!state.photos.length){
        lastSavedSnapshot = snapshotString();
        setSaveStatus("找不到照片，保存進度未覆寫", "err");
        showBanner(prefix + "資料夾「" + handle.name + "」裡找不到支援的照片，但有保存進度（保存於 " +
          (saved.savedAt ? fmtTime(Date.parse(saved.savedAt)) : "時間不明") +
          "，原有 " + saved.progress.photos.length + " 張）。" +
          (state.lastAlbumMove && state.lastAlbumMove.files.length
            ? "其中上次搬移的 " + state.lastAlbumMove.files.length +
              " 張在「" + state.lastAlbumMove.dirName +
              "」目錄，可按下方「搬回上次搬移」搬回原資料夾。"
            : "進度狀態檔未被覆寫；請確認選對資料夾，或先把照片放回來再重新選取。"),
          "warn");
      } else {
        lastSavedSnapshot = (summary.settingsKeptNewer || transitionNote ||
          opts.fromRescan || preservedNote)
          ? "" : snapshotString();
        setSaveStatus("已回復進度（保存於 " +
          (saved.savedAt ? fmtClock(Date.parse(saved.savedAt)) : "不明") + "）", "ok");
        showBanner(prefix + progressSummaryText(saved, summary) +
          transitionNote + preservedNote,
          (summary.missing || opts.bannerWarn) ? "warn" : "info");
        logLine("已從「" + STATE_FILE_NAME + "」回復進度：已選定 " +
          summary.picked + " 人、分組已分配 " + summary.assigned +
          " 張、選入定案 " + summary.album + " 張" +
          (summary.missing ? "、找不到 " + summary.missing + " 張已略過" : "") +
          (summary.newPhotos ? "、新照片 " + summary.newPhotos + " 張" : "") + "。", "ok");
      }
    } else {
      lastSavedSnapshot = null;
      saveErrorShown = false;
      setSaveStatus(state.photos.length
        ? "進度將自動保存到「" + STATE_FILE_NAME + "」"
        : "進度會自動保存到所選資料夾", "");
      if(stateRead.error){
        showBanner(prefix + "注意：資料夾裡的「" + STATE_FILE_NAME +
          "」無法回復（" + stateRead.error +
          "），已忽略舊進度重新開始；之後的變更會重新自動保存並覆寫該檔。", "warn");
        logLine("狀態檔無法回復，已忽略：" + stateRead.error, "fail");
      } else if(opts.bannerPrefix){
        showBanner(prefix + "目前共 " + state.photos.length +
          " 張照片，選項設定保留。", opts.bannerWarn ? "warn" : "info");
      } else if(state.mode === "group" && state.sourceKind === "seatDirs"){
        showBanner("已讀取座號目錄 " + state.seatDirNames.join("、") +
          " 共 " + state.photos.length +
          " 張照片，進入生活照分組模式：先在上方「先選組」選好組別，再到左側「再切組」區：第一張是目前組起點，" + (state.groupAutoAdvance ? "點哪張「切到這裡（之前歸目前組）」它之前就歸目前組（到最後一組再點切分，繞回第1組第二輪；按右上方「完成切分，進入選片」才把剩下歸目前組），" : "點哪張「切到這裡（之前歸目前組）」它之前就歸目前組、切分後停在目前組（按右上方「完成切分，進入選片」才把剩下歸目前組），") + (state.groupAutoAdvance ? "或拖曳拉框圈選歸入目前組、成功後自動跳下一組（可在選項「生活照分組設定」改不自動跳）。" : "或拖曳拉框圈選歸入目前組、成功後停在目前組不自動跳（可在選項「生活照分組設定」改回自動跳）。") + "進度會自動保存，下次選同一資料夾接著做。", "info");
      }
    }
  }finally{
    suppressAutosave--;
  }
  updateTopbar();
  applyThumb();
  render();
  rememberFolder(targetMode, handle);
}

/* ---------------- remembered folders (IndexedDB handle + localStorage name) ----------------
   瀏覽器不允許網頁任意寫入程式所在目錄，無法在那裡放 JSON 記路徑；
   改把 File System Access 的 directory handle 存 IndexedDB、名稱存
   localStorage，達成同等效果：下次開啟點上方對應的「選資料夾」按鈕，
   授權一次就直接載入並回復進度（已載入的目前模式再點一次則是重選）。未經使用者點擊授權，程式不會
   自行讀取資料夾。handle 不支援保存或授權被拒時，退回手動選。 */
var REMEMBERED_LS_KEY = "photo-organizer-remembered-folders-v1";
var REMEMBERED_DB_NAME = "photo-organizer";
var REMEMBERED_STORE = "folder-handles";
var rememberedFolders = {
  personal:{name:"", savedAt:"", hasHandle:false},
  salon:{name:"", savedAt:"", hasHandle:false},
  group:{name:"", savedAt:"", hasHandle:false}
};
var rememberedHandles = {personal:null, salon:null, group:null};
var rememberedReopenFailed = {personal:false, salon:false, group:false}; /* 一鍵開啟失敗後，下次點按鈕改跳手動選資料夾 */
var rememberedIdbError = "";
function rememberedMetaFromLS(){
  try{
    if(typeof localStorage === "undefined") return;
    var data = JSON.parse(localStorage.getItem(REMEMBERED_LS_KEY) || "null");
    if(!data || typeof data !== "object") return;
    ["personal", "salon", "group"].forEach(function(mode){
      var m = data[mode];
      if(m && typeof m.name === "string"){
        rememberedFolders[mode].name = m.name.slice(0, 200);
        rememberedFolders[mode].savedAt =
          typeof m.savedAt === "string" ? m.savedAt : "";
      }
    });
  }catch(e){ /* localStorage 不可用時只靠 IndexedDB 的 handle 名稱 */ }
}
function persistRememberedMeta(){
  try{
    if(typeof localStorage === "undefined") return;
    localStorage.setItem(REMEMBERED_LS_KEY, JSON.stringify({
      personal:{name:rememberedFolders.personal.name,
                savedAt:rememberedFolders.personal.savedAt},
      salon:{name:rememberedFolders.salon.name,
             savedAt:rememberedFolders.salon.savedAt},
      group:{name:rememberedFolders.group.name,
             savedAt:rememberedFolders.group.savedAt}
    }));
  }catch(e){ /* 忽略：IndexedDB 仍保存 handle */ }
}
function idbOpenRemembered(){
  return new Promise(function(resolve, reject){
    if(typeof indexedDB === "undefined" || !indexedDB){
      reject(new Error("此瀏覽器不支援 IndexedDB，無法記住資料夾授權"));
      return;
    }
    var req = indexedDB.open(REMEMBERED_DB_NAME, 1);
    req.onupgradeneeded = function(){
      var db = req.result;
      if(!db.objectStoreNames.contains(REMEMBERED_STORE)){
        db.createObjectStore(REMEMBERED_STORE);
      }
    };
    req.onsuccess = function(){ resolve(req.result); };
    req.onerror = function(){
      reject(req.error || new Error("開啟 IndexedDB 失敗"));
    };
  });
}
function idbRememberedOp(mode, op, value){
  return idbOpenRemembered().then(function(db){
    return new Promise(function(resolve, reject){
      var tx = db.transaction(REMEMBERED_STORE,
        op === "get" ? "readonly" : "readwrite");
      var store = tx.objectStore(REMEMBERED_STORE);
      var req = op === "put" ? store.put(value, mode)
              : op === "delete" ? store.delete(mode)
              : store.get(mode);
      req.onsuccess = function(){
        var result = req.result;
        if(db.close) db.close();
        resolve(result);
      };
      req.onerror = function(){
        if(db.close) db.close();
        reject(req.error || new Error("IndexedDB 操作失敗"));
      };
    });
  });
}
function modeFolderLoaded(mode){
  if(state.mode === mode && state.dirHandle) return true;
  return !!(sessions[mode] && sessions[mode].fields &&
            sessions[mode].fields.dirHandle);
}
function updateRememberedUI(){
  /* 選項已移除「記住上次資料夾」分類框；內部記住功能與頂部切回行為保留，
     資料夾名稱顯示在下方狀態列（updateTopbar），標題下不放小字。 */
}
function rememberFolder(mode, handle){
  if(!handle) return Promise.resolve(false);
  rememberedHandles[mode] = handle;
  rememberedReopenFailed[mode] = false;
  rememberedFolders[mode] = {
    name: handle.name || "",
    savedAt: new Date().toISOString(),
    hasHandle: true
  };
  persistRememberedMeta();
  updateRememberedUI();
  updateTopbar();
  return idbRememberedOp(mode, "put", handle).then(function(){
    rememberedIdbError = "";
    updateRememberedUI();
    return true;
  }).catch(function(e){
    /* handle 存不進去（不支援/被擋）：名稱仍記在 localStorage，
       下次會明說需手動選，不假裝能一鍵開啟。 */
    rememberedFolders[mode].hasHandle = false;
    rememberedIdbError = (e && e.message) ? e.message : String(e);
    updateRememberedUI();
    logLine("注意：無法把" + modeLabel(mode) +
      "資料夾授權存入 IndexedDB（" + rememberedIdbError +
      "），只記住名稱「" + rememberedFolders[mode].name +
      "」；下次開啟需手動選資料夾。", "fail");
    return false;
  });
}
function loadRememberedFolders(){
  rememberedMetaFromLS();
  updateRememberedUI();
  updateTopbar();
  return Promise.all(["personal", "salon", "group"].map(function(mode){
    return idbRememberedOp(mode, "get").then(function(handle){
      if(handle){
        rememberedHandles[mode] = handle;
        rememberedFolders[mode].hasHandle = true;
        if(handle.name) rememberedFolders[mode].name = handle.name;
      } else {
        rememberedFolders[mode].hasHandle = false;
      }
    }).catch(function(e){
      rememberedFolders[mode].hasHandle = false;
      rememberedIdbError = (e && e.message) ? e.message : String(e);
    });
  })).then(function(){
    persistRememberedMeta();
    updateRememberedUI();
    updateTopbar();
  });
}
function reopenRememberedFolder(mode){
  if(state.running) return;
  if(modeFolderLoaded(mode)){
    if(mode !== state.mode) switchToModeSession(mode);
    return;
  }
  var info = rememberedFolders[mode];
  var handle = rememberedHandles[mode];
  if(!handle){
    showBanner(info.name
      ? "記得上次的" + modeLabel(mode) + "資料夾是「" + info.name +
        "」，但瀏覽器沒有保存它的授權" +
        (rememberedIdbError ? "（" + rememberedIdbError + "）" : "") +
        "，無法一鍵開啟。請按上方「" + modeLabel(mode) +
        "選資料夾」手動選一次，選完會重新記住，下次就能一鍵開啟。"
      : "尚未記住" + modeLabel(mode) + "資料夾。請先按上方「" +
        modeLabel(mode) + "選資料夾」選一次，之後程式會記住，下次點同一顆按鈕就能一鍵切回。",
      "warn");
    return;
  }
  (async function(){
    try{
      /* 授權必須由使用者點擊觸發：按一下「重新開啟」後在此請求 */
      if(handle.requestPermission){
        var perm = await handle.requestPermission({mode:"readwrite"});
        if(perm !== "granted"){
          rememberedReopenFailed[mode] = true;
          showBanner("沒有取得資料夾「" + info.name +
            "」的讀寫授權，無法一鍵開啟。再按一次「" + modeLabel(mode) +
            "選資料夾」可手動重選資料夾。", "err");
          updateTopbar();
          return;
        }
      }
      if(mode !== state.mode){
        sessions[state.mode] = captureSession();
        resetActiveSession(mode);
      }
      await loadFolderIntoSession(handle, mode, {
        allowPrompt:true,
        bannerPrefix:"已切回上次的" + modeLabel(mode) +
          "資料夾「" + info.name + "」。"
      });
      rememberedReopenFailed[mode] = false;
    }catch(e){
      rememberedReopenFailed[mode] = true;
      showBanner("重新開啟上次資料夾「" + info.name + "」失敗：" +
        (e && e.message ? e.message : e) +
        "。資料夾可能已被移動、改名或刪除，請按「" + modeLabel(mode) +
        "選資料夾」手動選擇，選完會重新記住。", "err");
    }
  })();
}

function pickFolderForMode(targetMode){
  if(state.running) return;
  /* 已載入另一模式的資料夾：直接切回接著做，不重選、不覆蓋進度 */
  if(targetMode !== state.mode && sessions[targetMode] &&
     sessions[targetMode].fields.dirHandle){
    switchToModeSession(targetMode);
    return;
  }
  /* 尚未載入、但記住了上次授權：點按鈕一鍵切回／開啟上次資料夾，
     不跳選資料夾視窗；已載入的目前模式再點一次才是重選（走下方 picker）。
     一鍵開啟失敗過就不再自動重試，改跳手動選資料夾，避免卡住。 */
  if(!modeFolderLoaded(targetMode) && rememberedHandles[targetMode] &&
     !rememberedReopenFailed[targetMode]){
    reopenRememberedFolder(targetMode);
    return;
  }
  if(!folderPickerSupported){
    showBanner("手機不能整理照片，請改用 Windows 11 的 Edge 或 Chrome 開啟本頁。", "err");
    return;
  }
  (async function(){
    var handle;
    try{
      handle = await window.showDirectoryPicker({mode:"readwrite"});
    }catch(e){
      if(e && e.name === "AbortError") return;
      showBanner("選擇資料夾失敗：" + (e && e.message ? e.message : e), "err");
      return;
    }
    try{
      if(handle.queryPermission && handle.requestPermission){
        var perm = await handle.queryPermission({mode:"readwrite"});
        if(perm !== "granted") perm = await handle.requestPermission({mode:"readwrite"});
        if(perm !== "granted"){
          showBanner("沒有取得資料夾讀寫權限，無法讀寫照片。請重新選擇並允許存取。", "err");
          return;
        }
      }
      /* 切到另一模式選新資料夾：先保存目前模式的資料夾與進度，互不覆蓋 */
      if(targetMode !== state.mode){
        sessions[state.mode] = captureSession();
        resetActiveSession(targetMode);
      }
      await loadFolderIntoSession(handle, targetMode, {allowPrompt:true});
    }catch(e){
      showBanner("讀取資料夾失敗：" + (e && e.message ? e.message : e), "err");
    }
  })();
}

/* ---------------- dialog top layer ----------------
   說明/確認/lightbox 一律 showModal 進 top layer（sticky 工具列不可能蓋住）；
   若 dialog 已用非 modal 方式開著，先關掉再 showModal。
   同時以 inline !important 明確置中定位，避免舊 CSS 快取或
   inset/margin:auto/fit-content 組合讓長內容上緣跑到 sticky 列底下。 */
function showDialogModal(dlg){
  if(!dlg) return false;
  if(dlg.parentNode !== document.body) document.body.appendChild(dlg);
  else document.body.appendChild(dlg); /* 移到 body 最後，fallback 時也在最上 */
  var st = dlg.style;
  st.setProperty("position", "fixed", "important");
  st.setProperty("top", "50%", "important");
  st.setProperty("left", "50%", "important");
  st.setProperty("right", "auto", "important");
  st.setProperty("bottom", "auto", "important");
  st.setProperty("transform", "translate(-50%,-50%)", "important");
  st.setProperty("margin", "0", "important");
  st.setProperty("z-index", "2147483647", "important");
  if(dlg.open){
    try{ dlg.close(); }catch(e){ dlg.removeAttribute("open"); }
  }
  try{
    if(typeof dlg.showModal === "function"){ dlg.showModal(); return true; }
    throw new Error("showModal not supported");
  }catch(e){
    dlg.setAttribute("open", "");
    return false;
  }
}
function closeDialog(dlg){
  if(!dlg) return;
  if(typeof dlg.close === "function" && dlg.open) dlg.close();
  else dlg.removeAttribute("open");
}

/* ---------------- confirm dialog ---------------- */
var confirmResolve = null;
function askConfirm(title, bodyHTML, okText, cancelText){
  return new Promise(function(resolve){
    confirmResolve = resolve;
    $("confirmTitle").textContent = title;
    $("confirmBody").innerHTML = bodyHTML;
    $("confirmOk").textContent = okText || "確認執行";
    $("confirmCancel").textContent = cancelText || "取消";
    showDialogModal($("confirmDialog"));
  });
}
function closeConfirm(result){
  closeDialog($("confirmDialog"));
  if(confirmResolve){ var r = confirmResolve; confirmResolve = null; r(result); }
}

/* ---------------- file operations ---------------- */
function logLine(msg, cls){
  var box = $("logBox");
  box.classList.add("show");
  var div = document.createElement("div");
  if(cls) div.className = cls;
  div.textContent = msg;
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
}
function setProgress(done, total, label){
  $("progressArea").hidden = false;
  $("progressBar").max = Math.max(total, 1);
  $("progressBar").value = done;
  $("progressText").textContent = label + "（" + done + " / " + total + "）";
}
async function ensurePermission(handle){
  if(handle.queryPermission && handle.requestPermission){
    var perm = await handle.queryPermission({mode:"readwrite"});
    if(perm !== "granted") perm = await handle.requestPermission({mode:"readwrite"});
    if(perm !== "granted") throw new Error("沒有資料夾讀寫權限");
  }
}
async function nameExists(dirHandle, name){
  try{ await dirHandle.getFileHandle(name); return true; }
  catch(e){ return false; }
}
async function uniqueName(dirHandle, wanted, used){
  if(!(wanted in used) && !(await nameExists(dirHandle, wanted))){
    used[wanted] = true; return wanted;
  }
  var dot = wanted.lastIndexOf(".");
  var base = dot > 0 ? wanted.slice(0, dot) : wanted;
  var ext = dot > 0 ? wanted.slice(dot) : "";
  for(var n = 2; ; n++){
    var cand = base + "(" + n + ")" + ext;
    if(!(cand in used) && !(await nameExists(dirHandle, cand))){
      used[cand] = true; return cand;
    }
  }
}
async function writeFile(dirHandle, name, file){
  var fh = await dirHandle.getFileHandle(name, {create:true});
  var writable = await fh.createWritable();
  try{
    await writable.write(file);
    await writable.close();
  }catch(e){
    try{ await writable.abort(); }catch(ignore){}
    throw e;
  }
  var written = await fh.getFile();
  if(written.size !== file.size){
    throw new Error("寫入後大小不一致（來源 " + file.size + "，目的地 " + written.size + "）");
  }
}

/* 只允許單一相對名稱（狀態檔照片路徑與目錄名稱驗證用） */
function validateRelativeName(name){
  /* 只允許單一相對名稱：不得含路徑分隔、../、絕對路徑或磁碟機代號 */
  if(typeof name !== "string" || !name.trim()) return false;
  if(name !== name.trim()) return false;
  if(name === "." || name === "..") return false;
  if(/[\/\\]/.test(name)) return false;
  if(/^[a-zA-Z]:/.test(name)) return false;
  if(name.indexOf("\0") >= 0) return false;
  return true;
}
/* ---------------- portrait output / album move ---------------- */
function downloadBlobFile(filename, text, type){
  var blob = new Blob([text], {type:type});
  var url = URL.createObjectURL(blob);
  var a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(function(){ URL.revokeObjectURL(url); }, 2000);
}
function downloadTextFile(filename, text){
  downloadBlobFile(filename, "\uFEFF" + text, "text/plain;charset=utf-8");
}
function downloadRecord(mode){
  if(!modeLoadedFields(mode)) return;
  var text = withModeFields(mode, function(){ return buildRecordText(); });
  downloadTextFile(recordFileFor(mode), text);
  showBanner("已下載" + modeLabel(mode) + "選擇紀錄「" + recordFileFor(mode) +
    "」（依座號排序，未選定者標「未選」）。", "info");
}
async function copyRecord(mode){
  if(!modeLoadedFields(mode)) return;
  var text = withModeFields(mode, function(){ return buildRecordText(); });
  try{
    await navigator.clipboard.writeText(text);
    showBanner(modeLabel(mode) + "選擇紀錄已複製到剪貼簿。", "info");
  }catch(e){
    setDrawer(true);
    var preview = $("recordPreview" + modeCap(mode));
    if(preview){ preview.focus(); preview.select(); }
    showBanner("瀏覽器不允許自動複製，已選取" + modeLabel(mode) +
      "紀錄預覽內容，請按 Ctrl+C 複製。", "warn");
  }
}

async function copyFilenames(mode){
  if(!isPersonalMode(mode) || !modeLoadedFields(mode)) return;
  var data = withModeFields(mode, function(){
    var segs = computeSegments();
    return {text:buildFilenameListText(segs), total:segs.length,
            picked:pickedSegmentCount(segs)};
  });
  var cap = modeCap(mode), label = modeLabel(mode);
  var fallback = $("filenameFallback" + cap);
  var box = $("filenameListText" + cap);
  if(box) box.value = data.text;
  try{
    if(!navigator.clipboard || !navigator.clipboard.writeText){
      throw new Error("clipboard unavailable");
    }
    await navigator.clipboard.writeText(data.text);
    if(fallback) fallback.hidden = true;
    showBanner("已複製" + label + "全班檔名到剪貼簿：依座號共 " + data.total +
      " 行（已選定 " + data.picked + " 人，未選定保留空行），純檔名、不含座號姓名與副檔名。", "info");
  }catch(e){
    /* 剪貼簿不可用：顯示該模式紀錄框裡可全選複製的文字框備援 */
    if(fallback) fallback.hidden = false;
    setDrawer(true);
    if(box){ box.focus(); box.select(); }
    showBanner("瀏覽器不允許自動複製，已在「選項 → " + label +
      "選擇紀錄與複製檔名」顯示全班檔名清單並全選，請按 Ctrl+C 複製（依座號 " +
      data.total + " 行，未選定保留空行，純檔名不含副檔名）。", "warn");
  }
}

async function outputPortrait(){
  if(state.running || !state.photos.length) return;
  if(!state.dirHandle){
    showBanner("請先按上方「" + modeLabel(state.mode) + "選資料夾」載入照片。", "err");
    return;
  }
  normalizePersonalPicks();
  var label = modeLabel(state.mode); /* 證件照或沙龍照 */
  var segs = sortedSegments(computeSegments());
  var pickedSegs = segs.filter(function(seg){ return !!segPickPhoto(seg); });
  var unpickedSegs = segs.filter(function(seg){ return !segPickPhoto(seg); });
  if(!pickedSegs.length){
    showBanner("還沒有任何學生選定" + label + "。點座號進入選片，按「選定這張」後再輸出。", "warn");
    return;
  }
  var dir = portraitDir();
  var examples = pickedSegs.slice(0, 3).map(function(seg){
    var pick = segPickPhoto(seg);
    return "<tr><td>" + pad2(seg.number) + (seg.name ? " " + esc(seg.name) : "") +
      "</td><td>" + esc(pick.name) + "</td><td>" +
      esc(portraitFileNameFor(seg.number, pick)) + "</td></tr>";
  }).join("");
  var body =
    "<p>已選定 <b>" + pickedSegs.length + "／" + segs.length + " 人</b>。" +
    (unpickedSegs.length
      ? "尚未選定的座號：" + unpickedSegs.map(function(seg){
          return pad2(seg.number) + (seg.name ? " " + esc(seg.name) : "");
        }).join("、") + "。<b>可只輸出已選定的，或取消回去補選。</b>"
      : "全部都已選定。") + "</p>" +
    "<p>將在來源資料夾「" + esc(state.dirName) + "」自動建立目錄「<b>" + esc(dir) +
    "</b>」，" +
    (state.sourceKind === "seatDirs"
      ? "把每位已選定的照片從各座號目錄（01、02…）<b>複製</b>進去"
      : "把每位已選定的照片<b>複製</b>進去") +
    "（原檔不刪除），更名為「班級前置詞＋座號＋姓名」：</p>" +
    "<table><tr><th>座號</th><th>選定原檔名</th><th>輸出檔名</th></tr>" + examples + "</table>" +
    "<p>選擇紀錄「<b>" + esc(recordFile()) + "</b>」會一併存進「" + esc(dir) +
    "」目錄，依座號排序，未選定者標「未選」：</p>" +
    '<pre class="record">' + esc(buildRecordText(segs)) + "</pre>" +
    "<p>姓名空白時檔名只用前置詞＋座號；前置詞、姓名裡的空白會自動移除，更名後的檔名不含空白；同名衝突自動加(2)，不覆寫。需要純檔名清單時，可按畫面最下方「輸出選定" + label + "」左邊的「複製全班檔名」（依座號一行一個、不含副檔名，未選定保留空行）。</p>" +
    (state.portraitOutputOnce
      ? '<div class="warnbox">已經輸出過一次' + label + '，再輸出會再複製一份（同名自動改名，不覆寫）。</div>'
      : "");
  var ok = await askConfirm("輸出選定" + label, body,
    unpickedSegs.length ? "只輸出已選定的 " + pickedSegs.length + " 人" : "確認輸出");
  if(!ok) return;

  state.running = true;
  updateButtons();
  $("logBox").innerHTML = "";
  logLine("開始輸出選定" + label + "：" + pickedSegs.length + " 人 → 目錄「" + dir + "」。");
  var entries = [];
  var used = {};
  var done = 0, okCount = 0, failCount = 0;
  var total = pickedSegs.length + 1; /* + 選擇紀錄檔 */
  try{
    await ensurePermission(state.dirHandle);
    var destHandle = await state.dirHandle.getDirectoryHandle(sanitizeName(dir), {create:true});
    for(var i = 0; i < pickedSegs.length; i++){
      var seg = pickedSegs[i];
      var photo = segPickPhoto(seg);
      done++;
      setProgress(done - 1, total, "複製中：" + pad2(seg.number) + " 號 " + photo.name);
      try{
        var file = photo.handle ? await photo.handle.getFile() : photo.file;
        var targetName = await uniqueName(destHandle, portraitFileNameFor(seg.number, photo), used);
        await writeFile(destHandle, targetName, file);
        entries.push({kind:"portrait", seat:seg.number, studentName:seg.name || "",
                      sourceName:photo.name, sourceDir:photo.sourceDir || null,
                      destDir:dir, destName:targetName, status:"ok"});
        okCount++;
        logLine("成功：" + pad2(seg.number) + (seg.name ? " " + seg.name : "") + "：" +
          photo.name + " → " + dir + "/" + targetName, "ok");
      }catch(e){
        failCount++;
        entries.push({kind:"portrait", seat:seg.number, studentName:seg.name || "",
                      sourceName:photo.name, sourceDir:photo.sourceDir || null,
                      destDir:dir, destName:null, status:"failed",
                      error:String(e && e.message ? e.message : e)});
        logLine("失敗：" + pad2(seg.number) + " 號 " + photo.name +
          "（" + (e && e.message ? e.message : e) + "）", "fail");
      }
      setProgress(done, total, "輸出中");
    }
    done++;
    setProgress(done - 1, total, "寫入選擇紀錄");
    try{
      var recordName = await uniqueName(destHandle, recordFile(), used);
      var recordBlob = new Blob(["\uFEFF" + buildRecordText(segs)],
        {type:"text/plain;charset=utf-8"});
      await writeFile(destHandle, recordName, recordBlob);
      entries.push({kind:"record", sourceName:recordFile(), destDir:dir,
                    destName:recordName, status:"ok"});
      logLine("成功：選擇紀錄 → " + dir + "/" + recordName, "ok");
    }catch(e){
      failCount++;
      entries.push({kind:"record", sourceName:recordFile(), destDir:dir,
                    destName:null, status:"failed",
                    error:String(e && e.message ? e.message : e)});
      logLine("失敗：選擇紀錄寫入失敗（" + (e && e.message ? e.message : e) +
        "）。可用選項裡的「下載選擇紀錄 txt」取得同一份紀錄。", "fail");
    }
    setProgress(done, total, "輸出中");
  }catch(e){
    logLine("輸出中斷：" + (e && e.message ? e.message : e), "fail");
    showBanner("輸出選定" + label + "中斷：" + (e && e.message ? e.message : e), "err");
  }
  if(okCount > 0) state.portraitOutputOnce = true;
  state.running = false;
  setProgress(total, total, "輸出完成");
  logLine("輸出完成：成功 " + okCount + " 人，失敗 " + failCount + " 項。");
  showBanner("選定" + label + "輸出完成：成功 " + okCount + " 人，失敗 " + failCount +
    " 項，檔案在「" + dir + "」目錄。", failCount ? "warn" : "info");
  render();
}

async function moveToAlbum(){
  if(state.running || !state.photos.length) return;
  if(!state.dirHandle){
    showBanner("請先按上方「" + modeLabel(state.mode) + "選資料夾」載入照片。", "err");
    return;
  }
  pruneAlbumPicks();
  var selected = albumSelectedPhotos();
  if(!selected.length){
    showBanner("還沒有照片選入定案。請在組別畫面或右側已分配區按「選入定案」挑照片。", "warn");
    return;
  }
  var dir = albumDir();
  var counts = albumCounts();
  var rows = "";
  for(var g = 1; g <= groupCount(); g++){
    if(counts[g]) rows += "<tr><td>第" + g + "組</td><td>" + counts[g] + " 張</td></tr>";
  }
  var body =
    "<p>將把選入定案的 <b>" + selected.length + " 張</b>照片<b>移動</b>到來源資料夾「" +
    esc(state.dirName) + "」裡的「<b>" + esc(dir) + "</b>」目錄（自動建立，用原檔名；同名衝突自動改名，不覆寫）：</p>" +
    "<table><tr><th>組別</th><th>選入定案</th></tr>" + rows +
    "<tr><td><b>總計</b></td><td><b>" + selected.length + " 張</b></td></tr></table>" +
    "<p>移動成功後照片會從組別畫面與已分配區消失，不會重複處理；未選入定案的已分配照片不受影響。</p>" +
    '<div class="warnbox">注意：這是移動不是複製，原檔會離開來源資料夾。移入後可按下方「<b>搬回上次搬移</b>」把這一批搬回原資料夾並回到原組別（只記上次一批，下一批搬移會取代紀錄）。請確認選入的照片正確再移動。</div>';
  var ok = await askConfirm("搬移選定生活照", body, "確認移動 " + selected.length + " 張");
  if(!ok) return;

  state.running = true;
  updateButtons();
  $("logBox").innerHTML = "";
  logLine("開始搬移選定生活照：" + selected.length + " 張 → 目錄「" + dir + "」。");
  var entries = [];
  var used = {};
  var done = 0, okCount = 0, failCount = 0;
  var total = selected.length;
  var movedOkIds = {};
  try{
    await ensurePermission(state.dirHandle);
    var destHandle = await state.dirHandle.getDirectoryHandle(sanitizeName(dir), {create:true});
    for(var i = 0; i < selected.length; i++){
      var photo = selected[i];
      var group = state.assignments[photo.id] ? state.assignments[photo.id].group : null;
      done++;
      setProgress(done - 1, total, "移動中：" + photo.name);
      try{
        var file = photo.handle ? await photo.handle.getFile() : photo.file;
        var targetName = await uniqueName(destHandle, photo.name, used);
        await writeFile(destHandle, targetName, file);
        var entry = {kind:"album", group:group, sourceName:photo.name,
                     sourceDir:photo.sourceDir || null,
                     destDir:dir, destName:targetName, status:"ok",
                     size:photo.size, lastModified:photo.lastModified};
        try{
          await (photo.parentHandle || state.dirHandle).removeEntry(photo.name);
          movedOkIds[photo.id] = true;
          okCount++;
          logLine("成功：第" + group + "組 " + photo.name + " → " + dir + "/" + targetName, "ok");
        }catch(delErr){
          entry.status = "copied-source-remains";
          entry.error = "已複製到定案，但刪除來源原檔失敗：" + (delErr.message || delErr);
          failCount++;
          logLine("注意：" + photo.name + " 已複製到「" + dir +
            "」，但來源原檔刪除失敗，照片保留在原組別，請手動確認。", "fail");
        }
        entries.push(entry);
      }catch(e){
        failCount++;
        entries.push({kind:"album", group:group, sourceName:photo.name,
                      sourceDir:photo.sourceDir || null,
                      destDir:dir, destName:null, status:"failed",
                      error:String(e && e.message ? e.message : e)});
        logLine("失敗：" + photo.name + "（" + (e && e.message ? e.message : e) +
          "），保留在原組別。", "fail");
      }
      setProgress(done, total, "移動中");
    }
  }catch(e){
    logLine("搬移選定生活照中斷：" + (e && e.message ? e.message : e), "fail");
    showBanner("搬移選定生活照中斷：" + (e && e.message ? e.message : e), "err");
  }
  /* 移動成功的照片離開已分配區，避免重複處理 */
  Object.keys(movedOkIds).forEach(function(id){
    delete state.assignments[id];
    delete state.albumPicks[id];
    delete state.picks[Object.keys(state.picks).filter(function(k){
      return state.picks[k] === id;
    })[0]];
    state.albumMovedIds[id] = true;
  });
  if(Object.keys(movedOkIds).length){
    state.groupStatus = "已將 " + okCount + " 張移到「" + dir +
      "」目錄。可按下方「搬回上次搬移」搬回這一批。";
    /* 只記上次一批：成功搬移的檔名、定案目錄與時間寫入狀態，
       隨自動保存進狀態檔，關閉重開重新選同一資料夾可回復搬回 */
    state.lastAlbumMove = {
      dirName: sanitizeName(dir),
      movedAt: new Date().toISOString(),
      files: entries.filter(function(e){ return e.status === "ok"; })
        .map(function(e){
          return {sourceName:e.sourceName, destName:e.destName,
                  sourceDir:e.sourceDir || null, group:e.group || null,
                  size:e.size || 0, lastModified:e.lastModified || 0};
        })
    };
  }
  state.running = false;
  setProgress(total, total, "移動完成");
  logLine("搬移選定生活照完成：成功 " + okCount + " 張，失敗 " + failCount + " 張。");
  showBanner("搬移選定生活照完成：成功 " + okCount + " 張，失敗 " + failCount +
    " 張，照片在「" + dir + "」目錄。" +
    (okCount ? "已移入照片的定案勾選已自動取消，選項裡「取消全部定案勾選」" +
      "若無其他勾選會停用並寫明原因；如需返回，按下方「搬回上次搬移（" +
      okCount + " 張）」可把這一批搬回原資料夾並回到原組別。" : ""),
    failCount ? "warn" : "info");
  render();
  if(okCount) await saveStateNow(false); /* 搬回紀錄立刻寫入狀態檔，不等自動保存延遲 */
}

/* ---------------- 搬回上次搬移（只記上次一批） ---------------- */
function insertReturnedPhotos(newPhotos){
  /* 搬回的照片（重開後不在清單裡）依檔名順序插回，並把以 index 為鍵的
     切分／選定／錨點對應到新位置，不打亂既有進度 */
  if(!newPhotos.length) return;
  var oldPhotos = state.photos.slice();
  var combined = oldPhotos.concat(newPhotos);
  combined.sort(function(a, b){
    var da = a.sourceDir ? parseInt(a.sourceDir, 10) || 0 : 0;
    var db = b.sourceDir ? parseInt(b.sourceDir, 10) || 0 : 0;
    if(da !== db) return da - db;
    return naturalCompare(a.name, b.name);
  });
  var newIndexOfOld = oldPhotos.map(function(ph){ return combined.indexOf(ph); });
  function remapIndexKeys(obj){
    var out = {};
    Object.keys(obj || {}).forEach(function(k){
      var ni = newIndexOfOld[parseInt(k, 10)];
      out[ni != null && ni >= 0 ? ni : k] = obj[k];
    });
    return out;
  }
  state.splits = remapIndexKeys(state.splits);
  state.overrides = remapIndexKeys(state.overrides);
  state.picks = remapIndexKeys(state.picks);
  Object.keys(state.photoSeg || {}).forEach(function(id){
    var ni = newIndexOfOld[state.photoSeg[id]];
    if(ni != null && ni >= 0) state.photoSeg[id] = ni;
  });
  if(state.currentSeatFrom != null &&
     newIndexOfOld[state.currentSeatFrom] != null){
    state.currentSeatFrom = newIndexOfOld[state.currentSeatFrom];
  }
  if(state.seatViewIdx != null && newIndexOfOld[state.seatViewIdx] != null){
    state.seatViewIdx = newIndexOfOld[state.seatViewIdx];
  }
  if(state.lastPoolAnchor != null &&
     newIndexOfOld[state.lastPoolAnchor] != null){
    state.lastPoolAnchor = newIndexOfOld[state.lastPoolAnchor];
  }
  state.photos = combined;
}
async function returnLastAlbumMove(){
  if(state.running || state.mode !== "group") return;
  var rec = state.lastAlbumMove;
  if(!rec || !rec.files || !rec.files.length){
    showBanner("目前沒有可搬回的搬移紀錄。「搬移選定生活照」成功後，" +
      "下方「搬回上次搬移」會顯示可搬回的張數（只記上次一批）。", "warn");
    render();
    return;
  }
  if(!state.dirHandle){
    showBanner("請先按上方「生活照分組選資料夾」載入原資料夾，再搬回。", "err");
    return;
  }
  var names = rec.files.map(function(f){ return f.sourceName; });
  var nameList = names.slice(0, 50).join("、") +
    (names.length > 50 ? "…等共 " + names.length + " 張" : "");
  var body =
    "<p>將把上次搬移（" + esc(fmtTime(Date.parse(rec.movedAt))) + "）的 <b>" +
    rec.files.length + " 張</b>照片，從定案目錄「<b>" + esc(rec.dirName) +
    "</b>」搬回原資料夾「<b>" + esc(state.dirName) + "</b>」：</p>" +
    "<p>" + esc(nameList) + "</p>" +
    "<p>搬回後照片回到原組別重新顯示（定案勾選不自動恢復）；" +
    "全部搬回後搬回紀錄清除。</p>" +
    '<div class="warnbox">原資料夾已有同名檔案時，該張<b>跳過不覆蓋</b>、' +
    "留在定案目錄，紀錄保留，處理同名檔案後可再按一次搬回。</div>";
  var ok = await askConfirm("搬回上次搬移", body,
    "確認搬回 " + rec.files.length + " 張");
  if(!ok) return;

  state.running = true;
  updateButtons();
  $("logBox").innerHTML = "";
  logLine("開始搬回上次搬移：" + rec.files.length + " 張 ← 目錄「" +
    rec.dirName + "」。");
  var remaining = [], returned = [], skipped = [], failed = [], warnings = [];
  var total = rec.files.length, done = 0;
  try{
    await ensurePermission(state.dirHandle);
    var albumHandle;
    try{
      albumHandle = await state.dirHandle.getDirectoryHandle(rec.dirName);
    }catch(e){
      throw new Error("找不到定案目錄「" + rec.dirName +
        "」（可能已被改名或刪除），紀錄保留，未搬回任何照片。");
    }
    for(var i = 0; i < rec.files.length; i++){
      var f = rec.files[i];
      done++;
      setProgress(done - 1, total, "搬回中：" + f.sourceName);
      try{
        var sourceParent = f.sourceDir
          ? await state.dirHandle.getDirectoryHandle(f.sourceDir)
          : state.dirHandle;
        if(await nameExists(sourceParent, f.sourceName)){
          skipped.push(f.sourceName);
          remaining.push(f);
          logLine("跳過（原資料夾已有同名檔案，不覆蓋）：" + f.sourceName +
            "，留在「" + rec.dirName + "」目錄。", "fail");
          setProgress(done, total, "搬回中");
          continue;
        }
        var destHandle = await albumHandle.getFileHandle(f.destName);
        var file = await destHandle.getFile();
        await writeFile(sourceParent, f.sourceName, file);
        var newHandle = await sourceParent.getFileHandle(f.sourceName);
        var newFile = await newHandle.getFile();
        try{
          await albumHandle.removeEntry(f.destName);
        }catch(delErr){
          warnings.push(f.sourceName + " 已搬回，但定案目錄裡的副本刪除失敗（" +
            (delErr.message || delErr) + "），請手動確認。");
          logLine("注意：" + f.sourceName + " 已搬回原資料夾，但「" +
            rec.dirName + "」裡的副本刪除失敗，請手動確認。", "fail");
        }
        returned.push({rec:f, handle:newHandle, file:newFile,
                       parentHandle:sourceParent});
        logLine("成功搬回：" + rec.dirName + "/" + f.destName + " → " +
          f.sourceName + (f.group ? "（回到第" + f.group + "組）" : ""), "ok");
      }catch(e){
        failed.push(f.sourceName + "（" + (e && e.message ? e.message : e) + "）");
        remaining.push(f);
        logLine("搬回失敗：" + f.sourceName + "（" +
          (e && e.message ? e.message : e) + "），留在「" + rec.dirName +
          "」目錄，紀錄保留。", "fail");
      }
      setProgress(done, total, "搬回中");
    }
  }catch(e){
    remaining = rec.files.slice();
    failed.push(e && e.message ? e.message : String(e));
    logLine("搬回上次搬移中斷：" + (e && e.message ? e.message : e), "fail");
  }
  /* 搬回的照片重新顯示：同一次開啟時照片物件還在（標已移入），更新它；
     重開後照片不在清單裡，建立新物件依檔名順序插回 */
  var newPhotos = [];
  returned.forEach(function(r){
    var f = r.rec;
    var photo = null;
    state.photos.forEach(function(ph){
      if(ph.name === f.sourceName &&
         (ph.sourceDir || null) === (f.sourceDir || null) &&
         (!photo || state.albumMovedIds[ph.id])) photo = ph;
    });
    if(photo){
      if(photo.url) URL.revokeObjectURL(photo.url);
      photo.handle = r.handle;
      photo.file = r.file;
      photo.size = r.file.size;
      photo.lastModified = r.file.lastModified;
      photo.parentHandle = r.parentHandle;
      photo.url = URL.createObjectURL(r.file);
    }else{
      var baseId = "returned:" + (f.sourceDir ? f.sourceDir + "/" : "") +
        f.sourceName;
      var uid = baseId, suffix = 2;
      var usedIds = {};
      state.photos.forEach(function(ph){ usedIds[ph.id] = true; });
      newPhotos.forEach(function(ph){ usedIds[ph.id] = true; });
      while(usedIds[uid]){ uid = baseId + "#" + suffix; suffix++; }
      photo = {id:uid, name:f.sourceName, file:r.file, handle:r.handle,
               lastModified:r.file.lastModified, size:r.file.size,
               sourceDir:f.sourceDir || null, parentHandle:r.parentHandle,
               url:URL.createObjectURL(r.file)};
      newPhotos.push(photo);
    }
    delete state.albumMovedIds[photo.id];
    delete state.albumPicks[photo.id];
    if(f.group && f.group >= 1 && f.group <= 50){
      if(f.group > state.groupCountVal){
        state.groupCountVal = f.group;
        $("groupCount").value = f.group;
      }
      state.assignments[photo.id] = {group:f.group};
    }else{
      delete state.assignments[photo.id];
    }
  });
  insertReturnedPhotos(newPhotos);
  state.lastAlbumMove = remaining.length
    ? {dirName:rec.dirName, movedAt:rec.movedAt, files:remaining}
    : null;
  state.running = false;
  setProgress(total, total, "搬回完成");
  var summary = "搬回上次搬移完成：成功 " + returned.length + " 張" +
    (skipped.length ? "，同名跳過 " + skipped.length + " 張（" +
      skipped.join("、") + "，留在「" + rec.dirName + "」目錄）" : "") +
    (failed.length ? "，失敗 " + failed.length + " 項（" +
      failed.join("；") + "）" : "") +
    (warnings.length ? "。" + warnings.join("") : "") +
    (remaining.length
      ? "。未搬回的 " + remaining.length +
        " 張紀錄保留，處理後可再按「搬回上次搬移」。"
      : "。照片已回到原組別，搬回紀錄已清除。");
  state.groupStatus = summary;
  logLine(summary, (skipped.length || failed.length) ? "fail" : "ok");
  showBanner(summary, (skipped.length || failed.length) ? "warn" : "info");
  render();
  await saveStateNow(false); /* 搬回結果與紀錄清除立刻寫入狀態檔 */
}

/* ---------------- lightbox ---------------- */
var lbIndex = 0;
var lbList = []; /* 目前可切換的照片 index 清單（座號選片時只含該座號） */
function openLightbox(idx, list){
  lbIndex = idx;
  lbList = (list && list.length)
    ? list.slice()
    : state.photos.map(function(p, i){ return i; });
  if(lbList.indexOf(lbIndex) < 0) lbList = [lbIndex];
  showLightbox();
  var dlg = $("lightbox");
  if(dlg.open && dlg.__modalTop) return; /* 已在 top layer 時只換圖 */
  dlg.__modalTop = showDialogModal(dlg);
}
/* 分組照放大清單：已分配只含同一組、未分配只含未分配，
   上一張／下一張不會跳到別組（跟證件照只在同一座號切換一樣） */
function groupLightboxList(idx){
  var photo = state.photos[idx];
  if(!photo) return [idx];
  var a = state.assignments[photo.id];
  var list = [];
  state.photos.forEach(function(ph, i){
    var pa = state.assignments[ph.id];
    if(a ? (pa && pa.group === a.group)
         : (!pa && !state.albumMovedIds[ph.id])) list.push(i);
  });
  return list.length ? list : [idx];
}
function openGroupLightbox(idx){
  openLightbox(idx, groupLightboxList(idx));
}
function lbStep(dir){
  var pos = lbList.indexOf(lbIndex);
  var next = pos + dir;
  if(pos < 0 || next < 0 || next >= lbList.length) return;
  lbIndex = lbList[next];
  showLightbox();
}
function closeLightbox(){
  var dlg = $("lightbox");
  if(dlg) dlg.__modalTop = false;
  closeDialog(dlg);
}
function updateSeatViewingHighlight(){
  document.querySelectorAll("[data-seat-card]").forEach(function(card){
    var idx = parseInt(card.getAttribute("data-seat-card"), 10);
    card.classList.toggle("viewing", idx === state.seatViewIdx);
  });
}
/* lightbox 內再放大：適應視窗(s=1) ↔ 真實大小100%（原圖 1 像素 = 1 CSS px，
   s=1/fitScale），滾輪以游標為中心縮放、拖曳平移、點照片或按鈕切換。
   HEIC 放大直接解碼原圖，100% 為原圖解析度。
   重要：點「真實大小」時畫面可能還是 960 縮圖（全圖解碼中），此時用縮圖
   naturalWidth 算出的 s 會 <1（縮圖被適應視窗放大顯示，100% 反而較小）；
   全圖換上後若不重算，4080 寬原圖只會顯示成縮圖寬（960）——比適應視窗小。
   所以記住模式意圖（mode），natural 尺寸變更（縮圖→全圖）時依模式重算：
   actual 永遠 s=1/fit（顯示寬=naturalWidth）、fit 永遠 s=1、
   manual（滾輪）保持絕對顯示倍率 s*fit 不變。 */
var lbZoom = {s:1, x:0, y:0, photoId:null, mode:"fit", natW:0, natH:0, fit:1};
function lbFitScale(stageW, stageH, natW, natH){
  if(!stageW || !stageH || !natW || !natH) return 1;
  return Math.min(stageW / natW, stageH / natH);
}
function lbStageSize(){
  var st = $("lbStage");
  return {w: st ? st.clientWidth : 0, h: st ? st.clientHeight : 0};
}
function lbNaturalSize(){
  var img = $("lbImg");
  return {w: img ? img.naturalWidth : 0, h: img ? img.naturalHeight : 0};
}
function lbClampPan(){
  var stage = lbStageSize(), nat = lbNaturalSize();
  if(!stage.w || !nat.w) { lbZoom.x = 0; lbZoom.y = 0; return; }
  var fit = lbFitScale(stage.w, stage.h, nat.w, nat.h);
  var maxX = Math.max(0, (nat.w * fit * lbZoom.s - stage.w) / 2);
  var maxY = Math.max(0, (nat.h * fit * lbZoom.s - stage.h) / 2);
  lbZoom.x = Math.max(-maxX, Math.min(maxX, lbZoom.x));
  lbZoom.y = Math.max(-maxY, Math.min(maxY, lbZoom.y));
}
function lbApplyZoom(){
  var img = $("lbImg"); if(!img) return;
  var stage = lbStageSize(), nat = lbNaturalSize();
  var fit = lbFitScale(stage.w, stage.h, nat.w, nat.h);
  if(nat.w && fit > 0){
    if(lbZoom.mode === "actual"){
      lbZoom.s = 1 / fit; /* 真實大小：顯示寬 = naturalWidth（4080 寬 > 視窗，可拖曳） */
    } else if(lbZoom.mode === "fit"){
      lbZoom.s = 1; lbZoom.x = 0; lbZoom.y = 0;
    } else if(lbZoom.natW && (nat.w !== lbZoom.natW || nat.h !== lbZoom.natH) && lbZoom.fit > 0){
      lbZoom.s = lbZoom.s * lbZoom.fit / fit; /* manual：縮圖→全圖保持絕對顯示倍率 */
    }
    lbZoom.natW = nat.w; lbZoom.natH = nat.h; lbZoom.fit = fit;
  }
  lbClampPan();
  img.style.transform = "translate(" + lbZoom.x + "px," + lbZoom.y + "px) scale(" + lbZoom.s + ")";
  img.classList.toggle("lb-zoomed", lbZoom.s > 1.01);
  var pct = Math.round(lbZoom.s * fit * 100);
  var btn = $("lbZoomBtn");
  if(btn) btn.textContent = (lbZoom.mode === "fit")
    ? "🔍 真實大小 100%" : "適應視窗（目前 " + pct + "%）";
}
function lbResetZoom(){
  lbZoom.s = 1; lbZoom.x = 0; lbZoom.y = 0;
  lbZoom.mode = "fit"; lbZoom.natW = 0; lbZoom.natH = 0; lbZoom.fit = 1;
  lbApplyZoom();
}
function lbToggleZoom(){
  var nat = lbNaturalSize();
  if(!nat.w) return;
  if(lbZoom.mode === "fit"){
    lbZoom.mode = "actual"; /* 真實大小 100%，s 由 lbApplyZoom 依目前 natural 重算 */
  } else {
    lbZoom.mode = "fit"; lbZoom.s = 1; lbZoom.x = 0; lbZoom.y = 0;
  }
  lbApplyZoom();
}
function lbWheelZoom(ev){
  var nat = lbNaturalSize();
  if(!nat.w) return;
  ev.preventDefault();
  var stage = lbStageSize();
  var rect = $("lbStage").getBoundingClientRect();
  var cx = ev.clientX - rect.left - stage.w / 2;
  var cy = ev.clientY - rect.top - stage.h / 2;
  var oldS = lbZoom.s;
  var fitW = lbFitScale(stage.w, stage.h, nat.w, nat.h);
  var actualS = fitW > 0 ? 1 / fitW : 1;
  var newS = Math.max(Math.min(0.25, actualS / 4),
    Math.min(Math.max(10, actualS * 4), oldS * Math.exp(-ev.deltaY * 0.0015)));
  /* 以游標為中心：游標下的圖點不動 */
  lbZoom.x = cx - (cx - lbZoom.x) * (newS / oldS);
  lbZoom.y = cy - (cy - lbZoom.y) * (newS / oldS);
  lbZoom.s = newS;
  lbZoom.mode = "manual";
  if(Math.abs(lbZoom.s - 1) < 0.02){ lbZoom.s = 1; lbZoom.x = 0; lbZoom.y = 0; lbZoom.mode = "fit"; }
  lbApplyZoom();
}
function showLightbox(){
  var photo = state.photos[lbIndex];
  if(!photo) return;
  var img = $("lbImg"), fb = $("lbFallback");
  if(lbZoom.photoId !== photo.id){ lbZoom.photoId = photo.id; lbResetZoom(); }
  img.onload = function(){ lbApplyZoom(); };
  img.style.display = "";
  $("lbStage").style.display = "";
  fb.style.display = "none";
  fb.textContent = isHeic(photo.name)
    ? "HEIC 解碼中或解碼失敗：仍可切分、選定與複製輸出（原檔照常複製）。"
    : "此格式瀏覽器無法預覽，但仍可切分、拖曳調整、分組、選片與複製輸出。";
  img.onerror = function(){
    if(isHeic(photo.name) && !photo.heicUrl){
      ensureHeicPreview(photo).then(function(url){
        if(state.photos[lbIndex] === photo){ img.src = url; img.style.display = ""; fb.style.display = "none"; }
      }).catch(function(){ img.style.display = "none"; fb.style.display = "flex"; $("lbStage").style.display = "none"; });
    } else { img.style.display = "none"; fb.style.display = "flex"; $("lbStage").style.display = "none"; }
  };
  img.src = photo.heicFullUrl || (isHeic(photo.name) ? photoPreviewUrl(photo) : photo.url); /* 放大看原圖，不用縮圖快取 */
  if(isHeic(photo.name) && !photo.heicFullUrl){
    ensureHeicFull(photo).then(function(url){
      if(state.photos[lbIndex] === photo){ img.src = url; img.style.display = ""; fb.style.display = "none"; }
    }).catch(function(){ /* 縮圖已顯示或 fallback 處理 */ });
  }
  img.alt = photo.name;
  var pos = lbList.indexOf(lbIndex);
  var context = "";
  if(state.mode === "group"){
    var ga = state.assignments[photo.id];
    context = ga ? "第" + ga.group + "組・" : "未分配・";
  }
  if(isPersonalMode(state.mode) && state.personalView === "seat"){
    var seg = segmentOfPhoto(lbIndex);
    if(seg) context = pad2(seg.number) + " 號" + (seg.name ? " " + seg.name : "") + "・";
    state.seatViewIdx = lbIndex;
    updateSeatViewingHighlight();
  }
  $("lbName").textContent = context + "第 " + (pos + 1) + "／" + lbList.length +
    " 張　" + photo.name;
  $("lbPrev").disabled = pos <= 0;
  $("lbNext").disabled = pos >= lbList.length - 1;
  var actionBtn = $("lbActionBtn");
  if(state.mode === "group"){
    actionBtn.style.display = "";
    if(state.assignments[photo.id]){
      actionBtn.disabled = false;
      actionBtn.classList.toggle("active", !!state.albumPicks[photo.id]);
      actionBtn.textContent = state.albumPicks[photo.id] ? "✓ 已選入定案（點此取消）" : "選入定案";
    } else {
      actionBtn.disabled = true;
      actionBtn.classList.remove("active");
      actionBtn.textContent = "未分配（先拉框分組）";
    }
  } else if(state.personalView === "seat"){
    actionBtn.style.display = "";
    actionBtn.disabled = false;
    var seg2 = segmentOfPhoto(lbIndex);
    var pick = seg2 ? segPickPhoto(seg2) : null;
    actionBtn.classList.toggle("active", !!(pick && pick.id === photo.id));
    actionBtn.textContent = (pick && pick.id === photo.id)
      ? "✓ 已選定這張（回座號清單）" : "選定這張";
  } else {
    actionBtn.style.display = "none";
  }
}
function confirmSeatPick(idx){
  var result = setPersonalPick(idx);
  if(!result) return;
  state.splitDone = true;
  state.personalView = "seats";
  state.currentSeatFrom = null;
  state.seatViewIdx = null;
  showBanner("已選定 " + pad2(result.seg.number) + " 號" +
    (result.seg.name ? " " + result.seg.name : "") + " 的" + modeLabel(state.mode) + "：" + result.photo.name +
    "。已選定 " + pickedSegmentCount(computeSegments()) + "／" +
    computeSegments().length + " 人。", "info");
  render();
  window.scrollTo(0, 0);
}

/* ---------------- drag-to-assign (group mode) ---------------- */
var drag = null;
function dragRectClient(){
  var x1 = Math.min(drag.startPageX, drag.lastPageX) - window.scrollX;
  var x2 = Math.max(drag.startPageX, drag.lastPageX) - window.scrollX;
  var y1 = Math.min(drag.startPageY, drag.lastPageY) - window.scrollY;
  var y2 = Math.max(drag.startPageY, drag.lastPageY) - window.scrollY;
  return {left:x1, right:x2, top:y1, bottom:y2};
}
function updateDragVisual(){
  if(!drag) return;
  var r = dragRectClient();
  var el = $("dragRect");
  el.style.display = drag.moved ? "block" : "none";
  /* 畫面大小縮放時，client 座標是縮放後像素，style 座標要除以縮放倍率才對齊 */
  var zf = uiScaleFactor();
  el.style.left = (r.left / zf) + "px";
  el.style.top = (r.top / zf) + "px";
  el.style.width = (Math.max(r.right - r.left, 0) / zf) + "px";
  el.style.height = (Math.max(r.bottom - r.top, 0) / zf) + "px";
  var cards = document.querySelectorAll(".pool-card");
  cards.forEach(function(card){
    var cr = card.getBoundingClientRect();
    var hit = drag.moved &&
      cr.right > r.left && cr.left < r.right && cr.bottom > r.top && cr.top < r.bottom;
    card.classList.toggle("drag-hit", !!hit);
  });
}
function dragAutoScrollLoop(){
  if(!drag) return;
  var edge = 90, step = 18;
  if(drag.lastClientY < edge) window.scrollBy(0, -step);
  else if(drag.lastClientY > window.innerHeight - edge) window.scrollBy(0, step);
  updateDragVisual();
  drag.raf = requestAnimationFrame(dragAutoScrollLoop);
}
function endDragVisual(){
  $("dragRect").style.display = "none";
  document.querySelectorAll(".pool-card.drag-hit").forEach(function(card){
    card.classList.remove("drag-hit");
  });
}
function onPoolPointerDown(ev){
  if(state.mode !== "group" || state.running) return;
  if(ev.pointerType === "mouse" && ev.button !== 0) return;
  if(ev.target.closest("[data-zoom]") || ev.target.closest("[data-assign-group-idx]")) return;
  var grid = $("poolGrid");
  if(!grid) return;
  drag = {
    pointerId: ev.pointerId,
    startPageX: ev.pageX, startPageY: ev.pageY,
    lastPageX: ev.pageX, lastPageY: ev.pageY,
    lastClientY: ev.clientY,
    moved: false,
    shiftKey: ev.shiftKey,
    raf: null
  };
  try{ grid.setPointerCapture(ev.pointerId); }catch(ignore){}
  drag.raf = requestAnimationFrame(dragAutoScrollLoop);
  ev.preventDefault();
}
function onPoolPointerMove(ev){
  if(!drag || ev.pointerId !== drag.pointerId) return;
  drag.lastPageX = ev.pageX;
  drag.lastPageY = ev.pageY;
  drag.lastClientY = ev.clientY;
  if(Math.abs(ev.pageX - drag.startPageX) > 6 ||
     Math.abs(ev.pageY - drag.startPageY) > 6){
    drag.moved = true;
  }
  updateDragVisual();
}
function onPoolPointerUp(ev){
  if(!drag || ev.pointerId !== drag.pointerId) return;
  var wasMoved = drag.moved;
  var shiftKey = drag.shiftKey || ev.shiftKey;
  var hitIdx = [];
  if(wasMoved){
    document.querySelectorAll(".pool-card.drag-hit").forEach(function(card){
      hitIdx.push(parseInt(card.getAttribute("data-pool-idx"), 10));
    });
  }
  if(drag.raf) cancelAnimationFrame(drag.raf);
  drag = null;
  endDragVisual();
  if(wasMoved){
    if(hitIdx.length){
      hitIdx.sort(function(a,b){ return a-b; });
      state.lastPoolAnchor = hitIdx[hitIdx.length - 1];
      assignPhotos(
        hitIdx.map(function(i){ return state.photos[i]; }),
        state.currentGroup,
        "拉框歸入第" + state.currentGroup + "組", true);
    } else {
      state.groupStatus = "框選範圍內沒有未分配照片。";
      showBanner("框選範圍內沒有未分配照片。", "warn");
      render();
    }
    return;
  }
  /* 單點＝直接放大（不分配，避免誤觸）；Shift＋點選＝範圍分配。
     pointer capture 會把 ev.target 改到 grid，所以用 elementFromPoint 找卡片 */
  var under = document.elementFromPoint(ev.clientX, ev.clientY);
  var card = under && under.closest ? under.closest("[data-pool-idx]") : null;
  if(!card) return;
  var idx = parseInt(card.getAttribute("data-pool-idx"), 10);
  if(shiftKey && state.lastPoolAnchor != null && state.lastPoolAnchor !== idx){
    var from = Math.min(state.lastPoolAnchor, idx);
    var to = Math.max(state.lastPoolAnchor, idx);
    var photos = [];
    for(var i = from; i <= to; i++){
      if(!state.assignments[state.photos[i].id]) photos.push(state.photos[i]);
    }
    state.lastPoolAnchor = idx;
    if(photos.length){
      assignPhotos(photos, state.currentGroup,
        "Shift 範圍歸入第" + state.currentGroup + "組", true);
    }
  } else {
    /* 單點（或沒有起點的 Shift＋點選）：記下範圍起點並直接放大，
       關閉放大後 Shift＋點最後一張即可範圍分配 */
    state.lastPoolAnchor = idx;
    openGroupLightbox(idx);
  }
}
function onPoolPointerCancel(ev){
  if(!drag || ev.pointerId !== drag.pointerId) return;
  if(drag.raf) cancelAnimationFrame(drag.raf);
  drag = null;
  endDragVisual();
}

/* ---------------- options drawer ---------------- */
function setDrawer(open){
  $("optionsDrawer").classList.toggle("open", open);
  $("optionsDrawer").setAttribute("aria-hidden", open ? "false" : "true");
  $("drawerOverlay").classList.toggle("show", open);
  $("optionsBtn").setAttribute("aria-expanded", open ? "true" : "false");
}
function drawerOpen(){ return $("optionsDrawer").classList.contains("open"); }

/* ---------------- progress autosave (folder state file) ----------------
   進度自動保存到所選資料夾的「照片整理狀態.json」（固定檔名、覆寫同一份），
   下次選同一資料夾自動回復切分與拖曳歸屬／選定／分組／定案選取／設定／畫面階段。
   設定另外存 localStorage，程式一開啟（還沒選資料夾）就先回復；
   選資料夾時設定以較新的保存時間為準合併，不用舊設定蓋掉新設定。 */
var STATE_FILE_NAME = "照片整理狀態.json";
var STATE_KIND = "photo-organizer-state";
var STATE_VERSION = 1;
var SETTINGS_LS_KEY = "photo-organizer-settings-v1";
var sessions = {personal:null, salon:null, group:null}; /* 三種模式各自的資料夾與進度，分開保留 */
var suppressAutosave = 0;
var autosaveTimer = null;
var autosaveWriting = false;
var autosaveQueued = false;
var lastSavedSnapshot = null;   /* 與狀態檔內容一致的快照；相同就不重寫 */
var saveStatusText = "進度會自動保存到所選資料夾";
var saveStatusKind = "";
var saveErrorShown = false;
var settingsSavedAt = 0;        /* 目前設定最後修改時間（ms），合併時比新舊 */
var lastSettingsSnapshot = null;
var browserStorageCleared = false; /* 清除 localStorage 後，本次開啟期間不再把設定寫回瀏覽器 */

function modeLabel(mode){
  return mode === "group" ? "生活照分組" : mode === "salon" ? "沙龍照" : "證件照";
}
function fmtClock(ts){
  var d = new Date(ts);
  function p(x){ return (x < 10 ? "0" : "") + x; }
  return p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
}
function setSaveStatus(text, kind){
  saveStatusText = text;
  saveStatusKind = kind || "";
  var el = $("saveStatus");
  if(el){ el.textContent = text; el.className = "save-status" + (kind ? " " + kind : ""); }
  var box = $("stateStatusText");
  if(box) box.textContent = text;
}
function folderSubtitle(mode, loadedName){
  /* 未載入時下方狀態列顯示的上次資料夾文字（標題下不放資料夾小字） */
  var label = modeLabel(mode);
  var btnName = mode === "group" ? "生活照分組選資料夾" : label + "選資料夾";
  if(loadedName && state.mode === mode)
    return "目前資料夾（" + label + "）：" + loadedName;
  var name = loadedName || rememberedFolders[mode].name;
  if(!name) return "尚未選擇資料夾（點上方按鈕選資料夾）";
  return "上次資料夾（" + label + "）：" + name + "，點「" + btnName + "」開啟";
}
function folderButtonTitle(mode, loadedName){
  var label = modeLabel(mode);
  if(state.mode === mode && loadedName)
    return "目前是" + label + "模式（資料夾「" + loadedName +
      "」）；再按一次跳出重選資料夾";
  var name = loadedName || rememberedFolders[mode].name;
  if(name && rememberedHandles[mode] && !loadedName &&
     !rememberedReopenFailed[mode])
    return "點此一鍵" + (state.mode === mode ? "開啟" : "切回") + label +
      "上次資料夾「" + name + "」（授權一次，進度自動回復）；開啟後再按一次可重選資料夾";
  if(name)
    return ((state.mode === mode && loadedName) ? "目前是" + label + "模式" : "切回" + label + "模式") +
      "（資料夾「" + name + "」" + (loadedName ? "，進度保留" : "") + "）；" +
      (loadedName ? "切回後再按一次可重選資料夾" : "點此選資料夾");
  return "選" + label + "的資料夾並進入" + label + "模式";
}
function updateTopbar(){
  var btns = {personal:$("pickPersonalBtn"), salon:$("pickSalonBtn"),
              group:$("pickGroupBtn")};
  if(!btns.personal || !btns.salon || !btns.group) return;
  ["personal", "salon", "group"].forEach(function(mode){
    var name = state.mode === mode ? state.dirName
      : (sessions[mode] ? sessions[mode].fields.dirName : "");
    /* 綠色（aria-pressed）只表示「目前模式且已載入資料夾」；
       初始未選資料夾時 state.mode 雖預設 personal，三顆都不亮 */
    btns[mode].setAttribute("aria-pressed",
      (state.mode === mode && state.dirHandle) ? "true" : "false");
    btns[mode].title = folderPickerSupported
      ? folderButtonTitle(mode, name)
      : "已停用：此瀏覽器不支援選資料夾讀寫，請用電腦 Win11 Edge／Chrome 開啟";
  });
  /* 標題只留主標＋副標；資料夾名稱放下方狀態列：
     已載入時狀態列摘要本就含資料夾名稱，未載入時在狀態列顯示上次資料夾 */
  if(!state.photos.length && !state.dirName){
    var bb = $("bbSummary");
    if(bb){
      var curName = sessions[state.mode] ? sessions[state.mode].fields.dirName : "";
      bb.textContent = folderSubtitle(state.mode, curName);
    }
  }
  updateRememberedUI();
}
function applyUnsupportedEnvironment(){
  if(folderPickerSupported) return;
  $("unsupportedBanner").hidden = false;
  ["pickPersonalBtn", "pickSalonBtn", "pickGroupBtn"].forEach(function(id){
    var btn = $(id);
    btn.disabled = true;
    btn.title = "已停用：此瀏覽器不支援選資料夾讀寫，請用電腦 Win11 Edge／Chrome 開啟";
    btn.setAttribute("aria-label",
      btn.textContent.replace(/\s+/g, "") +
      "（已停用：此瀏覽器不支援選資料夾讀寫）");
  });
  $("saveStatus").textContent = "選項與操作說明可開啟查看";
}

/* ---------------- settings collect / apply / localStorage ---------------- */
function inputInt(id, fallback){
  var v = parseInt($(id).value, 10);
  return (isFinite(v) && v >= 1) ? v : fallback;
}
function collectSettings(){
  return {
    thumbPersonal: state.thumbPersonal,
    thumbSalon: state.thumbSalon,
    thumbGroup: state.thumbGroup,
    zoomRatio: state.zoomRatio,
    uiScale: state.uiScale,
    zoomV2: true, /* 已看過 100%/98% 新選項；舊設定 95% 視為舊預設，自動放大到 100% */
    splitOrder: state.splitOrder,
    startNumber: inputInt("startNumber", 1), /* 第一號共用；三個欄位同值，舊版讀檔相容 */
    startNumberPersonal: inputInt("startNumber", 1),
    startNumberSalon: inputInt("startNumber", 1),
    groupCount: state.groupCountVal,
    groupAutoAdvance: state.groupAutoAdvance !== false,
    classPrefix: $("classPrefix").value,
    studentNames: $("studentNames").value,
    portraitDirName: $("portraitDirName").value,
    recordFileName: $("recordFileName").value,
    salonDirName: $("salonDirName").value,
    salonRecordFileName: $("salonRecordFileName").value,
    albumDirName: $("albumDirName").value
  };
}
function clampInt(v, lo, hi, fallback){
  v = parseInt(v, 10);
  if(!isFinite(v)) return fallback;
  return Math.min(hi, Math.max(lo, v));
}
function normalizeSettings(raw){
  raw = (raw && typeof raw === "object") ? raw : {};
  function str(v, fallback, max){
    return (typeof v === "string") ? v.slice(0, max || 200) : fallback;
  }
  var zoom = parseInt(raw.zoomRatio, 10);
  if([100, 98, 95, 90, 85, 80, 75].indexOf(zoom) < 0) zoom = 100;
  if(zoom === 95 && !raw.zoomV2) zoom = 100; /* 舊版預設 95% 自動改滿版；之後手動選 95% 會保留 */
  var uiScale = parseInt(raw.uiScale, 10);
  if([70, 80, 90, 100, 110, 120].indexOf(uiScale) < 0) uiScale = 100;
  /* 舊版預設名稱遷移：目錄名是舊預設才改新預設，使用者自訂名稱不動 */
  var portraitDirName = str(raw.portraitDirName, "證件照定案", 100) || "證件照定案";
  if(portraitDirName === "大頭照" || portraitDirName === "證件照")
    portraitDirName = "證件照定案";
  var recordFileName = str(raw.recordFileName, "證件照選擇紀錄.txt", 100) || "證件照選擇紀錄.txt";
  if(recordFileName === "大頭照選擇紀錄.txt") recordFileName = "證件照選擇紀錄.txt";
  var salonDirName = str(raw.salonDirName, "沙龍照定案", 100) || "沙龍照定案";
  if(salonDirName === "沙龍照") salonDirName = "沙龍照定案";
  var salonRecordFileName =
    str(raw.salonRecordFileName, "沙龍照選擇紀錄.txt", 100) || "沙龍照選擇紀錄.txt";
  var albumDirName = str(raw.albumDirName, "生活照定案", 100) || "生活照定案";
  if(albumDirName === "相冊") albumDirName = "生活照定案"; /* 舊預設遷移 */
  /* 第一號改共用：舊設定遷移取證件照的值（沒有才看舊共用欄位、再看沙龍照） */
  var sharedStart = clampInt(
    raw.startNumberPersonal != null ? raw.startNumberPersonal
      : raw.startNumber != null ? raw.startNumber : raw.startNumberSalon,
    1, 999, 1);
  /* 舊版共用縮圖大小遷移：沒有分開設定時，三種模式都以舊值為初始值，之後分開保存 */
  var legacyThumb = raw.thumbSize != null ? raw.thumbSize
    : raw.thumb != null ? raw.thumb : raw.thumbnailSize;
  return {
    thumbPersonal: clampInt(
      raw.thumbPersonal != null ? raw.thumbPersonal : legacyThumb, 80, 340, 190),
    thumbSalon: clampInt(
      raw.thumbSalon != null ? raw.thumbSalon : legacyThumb, 80, 340, 190),
    thumbGroup: clampInt(
      raw.thumbGroup != null ? raw.thumbGroup : legacyThumb, 80, 340, 110),
    zoomRatio: zoom,
    uiScale: uiScale,
    splitOrder: raw.splitOrder === "seatOrder" ? "seatOrder" : "unfinishedTop",
    startNumber: sharedStart,
    startNumberPersonal: sharedStart,
    startNumberSalon: sharedStart,
    groupCount: clampInt(raw.groupCount, 1, 50, 6),
    groupAutoAdvance: raw.groupAutoAdvance !== false, /* 預設自動跳；只有明確存 false 才關 */
    classPrefix: str(raw.classPrefix, "", 100),
    studentNames: str(raw.studentNames, "", 50000),
    portraitDirName: portraitDirName,
    recordFileName: recordFileName,
    salonDirName: salonDirName,
    salonRecordFileName: salonRecordFileName,
    albumDirName: albumDirName
  };
}
function persistSettingsToLS(){
  if(browserStorageCleared) return;
  try{
    if(typeof localStorage === "undefined") return;
    localStorage.setItem(SETTINGS_LS_KEY, JSON.stringify({
      savedAt: new Date(settingsSavedAt || Date.now()).toISOString(),
      settings: collectSettings()
    }));
  }catch(e){ /* localStorage 不可用（無痕/沙盒）時只靠資料夾狀態檔 */ }
}
function applySettings(raw, sourceSavedAtMs){
  var s = normalizeSettings(raw);
  state.thumbPersonal = s.thumbPersonal;
  state.thumbSalon = s.thumbSalon;
  state.thumbGroup = s.thumbGroup;
  state.zoomRatio = s.zoomRatio;
  state.uiScale = s.uiScale;
  state.splitOrder = s.splitOrder;
  state.groupCountVal = s.groupCount;
  state.groupAutoAdvance = s.groupAutoAdvance;
  if(state.currentGroup > s.groupCount) state.currentGroup = s.groupCount;
  $("startNumber").value = s.startNumber;
  $("groupCount").value = s.groupCount;
  $("groupAutoAdvance").value = s.groupAutoAdvance ? "auto" : "stay";
  $("classPrefix").value = s.classPrefix;
  $("studentNames").value = s.studentNames;
  $("portraitDirName").value = s.portraitDirName;
  $("recordFileName").value = s.recordFileName;
  $("salonDirName").value = s.salonDirName;
  $("salonRecordFileName").value = s.salonRecordFileName;
  $("albumDirName").value = s.albumDirName;
  $("splitOrderSelect").value = s.splitOrder;
  applyThumb();
  applyZoomRatio();
  applyUiScale();
  if(sourceSavedAtMs != null){
    settingsSavedAt = sourceSavedAtMs;
    lastSettingsSnapshot = JSON.stringify(collectSettings());
    persistSettingsToLS();
  }
  return s;
}
function checkSettingsChanged(){
  var snap = JSON.stringify(collectSettings());
  if(lastSettingsSnapshot == null){ lastSettingsSnapshot = snap; return false; }
  if(snap === lastSettingsSnapshot) return false;
  lastSettingsSnapshot = snap;
  settingsSavedAt = Date.now();
  persistSettingsToLS();
  return true;
}
function loadSettingsFromLS(){
  try{
    if(typeof localStorage === "undefined") return false;
    var text = localStorage.getItem(SETTINGS_LS_KEY);
    if(!text) return false;
    var data = JSON.parse(text);
    if(!data || typeof data !== "object" || !data.settings) return false;
    var ts = Date.parse(data.savedAt || "") || 0;
    applySettings(data.settings, ts);
    return true;
  }catch(e){ return false; }
}

/* ---------------- photo identity ---------------- */
function photoRelPath(photo){
  return (photo.sourceDir ? photo.sourceDir + "/" : "") + photo.name;
}
function photoIdentity(photo){
  return {path:photoRelPath(photo), size:photo.size, lastModified:photo.lastModified};
}
function identityKey(id){
  return id.path + "\0" + id.size + "\0" + id.lastModified;
}
function validatePhotoIdentity(raw){
  if(!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if(typeof raw.path !== "string" || !raw.path || raw.path.length > 512) return null;
  if(raw.path.indexOf("\\") >= 0 || raw.path.indexOf("\0") >= 0) return null;
  if(/^[a-zA-Z]:/.test(raw.path) || raw.path.charAt(0) === "/") return null;
  var parts = raw.path.split("/");
  if(parts.length < 1 || parts.length > 2) return null;
  for(var i = 0; i < parts.length; i++){
    if(!validateRelativeName(parts[i])) return null;
  }
  if(!isSupported(parts[parts.length - 1])) return null;
  var size = Number(raw.size), mtime = Number(raw.lastModified);
  if(!isFinite(size) || size < 0 || !isFinite(mtime) || mtime < 0) return null;
  return {path:parts.join("/"), size:size, lastModified:mtime};
}
function makePhotoMatcher(photos){
  /* 以 相對路徑＋大小＋修改時間 識別；路徑改變或時間改變時，
     以 檔名＋大小 唯一對應作備援，多個候選無法分辨時不亂猜。 */
  var byExact = {}, byPathSize = {}, byBaseSize = {}, used = {}, cache = {};
  photos.forEach(function(p, idx){
    var path = photoRelPath(p);
    var exact = path + "\0" + p.size + "\0" + p.lastModified;
    var pathSize = path + "\0" + p.size;
    var baseSize = p.name + "\0" + p.size;
    (byExact[exact] = byExact[exact] || []).push(idx);
    (byPathSize[pathSize] = byPathSize[pathSize] || []).push(idx);
    (byBaseSize[baseSize] = byBaseSize[baseSize] || []).push(idx);
  });
  function take(list){
    if(!list) return null;
    for(var i = 0; i < list.length; i++){
      if(!used[list[i]]){ used[list[i]] = true; return list[i]; }
    }
    return null;
  }
  return {
    match: function(id, preferredDir){
      var key = identityKey(id);
      if(key in cache) return cache[key];
      var idx = take(byExact[key]);
      if(idx == null) idx = take(byPathSize[id.path + "\0" + id.size]);
      if(idx == null){
        var base = id.path.split("/").pop();
        var cands = (byBaseSize[base + "\0" + id.size] || []).filter(function(i){
          return !used[i];
        });
        if(preferredDir){
          var pref = cands.filter(function(i){
            return photos[i].sourceDir === preferredDir;
          });
          if(pref.length === 1) idx = pref[0];
        }
        if(idx == null && cands.length === 1) idx = cands[0];
        if(idx != null) used[idx] = true;
      }
      cache[key] = idx;
      return idx;
    },
    usedCount: function(){ return Object.keys(used).length; }
  };
}

/* ---------------- state object build / parse ---------------- */
function buildStateObject(excludeSavedAt){
  prunePhotoSeg();
  var segs = computeSegments();
  var segments = segs.map(function(seg){
    var pick = segPickPhoto(seg);
    return {
      number: seg.number,
      numberManual: !!seg.numberManual,
      /* start 是切分位置的起始照片（即使被拖到別號或這一號被拖空，也能回復切分點）；
         photos 是拖曳調整後實際歸這一號的照片，回復時據此重建拖曳歸屬 */
      start: photoIdentity(state.photos[seg.from]),
      photos: seg.photos.map(photoIdentity),
      pick: pick ? photoIdentity(pick) : null
    };
  });
  var assignments = [], albumPicks = [], albumMoved = [];
  state.photos.forEach(function(p){
    var a = state.assignments[p.id];
    if(a) assignments.push({photo:photoIdentity(p), group:a.group});
    if(state.albumPicks[p.id]) albumPicks.push(photoIdentity(p));
    if(state.albumMovedIds[p.id]) albumMoved.push(photoIdentity(p));
  });
  var currentSeatNumber = null;
  if(state.personalView === "seat" && state.currentSeatFrom != null){
    segs.forEach(function(seg){
      if(seg.from === state.currentSeatFrom) currentSeatNumber = seg.number;
    });
  }
  return {
    version: STATE_VERSION,
    kind: STATE_KIND,
    savedAt: excludeSavedAt ? null : new Date().toISOString(),
    settingsSavedAt: settingsSavedAt ? new Date(settingsSavedAt).toISOString() : null,
    folderName: state.dirName,
    mode: state.mode,
    sourceKind: state.sourceKind,
    seatDirNames: state.seatDirNames.slice(),
    settings: collectSettings(),
    view: {
      personalView: state.personalView,
      splitDone: !!state.splitDone,
      currentSeatNumber: currentSeatNumber,
      currentGroup: state.currentGroup,
      groupView: state.groupView,
      currentGroupDetail: state.currentGroupDetail
    },
    progress: {
      photos: state.photos.map(photoIdentity),
      segments: segments,
      assignments: assignments,
      albumPicks: albumPicks,
      albumMoved: albumMoved,
      /* 上次搬移紀錄（只記一批）：關閉重開重新選同一資料夾可搬回 */
      lastAlbumMove: (state.lastAlbumMove && state.lastAlbumMove.files &&
                      state.lastAlbumMove.files.length) ? {
        dirName: state.lastAlbumMove.dirName,
        movedAt: state.lastAlbumMove.movedAt,
        files: state.lastAlbumMove.files.map(function(f){
          return {sourceName:f.sourceName, destName:f.destName,
                  sourceDir:f.sourceDir || null, group:f.group || null,
                  size:f.size || 0, lastModified:f.lastModified || 0};
        })
      } : null,
      portraitOutputOnce: !!state.portraitOutputOnce
    }
  };
}
function snapshotString(){
  return JSON.stringify(buildStateObject(true));
}
function parseStateObject(text){
  var data;
  try{ data = JSON.parse(text); }
  catch(e){ return {ok:false, error:"不是有效的 JSON 檔：" + e.message}; }
  if(!data || typeof data !== "object" || Array.isArray(data)){
    return {ok:false, error:"狀態檔格式不正確（最外層應為物件）。"};
  }
  if(data.kind !== STATE_KIND){
    return {ok:false, error:"這不是照片整理狀態檔（kind 不符）。進度狀態檔檔名是「" + STATE_FILE_NAME + "」，請確認匯入的是狀態 JSON。"};
  }
  if(data.version !== STATE_VERSION){
    return {ok:false, error:"狀態檔版本不支援（version=" + String(data.version) +
      "，本程式支援 version=" + STATE_VERSION + "）。請用較新的程式開啟，或清除保存進度重新開始。"};
  }
  var prog = (data.progress && typeof data.progress === "object") ? data.progress : null;
  if(!prog) return {ok:false, error:"狀態檔缺少 progress 進度內容。"};
  function identityList(raw, label){
    if(raw == null) return {list:[]};
    if(!Array.isArray(raw) || raw.length > 20000){
      return {error:"狀態檔的 " + label + " 清單格式不正確。"};
    }
    var out = [];
    for(var i = 0; i < raw.length; i++){
      var id = validatePhotoIdentity(raw[i]);
      if(!id){
        return {error:"狀態檔的 " + label + " 第 " + (i + 1) +
          " 筆照片路徑不安全或格式不正確（不得含 ../、絕對路徑或磁碟機代號）：" +
          String(raw[i] && raw[i].path)};
      }
      out.push(id);
    }
    return {list:out};
  }
  var photos = identityList(prog.photos, "photos");
  if(photos.error) return {ok:false, error:photos.error};
  var albumPicks = identityList(prog.albumPicks, "albumPicks");
  if(albumPicks.error) return {ok:false, error:albumPicks.error};
  var albumMoved = identityList(prog.albumMoved, "albumMoved");
  if(albumMoved.error) return {ok:false, error:albumMoved.error};
  var segments = [];
  if(prog.segments != null){
    if(!Array.isArray(prog.segments) || prog.segments.length > 2000){
      return {ok:false, error:"狀態檔的 segments 切分清單格式不正確。"};
    }
    for(var si = 0; si < prog.segments.length; si++){
      var seg = prog.segments[si];
      if(!seg || typeof seg !== "object"){
        return {ok:false, error:"狀態檔第 " + (si + 1) + " 段切分格式不正確。"};
      }
      var number = parseInt(seg.number, 10);
      if(!isFinite(number) || number < 1 || number > 999){
        return {ok:false, error:"狀態檔第 " + (si + 1) + " 段座號不正確：" + String(seg.number)};
      }
      var start = validatePhotoIdentity(seg.start);
      if(!start){
        return {ok:false, error:"狀態檔第 " + (si + 1) +
          " 段的起始照片路徑不安全或格式不正確：" + String(seg.start && seg.start.path)};
      }
      var pick = null;
      if(seg.pick != null){
        pick = validatePhotoIdentity(seg.pick);
        if(!pick){
          return {ok:false, error:"狀態檔第 " + (si + 1) +
            " 段選定照片的路徑不安全或格式不正確：" + String(seg.pick && seg.pick.path)};
        }
      }
      var segPhotos = identityList(seg.photos, "segments.photos");
      if(segPhotos.error) return {ok:false, error:segPhotos.error};
      segments.push({number:number, numberManual:!!seg.numberManual,
                     start:start, photos:segPhotos.list, pick:pick});
    }
  }
  var assignments = [];
  if(prog.assignments != null){
    if(!Array.isArray(prog.assignments) || prog.assignments.length > 20000){
      return {ok:false, error:"狀態檔的 assignments 分組清單格式不正確。"};
    }
    for(var ai = 0; ai < prog.assignments.length; ai++){
      var a = prog.assignments[ai];
      if(!a || typeof a !== "object"){
        return {ok:false, error:"狀態檔第 " + (ai + 1) + " 筆分組格式不正確。"};
      }
      var group = parseInt(a.group, 10);
      if(!isFinite(group) || group < 1 || group > 50){
        return {ok:false, error:"狀態檔第 " + (ai + 1) + " 筆組別不正確：" + String(a.group)};
      }
      var aPhoto = validatePhotoIdentity(a.photo);
      if(!aPhoto){
        return {ok:false, error:"狀態檔第 " + (ai + 1) +
          " 筆分組照片的路徑不安全或格式不正確：" + String(a.photo && a.photo.path)};
      }
      assignments.push({photo:aPhoto, group:group});
    }
  }
  var lastAlbumMove = null;
  if(prog.lastAlbumMove != null){
    var lm = prog.lastAlbumMove;
    if(!lm || typeof lm !== "object" || Array.isArray(lm) ||
       !validateRelativeName(lm.dirName) ||
       typeof lm.movedAt !== "string" || !isFinite(Date.parse(lm.movedAt)) ||
       !Array.isArray(lm.files) || !lm.files.length ||
       lm.files.length > 20000){
      return {ok:false, error:"狀態檔的 lastAlbumMove 上次搬移紀錄格式不正確。"};
    }
    var lmFiles = [];
    for(var li = 0; li < lm.files.length; li++){
      var lf = lm.files[li];
      if(!lf || typeof lf !== "object" ||
         !validateRelativeName(lf.sourceName) || !isSupported(lf.sourceName) ||
         !validateRelativeName(lf.destName) || !isSupported(lf.destName) ||
         !(lf.sourceDir == null || isSeatDirName(lf.sourceDir))){
        return {ok:false, error:"狀態檔的 lastAlbumMove 第 " + (li + 1) +
          " 筆檔名不安全或格式不正確（不得含 ../、絕對路徑或磁碟機代號）。"};
      }
      var lmGroup = lf.group == null ? null : parseInt(lf.group, 10);
      if(lmGroup != null && (!isFinite(lmGroup) || lmGroup < 1 || lmGroup > 50)){
        return {ok:false, error:"狀態檔的 lastAlbumMove 第 " + (li + 1) +
          " 筆組別不正確：" + String(lf.group)};
      }
      var lmSize = Number(lf.size), lmMtime = Number(lf.lastModified);
      lmFiles.push({sourceName:lf.sourceName, destName:lf.destName,
                    sourceDir:lf.sourceDir || null, group:lmGroup,
                    size:(isFinite(lmSize) && lmSize >= 0) ? lmSize : 0,
                    lastModified:(isFinite(lmMtime) && lmMtime >= 0) ? lmMtime : 0});
    }
    lastAlbumMove = {dirName:lm.dirName, movedAt:lm.movedAt, files:lmFiles};
  }
  var settings = normalizeSettings(data.settings);
  ["portraitDirName", "albumDirName", "recordFileName",
   "salonDirName", "salonRecordFileName"].forEach(function(k){
    if(!validateRelativeName(settings[k])) settings[k] = normalizeSettings({})[k];
  });
  var view = (data.view && typeof data.view === "object") ? data.view : {};
  return {ok:true, state:{
    version: STATE_VERSION,
    kind: STATE_KIND,
    savedAt: typeof data.savedAt === "string" ? data.savedAt : "",
    settingsSavedAt: typeof data.settingsSavedAt === "string" ? data.settingsSavedAt : "",
    folderName: typeof data.folderName === "string" ? data.folderName.slice(0, 200) : "",
    mode: data.mode === "group" ? "group"
      : data.mode === "salon" ? "salon" : "personal",
    sourceKind: data.sourceKind === "seatDirs" ? "seatDirs" : "root",
    seatDirNames: Array.isArray(data.seatDirNames)
      ? data.seatDirNames.filter(function(n){ return isSeatDirName(n); }).slice(0, 200) : [],
    settings: settings,
    view: {
      personalView: ["split", "seats", "seat"].indexOf(view.personalView) >= 0
        ? view.personalView : "split",
      splitDone: !!view.splitDone,
      currentSeatNumber: clampInt(view.currentSeatNumber, 1, 999, 0) || null,
      currentGroup: clampInt(view.currentGroup, 1, 50, 1),
      groupView: ["adjust", "groups", "group"].indexOf(view.groupView) >= 0
        ? view.groupView : "adjust",
      currentGroupDetail: clampInt(view.currentGroupDetail, 1, 50, 0) || null
    },
    progress: {
      photos: photos.list,
      segments: segments,
      assignments: assignments,
      albumPicks: albumPicks.list,
      albumMoved: albumMoved.list,
      lastAlbumMove: lastAlbumMove,
      portraitOutputOnce: !!prog.portraitOutputOnce
    }
  }};
}

/* ---------------- apply saved progress to current photos ---------------- */
function applySavedState(saved, opts){
  opts = opts || {};
  var summary = {picked:0, assigned:0, album:0, segments:0,
                 missing:0, newPhotos:0, lostPicks:0, lostAssignments:0,
                 settingsKeptNewer:false};
  /* 設定合併：以較新的保存時間為準，不用舊設定蓋掉新設定 */
  var savedSettingsAt = Date.parse(saved.settingsSavedAt || saved.savedAt || "") || 0;
  if(opts.forceSettings){
    applySettings(saved.settings, Date.now());
  } else if(savedSettingsAt >= settingsSavedAt){
    applySettings(saved.settings, savedSettingsAt);
  } else {
    summary.settingsKeptNewer = true;
  }
  var prog = saved.progress;
  /* 遺失／新增照片計數（以保存時的照片清單比對目前資料夾） */
  var inventory = makePhotoMatcher(state.photos);
  prog.photos.forEach(function(id){
    if(inventory.match(id) == null) summary.missing++;
  });
  summary.newPhotos = Math.max(0, state.photos.length - inventory.usedCount());

  var matcher = makePhotoMatcher(state.photos);
  /* 證件照切分與選定 */
  state.splits = {};
  state.overrides = {};
  state.photoSeg = {};
  state.picks = {};
  var segFromBySaved = [];
  var lastSegFrom = -1;
  var expectedNextNumber = null; /* 依手動改號基準遞增推算的下一號 */
  prog.segments.forEach(function(seg, i){
    /* 切分起點照片遺失時，用這一號第一張還在的照片當起點，整號不跟著消失 */
    var candidates = [seg.start].concat(seg.photos || []);
    var idx = null;
    for(var ci = 0; ci < candidates.length; ci++){
      var candIdx = matcher.match(candidates[ci],
        saved.sourceKind === "seatDirs" ? pad2(seg.number) : null);
      if(candIdx != null && candIdx > lastSegFrom){ idx = candIdx; break; }
      if(candIdx != null && i === 0){ idx = candIdx; break; }
    }
    if(idx == null){
      segFromBySaved.push(i === 0 ? 0 : null);
      expectedNextNumber = seg.number + 1;
      return;
    }
    /* 只有手動改過的號碼（或與遞增推算不符、需要錨定保存號碼時）
       才寫成 override；自動遞增的號碼不寫，回復後再改號，
       後面自動編號仍會跟著新基準跳下一號。舊狀態檔沒有
       numberManual 欄位時 seg.numberManual 為 false，但第一段
       會錨定、其餘與推算相符者自動遞增，號碼與保存時相同。 */
    var anchorNumber = seg.numberManual ||
      expectedNextNumber == null || seg.number !== expectedNextNumber ||
      saved.sourceKind === "seatDirs";
    expectedNextNumber = seg.number + 1;
    if(i === 0){
      segFromBySaved.push(0);
      if(anchorNumber) state.overrides[0] = {number:seg.number};
    } else if(idx > 0 && !state.splits[idx]){
      state.splits[idx] = true;
      if(anchorNumber) state.overrides[idx] = {number:seg.number};
      segFromBySaved.push(idx);
    } else {
      segFromBySaved.push(null);
    }
    var pushedFrom = segFromBySaved[segFromBySaved.length - 1];
    if(pushedFrom != null && pushedFrom > lastSegFrom) lastSegFrom = pushedFrom;
  });
  /* 重建拖曳歸屬：保存時實際歸這一號、但依切分位置不屬於這一號的照片 */
  prog.segments.forEach(function(seg, i){
    var targetFrom = segFromBySaved[i];
    if(targetFrom == null) return;
    (seg.photos || []).forEach(function(id){
      var idx = matcher.match(id, pad2(seg.number));
      if(idx == null) return;
      if(naturalSegmentFrom(idx) !== targetFrom){
        state.photoSeg[state.photos[idx].id] = targetFrom;
      }
    });
  });
  prunePhotoSeg();
  var segsNow = computeSegments();
  summary.segments = segsNow.length;
  var segByFrom = {};
  segsNow.forEach(function(seg){ segByFrom[seg.from] = seg; });
  prog.segments.forEach(function(seg, i){
    if(!seg.pick) return;
    var from = segFromBySaved[i];
    var target = (from != null) ? segByFrom[from] : null;
    var pickIdx = matcher.match(seg.pick, pad2(seg.number));
    if(!target || pickIdx == null ||
       target.photoIdxs.indexOf(pickIdx) < 0){
      summary.lostPicks++;
      return;
    }
    state.picks[target.from] = state.photos[pickIdx].id;
    summary.picked++;
  });
  /* 分組分配與定案選取 */
  state.assignments = {};
  var maxGroup = state.groupCountVal;
  prog.assignments.forEach(function(a){
    var idx = matcher.match(a.photo);
    if(idx == null){ summary.lostAssignments++; return; }
    state.assignments[state.photos[idx].id] = {group:a.group};
    if(a.group > maxGroup) maxGroup = a.group;
    summary.assigned++;
  });
  if(maxGroup > state.groupCountVal){
    state.groupCountVal = Math.min(50, maxGroup);
    $("groupCount").value = state.groupCountVal;
  }
  state.albumPicks = {};
  prog.albumPicks.forEach(function(id){
    var idx = matcher.match(id);
    if(idx != null && state.assignments[state.photos[idx].id]){
      state.albumPicks[state.photos[idx].id] = true;
      summary.album++;
    }
  });
  state.albumMovedIds = {};
  prog.albumMoved.forEach(function(id){
    var idx = matcher.match(id);
    if(idx == null) return;
    if(opts.fromRescan){
      /* 重新掃描後照片實際還在資料夾裡：以實際檔案為準，不標已移入定案 */
      delete state.albumMovedIds[state.photos[idx].id];
    } else {
      state.albumMovedIds[state.photos[idx].id] = true;
    }
  });
  state.lastAlbumMove = prog.lastAlbumMove
    ? JSON.parse(JSON.stringify(prog.lastAlbumMove)) : null;
  state.portraitOutputOnce = !!prog.portraitOutputOnce;
  /* 畫面階段 */
  state.splitDone = !!saved.view.splitDone ||
    state.sourceKind === "seatDirs";
  state.personalView = saved.view.personalView;
  if(state.sourceKind === "seatDirs" && state.personalView === "split"){
    state.personalView = "seats";
  }
  state.currentSeatFrom = null;
  state.seatViewIdx = null;
  if(state.personalView === "seat"){
    var found = null;
    computeSegments().forEach(function(seg){
      if(seg.number === saved.view.currentSeatNumber) found = seg;
    });
    if(found){
      state.currentSeatFrom = found.from;
      var pick = segPickPhoto(found);
      state.seatViewIdx = pick ? state.photos.indexOf(pick) : null;
    } else {
      state.personalView = "seats";
    }
  }
  state.currentGroup = Math.min(state.groupCountVal,
    Math.max(1, saved.view.currentGroup || 1));
  state.groupView = saved.view.groupView || "adjust";
  state.currentGroupDetail = saved.view.currentGroupDetail || null;
  if(state.currentGroupDetail != null &&
     state.currentGroupDetail > state.groupCountVal){
    state.currentGroupDetail = null;
    if(state.groupView === "group") state.groupView = "groups";
  }
  /* 回復時以保存的階段為準，不因「剛全部分配完」偵測被改掉 */
  state.lastUnassignedCount = null;
  state.lastPoolAnchor = null;
  return summary;
}
function progressSummaryText(saved, summary){
  var when = saved.savedAt ? fmtTime(Date.parse(saved.savedAt)) : "時間不明";
  var stage = state.mode === "group"
    ? (state.groupView === "groups" ? "組別清單畫面"
      : state.groupView === "group"
        ? "第" + state.currentGroupDetail + "組畫面" : "調整分組畫面")
    : (state.personalView === "split" ? "調整切分畫面"
      : state.personalView === "seat" ? "座號選片畫面" : "座號清單畫面");
  var text = "已從「" + STATE_FILE_NAME + "」回復進度（保存於 " + when + "）：" +
    (state.mode === "group" ? "座號選片已選定 "
      : modeLabel(state.mode) + "已選定 ") + summary.picked + " 人、分組已分配 " + summary.assigned +
    " 張、選入定案 " + summary.album + " 張，回到" + stage + "，可以接著做。";
  if(state.lastAlbumMove && state.lastAlbumMove.files.length){
    text += "上次搬移的 " + state.lastAlbumMove.files.length + " 張在「" +
      state.lastAlbumMove.dirName +
      "」目錄，可按下方「搬回上次搬移」搬回原資料夾。";
  }
  if(summary.missing){
    text += "注意：保存時有 " + summary.missing +
      " 張照片現在找不到（可能已被移動、刪除或改名），已略過這些進度，其餘照常回復。";
  }
  if(summary.newPhotos){
    text += "另外發現 " + summary.newPhotos +
      " 張新照片，已以未切分／未分配加入，請檢查切分或拉框分配。";
  }
  if(summary.settingsKeptNewer){
    text += "設定方面，目前設定比狀態檔裡的新，已保留目前設定（不會被舊設定蓋掉），並會寫回狀態檔。";
  }
  return text;
}

/* ---------------- autosave write ---------------- */
function scheduleAutosaveCheck(){
  checkSettingsChanged();
  if(suppressAutosave > 0 || state.running) return;
  if(!state.dirHandle || !state.photos.length) return;
  if(autosaveTimer) clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(function(){
    autosaveTimer = null;
    saveStateNow(false);
  }, 700);
}
async function saveStateNow(force){
  if(suppressAutosave > 0 || state.running) return false;
  if(!state.dirHandle || !state.photos.length) return false;
  checkSettingsChanged();
  var snap = snapshotString();
  if(!force && snap === lastSavedSnapshot) return true;
  if(autosaveWriting){ autosaveQueued = true; return false; }
  autosaveWriting = true;
  var obj = buildStateObject(false);
  var text = JSON.stringify(obj, null, 2);
  try{
    await ensurePermission(state.dirHandle);
    await writeFile(state.dirHandle, STATE_FILE_NAME,
      new Blob([text], {type:"application/json"}));
    lastSavedSnapshot = snap;
    state.pendingStateDownload = null;
    saveErrorShown = false;
    setSaveStatus("已自動保存 " + fmtClock(Date.now()) +
      "（" + STATE_FILE_NAME + "）", "ok");
    updateButtons();
    return true;
  }catch(e){
    state.pendingStateDownload = {filename:STATE_FILE_NAME, text:text};
    setSaveStatus("進度自動保存失敗：" + (e && e.message ? e.message : e) +
      "。請到「選項 → 進度保存」下載狀態 JSON 備援。", "err");
    logLine("警告：進度自動保存到「" + STATE_FILE_NAME + "」失敗（" +
      (e && e.message ? e.message : e) +
      "）。請到「選項 → 進度保存」按「下載狀態 JSON（自動保存失敗時備援）」保存。", "fail");
    if(!saveErrorShown){
      saveErrorShown = true;
      showBanner("進度自動保存失敗：" + (e && e.message ? e.message : e) +
        "。做到一半的進度還在畫面上，請到「選項 → 進度保存」下載狀態 JSON 備援，之後可匯入回復。", "warn");
    }
    updateButtons();
    return false;
  }finally{
    autosaveWriting = false;
    if(autosaveQueued){
      autosaveQueued = false;
      scheduleAutosaveCheck();
    }
  }
}
async function readSavedStateFile(dirHandle){
  var fh;
  try{ fh = await dirHandle.getFileHandle(STATE_FILE_NAME); }
  catch(e){ return {saved:null, error:null}; }
  try{
    var file = await fh.getFile();
    var text = await file.text();
    var parsed = parseStateObject(text);
    if(!parsed.ok) return {saved:null, error:parsed.error};
    return {saved:parsed.state, error:null};
  }catch(e){
    return {saved:null, error:"讀取狀態檔失敗：" + (e && e.message ? e.message : e)};
  }
}

/* ---------------- per-mode sessions (separate folder + progress) ---------------- */
var SESSION_FIELDS = ["photos", "dirHandle", "dirName", "splits", "overrides",
  "photoSeg", "picks", "personalView", "splitDone", "sourceKind", "seatDirNames",
  "currentSeatFrom", "seatViewIdx", "albumPicks", "albumMovedIds", "lastAlbumMove",
  "portraitOutputOnce", "pendingStateDownload",
  "assignments", "groupView", "currentGroupDetail",
  "lastUnassignedCount", "currentGroup", "lastPoolAnchor",
  "groupStatus", "running"];
function captureSession(){
  var fields = {};
  SESSION_FIELDS.forEach(function(k){ fields[k] = state[k]; });
  return {
    fields: fields,
    settings: collectSettings(),
    settingsSavedAt: settingsSavedAt,
    lastSavedSnapshot: lastSavedSnapshot,
    saveStatusText: saveStatusText,
    saveStatusKind: saveStatusKind
  };
}
function applySession(sess, mode){
  suppressAutosave++;
  try{
    SESSION_FIELDS.forEach(function(k){ state[k] = sess.fields[k]; });
    state.mode = mode;
    lastSavedSnapshot = sess.lastSavedSnapshot;
    /* 設定以較新者為準：切回的模式設定若較舊，保留目前較新的設定 */
    if(sess.settingsSavedAt >= settingsSavedAt){
      applySettings(sess.settings, sess.settingsSavedAt);
    }
    setSaveStatus(sess.saveStatusText, sess.saveStatusKind);
    updateTopbar();
    applyThumb();
  }finally{ suppressAutosave--; }
  render();
}
function resetActiveSession(mode){
  /* 切到另一模式選新資料夾前清空作用中狀態；另一模式的 session 已先保存，不受影響。
     設定保留目前值（較新者優先的合併在讀到狀態檔時處理）。 */
  state.mode = mode;
  state.photos = [];
  state.dirHandle = null;
  state.dirName = "";
  state.splits = {};
  state.overrides = {};
  state.photoSeg = {};
  state.picks = {};
  state.personalView = "split";
  state.splitDone = false;
  state.sourceKind = "root";
  state.seatDirNames = [];
  state.currentSeatFrom = null;
  state.seatViewIdx = null;
  state.albumPicks = {};
  state.albumMovedIds = {};
  state.lastAlbumMove = null;
  state.portraitOutputOnce = false;
  state.pendingStateDownload = null;
  state.assignments = {};
  state.groupView = "adjust";
  state.currentGroupDetail = null;
  state.lastUnassignedCount = null;
  state.currentGroup = 1;
  state.lastPoolAnchor = null;
  state.groupStatus = "";
  lastSavedSnapshot = null;
  saveErrorShown = false;
  setSaveStatus("進度會自動保存到所選資料夾", "");
  updateTopbar();
  applyThumb();
  render();
}
/* ---------------- 回初始畫面（點標題，像重開程式） ----------------
   清除三種模式在記憶體中的載入狀態，回到未選資料夾的簡短說明畫面。
   不刪除：各資料夾內的進度狀態檔、記住的資料夾（IndexedDB/localStorage）、
   選項設定、縮圖快取。下次選同一資料夾可接著做。
   重置前先把各模式最新進度寫回各自資料夾（進度本來就自動保存，
   這裡是把 700ms debounce 內尚未寫入的變更先 flush）；
   任一模式保存失敗時跳確認，取消就不重置，避免遺失未保存進度。 */
var resettingToHome = false;
async function flushModeProgressForReset(mode){
  var f = modeFields(mode);
  if(!f || !f.dirHandle || !f.photos || !f.photos.length) return true;
  if(mode === state.mode){
    if(autosaveTimer){ clearTimeout(autosaveTimer); autosaveTimer = null; }
    var guard = 0;
    while(autosaveWriting && guard++ < 200){
      await new Promise(function(r){ setTimeout(r, 50); });
    }
    var ok = await saveStateNow(true);
    return !!ok && !state.pendingStateDownload;
  }
  var saved = await saveModeProgress(mode);
  return !!saved && !f.pendingStateDownload;
}
async function resetToInitialScreen(){
  if(resettingToHome) return;
  var anyRunning = state.running || ["personal","salon","group"].some(function(m){
    var f = modeFields(m); return !!(f && f.running);
  });
  if(anyRunning){
    showBanner("正在輸出／搬移照片中，請等處理完成再回初始畫面，避免中斷檔案操作。", "warn");
    return;
  }
  resettingToHome = true;
  try{
    /* 先把目前模式收進 sessions，統一逐模式 flush */
    var prevSession = sessions[state.mode];
    if(state.dirHandle || state.photos.length){
      sessions[state.mode] = captureSession();
    }
    var failures = [];
    var modes = ["personal","salon","group"];
    for(var i = 0; i < modes.length; i++){
      var ok = await flushModeProgressForReset(modes[i]);
      if(!ok) failures.push(modeLabel(modes[i]));
    }
    if(failures.length){
      var proceed = await askConfirm("回初始畫面",
        "<p><b>" + failures.join("、") + "</b>的最新進度無法自動保存到資料夾" +
        "（可能沒有讀寫權限或保存失敗）。</p>" +
        "<p>現在回初始畫面，未保存的變更與待下載的狀態 JSON 備援會消失；" +
        "資料夾裡最後一次成功保存的進度仍保留，下次選同一資料夾會回到那個狀態。</p>" +
        "<p>建議先取消，到「選項 → 進度保存」下載狀態 JSON 備援後再回初始畫面。</p>",
        "仍要回初始畫面（捨棄未保存變更）");
      if(!proceed){
        sessions[state.mode] = prevSession;
        return;
      }
    }
    /* 釋放照片 object URL（含 HEIC 解碼圖），再清三模式 session */
    modes.forEach(function(m){
      var f = modeFields(m);
      if(f && f.photos) f.photos.forEach(function(ph){
        if(ph.url) URL.revokeObjectURL(ph.url);
        if(ph.heicUrl) URL.revokeObjectURL(ph.heicUrl);
        if(ph.thumbUrl) URL.revokeObjectURL(ph.thumbUrl);
      });
    });
    sessions = {personal:null, salon:null, group:null};
    heicQueue = [];
    thumbQueue = [];
    if(autosaveTimer){ clearTimeout(autosaveTimer); autosaveTimer = null; }
    autosaveQueued = false;
    setDrawer(false);
    closeHelp();
    closeLightbox();
    hideBanner();
    var log = $("logBox");
    if(log){ log.innerHTML = ""; log.classList.remove("show"); }
    var prog = $("progressArea");
    if(prog) prog.hidden = true;
    resetActiveSession("personal");
    window.scrollTo(0, 0);
  }finally{
    resettingToHome = false;
  }
}
async function switchToModeSession(mode){
  var target = sessions[mode];
  if(!target || !target.fields.dirHandle) return false;
  var currentObj = state.photos.length ? buildStateObject(false) : null;
  var currentDir = state.dirHandle;
  var currentName = state.dirName;
  var fromMode = state.mode;
  sessions[state.mode] = captureSession();
  sessions[mode] = null;
  applySession(target, mode);
  /* 不同模式用了同一個資料夾時，以剛離開那邊的最新進度合併，避免舊進度覆蓋；
     但證件照與沙龍照的切分／選定是兩份獨立進度，即使同資料夾也不互相覆蓋 */
  var sameFolder = false;
  try{
    if(currentDir && state.dirHandle && currentDir.isSameEntry){
      sameFolder = await currentDir.isSameEntry(state.dirHandle);
    }
  }catch(e){ sameFolder = false; }
  if(!sameFolder && currentObj && currentName &&
     currentName === state.dirName && state.photos.length){
    var probe = makePhotoMatcher(state.photos);
    var hits = 0;
    currentObj.progress.photos.forEach(function(id){
      if(probe.match(id) != null) hits++;
    });
    sameFolder = hits > 0 &&
      hits >= Math.min(currentObj.progress.photos.length, state.photos.length) / 2;
  }
  if(sameFolder && currentObj &&
     !(isPersonalMode(fromMode) && isPersonalMode(mode) && fromMode !== mode)){
    suppressAutosave++;
    try{ applySavedState(currentObj, {}); }
    finally{ suppressAutosave--; }
    lastSavedSnapshot = snapshotString();
    render();
  }
  showBanner("已切回" + modeLabel(mode) + "資料夾「" + state.dirName +
    "」，之前的進度保留，可以接著做。再按一次「" +
    (mode === "group" ? "生活照分組選資料夾" : modeLabel(mode) + "選資料夾") +
    "」可換選其他資料夾。", "info");
  return true;
}

/* ---------------- export / import / clear saved progress ---------------- */
function exportState(){
  if(!state.photos.length){
    showBanner("還沒有載入照片，沒有進度可匯出。請先按上方「" +
      modeLabel(state.mode) + "選資料夾」。", "warn");
    return;
  }
  checkSettingsChanged();
  downloadBlobFile(STATE_FILE_NAME,
    JSON.stringify(buildStateObject(false), null, 2), "application/json");
  showBanner("已匯出狀態 JSON「" + STATE_FILE_NAME +
    "」（含切分與拖曳歸屬、選定、分組、定案選取與設定）。把它放回照片資料夾，下次選該資料夾就會自動回復；也可到「選項 → 進度保存」匯入。", "info");
}
async function importStateFile(file){
  if(state.running) return;
  if(!state.dirHandle || !state.photos.length){
    showBanner("請先按上方「" + modeLabel(state.mode) +
      "選資料夾」載入照片，再匯入狀態 JSON。", "err");
    return;
  }
  var text;
  try{ text = await file.text(); }
  catch(e){
    showBanner("讀取狀態檔失敗：" + (e && e.message ? e.message : e), "err");
    return;
  }
  var parsed = parseStateObject(text);
  if(!parsed.ok){
    showBanner("匯入狀態 JSON 失敗：" + parsed.error, "err");
    logLine("匯入狀態 JSON 失敗（" + file.name + "）：" + parsed.error, "fail");
    return;
  }
  var saved = parsed.state;
  var prog = saved.progress;
  var pickedCount = prog.segments.filter(function(s){ return !!s.pick; }).length;
  var mismatch = saved.folderName && saved.folderName !== state.dirName;
  var body =
    "<p>狀態檔：<b>" + esc(file.name) + "</b><br />" +
    "保存時間：" + esc(saved.savedAt ? fmtTime(Date.parse(saved.savedAt)) : "不明") + "<br />" +
    "原資料夾：" + esc(saved.folderName || "（未記錄）") +
    "（目前選擇：「" + esc(state.dirName) + "」）<br />" +
    "內容：座號切分 " + prog.segments.length + " 號、已選定 " + pickedCount +
    " 人、分組已分配 " + prog.assignments.length + " 張、選入定案 " +
    prog.albumPicks.length + " 張" +
    (prog.lastAlbumMove
      ? "、上次搬移可搬回 " + prog.lastAlbumMove.files.length + " 張" : "") +
    "，含全部選項設定。</p>" +
    "<p>匯入後會以這份狀態取代目前畫面的進度與設定，並自動保存回目前資料夾的「" +
    STATE_FILE_NAME + "」。找不到的照片會略過並提示數量，不會刪除任何照片。</p>" +
    (mismatch
      ? '<div class="warnbox">注意：狀態檔記錄的資料夾與目前選擇的不同，可能是選錯資料夾或狀態檔。確認無誤再匯入。</div>'
      : "");
  var ok = await askConfirm("匯入狀態 JSON", body, "確認匯入並取代目前進度");
  if(!ok) return;
  suppressAutosave++;
  var summary;
  try{ summary = applySavedState(saved, {forceSettings:true}); }
  finally{ suppressAutosave--; }
  lastSavedSnapshot = "";
  setSaveStatus("已匯入狀態，正在自動保存…", "");
  render();
  showBanner(progressSummaryText(saved, summary) +
    "（匯入的設定已套用並保留，下次開啟不用重填。）",
    summary.missing ? "warn" : "info");
  logLine("已匯入狀態 JSON：" + file.name + "（已選定 " + summary.picked +
    " 人、分組已分配 " + summary.assigned + " 張、選入定案 " + summary.album +
    " 張" + (summary.missing ? "、找不到 " + summary.missing + " 張已略過" : "") + "）。", "ok");
}
async function clearSavedProgress(){
  if(state.running) return;
  if(!state.dirHandle && !state.photos.length){
    showBanner("尚未選資料夾，沒有保存進度可清除。", "warn");
    return;
  }
  var body =
    "<p>將清除目前" + modeLabel(state.mode) + "資料夾「<b>" + esc(state.dirName) +
    "</b>」的保存進度：刪除資料夾裡的「" + STATE_FILE_NAME +
    "」，並把目前畫面的切分、選定、分組分配與定案選取全部歸零。</p>" +
    "<p><b>不會刪除任何照片</b>，也不影響其他模式資料夾的進度；選項設定（姓名名單等）會保留。下次進度或設定再有變更時，會重新開始自動保存。</p>";
  var ok = await askConfirm("清除保存進度", body, "確認清除進度（不刪照片）");
  if(!ok) return;
  var fileNote = "";
  if(state.dirHandle){
    try{
      await ensurePermission(state.dirHandle);
      await state.dirHandle.removeEntry(STATE_FILE_NAME);
      fileNote = "已刪除「" + STATE_FILE_NAME + "」。";
    }catch(e){
      if(e && e.name === "NotFoundError"){
        fileNote = "資料夾裡本來就沒有「" + STATE_FILE_NAME + "」。";
      }else{
        fileNote = "警告：刪除「" + STATE_FILE_NAME + "」失敗（" +
          (e && e.message ? e.message : e) +
          "），下次選此資料夾可能還會回復舊進度，請手動刪除該檔。";
      }
    }
  }
  if(autosaveTimer){ clearTimeout(autosaveTimer); autosaveTimer = null; }
  state.splits = {};
  state.overrides = {};
  state.photoSeg = {};
  state.picks = {};
  state.assignments = {};
  state.albumPicks = {};
  state.albumMovedIds = {};
  state.lastAlbumMove = null;
  state.portraitOutputOnce = false;
  state.groupView = "adjust";
  state.currentGroupDetail = null;
  state.lastUnassignedCount = null;
  state.currentGroup = 1;
  state.lastPoolAnchor = null;
  state.groupStatus = "";
  state.splitDone = state.sourceKind === "seatDirs";
  state.personalView = state.splitDone ? "seats" : "split";
  state.currentSeatFrom = null;
  state.seatViewIdx = null;
  state.pendingStateDownload = null;
  saveErrorShown = false;
  /* 以目前（已歸零）快照為基準，清除後不會立刻把空狀態寫回資料夾 */
  lastSavedSnapshot = snapshotString();
  setSaveStatus("保存進度已清除（下次變更時重新自動保存）", "");
  render();
  showBanner("已清除保存進度。" + fileNote +
    "照片未被刪除，選項設定保留；下次變更時會重新自動保存。", "info");
  logLine("已清除保存進度。" + fileNote, "ok");
}

/* ---------------- clear splits / picks per mode ---------------- */
async function saveModeProgress(mode){
  /* 目前模式靠 render 的自動保存；另一模式直接把它的狀態檔寫回它自己的資料夾 */
  if(mode === state.mode){ render(); return true; }
  var f = modeLoadedFields(mode);
  if(!f || !f.dirHandle) return false;
  var text = withModeFields(mode, function(){
    return JSON.stringify(buildStateObject(false), null, 2);
  });
  var snap = withModeFields(mode, function(){ return snapshotString(); });
  try{
    await ensurePermission(f.dirHandle);
    await writeFile(f.dirHandle, STATE_FILE_NAME,
      new Blob([text], {type:"application/json"}));
    if(sessions[mode]){
      sessions[mode].lastSavedSnapshot = snap;
      sessions[mode].saveStatusText =
        "已自動保存 " + fmtClock(Date.now()) + "（" + STATE_FILE_NAME + "）";
      sessions[mode].saveStatusKind = "ok";
    }
    f.pendingStateDownload = null;
    return true;
  }catch(e){
    f.pendingStateDownload = {filename:STATE_FILE_NAME, text:text};
    showBanner(modeLabel(mode) + "進度保存到「" + STATE_FILE_NAME + "」失敗：" +
      (e && e.message ? e.message : e) + "。切回" + modeLabel(mode) +
      "模式後，可到「選項 → 進度保存」下載狀態 JSON 備援。", "warn");
    logLine("警告：" + modeLabel(mode) + "進度保存失敗（" +
      (e && e.message ? e.message : e) + "）。", "fail");
    return false;
  }
}
async function clearSplitsForMode(mode){
  if(state.running) return;
  var label = modeLabel(mode);
  var info = modeSegmentInfo(mode);
  if(!info){
    showBanner("尚未載入" + label + "資料夾，沒有" + label + "切分可清除。", "warn");
    render();
    return;
  }
  if(info.seatDirs){
    showBanner(label + "是從座號目錄讀取的，不用切分，也不能清除切分。", "warn");
    render();
    return;
  }
  var other = mode === "salon" ? "證件照" : "沙龍照";
  var ok = await askConfirm("清除" + label + "切分",
    "<p>將清除<b>" + label + "</b>切分：資料夾「<b>" + esc(info.dirName) +
    "</b>」目前共 <b>" + info.segs + " 號</b>、已選定 <b>" + info.picked +
    " 人</b>。清除後全部 " + info.photos + " 張照片回到同一號（第一號 " +
    startNumber() + " 號），拖曳調整與" + label + "選定一併清除，需要重新切分、重新選片。</p>" +
    "<p><b>照片本身不會刪除</b>，" + other + "切分與選定不受影響。確認後會自動保存到該資料夾的「" +
    STATE_FILE_NAME + "」。</p>",
    "確認清除" + label + "切分");
  if(!ok) return;
  var f = modeFields(mode);
  f.splits = {};
  f.overrides = {};
  f.photoSeg = {};
  f.picks = {};
  f.splitDone = false;
  f.personalView = "split";
  f.currentSeatFrom = null;
  f.seatViewIdx = null;
  var saved = await saveModeProgress(mode);
  if(mode !== state.mode) render();
  showBanner("已清除" + label + "切分與選定（原共 " + info.segs + " 號、已選定 " +
    info.picked + " 人），全部照片回到同一號。" +
    (saved ? "進度已自動保存。" : "保存失敗，見上方提示。") +
    other + "不受影響。", saved ? "info" : "warn");
  logLine("已清除" + label + "切分與選定（資料夾「" + info.dirName + "」）。", "ok");
}
async function clearPicksForMode(mode){
  if(state.running) return;
  var label = modeLabel(mode);
  var info = modeSegmentInfo(mode);
  if(!info || !info.picked){
    showBanner("目前沒有任何" + label + "選定，沒有可清除的選定。", "warn");
    render();
    return;
  }
  var ok = await askConfirm("清除全部" + label + "選定",
    "<p>將清除資料夾「<b>" + esc(info.dirName) + "</b>」<b>" + info.picked +
    " 位學生</b>的" + label + "選定，座號清單全部回到未選定狀態，需要重新選片。</p>" +
    "<p>照片本身不會刪除，" + label + "切分與拖曳調整也不受影響。確認後會自動保存進度。</p>",
    "確認清除全部" + label + "選定");
  if(!ok) return;
  modeFields(mode).picks = {};
  var saved = await saveModeProgress(mode);
  if(mode !== state.mode) render();
  showBanner("已清除全部" + label + "選定（" + info.picked +
    " 位），座號清單回到未選定狀態。" +
    (saved ? "進度已自動保存。" : "保存失敗，見上方提示。"),
    saved ? "info" : "warn");
}
async function clearBrowserStorage(){
  if(state.running) return;
  var ok = await askConfirm("清除瀏覽器 localStorage",
    "<p>將清除<b>本程式</b>存在瀏覽器的資料：選項設定（localStorage）與記住的資料夾名稱、授權（IndexedDB）。同網站其他程式的資料不會動。</p>" +
    "<p>清除後，<b>下次開啟程式時選項設定與記住資料夾會重置</b>（班級、姓名名單等需重新填寫，三種模式需重新選資料夾）；本次開啟期間設定不會再寫回瀏覽器。</p>" +
    "<p>資料夾內的「<b>" + STATE_FILE_NAME + "</b>」與照片<b>不受影響</b>：選回同一資料夾，進度與設定仍可從狀態檔回復。目前畫面的進度也不會被清除。</p>",
    "確認清除 localStorage");
  if(!ok) return;
  browserStorageCleared = true;
  try{
    if(typeof localStorage !== "undefined"){
      localStorage.removeItem(SETTINGS_LS_KEY);
      localStorage.removeItem(REMEMBERED_LS_KEY);
    }
  }catch(e){ /* localStorage 不可用時略過 */ }
  var modes = ["personal", "salon", "group"];
  modes.forEach(function(mode){
    rememberedHandles[mode] = null;
    rememberedReopenFailed[mode] = false;
    rememberedFolders[mode] = {name:"", savedAt:"", hasHandle:false};
  });
  await Promise.all(modes.map(function(mode){
    return idbRememberedOp(mode, "delete").catch(function(){ return false; });
  }));
  updateTopbar();
  showBanner("已清除瀏覽器 localStorage 與記住資料夾。下次開啟程式時選項設定會重置、需重新選資料夾；資料夾內的「" +
    STATE_FILE_NAME + "」不受影響，選回同一資料夾進度仍可回復。", "info");
  logLine("已清除瀏覽器 localStorage（本程式設定與記住資料夾）。", "ok");
}

/* ---------------- events ---------------- */
if($("brandHomeBtn")) $("brandHomeBtn").addEventListener("click", function(){ resetToInitialScreen(); });
$("pickPersonalBtn").addEventListener("click", function(){ pickFolderForMode("personal"); });
$("pickSalonBtn").addEventListener("click", function(){ pickFolderForMode("salon"); });
$("pickGroupBtn").addEventListener("click", function(){ pickFolderForMode("group"); });
$("optionsBtn").addEventListener("click", function(){ setDrawer(!drawerOpen()); });
/* ---------------- 詳細說明（? 按鈕） ---------------- */
function openHelp(){
  var dlg = $("helpDialog"); if(!dlg) return;
  var body = dlg.querySelector(".help-body");
  if(body) body.scrollTop = 0;
  dlg.scrollTop = 0;
  showDialogModal(dlg);
}
function closeHelp(){
  closeDialog($("helpDialog"));
}
if($("helpBtn")) $("helpBtn").addEventListener("click", openHelp);
/* 工具列小「？」說明（details.toolbar-help）：開啟時把所在 sticky 工具列
   整層拉高（.help-open，z-index:90），否則彈出框困在工具列 z-index:30 的
   stacking context 內，會被後面的組別 chips 列蓋住。toggle 事件不冒泡，
   用 capture 攔截；同時只開一個，點外面/Esc 關閉。 */
document.addEventListener("toggle", function(ev){
  var det = ev.target;
  if(!det || !det.classList || !det.classList.contains("toolbar-help")) return;
  if(det.open){
    document.querySelectorAll("details.toolbar-help[open]").forEach(function(o){
      if(o !== det) o.removeAttribute("open");
    });
  }
  document.querySelectorAll(".personal-toolbar.help-open,.group-toolbar.help-open,.pool-panel.help-open").forEach(function(tb){
    if(!tb.querySelector("details.toolbar-help[open]")) tb.classList.remove("help-open");
  });
  var bar = det.closest(".personal-toolbar,.group-toolbar,.pool-panel");
  if(bar) bar.classList.toggle("help-open", !!det.open);
}, true);
document.addEventListener("click", function(ev){
  document.querySelectorAll("details.toolbar-help[open]").forEach(function(o){
    if(!o.contains(ev.target)) o.removeAttribute("open");
  });
});
document.addEventListener("keydown", function(ev){
  if(ev.key !== "Escape") return;
  document.querySelectorAll("details.toolbar-help[open]").forEach(function(o){ o.removeAttribute("open"); });
});
if($("helpCloseBtn")) $("helpCloseBtn").addEventListener("click", closeHelp);
if($("helpCloseBtn2")) $("helpCloseBtn2").addEventListener("click", closeHelp);
if($("helpDialog")) $("helpDialog").addEventListener("click", function(ev){ if(ev.target === this) closeHelp(); });
$("optionsCloseBtn").addEventListener("click", function(){ setDrawer(false); });
function refreshHeicCacheInfo(){
  var el = $("heicCacheInfo"); if(!el) return;
  heicCacheStats().then(function(s){
    el.textContent = "全部格式縮圖快取在瀏覽器（不寫入照片資料夾），卡片用小圖顯示、捲動較順，重開網頁秒出預覽；點放大仍看原圖真實大小，不存大圖快取。300 天未用自動清除，上限 100MB（超過自動刪最舊的）。目前快取 " +
      s.count + " 張、約 " + (s.bytes / 1048576).toFixed(1) + " MB。";
  });
}
if($("clearHeicCacheBtn")) $("clearHeicCacheBtn").addEventListener("click", function(){
  clearHeicCache().then(refreshHeicCacheInfo).catch(refreshHeicCacheInfo);
});
refreshHeicCacheInfo();
$("drawerOverlay").addEventListener("click", function(){ setDrawer(false); });
function applyThumb(){
  /* 三種縮圖大小分開保存、各自套用：證件照／沙龍照共用 .grid，
     依目前模式取對應值；生活照用 --gthumb，互不影響 */
  $("thumbPersonalSize").value = state.thumbPersonal;
  $("thumbSalonSize").value = state.thumbSalon;
  $("thumbGroupSize").value = state.thumbGroup;
  $("thumbPersonalValue").textContent = state.thumbPersonal + "px";
  $("thumbSalonValue").textContent = state.thumbSalon + "px";
  $("thumbGroupValue").textContent = state.thumbGroup + "px";
  document.documentElement.style.setProperty("--thumb",
    (state.mode === "salon" ? state.thumbSalon : state.thumbPersonal) + "px");
  document.documentElement.style.setProperty("--gthumb", state.thumbGroup + "px");
}
function setMode(mode){
  state.mode = mode;
  if(isPersonalMode(mode)){
    /* 還沒完成切分先顯示調整切分；完成後座號清單為預設 */
    state.personalView = state.splitDone ? "seats" : "split";
    state.currentSeatFrom = null;
    state.seatViewIdx = null;
  }
  updateTopbar();
  applyThumb();
  render();
}
$("startNumber").addEventListener("change", render);
$("splitOrderSelect").addEventListener("change", function(ev){
  state.splitOrder = ev.target.value === "seatOrder"
    ? "seatOrder" : "unfinishedTop";
  render();
  window.scrollTo(0, 0);
  showBanner(state.splitOrder === "seatOrder"
    ? "切分顯示順序已改為依座號順序（01、02…往下，未切分的那一號在最下面）。"
    : "切分顯示順序已改為未切分在上：正在切的那一號固定最上面，切好的往下放。", "info");
});
$("groupCount").addEventListener("change", function(ev){
  var v = parseInt(ev.target.value, 10);
  if(!isFinite(v) || v < 1){
    ev.target.value = state.groupCountVal;
    return;
  }
  if(v > 50) v = 50;
  ev.target.value = v;
  var old = state.groupCountVal;
  state.groupCountVal = v;
  if(state.currentGroup > v) state.currentGroup = v;
  if(state.currentGroupDetail != null && state.currentGroupDetail > v){
    state.currentGroupDetail = null;
    if(state.groupView === "group") state.groupView = "groups";
  }
  if(v < old){
    var returned = state.photos.filter(function(p){
      var a = state.assignments[p.id];
      return a && a.group > v;
    });
    if(returned.length){
      applyAssignmentChanges(
        returned.map(function(p){ return {id:p.id, next:null}; }),
        "組數調小退回");
      state.groupStatus = "組數改為 " + v + " 組，已將原屬第" + (v+1) + "組之後的 " +
        returned.length + " 張退回未分配。";
      showBanner("組數改為 " + v + " 組：已將 " + returned.length +
        " 張原屬被移除組別的照片退回未分配。", "warn");
    } else {
      state.groupStatus = "組數改為 " + v + " 組。";
    }
  } else if(v > old){
    state.groupStatus = "組數改為 " + v + " 組。";
  }
  render();
});
function applyZoomRatio(){
  document.documentElement.style.setProperty("--zoom-pct", String(state.zoomRatio));
  var sel = $("zoomRatio");
  if(sel) sel.value = String(state.zoomRatio);
}
function uiScaleFactor(){
  var v = parseInt(state.uiScale, 10);
  return ([70, 80, 90, 100, 110, 120].indexOf(v) >= 0 ? v : 100) / 100;
}
function applyUiScale(){
  /* 整體介面縮放（字體、按鈕、卡片一起）：解析度較小的螢幕調 80/90% 就不會看起來很大。
     用 CSS zoom（Chrome/Edge 支援，本程式目標瀏覽器），版面會重新排版不是硬縮圖 */
  var f = uiScaleFactor();
  document.documentElement.style.zoom = f === 1 ? "" : String(f);
  var sel = $("uiScale");
  if(sel) sel.value = String(Math.round(f * 100));
}
$("uiScale").addEventListener("change", function(ev){
  var v = parseInt(ev.target.value, 10);
  if([70, 80, 90, 100, 110, 120].indexOf(v) < 0) v = 100;
  state.uiScale = v;
  applyUiScale();
  scheduleAutosaveCheck();
  showBanner("畫面大小已設為 " + v + "%：整個介面（字體、按鈕、卡片）一起" +
    (v < 100 ? "縮小" : v > 100 ? "放大" : "回到原始大小") + "，設定會記住。", "info");
});
$("groupAutoAdvance").addEventListener("change", function(ev){
  state.groupAutoAdvance = ev.target.value !== "stay";
  scheduleAutosaveCheck();
  showBanner(state.groupAutoAdvance
    ? "生活照分組後自動跳下一組：點「切到這裡（之前歸第N組）」或圈選成功後，上方自動跳下一組（最後一組繞回第1組）。證件照／沙龍照切分照常跳號，不受此設定影響。"
    : "生活照分組後不自動跳：點切分或圈選成功後停在目前組，可繼續分同一組，換組請在上方「先選組」手動選。證件照／沙龍照切分照常跳號，不受此設定影響。", "info");
  render();
});
$("zoomRatio").addEventListener("change", function(ev){
  var v = parseInt(ev.target.value, 10);
  if([100, 98, 95, 90, 85, 80, 75].indexOf(v) < 0) v = 100;
  state.zoomRatio = v;
  applyZoomRatio();
  scheduleAutosaveCheck();
  showBanner("照片放大上限已設為 " + v + "%：之後點照片放大，圖會佔視窗寬／高的 " + v + "% 上限。", "info");
});
[["thumbPersonalSize", "thumbPersonal"],
 ["thumbSalonSize", "thumbSalon"],
 ["thumbGroupSize", "thumbGroup"]].forEach(function(pair){
  $(pair[0]).addEventListener("input", function(ev){
    state[pair[1]] = clampInt(ev.target.value, 80, 340, state[pair[1]]);
    applyThumb();
    scheduleAutosaveCheck();
  });
});
$("clearPersonalSplitsBtn").addEventListener("click", function(){
  clearSplitsForMode("personal");
});
$("clearSalonSplitsBtn").addEventListener("click", function(){
  clearSplitsForMode("salon");
});
var settingsRenderTimer = null;
function scheduleSettingsRender(){
  if(settingsRenderTimer) clearTimeout(settingsRenderTimer);
  settingsRenderTimer = setTimeout(function(){ render(); }, 350);
}
["classPrefix", "studentNames", "portraitDirName", "recordFileName",
 "salonDirName", "salonRecordFileName", "albumDirName"]
  .forEach(function(id){
    $(id).addEventListener("input", scheduleSettingsRender);
    $(id).addEventListener("change", render);
  });
$("copyRecordPersonalBtn").addEventListener("click", function(){ copyRecord("personal"); });
$("copyRecordSalonBtn").addEventListener("click", function(){ copyRecord("salon"); });
$("downloadRecordPersonalBtn").addEventListener("click", function(){ downloadRecord("personal"); });
$("downloadRecordSalonBtn").addEventListener("click", function(){ downloadRecord("salon"); });
$("copyFilenamesPersonalBtn").addEventListener("click", function(){ copyFilenames("personal"); });
$("copyFilenamesSalonBtn").addEventListener("click", function(){ copyFilenames("salon"); });
$("copyFilenamesBtn").addEventListener("click", function(){ copyFilenames(state.mode); });
$("exportWordRosterBtn").addEventListener("click", exportWordRoster);
$("clearPicksPersonalBtn").addEventListener("click", function(){
  clearPicksForMode("personal");
});
$("clearPicksSalonBtn").addEventListener("click", function(){
  clearPicksForMode("salon");
});
$("clearAlbumPicksBtn").addEventListener("click", async function(){
  var n = albumSelectedPhotos().length;
  if(!n){
    showBanner("目前沒有勾選「選入定案」，沒有可取消的勾選。", "warn");
    render();
    return;
  }
  var ok = await askConfirm("取消全部定案勾選",
    "<p>將取消全部 <b>" + n + " 張</b>「選入定案」勾選。</p>" +
    "<p>只取消勾選，不影響分組、不搬動檔案。</p>",
    "確認取消全部勾選");
  if(!ok) return;
  state.albumPicks = {};
  state.groupStatus = "已取消全部定案勾選（" + n +
    " 張），分組不變、檔案沒有搬動。";
  render();
});
$("clearAssignBtn").addEventListener("click", clearAssignments);
$("wall").addEventListener("pointerdown", function(ev){
  if(ev.target.closest && ev.target.closest("#poolGrid")) onPoolPointerDown(ev);
});
$("wall").addEventListener("pointermove", onPoolPointerMove);
$("wall").addEventListener("pointerup", onPoolPointerUp);
$("wall").addEventListener("pointercancel", onPoolPointerCancel);
$("wall").addEventListener("click", async function(ev){
  var viewBtn = ev.target.closest("[data-personal-view]");
  if(viewBtn){
    state.personalView = viewBtn.getAttribute("data-personal-view");
    if(state.personalView === "seats"){
      state.splitDone = true;
      state.currentSeatFrom = null;
      state.seatViewIdx = null;
    }
    render();
    window.scrollTo(0, 0);
    return;
  }
  var groupCard = ev.target.closest("[data-group-card]");
  if(groupCard){
    state.currentGroupDetail = parseInt(groupCard.getAttribute("data-group-card"), 10);
    state.currentGroup = state.currentGroupDetail;
    state.groupView = "group";
    state.groupStatus = "目前在第" + state.currentGroupDetail +
      "組：點卡片直接放大，點上方「切換組別」可看其他組；按「選入定案」挑照片，" +
      "要改組用卡片下方「改到…組」選單。";
    render();
    window.scrollTo(0, 0);
    return;
  }
  var groupViewBtn = ev.target.closest("[data-group-view]");
  if(groupViewBtn){
    var gv = groupViewBtn.getAttribute("data-group-view");
    if(gv === "adjust"){
      state.groupView = "adjust";
      state.currentGroupDetail = null;
      state.groupStatus = allAssigned()
        ? "調整分組：全部都進到分組了，可退回或改組。"
        : (state.groupAutoAdvance
        ? "調整分組：先在上方「先選組」選好組別，再到左側「再切組」區點「切到這裡（之前歸目前組）」切分（最後一組繞回第1組），或拉框圈選歸入目前組、成功後自動跳下一組（可在選項改不自動跳）。"
        : "調整分組：先在上方「先選組」選好組別，再到左側「再切組」區點「切到這裡（之前歸目前組）」切分（切分後停在目前組），或拉框圈選歸入目前組、成功後停在目前組不自動跳（可在選項改回自動跳）。");
    } else if(gv === "groups" && allAssigned()){
      state.groupView = "groups";
      state.currentGroupDetail = null;
      state.groupStatus = "組別清單：點組別進入該組挑照片。";
    }
    render();
    window.scrollTo(0, 0);
    return;
  }
  var seatCard = ev.target.closest("[data-seat-from]");
  if(seatCard){
    state.currentSeatFrom = parseInt(seatCard.getAttribute("data-seat-from"), 10);
    state.personalView = "seat";
    var seg = null;
    computeSegments().forEach(function(s){
      if(s.from === state.currentSeatFrom) seg = s;
    });
    var pick = seg ? segPickPhoto(seg) : null;
    state.seatViewIdx = pick ? state.photos.indexOf(pick) : null;
    render();
    window.scrollTo(0, 0);
    return;
  }
  var seatPreview = ev.target.closest("[data-seat-preview]");
  if(seatPreview){
    var spIdx = parseInt(seatPreview.getAttribute("data-seat-preview"), 10);
    var spSeg = segmentOfPhoto(spIdx);
    var list = spSeg ? spSeg.photoIdxs.slice() : [spIdx];
    openLightbox(spIdx, list);
    return;
  }
  var seatPick = ev.target.closest("[data-seat-pick]");
  if(seatPick){
    confirmSeatPick(parseInt(seatPick.getAttribute("data-seat-pick"), 10));
    return;
  }
  var clearSeatPick = ev.target.closest("[data-clear-seat-pick]");
  if(clearSeatPick){
    clearPersonalPick(parseInt(clearSeatPick.getAttribute("data-clear-seat-pick"), 10));
    showBanner("已取消這位學生的選定，可重新挑選，或返回座號清單。", "info");
    render();
    return;
  }
  var albumBtn = ev.target.closest("[data-album-idx]");
  if(albumBtn){
    var aResult = toggleAlbumPick(parseInt(albumBtn.getAttribute("data-album-idx"), 10));
    if(aResult){
      state.groupStatus = aResult.picked
        ? "已將 " + aResult.photo.name + " 選入定案（第" + aResult.group +
          "組）。選入定案共 " + albumCounts().total + " 張。"
        : "已取消 " + aResult.photo.name + " 的定案選取。選入定案共 " +
          albumCounts().total + " 張。";
    }
    render();
    return;
  }
  var albumAll = ev.target.closest("[data-album-all]");
  if(albumAll){
    var ag = parseInt(albumAll.getAttribute("data-album-all"), 10);
    state.photos.forEach(function(p){
      if(state.assignments[p.id] && state.assignments[p.id].group === ag){
        state.albumPicks[p.id] = true;
      }
    });
    state.groupStatus = "第" + ag + "組已全選入定案。選入定案共 " +
      albumCounts().total + " 張。";
    render();
    return;
  }
  var albumNone = ev.target.closest("[data-album-none]");
  if(albumNone){
    var ng = parseInt(albumNone.getAttribute("data-album-none"), 10);
    state.photos.forEach(function(p){
      if(state.assignments[p.id] && state.assignments[p.id].group === ng){
        delete state.albumPicks[p.id];
      }
    });
    state.groupStatus = "第" + ng + "組已取消定案全選。選入定案共 " +
      albumCounts().total + " 張。";
    render();
    return;
  }
  var switchGroupBtn = ev.target.closest("[data-switch-group]");
  if(switchGroupBtn){
    /* 組別詳情畫面：點組別按鈕是切換到該組看照片，不是改組目標 */
    var sg = parseInt(switchGroupBtn.getAttribute("data-switch-group"), 10);
    state.currentGroupDetail = sg;
    state.currentGroup = sg;
    state.groupView = "group";
    state.groupStatus = "目前在第" + sg + "組：點卡片直接放大，點上方「切換組別」可看其他組；" +
      "按「選入定案」挑照片，要改組用卡片下方「改到…組」選單。";
    render();
    window.scrollTo(0, 0);
    return;
  }
  var groupBtn = ev.target.closest("[data-group-btn]");
  if(groupBtn){
    state.currentGroup = parseInt(groupBtn.getAttribute("data-group-btn"), 10);
    state.groupStatus = "已選第" + state.currentGroup +
      "組，第一張未分配是第" + state.currentGroup + "組起點：" +
      (state.groupAutoAdvance
        ? "點「切到這裡（之前歸第" + state.currentGroup + "組）」切分（切分後自動跳下一組" +
          (state.currentGroup >= groupCount() && groupCount() > 1 ? "，繞回第1組第二輪" : "") + "）"
        : "點「切到這裡（之前歸第" + state.currentGroup + "組）」切分（切分後停在第" + state.currentGroup + "組）") +
      "，或拉框圈選進第" + state.currentGroup + "組、成功後" + (state.groupAutoAdvance ? "自動跳下一組" : "停在目前組不自動跳") + "。";
    render();
    return;
  }
  var finishSplitBtn = ev.target.closest("[data-finish-group-split]");
  if(finishSplitBtn){
    if(state.mode !== "group" || state.running) return;
    finishGroupSplit();
    window.scrollTo(0, 0);
    return;
  }
  var assignGroupBtn = ev.target.closest("[data-assign-group-idx]");
  if(assignGroupBtn){
    if(state.mode !== "group" || state.running) return;
    var agIdx = parseInt(assignGroupBtn.getAttribute("data-assign-group-idx"), 10);
    var agPhoto = state.photos[agIdx];
    if(agPhoto && !state.assignments[agPhoto.id]){
      state.lastPoolAnchor = agIdx;
      splitGroupAt(agIdx);
    }
    return;
  }
  var zoom = ev.target.closest("[data-zoom]");
  if(zoom){
    var zIdx = parseInt(zoom.getAttribute("data-zoom"), 10);
    if(state.mode === "group") openGroupLightbox(zIdx);
    else openLightbox(zIdx);
    return;
  }
  var returnBtn = ev.target.closest("[data-return-idx]");
  if(returnBtn){
    var rIdx = parseInt(returnBtn.getAttribute("data-return-idx"), 10);
    var rPhoto = state.photos[rIdx];
    var rGroup = rPhoto && state.assignments[rPhoto.id]
      ? state.assignments[rPhoto.id].group : null;
    var rOk = await askConfirm("退回未分配",
      "<p>將把 <b>" + esc(rPhoto ? rPhoto.name : "") + "</b>" +
      (rGroup ? " 從第" + rGroup + "組" : "") +
      "退回「未分配」區，之後要重新拉框分組" +
      (rPhoto && state.albumPicks[rPhoto.id]
        ? "，它勾選的「選入定案」也會取消" : "") + "。</p>",
      "確認退回");
    if(!rOk) return;
    returnPhotos([rPhoto], "退回一張");
    return;
  }
  var returnGroup = ev.target.closest("[data-return-group]");
  if(returnGroup){
    var g = parseInt(returnGroup.getAttribute("data-return-group"), 10);
    var photos = state.photos.filter(function(p){
      var a = state.assignments[p.id];
      return a && a.group === g;
    });
    var gPicked = photos.filter(function(p){ return state.albumPicks[p.id]; }).length;
    var gOk = await askConfirm("第" + g + "組全部退回",
      "<p>將把第" + g + "組的 <b>" + photos.length +
      " 張</b>照片全部退回「未分配」區，之後要重新拉框分組。</p>" +
      (gPicked
        ? "<p>其中勾選「選入定案」的 <b>" + gPicked +
          " 張</b>也會取消勾選，不會自動恢復。</p>"
        : ""),
      "確認全部退回");
    if(!gOk) return;
    returnPhotos(photos, "第" + g + "組全部退回");
    return;
  }
  if(ev.target.closest("select")) return; /* 改組選單交給 change 事件，不放大 */
  var assignedCard = ev.target.closest("[data-assigned-idx]");
  if(assignedCard && state.mode === "group"){
    /* 組別詳情與右側已分配區都一樣：點卡片（縮圖區）直接放大，
       跟證件照選片相同，不分配、不改組。卡片下方按鈕已在上方各自處理並 return，
       這裡再擋一次 button/select，確保按按鈕不會同時放大。 */
    if(ev.target.closest("button, select")) return;
    openGroupLightbox(parseInt(assignedCard.getAttribute("data-assigned-idx"), 10));
    return;
  }
  var splitBtn = ev.target.closest("[data-split]");
  if(splitBtn){
    captureAnchor(splitBtn.closest("[data-card-idx]"));
    var idx = parseInt(splitBtn.getAttribute("data-split"), 10);
    if(state.splits[idx]){
      delete state.splits[idx];
      delete state.overrides[idx];
    } else {
      state.splits[idx] = true;
    }
    prunePhotoSeg();
    render();
    return;
  }
  var thumb = ev.target.closest("[data-preview]");
  if(thumb) openLightbox(parseInt(thumb.getAttribute("data-preview"), 10));
});
/* 證件照切分：拖曳卡片到另一號調整歸屬。
   2026-12-28 改 pointer 事件自製拖曳：原 HTML5 drag & drop 在 Dai 的瀏覽器
   拖不動（卡片大部分是按鈕、畫面大小縮放、content-visibility 都可能干擾），
   pointer 版整張卡片（切分按鈕除外）按住拖即可，點擊放大不受影響。 */
var cardDrag = null;
var suppressCardClickUntil = 0;
function clearDropTargets(){
  document.querySelectorAll(".segment.drop-target").forEach(function(el){
    el.classList.remove("drop-target");
  });
}
function cardDragSegmentAt(x, y){
  var el = document.elementFromPoint ? document.elementFromPoint(x, y) : null;
  return el && el.closest ? el.closest("[data-seg-from]") : null;
}
function cardDragCleanup(){
  if(cardDrag && cardDrag.ghost) cardDrag.ghost.remove();
  if(cardDrag && cardDrag.card) cardDrag.card.classList.remove("dragging");
  if(cardDrag && cardDrag.raf) cancelAnimationFrame(cardDrag.raf);
  cardDrag = null;
  clearDropTargets();
}
function cardDragAutoScroll(){
  if(!cardDrag || !cardDrag.active) return;
  if(cardDrag.lastY < 90) window.scrollBy(0, -18);
  else if(cardDrag.lastY > window.innerHeight - 90) window.scrollBy(0, 18);
  cardDrag.raf = requestAnimationFrame(cardDragAutoScroll);
}
$("wall").addEventListener("pointerdown", function(ev){
  if(ev.pointerType === "touch" || (ev.button != null && ev.button !== 0)) return;
  if(!isPersonalMode(state.mode) || state.personalView !== "split" || state.running) return;
  if(ev.target.closest && ev.target.closest(".split-btn, input, select, textarea")) return;
  var card = ev.target.closest ? ev.target.closest("[data-drag-idx]") : null;
  if(!card) return;
  cardDrag = {idx: parseInt(card.getAttribute("data-drag-idx"), 10), card: card,
    startX: ev.clientX, startY: ev.clientY, lastY: ev.clientY, active: false, ghost: null, raf: null};
});
document.addEventListener("pointermove", function(ev){
  if(!cardDrag) return;
  cardDrag.lastY = ev.clientY;
  if(!cardDrag.active){
    if(Math.hypot(ev.clientX - cardDrag.startX, ev.clientY - cardDrag.startY) < 7) return;
    cardDrag.active = true;
    cardDrag.card.classList.add("dragging");
    var rect = cardDrag.card.getBoundingClientRect();
    var ghost = cardDrag.card.cloneNode(true);
    ghost.classList.add("card-drag-ghost");
    ghost.removeAttribute("data-drag-idx");
    ghost.style.width = (rect.width / uiScaleFactor()) + "px";
    document.body.appendChild(ghost);
    cardDrag.ghost = ghost;
    cardDrag.offsetX = ev.clientX - rect.left;
    cardDrag.offsetY = ev.clientY - rect.top;
    cardDrag.raf = requestAnimationFrame(cardDragAutoScroll);
  }
  ev.preventDefault();
  var zf = uiScaleFactor();
  cardDrag.ghost.style.left = ((ev.clientX - cardDrag.offsetX) / zf) + "px";
  cardDrag.ghost.style.top = ((ev.clientY - cardDrag.offsetY) / zf) + "px";
  var segEl = cardDragSegmentAt(ev.clientX, ev.clientY);
  document.querySelectorAll(".segment.drop-target").forEach(function(el){
    if(el !== segEl) el.classList.remove("drop-target");
  });
  if(segEl) segEl.classList.add("drop-target");
}, {passive: false});
document.addEventListener("pointerup", function(ev){
  if(!cardDrag) return;
  var drag = cardDrag;
  if(drag.active){
    var segEl = cardDragSegmentAt(ev.clientX, ev.clientY);
    suppressCardClickUntil = Date.now() + 350;
    cardDragCleanup();
    if(segEl) movePhotoToSegment(drag.idx, parseInt(segEl.getAttribute("data-seg-from"), 10));
  } else {
    cardDragCleanup();
  }
});
document.addEventListener("pointercancel", cardDragCleanup);
document.addEventListener("click", function(ev){
  if(Date.now() < suppressCardClickUntil && ev.target.closest &&
     ev.target.closest("[data-drag-idx]")){
    ev.preventDefault();
    ev.stopPropagation();
  }
}, true);
$("wall").addEventListener("change", async function(ev){
  var moveSelect = ev.target.closest("[data-move-group-idx]");
  if(moveSelect){
    var moveIdx = parseInt(moveSelect.getAttribute("data-move-group-idx"), 10);
    var targetGroup = parseInt(moveSelect.value, 10);
    var movePhoto = state.photos[moveIdx];
    if(movePhoto && isFinite(targetGroup) && targetGroup >= 1){
      var fromGroup = state.assignments[movePhoto.id]
        ? state.assignments[movePhoto.id].group : null;
      var mOk = await askConfirm("改到第" + targetGroup + "組",
        "<p>將把 <b>" + esc(movePhoto.name) + "</b>" +
        (fromGroup ? " 從第" + fromGroup + "組" : "") +
        "改到第" + targetGroup + "組。</p>",
        "確認改組");
      if(!mOk){ moveSelect.value = ""; return; }
      assignPhotos([movePhoto], targetGroup,
        "改到第" + targetGroup + "組");
      state.groupStatus = "已將 " + movePhoto.name +
        (fromGroup ? " 從第" + fromGroup + "組" : "") +
        "改到第" + targetGroup + "組。未分配剩 " + unassignedCount() + " 張。";
      render();
    }
    return;
  }
  var input = ev.target.closest("[data-override]");
  if(!input) return;
  captureAnchor(input.closest("[data-seg-from]"));
  var from = parseInt(input.getAttribute("data-from"), 10);
  var kind = input.getAttribute("data-override");
  if(!state.overrides[from]) state.overrides[from] = {};
  var v = parseInt(input.value, 10);
  state.overrides[from][kind] = (isFinite(v) && v >= 1) ? v : undefined;
  render();
  var segsAfter = computeSegments();
  var edited = null, nextSeg = null;
  segsAfter.forEach(function(seg, i){
    if(seg.from === from){ edited = seg; nextSeg = segsAfter[i + 1] || null; }
  });
  if(edited && isFinite(v) && v >= 1){
    showBanner("這一號已改為 " + pad2(edited.number) + " 號" +
      (edited.name ? "（" + edited.name + "）" : "") +
      "，之後切出的下一位會自動接 " + pad2(edited.number + 1) + " 號" +
      (nextSeg ? "；目前下一號已自動變成 " + pad2(nextSeg.number) + " 號" : "") +
      "，不用再手動改。進度已自動保存。", "info");
  } else if(edited){
    showBanner("已清除手動號碼，這一號回到自動編號 " + pad2(edited.number) +
      " 號，下一位自動接 " + pad2(edited.number + 1) + " 號。", "info");
  }
});
$("outputBtn").addEventListener("click", function(){
  if(state.mode === "group") moveToAlbum(); else outputPortrait();
});
$("returnAlbumBtn").addEventListener("click", returnLastAlbumMove);
$("confirmOk").addEventListener("click", function(){ closeConfirm(true); });
$("confirmCancel").addEventListener("click", function(){ closeConfirm(false); });
$("confirmDialog").addEventListener("cancel", function(){ closeConfirm(false); });
$("lbClose").addEventListener("click", closeLightbox);
$("lbZoomBtn").addEventListener("click", lbToggleZoom);
window.addEventListener("resize", function(){ if($("lightbox").open) lbApplyZoom(); });
(function(){
  var stage = $("lbStage"), img = $("lbImg");
  if(!stage || !img) return;
  stage.addEventListener("wheel", lbWheelZoom, {passive:false});
  var drag = null, suppressClick = false;
  stage.addEventListener("pointerdown", function(ev){
    drag = {x:ev.clientX, y:ev.clientY, ox:lbZoom.x, oy:lbZoom.y, moved:false};
    if(stage.setPointerCapture) try{ stage.setPointerCapture(ev.pointerId); }catch(e){}
  });
  stage.addEventListener("pointermove", function(ev){
    if(!drag) return;
    var dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
    if(!drag.moved && Math.hypot(dx, dy) < 5) return;
    drag.moved = true;
    img.classList.add("lb-dragging");
    lbZoom.x = drag.ox + dx;
    lbZoom.y = drag.oy + dy;
    lbApplyZoom();
  });
  var endDrag = function(){
    if(drag && drag.moved) suppressClick = true;
    drag = null;
    img.classList.remove("lb-dragging");
  };
  stage.addEventListener("pointerup", endDrag);
  stage.addEventListener("pointercancel", endDrag);
  stage.addEventListener("click", function(){
    if(suppressClick){ suppressClick = false; return; }
    lbToggleZoom();
  });
})();
$("lbPrev").addEventListener("click", function(){ lbStep(-1); });
$("lbNext").addEventListener("click", function(){ lbStep(1); });
$("lbActionBtn").addEventListener("click", function(){
  if(state.mode === "group"){
    var result = toggleAlbumPick(lbIndex);
    if(result){
      state.groupStatus = result.picked
        ? "已將 " + result.photo.name + " 選入定案（第" + result.group +
          "組）。選入定案共 " + albumCounts().total + " 張。"
        : "已取消 " + result.photo.name + " 的定案選取。選入定案共 " +
          albumCounts().total + " 張。";
      render();
      showLightbox();
    }
  } else if(state.personalView === "seat"){
    closeLightbox();
    confirmSeatPick(lbIndex);
  }
});
document.addEventListener("keydown", function(ev){
  if($("lightbox").open){
    if(ev.key === "ArrowLeft") lbStep(-1);
    if(ev.key === "ArrowRight") lbStep(1);
    return;
  }
  if(ev.key === "Escape" && drawerOpen() && !$("confirmDialog").open){
    setDrawer(false);
    return;
  }
  if(state.mode !== "group" || ev.ctrlKey || ev.metaKey || ev.altKey) return;
  var tag = ev.target && ev.target.tagName;
  if(tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
  if(/^[1-9]$/.test(ev.key)){
    var g = parseInt(ev.key, 10);
    if(g > groupCount()) return;
    if(state.groupView === "group"){
      /* 詳情畫面按數字鍵是切換到該組看照片 */
      state.currentGroupDetail = g;
      state.currentGroup = g;
      state.groupStatus = "目前在第" + g +
        "組：點卡片直接放大，點上方「切換組別」可看其他組；要改組用卡片下方「改到…組」選單。";
      render();
      window.scrollTo(0, 0);
      return;
    }
    state.currentGroup = g;
    state.groupStatus = "已選第" + state.currentGroup +
      "組，第一張未分配是第" + state.currentGroup + "組起點：" +
      (state.groupAutoAdvance
        ? "點「切到這裡（之前歸第" + state.currentGroup + "組）」切分（切分後自動跳下一組" +
          (state.currentGroup >= groupCount() && groupCount() > 1 ? "，繞回第1組第二輪" : "") + "）"
        : "點「切到這裡（之前歸第" + state.currentGroup + "組）」切分（切分後停在第" + state.currentGroup + "組）") +
      "，或拉框圈選進第" + state.currentGroup + "組、成功後" + (state.groupAutoAdvance ? "自動跳下一組" : "停在目前組不自動跳") + "。";
    render();
  }
});

$("exportStateBtn").addEventListener("click", exportState);
$("importStateBtn").addEventListener("click", function(){
  if(!state.dirHandle || !state.photos.length){
    showBanner("請先按上方「" + modeLabel(state.mode) +
      "選資料夾」載入照片，再匯入狀態 JSON。", "err");
    return;
  }
  $("stateFileInput").click();
});
$("stateFileInput").addEventListener("change", function(ev){
  var file = ev.target.files && ev.target.files[0];
  ev.target.value = "";
  if(file) importStateFile(file);
});
$("downloadStateBtn").addEventListener("click", function(){
  if(!state.pendingStateDownload) return;
  downloadBlobFile(state.pendingStateDownload.filename,
    state.pendingStateDownload.text, "application/json");
  showBanner("已下載狀態 JSON「" + state.pendingStateDownload.filename +
    "」，請把它放回照片資料夾，下次選該資料夾就會自動回復；也可到「選項 → 進度保存」匯入。", "info");
});
$("clearStateBtn").addEventListener("click", clearSavedProgress);
$("clearBrowserStorageBtn").addEventListener("click", clearBrowserStorage);
document.addEventListener("visibilitychange", function(){
  if(document.hidden){
    checkSettingsChanged();
    if(autosaveTimer){ clearTimeout(autosaveTimer); autosaveTimer = null; }
    saveStateNow(false);
  }
});

/* 程式一開啟先從 localStorage 回復選項設定（還沒選資料夾就不用重填） */
loadSettingsFromLS();
if(lastSettingsSnapshot == null){
  lastSettingsSnapshot = JSON.stringify(collectSettings());
}
applyThumb();
applyZoomRatio();
applyUiScale();
applyUnsupportedEnvironment();
updateTopbar();
render();
loadRememberedFolders();
