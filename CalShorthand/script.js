// CalShorthand 日曆簡寫轉換 1.0.0
// 純文字簡寫 / Excel(xlsx,csv) / Google 日曆 ics 三向互轉，全部本機作業。
// Excel 讀寫用 SheetJS（xlsx 0.18.5，Apache-2.0），config.js 以 onDemand 宣告，
// 用到才載入，CDN 失敗退回 libs/xlsx.full.min.js 本機備援（需 Dai 上傳）。
(function () {
'use strict';
if (typeof HTMLDialogElement !== 'undefined' && !HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
}

/* ================= 設定 ================= */
var SETTINGS_KEY = 'calshorthand-options-v1';
var DEFAULT_PERIODS = [['08:40','09:20'],['09:30','10:10'],['10:25','11:05'],['11:15','11:55'],['13:05','13:45'],['13:55','14:35'],['14:50','15:30']];
function defaultSettings() {
  return {
    rangeSymbols: '~,-,～,—',   // 「到」符號，可多個逗號分隔
    repeatSymbol: 'x',          // 每週重複：1220x3
    plusSymbol: '+',            // 連續天：1225+2
    periodSymbol: '-',          // 節次：1228-2
    descMarkers: '內容：,內：,#', // 說明標記；# 專門說明（「 #說明」或行尾 #）
    locationSymbol: '@',
    categorySymbol: '!',        // 分類：!工作（可自訂）
    reminderSymbol: '^',        // 提醒：^提前1天（可自訂，不與分類衝突）
    symbolsVersion: 2,          // 符號預設版本（舊版 #分類/!提醒自動遷移）
    baseYear: 0,                // 0 = 今年
    pushNextYear: true,         // 已過的 MMDD 推到明年
    defaultDuration: 60,        // 有開始沒結束的預設分鐘數
    periods: DEFAULT_PERIODS.map(function (p) { return p.slice(); })
  };
}
function normalizeSettings(s) {
  var d = defaultSettings(); if (!s || typeof s !== 'object') return d;
  for (var k in d) if (s[k] !== undefined && s[k] !== null && s[k] !== '') d[k] = s[k];
  // 舊預設遷移：#分類 + !提醒（無版本標記）-> !分類 + ^提醒；使用者在新版自訂回舊符號會帶 symbolsVersion，不受影響
  if (s.symbolsVersion !== 2 && d.categorySymbol === '#' && d.reminderSymbol === '!') {
    d.categorySymbol = '!'; d.reminderSymbol = '^';
  }
  d.symbolsVersion = 2;
  d.baseYear = parseInt(d.baseYear, 10) || 0;
  d.defaultDuration = Math.max(1, parseInt(d.defaultDuration, 10) || 60);
  d.pushNextYear = d.pushNextYear !== false && d.pushNextYear !== 'false';
  if (!Array.isArray(d.periods) || d.periods.length !== 7) d.periods = DEFAULT_PERIODS.map(function (p) { return p.slice(); });
  d.periods = d.periods.map(function (p, i) {
    return (Array.isArray(p) && /^\d{1,2}:\d{2}$/.test(p[0]) && /^\d{1,2}:\d{2}$/.test(p[1])) ? [padTime(p[0]), padTime(p[1])] : DEFAULT_PERIODS[i].slice();
  });
  return d;
}
function loadSettings() {
  try { return normalizeSettings(JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null')); }
  catch (e) { return defaultSettings(); }
}
function saveSettings(s) { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch (e) {} }

/* ================= 日期小工具（用字串日期，避免時區位移） ================= */
function pad2(n) { return (n < 10 ? '0' : '') + n; }
function padTime(t) { var m = /^(\d{1,2}):(\d{2})$/.exec(t); return m ? pad2(+m[1]) + ':' + m[2] : t; }
function fmtDate(y, m, d) { return y + '-' + pad2(m) + '-' + pad2(d); }
function isValidDate(y, m, d) {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  var dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}
function dateParts(iso) { var p = iso.split('-'); return { y: +p[0], m: +p[1], d: +p[2] }; }
function addDays(iso, n) {
  var p = dateParts(iso), dt = new Date(p.y, p.m - 1, p.d + n);
  return fmtDate(dt.getFullYear(), dt.getMonth() + 1, dt.getDate());
}
function weekdayOf(iso) { var p = dateParts(iso); return new Date(p.y, p.m - 1, p.d).getDay(); } // 0=日
function todayISO(now) { return fmtDate(now.getFullYear(), now.getMonth() + 1, now.getDate()); }
function addMinutes(dateISO, time, mins) {
  var p = dateParts(dateISO), hm = time.split(':');
  var dt = new Date(p.y, p.m - 1, p.d, +hm[0], +hm[1] + mins);
  return { date: fmtDate(dt.getFullYear(), dt.getMonth() + 1, dt.getDate()), time: pad2(dt.getHours()) + ':' + pad2(dt.getMinutes()) };
}
function escRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function symbolList(str) {
  return String(str || '').split(/[,，、]/).map(function (x) { return x.trim(); }).filter(Boolean)
    .sort(function (a, b) { return b.length - a.length; });
}
function rangeAlt(settings) { return symbolList(settings.rangeSymbols).map(escRe).join('|'); }

// MMDD 的年份：基準年（或今年）；已過且開推明年 -> +1
function resolveMMDD(mm, dd, settings, now) {
  var base = settings.baseYear || now.getFullYear();
  if (!isValidDate(base, mm, dd)) {
    // 2/29 在非閏年基準：試明年
    if (isValidDate(base + 1, mm, dd)) return fmtDate(base + 1, mm, dd);
    return null;
  }
  var iso = fmtDate(base, mm, dd);
  if (settings.pushNextYear && iso < todayISO(now)) {
    if (isValidDate(base + 1, mm, dd)) return fmtDate(base + 1, mm, dd);
  }
  return iso;
}
// 跨日結束 MMDD：以開始年為準，結束比開始早 -> 明年（跨年）
function resolveEndMMDD(mm, dd, startISO) {
  var y = dateParts(startISO).y;
  if (!isValidDate(y, mm, dd)) return isValidDate(y + 1, mm, dd) ? fmtDate(y + 1, mm, dd) : null;
  var iso = fmtDate(y, mm, dd);
  if (iso < startISO && isValidDate(y + 1, mm, dd)) iso = fmtDate(y + 1, mm, dd);
  return iso;
}

/* ================= 時間解析 ================= */
var CN_NUM = { '零':0,'一':1,'二':2,'兩':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9 };
function cnNumber(s) {
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  if (s === '十') return 10;
  var m = /^([一二兩三四五六七八九])?十([一二三四五六七八九])?$/.exec(s);
  if (m) return (m[1] ? CN_NUM[m[1]] : 1) * 10 + (m[2] ? CN_NUM[m[2]] : 0);
  return CN_NUM[s] !== undefined ? CN_NUM[s] : null;
}
// 解析一個時間字串 -> 'HH:MM' 或 null。支援 14:00 / 1400 / 下午2點 / 晚上7點半 / 上午9點15分
function parseTimeStr(s) {
  if (s == null) return null;
  s = String(s).trim();
  var m = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (m) return (+m[1] <= 23 && +m[2] <= 59) ? pad2(+m[1]) + ':' + m[2] : null;
  m = /^(\d{2})(\d{2})$/.exec(s);
  if (m) return (+m[1] <= 23 && +m[2] <= 59) ? m[1] + ':' + m[2] : null;
  m = /^(凌晨|清晨|早上|上午|中午|下午|傍晚|晚上|夜裡|夜里)?\s*(\d{1,2}|[一二兩三四五六七八九十]+)\s*(?:點|时|時|:|：)\s*(半|(\d{1,2}|[一二三四五六七八九十]+)\s*分?)?$/.exec(s);
  if (m) {
    var h = cnNumber(m[2]); if (h === null || h > 24) return null;
    var min = m[3] === '半' ? 30 : (m[4] !== undefined ? cnNumber(m[4]) : 0);
    if (min === null || min > 59) return null;
    var ap = m[1] || '';
    if ((ap === '下午' || ap === '傍晚' || ap === '晚上' || ap === '夜裡' || ap === '夜里') && h < 12) h += 12;
    else if (ap === '中午' && h < 11) h += 12;
    else if ((ap === '凌晨' || ap === '清晨') && h === 12) h = 0;
    if (h > 23) return null;
    return pad2(h) + ':' + pad2(min);
  }
  return null;
}
// 從字串開頭吃一個時間（可含中文時段），回傳 {time, rest} 或 null
var TIME_HEAD_RE = /^((?:凌晨|清晨|早上|上午|中午|下午|傍晚|晚上|夜裡|夜里)\s*(?:\d{1,2}|[一二兩三四五六七八九十]+)\s*(?:點|时|時)\s*(?:半|(?:\d{1,2}|[一二三四五六七八九十]+)\s*分?)?|\d{1,2}:\d{2}|\d{4})(?=\s|$|[^\d])/;
function eatTime(s) {
  var m = TIME_HEAD_RE.exec(s); if (!m) return null;
  // 分開寫的四碼時間 1400 後面要接空白/結尾，避免把 2026年度 誤認成 20:26
  if (/^\d{4}$/.test(m[1])) { var nx = s.charAt(m[1].length); if (nx && !/\s/.test(nx)) return null; }
  var t = parseTimeStr(m[1].replace(/\s+/g, ''));
  if (!t) return null;
  return { time: t, rest: s.slice(m[1].length) };
}
// 從開頭吃時間或時間區間：14:00 / 1400~1600 / 14:00-16:00 / 下午2點到4點（到符號自訂）
function eatTimeRange(s, settings) {
  var first = eatTime(s); if (!first) return null;
  var rest = first.rest.replace(/^\s+/, '');
  var ra = rangeAlt(settings);
  if (ra) {
    var m = new RegExp('^(?:' + ra + ')\\s*').exec(rest);
    if (m) {
      var second = eatTime(rest.slice(m[0].length));
      if (second) return { start: first.time, end: second.time, rest: second.rest };
    }
  }
  return { start: first.time, end: null, rest: first.rest };
}

/* ================= 說明/地點/分類/提醒 擷取 ================= */
function parseReminderText(s) {
  // 提前1天 / 提前30分鐘 / 提前1小時 / 1天 / 30分 / 1h / 1d
  var m = /^(?:提前)?\s*(\d+)\s*(天|日|小時|时|時|分鐘|分钟|分|d|h|m)$/i.exec(String(s).trim());
  if (!m) return null;
  var n = +m[1], u = m[2].toLowerCase();
  if (u === '天' || u === '日' || u === 'd') return n * 1440;
  if (u === '小時' || u === '时' || u === '時' || u === 'h') return n * 60;
  return n;
}
function reminderText(mins) {
  if (mins % 1440 === 0) return '提前' + (mins / 1440) + '天';
  if (mins % 60 === 0) return '提前' + (mins / 60) + '小時';
  return '提前' + mins + '分鐘';
}
// 把一行拆成 head（日期+標題）與 meta（說明/地點/分類/提醒）
function extractMeta(line, settings) {
  var desc = '', location = '', category = '', reminder = null;
  var s = line;
  var markers = symbolList(settings.descMarkers);
  // 1) 說明標記：內容：/內：/自訂；# 專門說明（space#說明，不再猜分類）
  var cut = -1, cutLen = 0;
  markers.forEach(function (mk) {
    if (mk === '#') {
      var hm = /\s#\s*/.exec(s);
      if (hm && hm.index > 0 && (cut < 0 || hm.index < cut)) { cut = hm.index; cutLen = hm[0].length; }
      return;
    }
    var idx = s.indexOf(mk);
    if (idx > 0 && (cut < 0 || idx < cut)) { cut = idx; cutLen = mk.length; }
  });
  if (cut >= 0) { desc = s.slice(cut + cutLen).trim(); s = s.slice(0, cut).trim(); }
  // 2) 提醒/地點/分類 token：先掃 head，沒掃到的再掃說明段（標記順序不限）
  function extractTokens(str, isDesc) {
    if (settings.reminderSymbol && reminder === null) {
      var rre = new RegExp('(^|\\s)' + escRe(settings.reminderSymbol) + '\\s*(提前\\s*\\d+\\s*(?:天|日|小時|分鐘|分)|\\d+\\s*(?:天|日|小時|分鐘|分|d|h|m))(?=\\s|$)', 'i');
      var rm = rre.exec(str);
      if (rm) { reminder = parseReminderText(rm[2]); str = (str.slice(0, rm.index) + ' ' + str.slice(rm.index + rm[0].length)).trim(); }
    }
    if (settings.locationSymbol && !location) {
      var lre = new RegExp('(^|\\s)' + escRe(settings.locationSymbol) + '([^\\s' + escRe(settings.categorySymbol || '!') + escRe(settings.reminderSymbol || '^') + ']+)');
      var lm = lre.exec(str);
      if (lm) { location = lm[2]; str = (str.slice(0, lm.index) + ' ' + str.slice(lm.index + lm[0].length)).trim(); }
    }
    if (settings.categorySymbol && !category) {
      var cre = new RegExp('(^|\\s)' + escRe(settings.categorySymbol) + '(\\S.*)$');
      var cm = cre.exec(str);
      if (cm) {
        var tail = cm[2].trim();
        if (!/\s/.test(tail)) {
          category = tail; str = str.slice(0, cm.index).trim();
        }
      }
    }
    return str.replace(/\s+/g, ' ').trim();
  }
  s = extractTokens(s, false);
  if (desc) desc = extractTokens(desc, true);
  // 3) 行尾括號備註：(備註) / （備註）
  var pm = /\s*[（(]([^（()）]+)[）)]\s*$/.exec(s);
  if (pm && !/^(平|假日|平日)$/.test(pm[1].trim())) {
    desc = desc ? desc + '\n' + pm[1].trim() : pm[1].trim();
    s = s.slice(0, pm.index).trim();
  }
  return { head: s.replace(/\s+/g, ' ').trim(), description: desc, location: location, category: category, reminderMinutes: reminder };
}

/* ================= 事件建立 ================= */
function makeEvent(o) {
  return {
    title: o.title || '', allDay: !!o.allDay,
    startDate: o.startDate, startTime: o.allDay ? null : (o.startTime || null),
    endDate: o.endDate || o.startDate, endTime: o.allDay ? null : (o.endTime || null),
    location: o.location || '', description: o.description || '', category: o.category || '',
    reminderMinutes: (o.reminderMinutes === undefined ? null : o.reminderMinutes),
    rrule: o.rrule || null
  };
}
function timedEvent(dateISO, startTime, endTime, settings, base) {
  var end;
  if (endTime) {
    end = { date: dateISO, time: endTime };
    if (endTime <= startTime) end.date = addDays(dateISO, 1); // 跨午夜
  } else {
    end = addMinutes(dateISO, startTime, settings.defaultDuration);
  }
  var ev = makeEvent(Object.assign({}, base, { allDay: false, startDate: dateISO, startTime: startTime, endDate: end.date, endTime: end.time }));
  return ev;
}

/* ================= 一行簡寫解析 ================= */
var WEEKDAY_CN = { '日':0,'天':0,'一':1,'二':2,'三':3,'四':4,'五':5,'六':6 };
var WEEKDAY_ICS = ['SU','MO','TU','WE','TH','FR','SA'];
var WEEKDAY_LABEL = ['日','一','二','三','四','五','六'];

function normalizeLine(line) {
  // 全形數字轉半形（不動全形冒號，說明標記要用）
  return String(line).replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); }).trim();
}

// 解析一行 -> {events:[...]} 或 {error:'原因'}
function parseLine(rawLine, settings, now) {
  settings = normalizeSettings(settings); now = now || new Date();
  var line = normalizeLine(rawLine);
  if (!line) return { events: [] };
  var meta = extractMeta(line, settings);
  var s = meta.head;
  var base = { location: meta.location, description: meta.description, category: meta.category, reminderMinutes: meta.reminderMinutes };
  function finish(events, title) {
    title = String(title || '').replace(/^[\s:：、,，-]+/, '').trim();
    if (!title) return { error: '缺少標題' };
    events.forEach(function (ev) { ev.title = title; });
    return { events: events };
  }
  function withTime(dateISO, rest, rrule) {
    // rest 開頭可能是時間/時間區間，否則全天
    var tr = eatTimeRange(rest.replace(/^\s+/, ''), settings);
    if (tr && (tr.rest === '' || /^\s/.test(tr.rest) || /^[^\d\s]/.test(tr.rest))) {
      var ev = timedEvent(dateISO, tr.start, tr.end, settings, base);
      if (rrule) ev.rrule = rrule;
      return finish([ev], tr.rest);
    }
    var ev2 = makeEvent(Object.assign({}, base, { allDay: true, startDate: dateISO, endDate: dateISO }));
    if (rrule) ev2.rrule = rrule;
    return finish([ev2], rest);
  }

  var m, ra = rangeAlt(settings);
  var repeatRe = settings.repeatSymbol ? new RegExp('^' + escRe(settings.repeatSymbol) + '(\\d+)', 'i') : null;

  /* --- 每週X / 每月N日 / 每天 --- */
  m = /^(?:每週|每星期|每周|每禮拜)([一二三四五六日天])\s*(.*)$/.exec(s);
  if (m) {
    var wd = WEEKDAY_CN[m[1]], rest = m[2], count = null;
    var rm2 = repeatRe && repeatRe.exec(rest);
    if (rm2) { count = +rm2[1]; rest = rest.slice(rm2[0].length); }
    if (count !== null && (count < 1 || count > 520)) return { error: '重複次數不合理：' + count };
    var d0 = todayISO(now), delta = (wd - weekdayOf(d0) + 7) % 7;
    return withTime(addDays(d0, delta), rest, { freq: 'WEEKLY', byday: WEEKDAY_ICS[wd], count: count });
  }
  m = /^每月(\d{1,2})日\s*(.*)$/.exec(s);
  if (m) {
    var dom = +m[1]; if (dom < 1 || dom > 31) return { error: '每月日期不正確：' + dom };
    var restM = m[2], countM = null, rm3 = repeatRe && repeatRe.exec(restM);
    if (rm3) { countM = +rm3[1]; restM = restM.slice(rm3[0].length); }
    var y = now.getFullYear(), mo = now.getMonth() + 1, startM = null;
    for (var i = 0; i < 24 && !startM; i++) {
      if (isValidDate(y, mo, dom) && fmtDate(y, mo, dom) >= todayISO(now)) startM = fmtDate(y, mo, dom);
      mo++; if (mo > 12) { mo = 1; y++; }
    }
    return withTime(startM, restM, { freq: 'MONTHLY', bymonthday: dom, count: countM });
  }
  m = /^每天\s*(.*)$/.exec(s);
  if (m) {
    var restD = m[1], countD = null, rm4 = repeatRe && repeatRe.exec(restD);
    if (rm4) { countD = +rm4[1]; restD = restD.slice(rm4[0].length); }
    return withTime(todayISO(now), restD, { freq: 'DAILY', count: countD });
  }

  /* --- 相對日期 --- */
  m = /^(今天|明天|後天|大後天|昨天|月底|本月底|下個月底|下月月底)\s*(.*)$/.exec(s);
  if (m) {
    var t = todayISO(now), rel = null;
    if (m[1] === '今天') rel = t;
    else if (m[1] === '明天') rel = addDays(t, 1);
    else if (m[1] === '後天') rel = addDays(t, 2);
    else if (m[1] === '大後天') rel = addDays(t, 3);
    else if (m[1] === '昨天') rel = addDays(t, -1);
    else {
      var p = dateParts(t), yy = p.y, mm2 = p.m + (m[1].indexOf('下') === 0 ? 1 : 0);
      if (mm2 > 12) { mm2 = 1; yy++; }
      rel = addDays(fmtDate(yy, mm2, 1), 32); rel = addDays(fmtDate(dateParts(rel).y, dateParts(rel).m, 1), -1);
    }
    return withTime(rel, m[2], null);
  }
  m = /^(下週|下星期|下禮拜|這週|這星期|本週|本星期|週|星期|禮拜)([一二三四五六日天])\s*(.*)$/.exec(s);
  if (m) {
    var wd2 = WEEKDAY_CN[m[2]], t2 = todayISO(now);
    // 週以週一為第一天：下週X=下個曆週該日；這週/本週X=本曆週該日；週X=下一個該星期（含今天）
    var mondayOffset = (weekdayOf(t2) + 6) % 7; // 今天距本週一幾天
    var targetOffset = (wd2 + 6) % 7;
    var delta2;
    if (m[1].indexOf('下') === 0) delta2 = -mondayOffset + 7 + targetOffset;
    else if (m[1].indexOf('這') === 0 || m[1].indexOf('本') === 0) delta2 = -mondayOffset + targetOffset;
    else delta2 = (wd2 - weekdayOf(t2) + 7) % 7;
    return withTime(addDays(t2, delta2), m[3], null);
  }

  /* --- 完整日期 YYYYMMDD / YYYY/MM/DD / YYYY-MM-DD / MM/DD --- */
  m = /^(\d{4})(\d{2})(\d{2})(?=\s|$|[^\d])\s*(.*)$/.exec(s);
  if (m && +m[1] >= 2000 && +m[2] >= 1 && +m[2] <= 12) {
    if (!isValidDate(+m[1], +m[2], +m[3])) return { error: '日期不正確：' + m[1] + '/' + m[2] + '/' + m[3] };
    return fullDateRest(fmtDate(+m[1], +m[2], +m[3]), m[4]);
  }
  m = /^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})(?=\s|$|[^\d])\s*(.*)$/.exec(s);
  if (m) {
    if (!isValidDate(+m[1], +m[2], +m[3])) return { error: '日期不正確：' + m[1] + '/' + m[2] + '/' + m[3] };
    return fullDateRest(fmtDate(+m[1], +m[2], +m[3]), m[4]);
  }
  m = /^(\d{1,2})\/(\d{1,2})(?=\s|$|[^\d])\s*(.*)$/.exec(s);
  if (m) {
    var isoS = resolveMMDD(+m[1], +m[2], settings, now);
    if (!isoS) return { error: '日期不正確：' + m[1] + '/' + m[2] };
    return fullDateRest(isoS, m[3]);
  }
  function fullDateRest(startISO, rest) {
    rest = String(rest || '');
    // 日期區間：2026/12/27~2026/12/29 或 12/27~12/29（全天跨日）
    if (ra) {
      var dm = new RegExp('^(?:' + ra + ')\\s*(\\d{4}[\\/-]\\d{1,2}[\\/-]\\d{1,2}|\\d{1,2}\\/\\d{1,2}|\\d{4})(?=\\s|$|[^\\d])\\s*(.*)$').exec(rest);
      if (dm) {
        var endISO = null, em;
        if ((em = /^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})$/.exec(dm[1]))) {
          if (isValidDate(+em[1], +em[2], +em[3])) endISO = fmtDate(+em[1], +em[2], +em[3]);
        } else if ((em = /^(\d{1,2})\/(\d{1,2})$/.exec(dm[1]))) {
          endISO = resolveEndMMDD(+em[1], +em[2], startISO);
        } else if ((em = /^(\d{2})(\d{2})$/.exec(dm[1]))) {
          endISO = resolveEndMMDD(+em[1], +em[2], startISO);
        }
        if (!endISO) return { error: '結束日期不正確：' + dm[1] };
        if (endISO < startISO) return { error: '結束日期早於開始日期' };
        return finish([makeEvent(Object.assign({}, base, { allDay: true, startDate: startISO, endDate: endISO }))], dm[2]);
      }
    }
    return withTime(startISO, rest, null);
  }

  /* --- Dai 簡寫 MMDD 家族 --- */
  m = /^([A-Za-z])?(\d{2})(\d{2})(\d{4})?(.*)$/.exec(s);
  if (m && (+m[2] >= 1 && +m[2] <= 12)) {
    var prefixCat = m[1] || '';
    var startISO2 = resolveMMDD(+m[2], +m[3], settings, now);
    if (!startISO2) return { error: '日期不正確：' + m[2] + m[3] };
    if (prefixCat && !base.category) base.category = prefixCat;
    var startTime = null;
    if (m[4]) {
      startTime = parseTimeStr(m[4]);
      if (!startTime) return { error: '時間不正確：' + m[4] };
    }
    var rest2 = m[5] || '';
    var endDate = null, endTime = null, periods = null, plusDays = null, plusWeekdayOnly = false, repeatCount = null;
    // 後綴迴圈：到/節次/連續/重複，順序不限
    for (var iter = 0; iter < 5; iter++) {
      var progressed = false, sm;
      // 到：MMDD~MMDD（跨日）或 MMDDHHMM~HHMM（結束時間）
      if (ra && (sm = new RegExp('^\\s*(?:' + ra + ')\\s*(\\d{8}|\\d{4}|\\d{1,2}:\\d{2})(?=\\s|$|[^\\d:])').exec(rest2))) {
        var seg = sm[1];
        if (startTime && /^\d{8}$/.test(seg)) {
          endDate = resolveEndMMDD(+seg.slice(0, 2), +seg.slice(2, 4), startISO2);
          endTime = parseTimeStr(seg.slice(4));
          if (!endDate || !endTime) return { error: '結束日期時間不正確：' + seg };
        } else if (startTime) {
          var et = parseTimeStr(seg);
          if (!et) return { error: '結束時間不正確：' + seg };
          endTime = et;
        } else if (/^\d{4}$/.test(seg) && isValidDate(2024, +seg.slice(0, 2), +seg.slice(2))) {
          endDate = resolveEndMMDD(+seg.slice(0, 2), +seg.slice(2), startISO2);
          if (!endDate) return { error: '結束日期不正確：' + seg };
        } else if (parseTimeStr(seg)) {
          return { error: '只有結束時間、沒有開始時間：' + seg };
        } else return { error: '結束日期不正確：' + seg };
        rest2 = rest2.slice(sm[0].length); progressed = true;
      }
      // 節次：-2 / -12（第1、2節各一筆）/ -1~3
      if (!progressed && settings.periodSymbol) {
        var pre = new RegExp('^' + escRe(settings.periodSymbol) + '(\\d{1,7})(?:\\s*(?:' + (ra || '~') + ')\\s*(\\d))?(?=\\s|$|[^\\d])');
        var pm2 = pre.exec(rest2);
        // 4 碼以上且像 MMDD 的已在「到」處理；節次數字每碼 1-7
        if (pm2 && pm2[1].length <= 7 && /^[1-7]+$/.test(pm2[1]) && !(pm2[1].length === 4 && !pm2[2])) {
          periods = pm2[1].split('').map(Number);
          if (pm2[2]) {
            var from = periods[periods.length - 1], to = +pm2[2];
            if (to < from || to > 7) return { error: '節次範圍不正確：' + pm2[0] };
            periods = []; for (var q = from; q <= to; q++) periods.push(q);
          }
          rest2 = rest2.slice(pm2[0].length); progressed = true;
        } else if (pm2 && /[089]/.test(pm2[1]) && pm2[1].length <= 2) {
          return { error: '節次不正確（只有第1~7節）：' + pm2[1] };
        }
      }
      // 連續：+N / +N(平)
      if (!progressed && settings.plusSymbol) {
        var plm = new RegExp('^' + escRe(settings.plusSymbol) + '(\\d+)\\s*(?:[（(](平|平日)[）)])?(?=\\s|$|[^\\d])').exec(rest2);
        if (plm) {
          plusDays = +plm[1]; plusWeekdayOnly = !!plm[2];
          if (plusDays > 366) return { error: '連續天數太多：+' + plusDays };
          rest2 = rest2.slice(plm[0].length); progressed = true;
        }
      }
      // 重複：xN
      if (!progressed && repeatRe) {
        var rrm = repeatRe.exec(rest2);
        if (rrm) {
          repeatCount = +rrm[1];
          if (repeatCount < 1 || repeatCount > 520) return { error: '重複次數不合理：' + repeatCount };
          rest2 = rest2.slice(rrm[0].length); progressed = true;
        }
      }
      if (!progressed) break;
    }
    var rrule2 = repeatCount ? { freq: 'WEEKLY', count: repeatCount } : null;
    // 節次：每節一筆
    if (periods) {
      var evs = periods.map(function (pn) {
        var pr = settings.periods[pn - 1];
        var ev = timedEvent(startISO2, pr[0], pr[1], settings, base);
        if (rrule2) ev.rrule = rrule2;
        return ev;
      });
      return finish(evs, rest2);
    }
    // 連續天全天
    if (plusDays !== null) {
      if (plusWeekdayOnly) {
        var evs2 = [];
        for (var di = 0; di <= plusDays; di++) {
          var diso = addDays(startISO2, di), wd3 = weekdayOf(diso);
          if (wd3 >= 1 && wd3 <= 5) evs2.push(makeEvent(Object.assign({}, base, { allDay: true, startDate: diso, endDate: diso, rrule: rrule2 })));
        }
        if (!evs2.length) return { error: '連續期間內沒有平日' };
        return finish(evs2, rest2);
      }
      return finish([makeEvent(Object.assign({}, base, { allDay: true, startDate: startISO2, endDate: addDays(startISO2, plusDays), rrule: rrule2 }))], rest2);
    }
    // 多日有時間（12271400~12291600）
    if (endDate && startTime) {
      var ev4 = makeEvent(Object.assign({}, base, { allDay: false, startDate: startISO2, startTime: startTime, endDate: endDate, endTime: endTime, rrule: rrule2 }));
      return finish([ev4], rest2);
    }
    // 跨日全天
    if (endDate) {
      return finish([makeEvent(Object.assign({}, base, { allDay: true, startDate: startISO2, endDate: endDate, rrule: rrule2 }))], rest2);
    }
    // 有時間（MMDDHHMM 或後面接時間）
    if (startTime) {
      var ev3 = timedEvent(startISO2, startTime, endTime, settings, base);
      if (rrule2) ev3.rrule = rrule2;
      return finish([ev3], rest2);
    }
    // MMDD 後接時間/全天
    var res = withTime(startISO2, rest2, rrule2);
    return res;
  }
  if (/^\d/.test(s)) return { error: '看不懂的日期格式：' + s.split(/\s+/)[0] };
  return { error: '看不懂這一行（要以日期開頭，如 1227 標題）' };
}

// 整段文字 -> {events, errors:[{line,text,reason}]}
function parseText(text, settings, now) {
  settings = normalizeSettings(settings); now = now || new Date();
  var lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  var events = [], errors = [];
  var strongStart = /^([A-Za-z]?\d{4}|\d{4}[\/-]\d{1,2}[\/-]\d{1,2}|\d{1,2}\/\d{1,2}|每週|每星期|每周|每月|每天|今天|明天|後天|大後天|下週|這週|本週|週[一二三四五六日天]|星期[一二三四五六日天]|月底)/;
  for (var i = 0; i < lines.length; i++) {
    var raw = lines[i];
    if (!raw.trim() || /^\/\//.test(raw.trim())) continue;
    // 行尾 #：後面每一行都是說明（到空行或下一筆日期開頭為止）
    var descLines = [];
    var hm = /^(.*\S)\s#\s*$/.exec(raw) || /^(.*[一-鿿])#\s*$/.exec(raw);
    if (hm) {
      raw = hm[1];
      while (i + 1 < lines.length && lines[i + 1].trim() && !strongStart.test(normalizeLine(lines[i + 1]))) {
        descLines.push(lines[++i].trim());
      }
    }
    var r = parseLine(raw, settings, now);
    if (r.error) errors.push({ line: i + 1, text: raw.trim(), reason: r.error });
    else {
      if (descLines.length) r.events.forEach(function (ev) {
        ev.description = ev.description ? ev.description + '\n' + descLines.join('\n') : descLines.join('\n');
      });
      events = events.concat(r.events);
    }
  }
  return { events: events, errors: errors };
}

/* ================= ICS 產生 ================= */
function icsEscape(s) {
  return String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}
function icsUnescape(s) {
  return String(s || '').replace(/\\n/gi, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\');
}
function foldLine(line) {
  // RFC5545：每行最多 75 octets，續行以空白開頭（UTF-8 安全切分）
  var out = [], cur = '', bytes = 0;
  for (var i = 0; i < line.length; i++) {
    var ch = line[i], b = ch.charCodeAt(0) < 128 ? 1 : (ch.charCodeAt(0) < 2048 ? 2 : 3);
    if (bytes + b > 73 && cur) { out.push(cur); cur = ' '; bytes = 1; }
    cur += ch; bytes += b;
  }
  out.push(cur);
  return out.join('\r\n');
}
function icsDate(iso) { return iso.replace(/-/g, ''); }
function icsDateTime(iso, time) { return icsDate(iso) + 'T' + time.replace(':', '') + '00'; }
function rruleToICS(r) {
  if (!r) return null;
  var parts = ['FREQ=' + r.freq];
  if (r.interval && r.interval > 1) parts.push('INTERVAL=' + r.interval);
  if (r.byday) parts.push('BYDAY=' + r.byday);
  if (r.bymonthday) parts.push('BYMONTHDAY=' + r.bymonthday);
  if (r.count) parts.push('COUNT=' + r.count);
  if (r.until) parts.push('UNTIL=' + r.until);
  return parts.join(';');
}
function triggerToICS(mins) {
  var d = Math.floor(mins / 1440), h = Math.floor((mins % 1440) / 60), mi = mins % 60;
  var s = '-P';
  if (d) s += d + 'D';
  if (h || mi || !d) { s += 'T'; if (h) s += h + 'H'; if (mi) s += mi + 'M'; if (!h && !mi) s += '0M'; }
  return s;
}
function uidFor(ev, idx) {
  var str = [ev.title, ev.startDate, ev.startTime, ev.endDate, ev.endTime, idx].join('|');
  var h = 5381;
  for (var i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
  return 'calshorthand-' + h.toString(16) + '-' + idx + '@calshorthand';
}
function generateICS(events, opts) {
  opts = opts || {};
  var now = opts.now || new Date();
  var stamp = now.getUTCFullYear() + pad2(now.getUTCMonth() + 1) + pad2(now.getUTCDate()) + 'T' +
    pad2(now.getUTCHours()) + pad2(now.getUTCMinutes()) + pad2(now.getUTCSeconds()) + 'Z';
  var lines = ['BEGIN:VCALENDAR', 'PRODID:-//CalShorthand//日曆簡寫轉換//ZH', 'VERSION:2.0', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
  var hasTimed = events.some(function (e) { return !e.allDay; });
  if (hasTimed) {
    lines = lines.concat(['BEGIN:VTIMEZONE', 'TZID:Asia/Taipei', 'BEGIN:STANDARD', 'DTSTART:19700101T000000',
      'TZOFFSETFROM:+0800', 'TZOFFSETTO:+0800', 'TZNAME:CST', 'END:STANDARD', 'END:VTIMEZONE']);
  }
  events.forEach(function (ev, idx) {
    lines.push('BEGIN:VEVENT');
    lines.push('UID:' + uidFor(ev, idx));
    lines.push('DTSTAMP:' + stamp);
    if (ev.allDay) {
      lines.push('DTSTART;VALUE=DATE:' + icsDate(ev.startDate));
      lines.push('DTEND;VALUE=DATE:' + icsDate(addDays(ev.endDate, 1))); // Google 全天結束日不含當天
    } else {
      lines.push('DTSTART;TZID=Asia/Taipei:' + icsDateTime(ev.startDate, ev.startTime));
      lines.push('DTEND;TZID=Asia/Taipei:' + icsDateTime(ev.endDate, ev.endTime));
    }
    lines.push('SUMMARY:' + icsEscape(ev.title));
    if (ev.location) lines.push('LOCATION:' + icsEscape(ev.location));
    if (ev.description) lines.push('DESCRIPTION:' + icsEscape(ev.description));
    if (ev.category) lines.push('CATEGORIES:' + icsEscape(ev.category));
    var rr = rruleToICS(ev.rrule);
    if (rr) lines.push('RRULE:' + rr);
    if (ev.reminderMinutes !== null && ev.reminderMinutes !== undefined) {
      lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + icsEscape(ev.title), 'TRIGGER:' + triggerToICS(ev.reminderMinutes), 'END:VALARM');
    }
    lines.push('END:VEVENT');
  });
  lines.push('END:VCALENDAR');
  return lines.map(foldLine).join('\r\n') + '\r\n';
}

/* ================= ICS 解析 ================= */
function parseICSDateTime(val, params) {
  val = String(val || '').trim();
  var m = /^(\d{4})(\d{2})(\d{2})$/.exec(val);
  if (m) return { date: fmtDate(+m[1], +m[2], +m[3]), time: null, allDay: true };
  m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/.exec(val);
  if (!m) return null;
  var date = fmtDate(+m[1], +m[2], +m[3]), time = m[4] + ':' + m[5];
  if (m[7] === 'Z') { // UTC -> 台北 +8
    var shifted = addMinutes(date, time, 8 * 60);
    date = shifted.date; time = shifted.time;
  }
  return { date: date, time: time, allDay: false };
}
function parseTrigger(val) {
  var m = /^-?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(String(val || '').trim());
  if (!m) return null;
  return (+(m[1] || 0)) * 10080 + (+(m[2] || 0)) * 1440 + (+(m[3] || 0)) * 60 + (+(m[4] || 0));
}
function parseRRULE(val) {
  var r = {};
  String(val).split(';').forEach(function (kv) {
    var p = kv.split('='), k = p[0].toUpperCase(), v = p.slice(1).join('=');
    if (k === 'FREQ') r.freq = v.toUpperCase();
    else if (k === 'COUNT') r.count = +v;
    else if (k === 'INTERVAL') r.interval = +v;
    else if (k === 'BYDAY') r.byday = v.toUpperCase();
    else if (k === 'BYMONTHDAY') r.bymonthday = +v;
    else if (k === 'UNTIL') r.until = v;
  });
  return r.freq ? r : null;
}
function parseICS(text, settings) {
  settings = normalizeSettings(settings);
  var raw = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  var lines = [];
  raw.forEach(function (l) {
    if (/^[ \t]/.test(l) && lines.length) lines[lines.length - 1] += l.slice(1);
    else if (l.trim()) lines.push(l.trim());
  });
  var events = [], errors = [], cur = null, inAlarm = false;
  lines.forEach(function (l) {
    var idx = l.indexOf(':'); if (idx < 0) return;
    var left = l.slice(0, idx), val = l.slice(idx + 1);
    var name = left.split(';')[0].toUpperCase();
    var params = {};
    left.split(';').slice(1).forEach(function (p) { var kv = p.split('='); params[kv[0].toUpperCase()] = kv[1]; });
    if (name === 'BEGIN' && val.toUpperCase() === 'VEVENT') { cur = { props: {} }; return; }
    if (name === 'BEGIN' && val.toUpperCase() === 'VALARM') { inAlarm = true; return; }
    if (name === 'END' && val.toUpperCase() === 'VALARM') { inAlarm = false; return; }
    if (name === 'END' && val.toUpperCase() === 'VEVENT') {
      if (cur) {
        var p = cur.props;
        var st = parseICSDateTime(p.DTSTART && p.DTSTART.val, p.DTSTART && p.DTSTART.params);
        if (!st) errors.push({ line: 0, text: p.SUMMARY ? icsUnescape(p.SUMMARY.val) : '(無標題)', reason: 'ics 缺少或看不懂 DTSTART' });
        else {
          var en = p.DTEND ? parseICSDateTime(p.DTEND.val, p.DTEND.params) : null;
          var ev;
          if (st.allDay) {
            var endIncl = en ? addDays(en.date, -1) : st.date;
            if (endIncl < st.date) endIncl = st.date;
            ev = makeEvent({ allDay: true, startDate: st.date, endDate: endIncl });
          } else {
            var endDT = en && !en.allDay ? { date: en.date, time: en.time } : addMinutes(st.date, st.time, settings.defaultDuration);
            ev = makeEvent({ allDay: false, startDate: st.date, startTime: st.time, endDate: endDT.date, endTime: endDT.time });
          }
          ev.title = p.SUMMARY ? icsUnescape(p.SUMMARY.val) : '(無標題)';
          ev.location = p.LOCATION ? icsUnescape(p.LOCATION.val) : '';
          ev.description = p.DESCRIPTION ? icsUnescape(p.DESCRIPTION.val) : '';
          ev.category = p.CATEGORIES ? icsUnescape(p.CATEGORIES.val).split(',')[0] : '';
          ev.rrule = p.RRULE ? parseRRULE(p.RRULE.val) : null;
          ev.reminderMinutes = (cur.trigger !== undefined) ? cur.trigger : null;
          events.push(ev);
        }
      }
      cur = null; return;
    }
    if (!cur) return;
    if (inAlarm) { if (name === 'TRIGGER') cur.trigger = parseTrigger(val); return; }
    cur.props[name] = { val: val, params: params };
  });
  if (!events.length && !errors.length) errors.push({ line: 0, text: '', reason: 'ics 裡找不到任何行事（VEVENT）' });
  return { events: events, errors: errors };
}

/* ================= 純文字輸出 ================= */
function mmddOf(iso) { var p = dateParts(iso); return pad2(p.m) + pad2(p.d); }
function hhmmOf(time) { return time.replace(':', ''); }
function eventToText(ev, settings, now) {
  settings = normalizeSettings(settings); now = now || new Date();
  var rangeSym = symbolList(settings.rangeSymbols)[0] || '~';
  var head;
  var p = dateParts(ev.startDate);
  var mmddRoundtrips = resolveMMDD(p.m, p.d, settings, now) === ev.startDate;
  var dateHead = mmddRoundtrips ? mmddOf(ev.startDate) : (p.y + mmddOf(ev.startDate));
  var r = ev.rrule;
  if (r && r.freq === 'WEEKLY' && r.byday && !r.count) {
    var wd = WEEKDAY_ICS.indexOf(r.byday.split(',')[0]);
    head = '每週' + WEEKDAY_LABEL[wd < 0 ? weekdayOf(ev.startDate) : wd];
    if (!ev.allDay) head += ' ' + ev.startTime + (ev.endTime && ev.endDate === ev.startDate ? rangeSym + ev.endTime : '');
  } else if (r && r.freq === 'MONTHLY' && r.bymonthday && !r.count) {
    head = '每月' + r.bymonthday + '日';
    if (!ev.allDay) head += ' ' + ev.startTime + (ev.endTime && ev.endDate === ev.startDate ? rangeSym + ev.endTime : '');
  } else if (ev.allDay) {
    head = dateHead;
    if (ev.endDate !== ev.startDate) head += rangeSym + mmddOf(ev.endDate);
    if (r && r.count) head += settings.repeatSymbol + r.count;
  } else {
    head = dateHead + hhmmOf(ev.startTime);
    if (ev.endTime) head += rangeSym + (ev.endDate !== ev.startDate && ev.endDate !== addDays(ev.startDate, 1)
      ? mmddOf(ev.endDate) + hhmmOf(ev.endTime) : hhmmOf(ev.endTime));
    if (r && r.count) head += settings.repeatSymbol + r.count;
  }
  var parts = [head, ev.title];
  if (ev.location) parts.push(settings.locationSymbol + ev.location.replace(/\s+/g, '_'));
  if (ev.category) parts.push(settings.categorySymbol + ev.category.replace(/\s+/g, '_'));
  if (ev.reminderMinutes !== null && ev.reminderMinutes !== undefined) parts.push(settings.reminderSymbol + reminderText(ev.reminderMinutes));
  var line = parts.join(' ');
  if (ev.description) {
    if (ev.description.indexOf('\n') >= 0) line += ' #\n' + ev.description;
    else line += ' 內容：' + ev.description;
  }
  return line;
}
function eventsToText(events, settings, now) {
  return events.map(function (ev) { return eventToText(ev, settings, now); }).join('\n');
}

/* ================= CSV ================= */
function parseCSV(text) {
  var rows = [], row = [], cell = '', inQ = false;
  var s = String(text || '').replace(/^\uFEFF/, '');
  for (var i = 0; i < s.length; i++) {
    var c = s[i];
    if (inQ) {
      if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else inQ = false; }
      else cell += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); cell = ''; rows.push(row); row = [];
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(function (r) { return r.some(function (c) { return String(c).trim() !== ''; }); });
}
function csvCell(v) {
  var s = v === null || v === undefined ? '' : String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function rowsToCSV(rows) {
  return '\uFEFF' + rows.map(function (r) { return r.map(csvCell).join(','); }).join('\r\n') + '\r\n';
}

/* ================= Excel 列 <-> 事件 ================= */
var ROW_HEADERS = ['日期', '開始時間', '結束日期', '結束時間', '標題', '地點', '說明', '分類', '提醒', '重複'];
var HEADER_ALIASES = {
  '日期': 'date', '開始日期': 'date', 'startdate': 'date', 'date': 'date', 'start': 'date',
  '開始時間': 'startTime', 'starttime': 'startTime', '時間': 'startTime',
  '結束日期': 'endDate', 'enddate': 'endDate', 'end': 'endDate',
  '結束時間': 'endTime', 'endtime': 'endTime',
  '標題': 'title', '主旨': 'title', '事項': 'title', 'title': 'title', 'summary': 'title', 'subject': 'title',
  '地點': 'location', 'location': 'location',
  '說明': 'description', '備註': 'description', '內容': 'description', 'description': 'description', 'notes': 'description',
  '分類': 'category', '類別': 'category', 'category': 'category',
  '提醒': 'reminder', 'reminder': 'reminder',
  '重複': 'repeat', 'rrule': 'repeat', 'repeat': 'repeat'
};
function excelSerialToDate(n) {
  // Excel 1900 日期系統（含假閏日修正）
  var ms = Math.round((n - 25569) * 86400 * 1000);
  var dt = new Date(ms);
  return { date: fmtDate(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate()),
           time: pad2(dt.getUTCHours()) + ':' + pad2(dt.getUTCMinutes()), hasTime: (n % 1) !== 0 };
}
function cellToDateTime(v, settings, now) {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date && !isNaN(v)) {
    var hasTime = v.getHours() || v.getMinutes();
    return { date: fmtDate(v.getFullYear(), v.getMonth() + 1, v.getDate()),
             time: hasTime ? pad2(v.getHours()) + ':' + pad2(v.getMinutes()) : null };
  }
  if (typeof v === 'number') {
    if (v > 20000) { var ex = excelSerialToDate(v); return { date: ex.date, time: ex.hasTime ? ex.time : null }; }
    if (v > 0 && v < 1) { var mins = Math.round(v * 1440); return { date: null, time: pad2(Math.floor(mins / 60) % 24) + ':' + pad2(mins % 60) }; }
    return null;
  }
  var s = String(v).trim(); if (!s) return null;
  var m = /^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})(?:[ T](\d{1,2}:\d{2}))?/.exec(s);
  if (m && isValidDate(+m[1], +m[2], +m[3])) return { date: fmtDate(+m[1], +m[2], +m[3]), time: m[4] ? padTime(m[4]) : null };
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (m && +m[1] >= 2000 && isValidDate(+m[1], +m[2], +m[3])) return { date: fmtDate(+m[1], +m[2], +m[3]), time: null };
  m = /^(\d{1,2})\/(\d{1,2})$/.exec(s);
  if (m) { var iso = resolveMMDD(+m[1], +m[2], settings, now); return iso ? { date: iso, time: null } : null; }
  m = /^(\d{2})(\d{2})$/.exec(s);
  if (m && +m[1] >= 1 && +m[1] <= 12) { var iso2 = resolveMMDD(+m[1], +m[2], settings, now); return iso2 ? { date: iso2, time: null } : null; }
  var t = parseTimeStr(s);
  if (t) return { date: null, time: t };
  return null;
}
function parseRepeatCell(v) {
  if (!v) return null;
  var s = String(v).trim();
  var m = /^(?:每週|每周)([一二三四五六日天])?(?:x(\d+))?$/i.exec(s);
  if (m) return { freq: 'WEEKLY', byday: m[1] ? WEEKDAY_ICS[WEEKDAY_CN[m[1]]] : null, count: m[2] ? +m[2] : null };
  m = /^每月(\d{1,2})日?(?:x(\d+))?$/i.exec(s);
  if (m) return { freq: 'MONTHLY', bymonthday: +m[1], count: m[2] ? +m[2] : null };
  m = /^每天(?:x(\d+))?$/i.exec(s);
  if (m) return { freq: 'DAILY', count: m[1] ? +m[1] : null };
  if (/FREQ=/i.test(s)) return parseRRULE(s);
  return null;
}
function repeatCellText(r) {
  if (!r) return '';
  if (r.freq === 'WEEKLY') {
    var wd = r.byday ? WEEKDAY_ICS.indexOf(r.byday.split(',')[0]) : -1;
    return '每週' + (wd >= 0 ? WEEKDAY_LABEL[wd] : '') + (r.count ? 'x' + r.count : '');
  }
  if (r.freq === 'MONTHLY') return '每月' + (r.bymonthday || '') + '日' + (r.count ? 'x' + r.count : '');
  if (r.freq === 'DAILY') return '每天' + (r.count ? 'x' + r.count : '');
  return rruleToICS(r) || '';
}
// rows: 二維陣列（第一列可為表頭；單欄則每列當簡寫一行）
function rowsToEvents(rows, settings, now) {
  settings = normalizeSettings(settings); now = now || new Date();
  rows = (rows || []).filter(function (r) { return r && r.some(function (c) { return c !== null && c !== undefined && String(c).trim() !== ''; }); });
  if (!rows.length) return { events: [], errors: [{ line: 0, text: '', reason: '沒有資料列' }] };
  // 單欄：簡寫文字
  if (rows.every(function (r) { return r.length === 1; })) {
    return parseText(rows.map(function (r) { return String(r[0]); }).join('\n'), settings, now);
  }
  var headerMap = null, startIdx = 0;
  var first = rows[0].map(function (c) { return HEADER_ALIASES[String(c || '').trim().toLowerCase().replace(/\s+/g, '')] || null; });
  if (first.some(Boolean)) { headerMap = first; startIdx = 1; }
  else headerMap = ['date', 'startTime', 'endDate', 'endTime', 'title', 'location', 'description', 'category', 'reminder', 'repeat'];
  var events = [], errors = [];
  for (var i = startIdx; i < rows.length; i++) {
    var obj = {};
    rows[i].forEach(function (c, j) { if (headerMap[j]) obj[headerMap[j]] = c; });
    var title = String(obj.title || '').trim();
    var sd = cellToDateTime(obj.date, settings, now);
    if (!title || !sd || !sd.date) {
      errors.push({ line: i + 1, text: rows[i].join(','), reason: !title ? '缺少標題' : '日期看不懂：' + obj.date });
      continue;
    }
    var st = cellToDateTime(obj.startTime, settings, now);
    var ed = cellToDateTime(obj.endDate, settings, now);
    var et = cellToDateTime(obj.endTime, settings, now);
    var startTime = (st && st.time) || sd.time || null;
    var endTime = (et && et.time) || (ed && ed.time) || null;
    var ev;
    if (!startTime) {
      ev = makeEvent({ allDay: true, startDate: sd.date, endDate: (ed && ed.date) || sd.date });
    } else if (endTime) {
      ev = makeEvent({ allDay: false, startDate: sd.date, startTime: startTime,
        endDate: (ed && ed.date) || (endTime <= startTime ? addDays(sd.date, 1) : sd.date), endTime: endTime });
    } else {
      var endDT = addMinutes(sd.date, startTime, settings.defaultDuration);
      ev = makeEvent({ allDay: false, startDate: sd.date, startTime: startTime, endDate: endDT.date, endTime: endDT.time });
    }
    ev.title = title;
    ev.location = String(obj.location || '').trim();
    ev.description = String(obj.description || '').trim();
    ev.category = String(obj.category || '').trim();
    var remStr = String(obj.reminder === undefined ? '' : obj.reminder).trim();
    if (settings.reminderSymbol && remStr.indexOf(settings.reminderSymbol) === 0) remStr = remStr.slice(settings.reminderSymbol.length);
    ev.reminderMinutes = (obj.reminder === undefined || obj.reminder === '') ? null
      : (typeof obj.reminder === 'number' ? obj.reminder : parseReminderText(remStr.replace(/^[!^]/, '')));
    ev.rrule = parseRepeatCell(obj.repeat);
    events.push(ev);
  }
  return { events: events, errors: errors };
}
function eventsToRows(events) {
  var rows = [ROW_HEADERS.slice()];
  events.forEach(function (ev) {
    rows.push([
      ev.startDate.replace(/-/g, '/'), ev.allDay ? '' : ev.startTime,
      ev.endDate.replace(/-/g, '/'), ev.allDay ? '' : ev.endTime,
      ev.title, ev.location, ev.description, ev.category,
      ev.reminderMinutes === null || ev.reminderMinutes === undefined ? '' : reminderText(ev.reminderMinutes),
      repeatCellText(ev.rrule)
    ]);
  });
  return rows;
}

/* ================= 畫面 ================= */
var settings = loadSettings();
var currentEvents = [], currentErrors = [], outputFormat = 'ics';
var SAMPLE_TEXT = [
  '1225 行憲紀念日放假',
  '1228~1230 校外教學 @花蓮 !工作',
  '12311230 團輔',
  '12290830~1030 二年級走讀 @社區',
  '1228-2 個輔2',
  '1228-12 晨間活動',
  '0105x3 特',
  '1230+2 連假',
  '1230+4(平) 值班',
  '1228 14:00-16:00 校務會議 @會議室 !工作 ^提前1天',
  '1229 下午2點 家長會 (帶名冊)',
  '下週三 09:30 教學觀摩',
  '每週三 14:00 社團',
  '每月1日 繳費提醒 ^提前1天',
  '1227 運動會 #',
  '早上八點集合，記得帶水壺',
  '雨天改到活動中心'
].join('\n');
var TEMPLATE_ROWS = [ROW_HEADERS.slice(),
  ['2026/12/27', '14:00', '2026/12/27', '16:00', '校務會議', '會議室', '帶資料', '工作', '提前1天', ''],
  ['2026/12/25', '', '2026/12/25', '', '行憲紀念日放假', '', '', '', '', ''],
  ['2026/12/31', '12:30', '', '', '團輔', '', '', '', '', '每週x3']];

function $(id) { return document.getElementById(id); }
function escHtml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function eventWhenText(ev) {
  var wd = '（週' + WEEKDAY_LABEL[weekdayOf(ev.startDate)] + '）';
  if (ev.allDay) {
    return ev.startDate.replace(/-/g, '/') + wd + (ev.endDate !== ev.startDate ? ' ~ ' + ev.endDate.replace(/-/g, '/') : '') + ' 全天';
  }
  return ev.startDate.replace(/-/g, '/') + wd + ' ' + ev.startTime + '~' +
    (ev.endDate !== ev.startDate ? ev.endDate.replace(/-/g, '/') + ' ' : '') + ev.endTime;
}
function renderPreview() {
  var body = $('previewBody');
  var html = '';
  currentEvents.forEach(function (ev) {
    var extra = [];
    if (ev.description) extra.push(ev.description);
    if (ev.reminderMinutes !== null && ev.reminderMinutes !== undefined) extra.push('🔔' + reminderText(ev.reminderMinutes));
    if (ev.rrule) extra.push('🔁' + repeatCellText(ev.rrule));
    html += '<tr><td>' + escHtml(eventWhenText(ev)) + '</td><td>' + escHtml(ev.title) + '</td><td>' +
      escHtml([ev.location, ev.category].filter(Boolean).join(' / ')) + '</td><td>' + escHtml(extra.join('；')) +
      '</td><td class="status">✓</td></tr>';
  });
  currentErrors.forEach(function (e) {
    html += '<tr class="bad"><td colspan="4">' + escHtml((e.line ? '第' + e.line + '行：' : '') + e.text) +
      '</td><td class="status">' + escHtml(e.reason) + '</td></tr>';
  });
  body.innerHTML = html || '<tr><td colspan="5" class="muted">左邊輸入行事後，這裡會即時預覽解析結果。</td></tr>';
  $('previewSummary').textContent = '共 ' + currentEvents.length + ' 筆' +
    (currentErrors.length ? '，錯誤 ' + currentErrors.length + ' 行（紅字）' : '');
  updateOutput();
}
function setResult(r) { currentEvents = r.events; currentErrors = r.errors; renderPreview(); }
function parseInputText() {
  var text = $('inputText').value;
  if (/BEGIN:VCALENDAR/i.test(text)) setResult(parseICS(text, settings));
  else setResult(parseText(text, settings, new Date()));
}
function updateOutput() {
  var out = $('outputText');
  if (!currentEvents.length) { out.value = ''; return; }
  if (outputFormat === 'ics') out.value = generateICS(currentEvents);
  else if (outputFormat === 'csv') out.value = rowsToCSV(eventsToRows(currentEvents)).replace(/^\uFEFF/, '');
  else if (outputFormat === 'txt') out.value = eventsToText(currentEvents, settings, new Date());
  else if (outputFormat === 'xlsx') out.value = '（Excel .xlsx 是二進位檔，按「下載」產生；共 ' + currentEvents.length + ' 筆，欄位：' + ROW_HEADERS.join('、') + '）';
}
function downloadBlob(blob, filename) {
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.appendChild(a); a.click();
  setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
function setStatus(msg) { $('appStatus').textContent = msg; }

// Excel：用到才載 SheetJS（onDemand，CDN 失敗退 libs/xlsx.full.min.js）
function ensureXLSX() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  if (!window.loadPlugin) return Promise.reject(new Error('載入器未就緒'));
  return window.loadPlugin('xlsx').then(function () {
    if (!window.XLSX) throw new Error('SheetJS 載入失敗（CDN 與本機備援 libs/xlsx.full.min.js 都不可用）');
    return window.XLSX;
  });
}
function downloadXLSX(rows, filename) {
  setStatus('載入 Excel 函式庫中…');
  return ensureXLSX().then(function (XLSX) {
    var ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = [{ wch: 13 }, { wch: 11 }, { wch: 13 }, { wch: 11 }, { wch: 28 }, { wch: 16 }, { wch: 30 }, { wch: 12 }, { wch: 12 }, { wch: 12 }];
    var wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '行事曆');
    var buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    downloadBlob(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), filename);
    setStatus('已下載 ' + filename);
  }).catch(function (e) { setStatus('Excel 產生失敗：' + e.message + '。可改下載 CSV，一樣可用 Excel 開。'); });
}
function importFile(file) {
  if (!file) return;
  var name = file.name || '';
  var ext = (name.split('.').pop() || '').toLowerCase();
  setStatus('讀取 ' + name + ' 中…');
  if (ext === 'xlsx' || ext === 'xls') {
    file.arrayBuffer().then(function (buf) {
      return ensureXLSX().then(function (XLSX) {
        var wb = XLSX.read(buf, { type: 'array', cellDates: true });
        var ws = wb.Sheets[wb.SheetNames[0]];
        var rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
        var r = rowsToEvents(rows, settings, new Date());
        $('inputText').value = eventsToText(r.events, settings, new Date());
        setResult(r);
        setStatus('已匯入 Excel：' + r.events.length + ' 筆' + (r.errors.length ? '，錯誤 ' + r.errors.length + ' 列' : ''));
      });
    }).catch(function (e) { setStatus('Excel 匯入失敗：' + e.message); });
    return;
  }
  file.text().then(function (text) {
    if (ext === 'ics' || /BEGIN:VCALENDAR/i.test(text)) {
      var r = parseICS(text, settings);
      $('inputText').value = eventsToText(r.events, settings, new Date());
      setResult(r);
      setStatus('已匯入 ics：' + r.events.length + ' 筆');
    } else if (ext === 'csv') {
      var r2 = rowsToEvents(parseCSV(text), settings, new Date());
      $('inputText').value = eventsToText(r2.events, settings, new Date());
      setResult(r2);
      setStatus('已匯入 CSV：' + r2.events.length + ' 筆' + (r2.errors.length ? '，錯誤 ' + r2.errors.length + ' 列' : ''));
    } else {
      $('inputText').value = text;
      parseInputText();
      setStatus('已匯入文字檔：' + currentEvents.length + ' 筆');
    }
  }).catch(function (e) { setStatus('讀檔失敗：' + e.message); });
}

/* ================= 選項 ================= */
function fillOptions() {
  $('optRange').value = settings.rangeSymbols;
  $('optRepeat').value = settings.repeatSymbol;
  $('optPlus').value = settings.plusSymbol;
  $('optPeriod').value = settings.periodSymbol;
  $('optDesc').value = settings.descMarkers;
  $('optLoc').value = settings.locationSymbol;
  $('optCat').value = settings.categorySymbol;
  $('optRemind').value = settings.reminderSymbol;
  $('optBaseYear').value = settings.baseYear || '';
  $('optPush').checked = !!settings.pushNextYear;
  $('optDuration').value = settings.defaultDuration;
  for (var i = 1; i <= 7; i++) {
    $('optPeriod' + i + 'Start').value = settings.periods[i - 1][0];
    $('optPeriod' + i + 'End').value = settings.periods[i - 1][1];
  }
}
function readOptions() {
  var periods = [];
  for (var i = 1; i <= 7; i++) periods.push([$('optPeriod' + i + 'Start').value, $('optPeriod' + i + 'End').value]);
  settings = normalizeSettings({
    rangeSymbols: $('optRange').value, repeatSymbol: $('optRepeat').value.trim() || 'x',
    plusSymbol: $('optPlus').value.trim() || '+', periodSymbol: $('optPeriod').value.trim() || '-',
    descMarkers: $('optDesc').value, locationSymbol: $('optLoc').value.trim(),
    categorySymbol: $('optCat').value.trim(), reminderSymbol: $('optRemind').value.trim(), symbolsVersion: 2,
    baseYear: $('optBaseYear').value, pushNextYear: $('optPush').checked,
    defaultDuration: $('optDuration').value, periods: periods
  });
  saveSettings(settings);
  parseInputText();
}

/* ================= 初始化 ================= */
function init() {
  var input = $('inputText');
  var debounce = null;
  input.addEventListener('input', function () {
    clearTimeout(debounce); debounce = setTimeout(parseInputText, 150);
  });
  $('importFile').addEventListener('change', function () { importFile(this.files[0]); this.value = ''; });
  var leftCol = $('colInput');
  leftCol.addEventListener('dragover', function (e) { e.preventDefault(); });
  leftCol.addEventListener('drop', function (e) {
    e.preventDefault();
    if (e.dataTransfer && e.dataTransfer.files.length) importFile(e.dataTransfer.files[0]);
  });
  $('sampleBtn').addEventListener('click', function () { input.value = SAMPLE_TEXT; parseInputText(); setStatus('已載入範例，可直接改。'); });
  $('clearBtn').addEventListener('click', function () {
    if (input.value && !confirm('確定清除左邊輸入？')) return;
    input.value = ''; parseInputText(); setStatus('');
  });
  $('templateXlsxBtn').addEventListener('click', function () { downloadXLSX(TEMPLATE_ROWS, '行事曆範本.xlsx'); });
  $('templateCsvBtn').addEventListener('click', function () {
    downloadBlob(new Blob([rowsToCSV(TEMPLATE_ROWS)], { type: 'text/csv;charset=utf-8' }), '行事曆範本.csv');
    setStatus('已下載 CSV 範本（Excel 可開）。');
  });
  $('exampleTxtBtn').addEventListener('click', function () {
    downloadBlob(new Blob([SAMPLE_TEXT + '\n'], { type: 'text/plain;charset=utf-8' }), '行事簡寫範例.txt');
    setStatus('已下載文字範例。');
  });
  ['ics', 'xlsx', 'csv', 'txt'].forEach(function (fmt) {
    $('fmt' + fmt.toUpperCase() + 'Btn').addEventListener('click', function () {
      outputFormat = fmt;
      ['ics', 'xlsx', 'csv', 'txt'].forEach(function (f) {
        $('fmt' + f.toUpperCase() + 'Btn').setAttribute('aria-pressed', f === fmt ? 'true' : 'false');
      });
      updateOutput();
    });
  });
  $('copyBtn').addEventListener('click', function () {
    var out = $('outputText');
    if (!out.value) { setStatus('沒有可複製的輸出。'); return; }
    function done() { setStatus('已複製輸出內容。'); }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(out.value).then(done, function () { fallback(); });
    else fallback();
    function fallback() { out.select(); try { document.execCommand('copy'); done(); } catch (e) { setStatus('複製失敗，請手動全選複製。'); } }
  });
  $('downloadBtn').addEventListener('click', function () {
    if (!currentEvents.length) { setStatus('沒有可下載的行事，先在左邊輸入。'); return; }
    if (outputFormat === 'xlsx') { downloadXLSX(eventsToRows(currentEvents), 'calendar.xlsx'); return; }
    var ext = outputFormat, mime = ext === 'ics' ? 'text/calendar;charset=utf-8' : (ext === 'csv' ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8');
    var content = ext === 'csv' ? rowsToCSV(eventsToRows(currentEvents)) : $('outputText').value;
    downloadBlob(new Blob([content], { type: mime }), 'calendar.' + ext);
    setStatus('已下載 calendar.' + ext + (ext === 'ics' ? '，到 Google 日曆「設定→匯入」選這個檔即可。' : ''));
  });
  $('optionsBtn').addEventListener('click', function () { fillOptions(); $('optionsDialog').showModal(); });
  $('optionsCloseBtn').addEventListener('click', function () { $('optionsDialog').close(); });
  $('resetOptionsBtn').addEventListener('click', function () {
    if (!confirm('確定把所有符號、節次時間與日期規則重置為預設？')) return;
    settings = defaultSettings(); saveSettings(settings); fillOptions(); parseInputText();
  });
  $('optionsDialog').addEventListener('input', readOptions);
  $('optionsDialog').addEventListener('change', readOptions);
  $('helpBtn').addEventListener('click', function () { $('helpDialog').showModal(); });
  $('helpCloseBtn').addEventListener('click', function () { $('helpDialog').close(); });
  $('brandHomeBtn').addEventListener('click', function () {
    if (input.value && !confirm('回到初始畫面會清除左邊輸入，確定？')) return;
    input.value = ''; parseInputText(); setStatus(''); window.scrollTo(0, 0);
  });
  parseInputText();
}

window.CalShorthand = {
  version: '1.0.0',
  defaultSettings: defaultSettings, normalizeSettings: normalizeSettings,
  getSettings: function () { return settings; },
  setSettings: function (s) { settings = normalizeSettings(s); saveSettings(settings); parseInputText(); return settings; },
  parseLine: parseLine, parseText: parseText,
  generateICS: generateICS, parseICS: parseICS,
  eventsToText: eventsToText, eventToText: eventToText,
  parseCSV: parseCSV, rowsToCSV: rowsToCSV,
  rowsToEvents: rowsToEvents, eventsToRows: eventsToRows,
  parseTimeStr: parseTimeStr, resolveMMDD: resolveMMDD,
  getEvents: function () { return currentEvents; },
  getErrors: function () { return currentErrors; },
  sampleText: SAMPLE_TEXT, templateRows: TEMPLATE_ROWS, rowHeaders: ROW_HEADERS
};
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
})();
