(function(){
"use strict";

var ANTHEM = [
"三民主義，吾黨所宗，",
"以建民國，以進大同。",
"咨爾多士，為民前鋒，",
"夙夜匪懈，主義是從。",
"矢勤矢勇，必信必忠，",
"一心一德，貫徹始終。"
].join("\n");

var $ = function(id){ return document.getElementById(id);};
var media = $("media"), fileInput = $("fileInput"), dropZone = $("dropZone");
var lyricsInput = $("lyricsInput"), msgEl = $("msg");

var lines = []; // [{text, units:[{text,start,end}]}]
var cursor = {line:0, ch:0};
var finished = false;
var pressing = false, pressStart = 0, pressSource = null;
var beatCode = "ControlRight";
var binding = false;
var pendingClearFrom = null; // 從某句重記：第一次按下時清除該句之後
var mediaName = "", objectUrl = null, hasMedia = false;
var step4Done = false;
function updateStepBadges(rec, total){
var done = {
"1": hasMedia,
"2": lines.length > 0,
"3": total > 0 && rec === total,
"4": step4Done
};
document.querySelectorAll("[data-step]").forEach(function(el){
var n = el.getAttribute("data-step");
var isDone = !!done[n];
el.classList.toggle("done", isDone);
el.textContent = isDone? "✓": n;
});
}
document.addEventListener("ktv-step4-done", function(){
step4Done = true;
updateStepBadges(recordedUnits(), totalUnits());
});
var compRecording = false; // 合成錄製中：播放與打點控制停用，避免打擾錄製
document.addEventListener("ktv-recording-changed", function(e){
compRecording = !!(e && e.detail && e.detail.recording);
if(compRecording && pressing) endPress(pressSource);
if(compRecording){
// 錄製開始時取消「設定節拍鍵」與兩段確認的待確認狀態，避免錄製中被按鍵吃掉、或錄製後誤觸
if(binding){ binding = false; var bb = $("bindBtn"); bb.classList.remove("armed"); bb.textContent = "設定節拍鍵"; }
document.querySelectorAll('[data-armed="1"]').forEach(function(b){
b.dataset.armed = ""; if(b.dataset.label) b.textContent = b.dataset.label; b.classList.remove("armed");
});
}
render();
});
var lastRenderedLine = -1;
var msgTimer = null;

/* ---------- 小工具 ---------- */
function esc(s){
return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;")
.replace(/"/g,"&quot;");
}
function pad2(n){ return (n<10?"0":"")+n;}
function fmtClock(t){
if(!isFinite(t) || t<0) t = 0;
var m = Math.floor(t/60), s = t - m*60;
return m + ":" + pad2(Math.floor(s)) + "." + pad2(Math.floor((s%1)*100));
}
function fmtShort(t){
if(!isFinite(t) || t<0) t = 0;
return Math.floor(t/60) + ":" + pad2(Math.floor(t%60));
}
function fmtASS(t){
var cs = Math.max(0, Math.round(t*100));
var h = Math.floor(cs/360000); cs -= h*360000;
var m = Math.floor(cs/6000); cs -= m*6000;
var s = Math.floor(cs/100); cs -= s*100;
return h + ":" + pad2(m) + ":" + pad2(s) + "." + pad2(cs);
}
function showMsg(text, sticky){
msgEl.textContent = text;
if(msgTimer) clearTimeout(msgTimer);
if(!sticky) msgTimer = setTimeout(function(){ msgEl.textContent = "";}, 6000);
}
function keyLabel(code){
var map = {
ControlRight:"右邊 Ctrl", ControlLeft:"左邊 Ctrl",
ShiftRight:"右邊 Shift", ShiftLeft:"左邊 Shift",
AltRight:"右邊 Alt", AltLeft:"左邊 Alt",
MetaRight:"右邊 Command/Win", MetaLeft:"左邊 Command/Win",
Space:"空白鍵", Enter:"Enter", NumpadEnter:"數字鍵盤 Enter",
Backspace:"Backspace", Tab:"Tab", CapsLock:"Caps Lock",
ArrowUp:"↑", ArrowDown:"↓", ArrowLeft:"←", ArrowRight:"→",
Semicolon:";", Quote:"'", Comma:",", Period:".", Slash:"/",
Backslash:"\\", BracketLeft:"[", BracketRight:"]", Minus:"-", Equal:"=", Backquote:"`"
};
if(map[code]) return map[code];
if(/^Key[A-Z]$/.test(code)) return code.slice(3);
if(/^Digit[0-9]$/.test(code)) return code.slice(5);
if(/^Numpad[0-9]$/.test(code)) return "數字鍵盤 " + code.slice(6);
return code;
}

/* ---------- 歌詞解析 ---------- */
var PUNCT = /[\s，。、；：？！·…—「」『』（）()\[\]《》〈〉"'“”‘’.,;:!?~～\-]/;
function tokenize(text){
var units = [], prefix = "";
var chars = Array.from(text.trim());
chars.forEach(function(ch){
if(PUNCT.test(ch)){
if(units.length) units[units.length-1].text += ch;
else prefix += ch;
}else{
units.push({text: prefix + ch, start:null, end:null});
prefix = "";
}
});
if(prefix && units.length) units[units.length-1].text += prefix;
return units;
}
function parseLyrics(text){
return text.split(/\r?\n/).map(function(s){ return s.trim();})
.filter(function(s){ return s.length > 0;})
.map(function(s){ return {text:s, units:tokenize(s)};})
.filter(function(l){ return l.units.length > 0;});
}
function totalUnits(){
return lines.reduce(function(a,l){ return a + l.units.length;}, 0);
}
function recordedUnits(){
var n = 0;
lines.forEach(function(l){ l.units.forEach(function(u){ if(u.start!= null) n++;});});
return n;
}
function lineRecorded(l){
return l.units.filter(function(u){ return u.start!= null;}).length;
}
function curUnit(){
if(finished ||!lines.length) return null;
var l = lines[cursor.line];
return l? (l.units[cursor.ch] || null): null;
}
function resetCursorToFirstUnrecorded(){
for(var i=0;i<lines.length;i++){
for(var j=0;j<lines[i].units.length;j++){
if(lines[i].units[j].start == null){
cursor = {line:i, ch:j}; finished = false; return;
}
}
}
if(lines.length){
cursor = {line:lines.length-1, ch:lines[lines.length-1].units.length-1};
finished = true;
}else{ cursor = {line:0,ch:0}; finished = false;}
}

/* ---------- 畫面 ---------- */
function unitClass(lineIdx, chIdx, u){
var stale = pendingClearFrom!= null && lineIdx >= pendingClearFrom && u.start!= null;
if(!finished && lineIdx === cursor.line && chIdx === cursor.ch)
return "u now" + (pressing? " pressing": "");
if(u.start!= null) return "u " + (stale? "stale": "done");
return "u";
}
function lineHTML(lineIdx, mini){
var l = lines[lineIdx];
if(!l) return "";
return l.units.map(function(u, j){
var cls;
if(mini){
var stale = pendingClearFrom!= null && lineIdx >= pendingClearFrom && u.start!= null;
cls = u.start!= null? (stale? "stale": "done"): "todo";
}else{
cls = unitClass(lineIdx, j, u);
}
return '<span class="' + cls + '">' + esc(u.text) + "</span>";
}).join("");
}
/* 手機長句自動縮字：舞台高度固定（大按鈕不移位），句子太長時縮小字體塞進固定行數，避免尾巴被裁掉 */
function fitFontSize(textLen, width, base, min, maxLines, factor){
factor = factor || 1.12;
if(!textLen || !width) return base;
var size = Math.min(base, Math.floor(width*maxLines/(textLen*factor)) + 2);
if(size < min) size = min;
while(size > min){
var perLine = Math.max(1, Math.floor(width/(size*factor)));
if(Math.ceil(textLen/perLine) <= maxLines) break;
size--;
}
return size;
}
function stageTextLen(lineIdx){
var l = lines[lineIdx];
if(!l) return 0;
return l.units.reduce(function(n, u){ return n + u.text.length; }, 0);
}
function fitStageText(){
var curEl = $("curLine"), prevEl = $("prevLine"), nextEl = $("nextLine");
var mobile = window.matchMedia && window.matchMedia("(max-width:860px)").matches;
if(!mobile){
curEl.style.fontSize = ""; prevEl.style.fontSize = ""; nextEl.style.fontSize = "";
return;
}
var width = curEl.clientWidth || Math.max(200, window.innerWidth - 56);
var curBase = Math.min(62, Math.max(34, window.innerWidth*0.072));
var curLen = stageTextLen(cursor.line) || (curEl.textContent || "").length;
var size = fitFontSize(curLen, width, curBase, 12, 3, 1.12);
curEl.style.fontSize = size + "px";
while(curEl.scrollHeight > curEl.clientHeight + 1 && size > 12){
size--; curEl.style.fontSize = size + "px";
}
var ctxBase = Math.min(24, Math.max(17, window.innerWidth*0.034));
[[prevEl, cursor.line-1], [nextEl, cursor.line+1]].forEach(function(pair){
var el = pair[0], len = stageTextLen(pair[1]);
if(!len){ el.style.fontSize = ""; return; }
var s = fitFontSize(len, width, ctxBase, 12, 1, 1.16);
el.style.fontSize = s + "px";
while(el.scrollHeight > el.clientHeight + 1 && s > 12){
s--; el.style.fontSize = s + "px";
}
});
}
function render(){
// 舞台
var cur = lines[cursor.line];
$("prevLine").innerHTML = cursor.line > 0? lineHTML(cursor.line-1, true): "";
$("nextLine").innerHTML = cursor.line < lines.length-1? lineHTML(cursor.line+1, true): "";
$("curLine").innerHTML = cur? lineHTML(cursor.line, false): "（尚無歌詞）";

var total = totalUnits(), rec = recordedUnits();
if(finished){
$("posInfo").innerHTML = "<b>全部記完了</b>";
}else if(cur){
$("posInfo").innerHTML = "第 <b>" + (cursor.line+1) + " / " + lines.length + "</b> 句・第 <b>" +
(cursor.ch+1) + " / " + cur.units.length + "</b> 字";
}else{
$("posInfo").textContent = "";
}
$("countInfo").innerHTML = "已記 <b>" + rec + " / " + total + "</b> 字";
$("progressBar").style.width = (total? (rec/total*100): 0) + "%";

// 節拍鍵顯示
$("keyCap").textContent = keyLabel(beatCode);
if(!pressing){
$("beatMain").textContent = finished? "全部記完了": "按住唱這一字";
$("beatSub").textContent = "節拍鍵：" + keyLabel(beatCode) + "，或按住這個大按鈕；放開自動跳下一字";
}
$("beatBtn").classList.toggle("pressing", pressing);
$("undoBtn").disabled = compRecording || pressing || (rec === 0 &&!finished);

// 句子清單
var list = $("sentList");
var keepScroll = list.scrollTop;
list.innerHTML = lines.map(function(l, i){
var r = lineRecorded(l);
var first = null;
l.units.forEach(function(u){ if(first == null && u.start!= null) first = u.start;});
var info = r === 0? "未記":
(r === l.units.length? "已記完": "已記 " + r + "/" + l.units.length + " 字") +
(first!= null? "・" + fmtClock(first) + " 起": "");
return '<div class="sent' + (i === cursor.line &&!finished? " current": "") + '" data-line="' + i + '">' +
'<span class="no">' + (i+1) + "</span>" +
'<span class="txt">' + lineHTML(i, true) + "</span>" +
'<span class="info">' + esc(info) + "</span>" +
'<button type="button" data-jump="' + i + '"' + (compRecording? " disabled": "") + '>從此句記</button></div>';
}).join("") || '<div class="sent"><span class="info">尚無歌詞</span></div>';
list.scrollTop = keepScroll;
if(cursor.line!== lastRenderedLine){
lastRenderedLine = cursor.line;
var row = list.querySelector('[data-line="' + cursor.line + '"]');
if(row && row.getBoundingClientRect && list.getBoundingClientRect){
var lr = list.getBoundingClientRect(), rr = row.getBoundingClientRect();
if(rr.top < lr.top) list.scrollTop -= (lr.top - rr.top);
else if(rr.bottom > lr.bottom) list.scrollTop += (rr.bottom - lr.bottom);
}
}

// 匯出狀態
var fullLines = lines.filter(function(l){ return lineRecorded(l) === l.units.length;}).length;
var partial = lines.filter(function(l){
var r = lineRecorded(l); return r > 0 && r < l.units.length;
}).length;
var none = lines.length - fullLines - partial;
$("exportStat").innerHTML = "已記 <b>" + rec + " / " + total + "</b> 字・完整 <b>" + fullLines +
" / " + lines.length + "</b> 句" +
(partial? "・<b>" + partial + "</b> 句只記一半": "") +
(none? "・<b>" + none + "</b> 句未記（匯出 ASS 時不會出現）": "") +
(total > 0 && rec === total? "・<b>全部記完了 ✓</b> 可以匯出或直接合成影片": "");
updateStepBadges(rec, total);
var lyricsBlank = lyricsInput.value.trim() === "";
$("applyBtn").disabled = compRecording || lyricsBlank;
$("clearLyricsBtn").disabled = compRecording || lyricsBlank;
$("assBtn").disabled = rec === 0;
$("copyAssBtn").disabled = rec === 0;
// 合成錄製中停用播放與打點控制（匯出 ASS/節奏檔不影響錄製，保持可用）
$("playBtn").disabled = compRecording;
$("backBtn").disabled = compRecording;
$("fwdBtn").disabled = compRecording;
$("seek").disabled = compRecording;
$("rateSel").disabled = compRecording;
$("beatBtn").disabled = compRecording;
$("bindBtn").disabled = compRecording;
lyricsInput.disabled = compRecording;
$("anthemBtn").disabled = compRecording;
$("clearBtn").disabled = compRecording;
$("importBtn").disabled = compRecording;
fileInput.disabled = compRecording;
dropZone.classList.toggle("locked", compRecording);
$("assPreview").textContent = buildASS();
fitStageText();
}

/* ---------- 記錄 ---------- */
function clearFrom(lineIdx){
step4Done = false;
for(var i=lineIdx;i<lines.length;i++)
lines[i].units.forEach(function(u){ u.start = null; u.end = null;});
}
function advance(){
var l = lines[cursor.line];
if(cursor.ch < l.units.length - 1){ cursor.ch++;}
else if(cursor.line < lines.length - 1){ cursor.line++; cursor.ch = 0;}
else finished = true;
}
function startPress(source){
if(compRecording){ showMsg("合成錄製中：打點暫停，先停止合成再繼續打點。"); return;}
if(pressing || binding) return;
if(!lines.length){ showMsg("先貼歌詞並按「套用歌詞」，或按「載入國歌歌詞」。"); return;}
if(finished){ showMsg("全部記完了。要重記某句，按句子清單的「從此句記」。"); return;}
if(!hasMedia){ showMsg("先上傳音樂或影片檔，才能照播放時間記錄。"); return;}
if(pendingClearFrom!= null){
clearFrom(pendingClearFrom);
pendingClearFrom = null;
}
if(media.paused || media.ended){
var p = media.play();
if(p && p.catch) p.catch(function(){});
}
pressing = true;
pressSource = source;
pressStart = media.currentTime;
$("beatMain").textContent = "唱中…";
render();
}
function endPress(source){
if(!pressing) return;
if(source && pressSource && source!== pressSource) return;
pressing = false;
pressSource = null;
var end = media.currentTime;
if(end < pressStart) end = pressStart;
if(end - pressStart < 0.03) end = pressStart + 0.03;
var u = curUnit();
if(u){ u.start = pressStart; u.end = end; step4Done = false;}
advance();
if(finished) showMsg("全部記完了！可以下載 ASS 了。");
render();
}
function undo(){
if(compRecording){ showMsg("合成錄製中：打點暫停，先停止合成再繼續打點。"); return;}
if(pressing) return;
pendingClearFrom = null;
if(finished){
finished = false;
cursor = {line:lines.length-1, ch:lines[lines.length-1].units.length-1};
}else if(cursor.ch > 0){
cursor.ch--;
}else if(cursor.line > 0){
cursor.line--;
cursor.ch = lines[cursor.line].units.length - 1;
}else{
showMsg("已經在第一個字了。");
return;
}
var u = curUnit();
if(u){ u.start = null; u.end = null; step4Done = false;}
render();
}
function jumpToLine(i){
if(compRecording) return;
if(pressing) return;
if(!lines[i]) return;
cursor = {line:i, ch:0};
finished = false;
pendingClearFrom = i;
var target = null;
lines[i].units.forEach(function(u){ if(target == null && u.start!= null) target = u.start;});
if(target == null){
for(var k=i-1;k>=0 && target == null;k--){
var us = lines[k].units;
for(var j=us.length-1;j>=0;j--){
if(us[j].end!= null){ target = us[j].end; break;}
}
}
}
if(hasMedia && target!= null){
media.currentTime = Math.max(0, target - 2);
var p = media.play();
if(p && p.catch) p.catch(function(){});
showMsg("從第 " + (i+1) + " 句重記：音樂已跳到該句前約 2 秒。第一次按下節拍鍵時，該句之後的舊紀錄會被覆蓋。", true);
}else if(hasMedia){
showMsg("從第 " + (i+1) + " 句開始記（這一句還沒有舊時間，音樂位置不動）。", true);
}else{
showMsg("已移到第 " + (i+1) + " 句。先上傳音樂或影片檔再開始記。", true);
}
lastRenderedLine = -1;
render();
}

/* ---------- ASS / JSON ---------- */
function assEscape(s){
return s.replace(/\\/g,"＼").replace(/\{/g,"｛").replace(/\}/g,"｝");
}
function buildASS(){
var title = mediaName? mediaName.replace(/\.[^.]+$/,""): "KTV字幕工作室";
var out = [];
out.push("[Script Info]");
out.push("Title: " + title);
out.push("ScriptType: v4.00+");
out.push("PlayResX: 638");
out.push("PlayResY: 360");
out.push("WrapStyle: 2");
out.push("ScaledBorderAndShadow: yes");
out.push("");
out.push("[V4+ Styles]");
out.push("Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding");
out.push("Style: KTV,Noto Serif CJK TC,54,&H0000FFFF,&H00FFFFFF,&H00000000,&H96000000,-1,0,0,0,145,100,6,0,3,2,0,2,0,0,22,1");
out.push("");
out.push("[Events]");
out.push("Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text");
lines.forEach(function(l){
var rec = l.units.filter(function(u){ return u.start!= null;});
if(!rec.length) return;
var start = rec[0].start, end = rec[rec.length-1].end;
if(end <= start) end = start + 0.1;
var text = "", cursorT = start;
l.units.forEach(function(u){
if(u.start == null){
text += "{\\k0}" + assEscape(u.text);
return;
}
var gap = u.start - cursorT;
if(gap > 0.005) text += "{\\k" + Math.max(1, Math.round(gap*100)) + "}";
var dur = Math.max(1, Math.round((u.end - u.start) * 100));
text += "{\\k" + dur + "}" + assEscape(u.text);
cursorT = u.end;
});
out.push("Dialogue: 0," + fmtASS(start) + "," + fmtASS(end) + ",KTV,,0,0,0,," + text);
});
return out.join("\r\n") + "\r\n";
}
function buildJSON(){
return JSON.stringify({
app: "KTV字幕工作室",
version: 1,
mediaFileName: mediaName || null,
beatKey: beatCode,
exportedAt: new Date().toISOString(),
lines: lines.map(function(l){
return {
text: l.text,
units: l.units.map(function(u){
return {
text: u.text,
start: u.start == null? null: Math.round(u.start*1000)/1000,
end: u.end == null? null: Math.round(u.end*1000)/1000
};
})
};
})
}, null, 2);
}
function download(filename, content, type){
var blob = new Blob([content], {type:type});
var url = URL.createObjectURL(blob);
var a = document.createElement("a");
a.href = url; a.download = filename;
document.body.appendChild(a);
a.click();
a.remove();
setTimeout(function(){ URL.revokeObjectURL(url);}, 4000);
}
function baseName(){
return mediaName? mediaName.replace(/\.[^.]+$/,""): "ktv-節奏";
}

/* ---------- 檔案 ---------- */
function loadFile(file){
if(!file) return;
if(compRecording){ showMsg("合成錄製中：先停止合成再換檔案。", true); return;}
if(objectUrl) URL.revokeObjectURL(objectUrl);
objectUrl = URL.createObjectURL(file);
mediaName = file.name;
hasMedia = true;
step4Done = false;
document.dispatchEvent(new Event("ktv-media-changed"));
media.src = objectUrl;
media.load();
var isVideo = /^video\//.test(file.type) || /\.(mp4|webm|mov|m4v|mkv)$/i.test(file.name);
media.style.display = isVideo? "block": "none";
$("audioPh").style.display = isVideo? "none": "block";
$("audioName").textContent = file.name;
$("fileName").textContent = file.name;
showMsg("已載入「" + file.name + "」。按播放，跟著唱按住節拍鍵。");
render();
}
fileInput.addEventListener("change", function(){
loadFile(fileInput.files[0]);
fileInput.value = "";
});
["dragenter","dragover"].forEach(function(ev){
document.addEventListener(ev, function(e){
e.preventDefault();
if(!compRecording) dropZone.classList.add("over");
});
});
["dragleave","drop"].forEach(function(ev){
document.addEventListener(ev, function(e){
e.preventDefault();
dropZone.classList.remove("over");
});
});
document.addEventListener("drop", function(e){
var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
if(f) loadFile(f);
});

/* ---------- 播放控制 ---------- */
var seek = $("seek"), scrubbing = false;
$("playBtn").addEventListener("click", function(){
if(compRecording) return;
if(!hasMedia){ showMsg("先上傳音樂或影片檔。"); return;}
if(media.paused || media.ended){
var p = media.play();
if(p && p.catch) p.catch(function(){});
}else media.pause();
});
$("backBtn").addEventListener("click", function(){
if(compRecording) return;
if(hasMedia) media.currentTime = Math.max(0, media.currentTime - 2);
});
$("fwdBtn").addEventListener("click", function(){
if(compRecording) return;
if(hasMedia && isFinite(media.duration))
media.currentTime = Math.min(media.duration, media.currentTime + 2);
});
$("rateSel").addEventListener("change", function(){
if(compRecording) return;
media.playbackRate = parseFloat(this.value) || 1;
});
seek.addEventListener("pointerdown", function(){ scrubbing = true;});
seek.addEventListener("pointerup", function(){ scrubbing = false;});
seek.addEventListener("input", function(){
if(compRecording) return;
if(hasMedia) media.currentTime = parseFloat(seek.value) || 0;
});
media.addEventListener("loadedmetadata", function(){
seek.max = isFinite(media.duration)? media.duration: 0;
$("tDur").textContent = fmtShort(media.duration);
media.playbackRate = parseFloat($("rateSel").value) || 1;
});
media.addEventListener("play", function(){
$("playLabel").textContent = "❚❚ 暫停";
if(!compRecording && window.matchMedia && window.matchMedia("(max-width:860px)").matches){
var bb = $("beatBtn");
if(bb && bb.scrollIntoView) bb.scrollIntoView({behavior:"smooth", block:"end"});
}
});
media.addEventListener("pause", function(){ $("playLabel").textContent = "▶ 播放";});
media.addEventListener("ended", function(){
$("playLabel").textContent = "▶ 播放";
if(pressing) endPress(pressSource);
});
setInterval(function(){
if(!hasMedia) return;
$("tCur").textContent = fmtShort(media.currentTime);
$("clockInfo").textContent = fmtClock(media.currentTime);
if(!scrubbing) seek.value = media.currentTime;
if(pressing){
$("beatSub").textContent = "這一字已按住 " +
Math.max(0, media.currentTime - pressStart).toFixed(2) + " 秒，放開跳下一字";
}
}, 80);

/* ---------- 節拍鍵 ---------- */
var MODIFIERS = ["ControlLeft","ControlRight","ShiftLeft","ShiftRight",
"AltLeft","AltRight","MetaLeft","MetaRight"];
function isEditable(e){
var t = e.target;
return t && t.closest && t.closest("input,textarea,select,[contenteditable]");
}
window.addEventListener("keydown", function(e){
if(binding){
e.preventDefault();
binding = false;
$("bindBtn").classList.remove("armed");
$("bindBtn").textContent = "設定節拍鍵";
if(e.code === "Escape"){
showMsg("取消設定，節拍鍵仍是「" + keyLabel(beatCode) + "」。");
}else{
beatCode = e.code;
showMsg("節拍鍵已改為「" + keyLabel(beatCode) + "」。");
}
render();
return;
}
if(e.repeat) return;
if(e.code === beatCode){
if(isEditable(e)) return;
if(MODIFIERS.indexOf(beatCode) === -1 && (e.ctrlKey || e.metaKey || e.altKey)) return;
e.preventDefault();
startPress("key");
return;
}
if(e.code === "Backspace" && beatCode!== "Backspace" &&!isEditable(e)){
e.preventDefault();
undo();
}
});
window.addEventListener("keyup", function(e){
if(e.code === beatCode && pressing && pressSource === "key"){
e.preventDefault();
endPress("key");
}
});
window.addEventListener("blur", function(){
if(pressing) endPress(pressSource);
});

var beatBtn = $("beatBtn");
beatBtn.addEventListener("pointerdown", function(e){
e.preventDefault();
try{ beatBtn.setPointerCapture(e.pointerId);}catch(err){}
startPress("pointer");
});
["pointerup","pointercancel"].forEach(function(ev){
beatBtn.addEventListener(ev, function(e){
e.preventDefault();
endPress("pointer");
});
});
beatBtn.addEventListener("contextmenu", function(e){ e.preventDefault();});
beatBtn.addEventListener("click", function(e){ e.preventDefault();});

$("bindBtn").addEventListener("click", function(){
if(compRecording) return;
binding = true;
this.classList.add("armed");
this.textContent = "請按任意鍵…（Esc 取消）";
this.blur();
showMsg("請按你想用的節拍鍵，例如右邊 Ctrl、空白鍵或任意字母鍵。", true);
});
$("undoBtn").addEventListener("click", undo);

/* ---------- 歌詞與清單 ---------- */
function armConfirm(btn, label, action){
btn.dataset.label = label;
if(btn.dataset.armed === "1"){
btn.dataset.armed = "";
btn.textContent = label;
btn.classList.remove("armed");
action();
}else{
btn.dataset.armed = "1";
btn.textContent = "再按一次確認（會清除已記節奏）";
btn.classList.add("armed");
setTimeout(function(){
if(btn.dataset.armed === "1"){
btn.dataset.armed = "";
btn.textContent = label;
btn.classList.remove("armed");
}
}, 3500);
}
}
function applyLyrics(){
if(compRecording) return;
step4Done = false;
lines = parseLyrics(lyricsInput.value);
cursor = {line:0, ch:0};
finished = false;
pendingClearFrom = null;
lastRenderedLine = -1;
render();
showMsg(lines.length
? "已套用 " + lines.length + " 句、共 " + totalUnits() + " 字。播放音樂後按住節拍鍵開始記。"
: "歌詞是空的，請先貼歌詞（一行一句）。");
}
$("applyBtn").addEventListener("click", function(){
if(recordedUnits() > 0) armConfirm(this, "套用歌詞", applyLyrics);
else applyLyrics();
});
lyricsInput.addEventListener("input", function(){ render();});
$("clearLyricsBtn").addEventListener("click", function(){
if(compRecording) return;
lyricsInput.value = "";
render();
lyricsInput.focus();
showMsg("歌詞欄已清除。貼上新歌詞後按「套用歌詞」；已記的節奏要按「套用歌詞」才會換掉。");
});
$("anthemBtn").addEventListener("click", function(){
lyricsInput.value = ANTHEM;
if(recordedUnits() > 0) armConfirm(this, "載入國歌歌詞", applyLyrics);
else applyLyrics();
});
$("clearBtn").addEventListener("click", function(){
if(compRecording) return;
var btn = this;
armConfirm(btn, "清除全部紀錄", function(){
clearFrom(0);
cursor = {line:0, ch:0};
finished = false;
pendingClearFrom = null;
lastRenderedLine = -1;
render();
showMsg("已清除全部紀錄，從第一句第一字開始。");
});
});
$("sentList").addEventListener("click", function(e){
var btn = e.target.closest("[data-jump]");
if(btn) jumpToLine(parseInt(btn.getAttribute("data-jump"), 10));
});

/* ---------- 匯出 / 匯入 ---------- */
$("gotoCompBtn").addEventListener("click", function(){
var el = document.querySelector(".comp-panel");
if(el && el.scrollIntoView) el.scrollIntoView({behavior:"smooth", block:"start"});
});
$("assBtn").addEventListener("click", function(){
try{ download(baseName() + ".ass", buildASS(), "text/plain;charset=utf-8");}
catch(e){ showMsg("下載失敗，請改用「複製 ASS」，或從下方預覽全選複製。"); return;}
step4Done = true; updateStepBadges(recordedUnits(), totalUnits());
showMsg("已下載 ASS。未記的句子不會出現在字幕裡。ASS 也能備份紀錄：在合成區選「上傳 ASS」即可回復打點；精確備份（保留節拍鍵設定）請用「匯出節奏檔」。");
});
$("jsonBtn").addEventListener("click", function(){
download(baseName() + "-節奏.json", buildJSON(), "application/json;charset=utf-8");
showMsg("已匯出節奏檔，之後可用「匯入節奏檔」接著記。");
});
$("copyAssBtn").addEventListener("click", function(){
var text = buildASS();
function done(){ step4Done = true; updateStepBadges(recordedUnits(), totalUnits()); showMsg("ASS 已複製到剪貼簿。");}
function fail(){ showMsg("複製失敗，請改用「下載 ASS 字幕」，或從下方預覽全選複製。");}
if(navigator.clipboard && navigator.clipboard.writeText){
navigator.clipboard.writeText(text).then(done, fail);
}else{
var ta = document.createElement("textarea");
ta.value = text;
document.body.appendChild(ta);
ta.select();
try{ document.execCommand("copy")? done(): fail();}
catch(err){ fail();}
ta.remove();
}
});
$("importBtn").addEventListener("click", function(){ $("importInput").click();});
$("importInput").addEventListener("change", function(){
var file = this.files[0];
this.value = "";
if(!file) return;
if(compRecording){ showMsg("合成錄製中：先停止合成再匯入節奏檔。"); return;}
file.text().then(function(text){
var data = JSON.parse(text);
if(!data ||!Array.isArray(data.lines)) throw new Error("格式不對");
lines = data.lines.map(function(l){
var units;
if(Array.isArray(l.units) && l.units.length){
units = l.units.map(function(u){
return {
text: String(u.text || ""),
start: (typeof u.start === "number")? u.start: null,
end: (typeof u.end === "number")? u.end: null
};
}).filter(function(u){ return u.text.length > 0;});
}else{
units = tokenize(String(l.text || ""));
}
return {text: String(l.text || units.map(function(u){return u.text;}).join("")), units:units};
}).filter(function(l){ return l.units.length > 0;});
if(data.beatKey) beatCode = String(data.beatKey);
if(data.mediaFileName &&!mediaName) mediaName = String(data.mediaFileName);
lyricsInput.value = lines.map(function(l){ return l.text;}).join("\n");
step4Done = false;
pendingClearFrom = null;
lastRenderedLine = -1;
resetCursorToFirstUnrecorded();
render();
showMsg("已匯入節奏檔：" + lines.length + " 句、已記 " + recordedUnits() + " / " +
totalUnits() + " 字" + (finished? "（全部記完）": "，接著從目前的字繼續記") + "。");
}).catch(function(){
showMsg("匯入失敗：這不是有效的節奏檔。");
});
});


/* ---------- 對外介面（給 composite.js 合成用） ---------- */
window.KTV = {
importLines: function(newLines){
lines = newLines.map(function(l){
return {text: l.units.map(function(u){ return u.text;}).join(""),
units: l.units.map(function(u){ return {text:u.text, start:u.start, end:u.end};})};
});
lyricsInput.value = lines.map(function(l){ return l.text;}).join("\n");
step4Done = false;
pendingClearFrom = null;
lastRenderedLine = -1;
resetCursorToFirstUnrecorded();
render();
return {lines: lines.length, rec: recordedUnits(), total: totalUnits()};
},
getLines: function(){ return lines;},
getMedia: function(){ return media;},
getMediaName: function(){ return mediaName;},
hasMedia: function(){ return hasMedia;},
getIsVideo: function(){ return media.style.display === "block";},
fitFontSize: fitFontSize,
fitStageText: fitStageText,
baseName: baseName
};
window.addEventListener("resize", fitStageText);
if(document.fonts && document.fonts.ready) document.fonts.ready.then(fitStageText);

/* ---------- 初始化：歌詞預設空白，按「載入國歌歌詞」才列出 ---------- */
lyricsInput.value = "";
lines = [];
render();
})();
