/* DotKtvAss 合成模組：影片/音樂 + 逐字字幕 -> Canvas + MediaRecorder 即時錄製
   字幕來源：打點紀錄（window.KTV）或上傳的 ASS 檔（parseASS）。
   繪製參數比照 ASS 規格：PlayRes 638x360、字級 54、ScaleX 145%、Spacing 6、
   已唱黃 #ffd60a（&H0000FFFF）、未唱白。 */
(function(){
"use strict";

var $ = function(id){ return document.getElementById(id);};
var canvas = $("compCanvas"), ctx = canvas.getContext("2d");
var compLines = null;      // 上傳 ASS 解析結果；null = 用打點紀錄
var recording = false, recorder = null, recChunks = [], recMime = "", recExt = "webm";
var recFailed = false, starting = false, recCancelReason = "";
var recFailKind = "", forceWebmOnce = false, autoRetryUsed = false;
var audioCtx = null, audioSrc = null, audioDest = null;
var rafId = null, lastProgAt = 0, dlUrl = null;
var widthCache = {};

var FONTS = {
serif: '"Noto Serif TC","Songti TC","PMingLiU",serif',
sans: '"Noto Sans TC","PingFang TC","Microsoft JhengHei",sans-serif',
kai: '"DFKai-SB","KaiTi","BiauKai",serif',
ming: '"PMingLiU","MingLiU","Noto Serif TC",serif',
jhenghei: '"Microsoft JhengHei","Noto Sans TC",sans-serif'
};
var SCALE_X = 1.45, BASE_FONT = 54, BASE_SPACING = 6, PLAYRES_Y = 360;
var YELLOW = "#ffd60a", WHITE = "#ffffff";

/* ---------- ASS 解析 ---------- */
function parseASSTime(s){
var m = /(\d+):(\d{1,2}):(\d{1,2})[.:](\d{1,3})/.exec(s || "");
if(!m) return 0;
var frac = (m[4] + "000").slice(0,3);
return (+m[1])*3600 + (+m[2])*60 + (+m[3]) + (+frac)/1000;
}
function parseASS(text){
var playResX = 638, playResY = 360, lines = [];
String(text || "").split(/\r?\n/).forEach(function(raw){
var line = raw.trim();
var mx = /^PlayResX:\s*(\d+)/i.exec(line), my = /^PlayResY:\s*(\d+)/i.exec(line);
if(mx) playResX = +mx[1];
if(my) playResY = +my[1];
if(!/^Dialogue:/i.test(line)) return;
var rest = line.slice(line.indexOf(":") + 1);
var parts = [], idx = 0;
for(var i=0;i<9;i++){
var c = rest.indexOf(",", idx);
if(c === -1){ parts = null; break;}
parts.push(rest.slice(idx, c)); idx = c + 1;
}
if(!parts) return;
var start = parseASSTime(parts[1]), end = parseASSTime(parts[2]);
var body = rest.slice(idx);
var units = [], cursorCs = 0, pendingK = null, sawK = false;
var re = /\{([^}]*)\}|([^{]+)/g, m;
while((m = re.exec(body)) !== null){
if(m[1] !== undefined){
var km = /\\[kK]f?(\d+)/.exec(m[1]);
if(km){
if(pendingK !== null) cursorCs += pendingK; // 連續 \k：前一個是無字間隔
pendingK = +km[1]; sawK = true;
}
}else{
var t = m[2].replace(/\\N/g, " ").replace(/\\n/g, " ").replace(/\\h/g, " ");
if(pendingK === null) pendingK = 0;
var us = start + cursorCs/100, ue = us + pendingK/100;
if(t.length) units.push({text:t, start:us, end:ue});
cursorCs += pendingK;
pendingK = null;
}
}
if(pendingK !== null) cursorCs += pendingK;
if(!sawK){
var plain = body.replace(/\{[^}]*\}/g, "").replace(/\\N/g, " ").replace(/\\n/g, " ").replace(/\\h/g, " ").trim();
if(plain) units = [{text:plain, start:start, end:end}];
}
units = units.filter(function(u){ return u.text.length > 0;});
if(units.length){
var ls = units[0].start, le = units[units.length-1].end;
if(le <= ls) le = end > ls? end: ls + 0.1;
lines.push({start:ls, end:le, units:units});
}
});
lines.sort(function(a,b){ return a.start - b.start;});
return {playResX:playResX, playResY:playResY, lines:lines};
}

/* ---------- 逐字進度與版面（純函式，可測） ---------- */
function progressAt(u, t){
if(t <= u.start) return 0;
if(t >= u.end) return 1;
if(u.end <= u.start) return 1;
return (t - u.start) / (u.end - u.start);
}
function barGeometry(H, pct, offsetPct){
var h = Math.floor(H * pct / 100);
var off = Math.floor(H * offsetPct / 100);
return {h:h, y:H - h - off};
}
function layoutLine(units, measure, baseFontSize, canvasW){
function compute(fs){
var sp = BASE_SPACING * (fs / BASE_FONT);
var widths = units.map(function(u){ return measure(u.text, fs) * SCALE_X;});
var total = widths.reduce(function(a,b){ return a+b;}, 0) + sp * Math.max(0, units.length - 1);
return {widths:widths, total:total};
}
var r = compute(baseFontSize), fs = baseFontSize;
var maxW = canvasW * 0.96;
if(r.total > maxW && r.total > 0){
fs = baseFontSize * maxW / r.total;
r = compute(fs);
}
return {fontSize:fs, widths:r.widths, totalW:r.total, x0:(canvasW - r.total)/2, spacing:BASE_SPACING * (fs / BASE_FONT)};
}
function activeLineAt(lines, t){
for(var i=0;i<lines.length;i++){
if(t >= lines[i].start && t <= lines[i].end) return i;
}
return -1;
}
function firstStartOf(lines){
return lines.length && lines[0].units.length? lines[0].units[0].start: 0;
}
function titleEndOf(lines){
var fs = firstStartOf(lines);
return Math.max(3, fs);
}

/* ---------- 繪製 ---------- */
function measureWith(c, stack){
return function(text, fontSize){
var key = stack + "|" + fontSize.toFixed(2) + "|" + text;
if(widthCache[key] === undefined){
c.font = "900 " + fontSize + "px " + stack;
widthCache[key] = c.measureText(text).width;
}
return widthCache[key];
};
}
function drawKaraoke(c, line, t, W, H, subY, stack, strongOutline){
var baseFont = BASE_FONT * (H / PLAYRES_Y);
var lay = layoutLine(line.units, measureWith(c, stack), baseFont, W);
var fs = lay.fontSize, x = lay.x0;
c.textAlign = "left"; c.textBaseline = "middle";
line.units.forEach(function(u, i){
var w = lay.widths[i], p = progressAt(u, t);
c.save();
c.translate(x, subY); c.scale(SCALE_X, 1);
c.font = "900 " + fs + "px " + stack;
c.lineWidth = strongOutline? Math.max(2, fs/6): Math.max(1, fs/10);
c.strokeStyle = strongOutline? "rgba(0,0,0,0.95)": "rgba(0,0,0,0.85)";
if(strongOutline){ c.shadowColor = "rgba(0,0,0,0.9)"; c.shadowBlur = fs/8;}
c.strokeText(u.text, 0, 0);
c.fillStyle = WHITE; c.fillText(u.text, 0, 0);
c.restore();
if(p > 0){
c.save();
c.beginPath();
c.rect(x, subY - fs*0.75, w * p, fs*1.5);
c.clip();
c.translate(x, subY); c.scale(SCALE_X, 1);
c.font = "900 " + fs + "px " + stack;
if(strongOutline){
c.lineWidth = Math.max(2, fs/6); c.strokeStyle = "rgba(0,0,0,0.95)";
c.shadowColor = "rgba(0,0,0,0.9)"; c.shadowBlur = fs/8;
c.strokeText(u.text, 0, 0);
}
c.fillStyle = YELLOW; c.fillText(u.text, 0, 0);
c.restore();
}
x += w + lay.spacing;
});
}
function drawTitle(c, W, H, title, stack, yFrac){
var fs = Math.round(H * 0.085);
var y = H * (yFrac || 0.40);
c.save();
c.font = "900 " + fs + "px " + stack;
c.textAlign = "center"; c.textBaseline = "middle";
c.lineWidth = Math.max(1, fs/12); c.strokeStyle = "rgba(0,0,0,0.85)";
c.strokeText(title, W/2, y);
c.fillStyle = WHITE; c.fillText(title, W/2, y);
var tw = c.measureText(title).width;
c.fillStyle = YELLOW;
c.fillRect(W/2 - tw/2, y + fs*0.75, tw, Math.max(2, H*0.006));
c.restore();
return y;
}
function drawFrame(c, W, H, t, o){
var info = {activeLine:-1, titleShown:false};
if(o.mode === "video" && o.videoEl){
c.drawImage(o.videoEl, 0, 0, W, H);
var bar = barGeometry(H, o.barPct, o.barOffsetPct);
var noBar = o.barMode === "none";
var subY;
if(noBar){
subY = H - Math.floor(H * o.barOffsetPct / 100) - BASE_FONT * (H / PLAYRES_Y) * 0.75;
}else{
c.fillStyle = "#000000";
c.fillRect(0, bar.y, W, bar.h);
subY = bar.y + bar.h/2;
}
info.subY = subY;
info.activeLine = activeLineAt(o.lines, t);
if(info.activeLine >= 0) drawKaraoke(c, o.lines[info.activeLine], t, W, H, subY, o.fontStack, noBar);
}else{
c.fillStyle = "#000000";
c.fillRect(0, 0, W, H);
if(o.title && (o.titleAlways || t < titleEndOf(o.lines))){
info.titleY = drawTitle(c, W, H, o.title, o.fontStack, o.titleAlways? 0.16: 0.40);
info.titleShown = true;
}
info.activeLine = activeLineAt(o.lines, t);
if(info.activeLine >= 0){
var fs = BASE_FONT * (H / PLAYRES_Y);
var y = o.subPos === "bottom"? (H - 22*(H/PLAYRES_Y) - fs*0.6): H*0.52;
drawKaraoke(c, o.lines[info.activeLine], t, W, H, y, o.fontStack);
}
}
return info;
}

/* ---------- ffmpeg 指令 ---------- */
function buildFfmpegCmd1(W, H, pct, offsetPct, barMode){
if(barMode === "black")
return 'ffmpeg -f lavfi -i color=c=black:s=1280x720:r=30 -i vid.mp4 -vf "ass=ktv.ass" -map 0:v -map 1:a -c:v libx264 -pix_fmt yuv420p -c:a aac -shortest out.mp4';
if(barMode === "none")
return 'ffmpeg -i vid.mp4 -vf "ass=ktv.ass" -c:v libx264 -pix_fmt yuv420p -c:a copy out.mp4';
var bar = barGeometry(H, pct, offsetPct);
return 'ffmpeg -i vid.mp4 -vf "drawbox=x=0:y=' + bar.y + ':w=' + W + ':h=' + bar.h +
':color=black:t=fill,ass=ktv.ass" -c:v libx264 -pix_fmt yuv420p -c:a copy out.mp4';
}
var FFMPEG_CMD2 = 'ffmpeg -f lavfi -i color=c=black:s=1280x720:r=30 -i song.mp3 -vf "ass=ktv.ass" -c:v libx264 -pix_fmt yuv420p -c:a aac -shortest out.mp4';

/* ---------- UI 狀態 ---------- */
var msgTimer = null;
function showCompMsg(text, sticky){
$("compMsg").textContent = text;
if(msgTimer) clearTimeout(msgTimer);
if(!sticky) msgTimer = setTimeout(function(){ $("compMsg").textContent = "";}, 8000);
}
function currentLines(){
if(compLines) return compLines;
if(!window.KTV) return [];
return window.KTV.getLines().map(function(l){
var rec = l.units.filter(function(u){ return u.start != null;});
if(!rec.length) return null;
return {start:rec[0].start, end:rec[rec.length-1].end,
units:l.units.filter(function(u){ return u.start != null;})};
}).filter(Boolean);
}
function currentMode(){
if(window.KTV && window.KTV.hasMedia() && window.KTV.getIsVideo()) return "video";
return "music";
}
function useBlackBg(){
return currentMode() === "video" && $("compBg").value === "black";
}
function effectiveMode(){
return useBlackBg()? "music": currentMode();
}
function fontStack(){
return FONTS[$("compFont").value] || FONTS.serif;
}
function setupCanvas(){
var mode = effectiveMode();
if(mode === "video"){
var v = window.KTV.getMedia();
var W = v.videoWidth || 640, H = v.videoHeight || 360;
if(W > 1920){ H = Math.round(H * 1920 / W); W = 1920;}
canvas.width = W; canvas.height = H;
}else{
canvas.width = 1280; canvas.height = 720;
}
return mode;
}
function frameOpts(mode){
var lines = currentLines();
var title = $("compTitle").value.trim();
if(!title && window.KTV) title = window.KTV.baseName();
return {
mode:mode,
videoEl: mode === "video"? window.KTV.getMedia(): null,
// 深複製字幕時間：錄製開始後上方紀錄就算被改，也不影響正在錄的畫面
lines:lines.map(function(l){
return {start:l.start, end:l.end, units:l.units.map(function(u){
return {text:u.text, start:u.start, end:u.end};
})};
}),
barPct:+$("barH").value, barOffsetPct:+$("barOff").value,
barMode:$("compBarMode").value,
subPos:$("compSubPos").value,
title:title,
titleAlways:$("compTitleAlways").checked,
fontStack:fontStack()
};
}
function guardReady(){
if(!window.KTV || !window.KTV.hasMedia()){
showCompMsg("先在上方上傳音樂或影片檔。", true); return false;
}
var lines = currentLines();
if(!lines.length){
showCompMsg(compLines? "上傳的 ASS 沒有可用的字幕句。": "還沒有字幕：先打點至少一句，或改用上傳 ASS 檔。", true);
return false;
}
return true;
}

/* ---------- 預覽一幀 ---------- */
var previewTimer = null, previewSeq = 0, previewRestore = null;
function clearPreviewTimer(){
if(previewTimer){ clearTimeout(previewTimer); previewTimer = null;}
}
function previewFrame(){
if(recording || starting) return;
clearPreviewTimer();
previewSeq++;
if(!guardReady()) return;
if(!ctx){ showCompMsg("此瀏覽器不支援 Canvas，無法合成；請改用下方 ffmpeg 指令。", true); return;}
var mode = setupCanvas();
var o = frameOpts(mode);
var t = firstStartOf(o.lines) + 0.4;
function draw(){
drawFrame(ctx, canvas.width, canvas.height, t, o);
showCompMsg(mode === "video"
? "這是 " + t.toFixed(1) + " 秒的預覽幀：" + ($("compBarMode").value === "none"? "確認字幕位置正確、描邊看得清": "確認黑條有遮住原字幕、字幕位置正確") + "，再按「開始合成錄製」。" + ($("compBarMode").value === "none"? "字幕距底可用上方滑桿調整後再預覽。": "黑條可用上方滑桿調整後再預覽。")
: "這是 " + t.toFixed(1) + " 秒的預覽幀：確認歌名與字幕位置後，再按「開始合成錄製」。", true);
}
// 音樂/黑背景的開頭歌名只在開頭出現，第一句字幕幀看不到歌名：先秀歌名幀，再秀字幕幀
function drawMusicPreview(){
var tEnd = titleEndOf(o.lines);
if(o.title && !o.titleAlways && t >= tEnd){
var tTitle = Math.min(1, tEnd / 2);
var fs0 = firstStartOf(o.lines);
if(fs0 > 0 && tTitle >= fs0) tTitle = fs0 / 2;
drawFrame(ctx, canvas.width, canvas.height, tTitle, o);
showCompMsg("先顯示歌名幀：歌名只在開頭 " + tEnd.toFixed(1) + " 秒內顯示。接著顯示第一句字幕幀…", true);
previewTimer = setTimeout(function(){
previewTimer = null;
if(recording || starting) return;
// 用當下最新選項畫字幕幀：等待期間改了歌名/位置/字型/字幕來源，預覽要跟著新選項
var o2 = frameOpts(mode);
if(!o2.lines.length) return;
var t2 = firstStartOf(o2.lines) + 0.4;
drawFrame(ctx, canvas.width, canvas.height, t2, o2);
showCompMsg(o2.titleAlways
? "這是 " + t2.toFixed(1) + " 秒的預覽幀：確認歌名與字幕位置後，再按「開始合成錄製」。"
: "這是 " + t2.toFixed(1) + " 秒的字幕預覽幀（歌名幀剛才已顯示，歌名只在開頭出現）。確認字幕位置後，再按「開始合成錄製」。", true);
}, 1400);
}else draw();
}
if(mode === "video"){
var v = window.KTV.getMedia();
// 連按兩次預覽時保留第一次的位置還原目標；錄製開始後作廢未完成的預覽還原，避免 seek/pause 打擾錄製
if(!previewRestore) previewRestore = {time: v.currentTime, paused: v.paused};
var mySeq = previewSeq;
var done = false;
function onSeeked(){
if(done) return; done = true; v.removeEventListener("seeked", onSeeked);
if(mySeq !== previewSeq || recording || starting) return;
var pr = previewRestore; previewRestore = null;
draw();
// 預覽只是借一幀畫面，畫完把播放位置還原，不打亂打點進度
try{ if(Math.abs(v.currentTime - pr.time) > 0.05) v.currentTime = pr.time;}catch(e){}
if(pr.paused){ try{ v.pause();}catch(e){} }
}
v.addEventListener("seeked", onSeeked);
try{ v.currentTime = t;}catch(e){ onSeeked();}
setTimeout(onSeeked, 2500);
}else drawMusicPreview();
}

/* ---------- 錄製 ---------- */
var MP4_CANDS = ["video/mp4;codecs=avc1.42E01E,mp4a.40.2","video/mp4"];
var WEBM_CANDS = ["video/webm;codecs=vp9,opus","video/webm;codecs=vp8,opus","video/webm"];
function mp4KnownBroken(){
try{ return localStorage.getItem("ktv_mp4_broken") === "1";}catch(e){ return false;}
}
function markMp4Broken(){
try{ localStorage.setItem("ktv_mp4_broken", "1");}catch(e){}
}
function retryWebmOnce(msg){
if(autoRetryUsed) return false;
autoRetryUsed = true;
markMp4Broken();
forceWebmOnce = true;
showCompMsg(msg, true);
setTimeout(function(){ startRecording(true);}, 300);
return true;
}
function pickMime(want){
/* MP4 已知會失敗時不再把 MP4 當備援，否則 WebM 不支援的瀏覽器會一直重試 MP4 */
var order = mp4KnownBroken()? WEBM_CANDS:
(want === "webm"? WEBM_CANDS.concat(MP4_CANDS): MP4_CANDS.concat(WEBM_CANDS));
for(var i=0;i<order.length;i++){
if(window.MediaRecorder && MediaRecorder.isTypeSupported(order[i])) return order[i];
}
return "";
}
function chosenFormat(){
if(forceWebmOnce) return "webm";
var el = $("compFormat");
return el? el.value: "mp4";
}
function ensureAudio(){
var media = window.KTV.getMedia();
if(!audioCtx){
var AC = window.AudioContext || window.webkitAudioContext;
if(!AC) return null;
audioCtx = new AC();
audioSrc = audioCtx.createMediaElementSource(media);
audioDest = audioCtx.createMediaStreamDestination();
audioSrc.connect(audioDest);
audioSrc.connect(audioCtx.destination);
}
if(audioCtx.state === "suspended") audioCtx.resume();
return audioDest;
}
function fmtT(t){
if(!isFinite(t) || t < 0) t = 0;
return Math.floor(t/60) + ":" + String(Math.floor(t%60)).padStart(2,"0");
}
function setCompControlsDisabled(dis){
["compBg","compBarMode","barH","barOff","compTitle","compTitleAlways","compSubPos","compFormat","compFont","compAssBtn"].forEach(function(id){
var el = $(id); if(el) el.disabled = dis;
});
document.querySelectorAll('input[name="compSrc"]').forEach(function(r){ r.disabled = dis;});
}
function dispatchRecordingChanged(on){
var ev;
try{ ev = new CustomEvent("ktv-recording-changed", {detail:{recording:!!on}});}
catch(e){ ev = new Event("ktv-recording-changed"); ev.detail = {recording:!!on};}
document.dispatchEvent(ev);
}
function resetRecUI(){
recording = false; starting = false;
if(rafId) cancelAnimationFrame(rafId);
$("compRecBtn").disabled = false;
$("compStopBtn").disabled = true;
$("compPreviewBtn").disabled = false;
$("compProg").textContent = "";
setCompControlsDisabled(false);
dispatchRecordingChanged(false);
}
function abortRecording(msg){
try{ window.KTV.getMedia().removeEventListener("error", onMediaErrorDuringRec);}catch(e){}
resetRecUI();
try{ window.KTV.getMedia().pause();}catch(e){}
if(dlUrl){ $("compDlRow").style.display = ""; msg += "上一次的合成影片還可以下載。";}
else $("compDlRow").style.display = "none";
showCompMsg(msg, true);
}
function seekToStart(media){
return new Promise(function(resolve){
if(!media.ended && media.currentTime < 0.05){ resolve(); return;}
var done = false;
function fin(){ if(done) return; done = true; media.removeEventListener("seeked", fin); resolve();}
media.addEventListener("seeked", fin);
try{ media.currentTime = 0;}catch(e){ fin(); return;}
setTimeout(fin, 1500);
});
}
function startRecording(isAutoRetry){
if(recording || starting) return;
if(!guardReady()) return;
if(!ctx){ showCompMsg("此瀏覽器不支援 Canvas，無法合成；請改用下方 ffmpeg 指令。", true); return;}
if(typeof MediaRecorder === "undefined" || !canvas.captureStream){
showCompMsg("這個瀏覽器不支援即時錄製（MediaRecorder），請改用下方 ffmpeg 指令在電腦合成。", true);
return;
}
var mode = setupCanvas();
var o = frameOpts(mode);
var media = window.KTV.getMedia();
starting = true;
if(isAutoRetry !== true) autoRetryUsed = false;
recFailed = false;
recFailKind = "";
recCancelReason = "";
clearPreviewTimer();
previewSeq++; previewRestore = null;
$("compRecBtn").disabled = true;
$("compPreviewBtn").disabled = true;
setCompControlsDisabled(true);
dispatchRecordingChanged(true);
showCompMsg("準備錄製中：回到開頭並開始播放…", true);
seekToStart(media).then(function(){
var p;
try{ p = media.play();}catch(e){ p = Promise.reject(e);}
return p;
}).then(function(){
if(!starting){ try{ media.pause();}catch(e){} return;}
var stream = canvas.captureStream(30);
var dest = ensureAudio();
if(dest) dest.stream.getAudioTracks().forEach(function(tr){ stream.addTrack(tr);});
var wantFmt = chosenFormat();
forceWebmOnce = false;
recMime = pickMime(wantFmt);
recExt = recMime.indexOf("mp4") !== -1? "mp4": "webm";
if(!recMime && mp4KnownBroken()){
abortRecording("這個瀏覽器的 MP4 錄製之前失敗過，WebM 錄製也不支援，無法即時錄製；請改用下方 ffmpeg 指令。");
return;
}
try{
recorder = new MediaRecorder(stream, recMime? {mimeType:recMime, videoBitsPerSecond:8000000}: {videoBitsPerSecond:8000000});
}catch(e){
if(recExt === "mp4"){
abortRecording("錄製啟動失敗：" + e.message + "。");
if(retryWebmOnce("這個瀏覽器的 MP4 錄製啟動失敗，已自動改用 WebM 從頭重新錄製…")) return;
showCompMsg("錄製啟動失敗：" + e.message + "。可改用下方 ffmpeg 指令。", true);
return;
}
abortRecording("錄製啟動失敗：" + e.message + "。可改用下方 ffmpeg 指令。");
return;
}
if(recorder.mimeType){ recMime = recorder.mimeType; recExt = recMime.indexOf("mp4") !== -1? "mp4": "webm";}
if(wantFmt === "mp4" && recExt !== "mp4"){
showCompMsg(mp4KnownBroken()?
"這個瀏覽器的 MP4 錄製之前失敗過，已自動改用 WebM 輸出（要 MP4 可用下方 ffmpeg 指令轉檔）。":
"這個瀏覽器不支援 MP4 錄製，改用 WebM 輸出（要 MP4 可用下方 ffmpeg 指令轉檔）。", true);
}
else if(wantFmt === "webm" && recExt === "mp4"){
showCompMsg("這個瀏覽器不支援 WebM 錄製，改用 MP4 輸出。", true);
}
recChunks = [];
recorder.ondataavailable = function(e){ if(e.data && e.data.size) recChunks.push(e.data);};
recorder.onstop = finishRecording;
recorder.onerror = function(ev){
recFailed = true;
recFailKind = "recorder";
var detail = ev && ev.error && ev.error.message? "（" + ev.error.message + "）": "";
if(recording){ stopRecording(); }
/* 已按停止、等 onstop 時出錯：交給 finishRecording 處理，避免重複收尾 */
};
media.addEventListener("error", onMediaErrorDuringRec);
starting = false;
recording = true;
$("compStopBtn").disabled = false;
$("compDlRow").style.display = "none";
showCompMsg("錄製中（" + (recExt === "mp4"? "MP4": "WebM") + "）：即時錄製，影片多長就錄多久。請不要切換分頁或讓螢幕睡著，否則畫面會凍結。", true);
try{ recorder.start(250);}
catch(e){
recFailed = true;
recorder.onstop = null;
abortRecording("錄製啟動失敗" + (e && e.message? "（" + e.message + "）": "") + "：請再試一次，或改用下方 ffmpeg 指令。");
if(recExt === "mp4") retryWebmOnce("這個瀏覽器的 MP4 錄製啟動失敗，已自動改用 WebM 從頭重新錄製…");
return;
}
function loop(){
if(!recording) return;
drawFrame(ctx, canvas.width, canvas.height, media.currentTime, o);
var now = Date.now();
if(now - lastProgAt > 250){
lastProgAt = now;
$("compProg").textContent = "錄製中 " + fmtT(media.currentTime) + " / " + fmtT(media.duration);
}
if(media.ended){ stopRecording(); return;}
rafId = requestAnimationFrame(loop);
}
loop();
}).catch(function(e){
if(!starting && !recording) return;
var wasStarting = starting;
recFailed = true;
if(recorder && recorder.state !== "inactive"){ try{ recorder.stop();}catch(_){} }
abortRecording(wasStarting
? "播放失敗，錄製沒有開始" + (e && e.message? "（" + e.message + "）": "") + "：可能是這個檔案的編碼不被瀏覽器支援，請換一個檔案，或改用下方 ffmpeg 指令。"
: "錄製啟動失敗" + (e && e.message? "（" + e.message + "）": "") + "：請再試一次，或改用下方 ffmpeg 指令。");
});
}
function onMediaErrorDuringRec(){
if(!recording) return;
recFailed = true;
stopRecording();
}
function stopRecording(){
if(!recording) return;
recording = false;
if(rafId) cancelAnimationFrame(rafId);
try{ window.KTV.getMedia().pause();}catch(e){}
if(recorder && recorder.state !== "inactive"){
var rec = recorder;
rec.stop();
setTimeout(function(){ if(recorder === rec && rec.onstop){ rec.onstop = null; finishRecording(); } }, 2000);
}
else if(recorder){ recorder.onstop = null; finishRecording(); }
}
function finishRecording(){
if(recorder) recorder.onstop = null;
try{ window.KTV.getMedia().removeEventListener("error", onMediaErrorDuringRec);}catch(e){}
resetRecUI();
if(recFailed){
var kind = recFailKind, reason = recCancelReason;
recFailKind = ""; recCancelReason = "";
if(kind === "recorder" && recExt === "mp4" && !reason){
if(retryWebmOnce("這個瀏覽器的 MP4 錄製中途失敗，已自動改用 WebM 從頭重新錄製…")) return;
markMp4Broken();
}
$("compDlRow").style.display = dlUrl? "": "none";
showCompMsg((reason || "錄製失敗：錄製中途被中斷，沒有產生可用的影片。請再試一次，或改用下方 ffmpeg 指令。") + (dlUrl? "上一次的合成影片還可以下載。": ""), true);
return;
}
var blob = new Blob(recChunks, {type: recMime || "video/webm"});
if(!blob.size && recExt === "mp4"){
var mNow = window.KTV.getMedia();
if(mNow && (mNow.ended || mNow.currentTime > 2)){
if(retryWebmOnce("這個瀏覽器的 MP4 錄製沒有產生影片，已自動改用 WebM 從頭重新錄製…")) return;
markMp4Broken();
}
}
if(!blob.size){
$("compDlRow").style.display = dlUrl? "": "none";
showCompMsg("錄製失敗：沒有錄到任何畫面資料。請確認檔案能正常播放後再試一次，或改用下方 ffmpeg 指令。" + (dlUrl? "上一次的合成影片還可以下載。": ""), true);
return;
}
if(dlUrl) URL.revokeObjectURL(dlUrl);
dlUrl = URL.createObjectURL(blob);
var name = (window.KTV? window.KTV.baseName(): "ktv") + "-合成." + recExt;
var a = $("compDl");
a.href = dlUrl; a.download = name;
a.textContent = "下載合成影片（" + name + "）";
$("compDlInfo").textContent = "大小約 " + (blob.size < 1048576? Math.max(1, Math.round(blob.size/1024)) + " KB": (blob.size/1048576).toFixed(1) + " MB");
$("compDlRow").style.display = "";
document.dispatchEvent(new Event("ktv-step4-done"));
showCompMsg("合成完成！按「下載合成影片」存檔。");
}

/* ---------- UI 同步與事件 ---------- */
function syncUI(){
var mode = currentMode();
var black = useBlackBg();
var has = window.KTV && window.KTV.hasMedia();
$("compVideoOpts").style.display = mode === "video"? "": "none";
$("compBarOpts").style.display = black? "none": "";
$("compMusicOpts").style.display = (mode === "music" || black)? "": "none";
var titleWording = $("compTitleAlways").checked? "歌名一直顯示": "開頭顯示歌名";
$("compTitle").placeholder = $("compTitleAlways").checked? "一直顯示的歌名（預設用檔名）": "開頭顯示的歌名（預設用檔名）";
$("compModeInfo").textContent = !has? "（尚未上傳媒體）":
(black? "目前模式：影片聲音＋黑底字幕（" + titleWording + "）":
(mode === "video"? ($("compBarMode").value === "none"? "目前模式：影片＋字幕（無黑底直接上字幕）": "目前模式：影片＋字幕（黑條遮原字幕）"): "目前模式：音樂＋黑底字幕（" + titleWording + "）"));
$("barHVal").textContent = $("barH").value + "%";
$("barOffVal").textContent = $("barOff").value + "%";
var W = 638, H = 360;
if(has && mode === "video"){
var v = window.KTV.getMedia();
if(v.videoWidth){ W = v.videoWidth; H = v.videoHeight;}
}
var noBar = $("compBarMode").value === "none";
$("compBarHRow").style.display = noBar? "none": "";
$("barOffLabel").textContent = noBar? "字幕距底": "黑條距底";
$("barOff").setAttribute("aria-label", noBar? "字幕距底百分比": "黑條距底百分比");
$("barOffHint").textContent = noBar? "字幕離畫面底部的距離，可微調避開原字幕": "預設遮底部約 23%，位置可微調避開原字幕";
document.querySelector('#compBg option[value="video"]').textContent = noBar? "影片畫面（無黑底字幕）": "影片畫面（黑條字幕）";
$("compIntroHint").textContent = black? "把逐字節奏合成成影片：黑背景＋字幕（" + titleWording + "，影片檔只用聲音）。先「預覽一幀」確認字幕位置，再開始錄製。":
(noBar? "把逐字節奏合成成影片：影片檔字幕直接疊在畫面上（加粗描邊，不加黑底）；音樂檔輸出黑底字幕影片（" + titleWording + "）。先「預覽一幀」確認字幕位置，再開始錄製。":
"把逐字節奏合成成影片：影片檔會在底部加黑條遮原字幕、字幕疊在黑條上；音樂檔輸出黑底字幕影片（" + titleWording + "）。先「預覽一幀」確認黑條位置，再開始錄製。");
$("ffmpegCmd1").textContent = buildFfmpegCmd1(W, H, +$("barH").value, +$("barOff").value, black? "black": $("compBarMode").value);
$("cmd1Title").textContent = black? "影片聲音＋黑底字幕（黑背景，只用聲音）": (noBar? "影片＋字幕（無黑底直接上字幕）": "影片＋字幕（黑條遮原字幕）");
$("cmd1Hint").textContent = black? "color 來源產生 1280×720 黑底畫面，ass 濾鏡疊字幕，聲音取自 vid.mp4（-map 1:a，重新編碼 AAC），-shortest 以影片聲音長度為準。ffmpeg 版字幕在底部（依 ASS 樣式），不含瀏覽器合成的歌名。": (noBar? "ass 濾鏡把逐字字幕直接疊在影片上（ASS 樣式帶半透明底框與描邊）；-c:a copy 表示聲音直接複製不重編。": "drawbox 在底部畫黑條遮原字幕，ass 濾鏡再把逐字字幕疊上去；-c:a copy 表示聲音直接複製不重編。");
$("ffmpegCmd1Note").textContent = black?
"黑背景模式：用 vid.mp4 的聲音配黑底字幕，不必先抽 MP3。vid.mp4、ktv.ass、out.mp4 換成你的檔名。":
(noBar?
"無黑底模式：指令直接把 ASS 字幕燒進影片（ASS 樣式本身帶半透明底框）。vid.mp4、ktv.ass、out.mp4 換成你的檔名。":
"目前以 " + W + "×" + H + " 計算：黑條 y=" + barGeometry(H, +$("barH").value, +$("barOff").value).y +
"、高=" + barGeometry(H, +$("barH").value, +$("barOff").value).h + "（y = 高度 − 黑條高 − 距底）。vid.mp4、ktv.ass、out.mp4 換成你的檔名。");
}
function copyText(text, okMsg){
function done(){ showCompMsg(okMsg);}
function fail(){ showCompMsg("複製失敗，請手動選取指令複製。");}
if(navigator.clipboard && navigator.clipboard.writeText){
navigator.clipboard.writeText(text).then(done, fail);
}else{
var ta = document.createElement("textarea");
ta.value = text; document.body.appendChild(ta); ta.select();
try{ document.execCommand("copy")? done(): fail();}catch(e){ fail();}
ta.remove();
}
}
document.querySelectorAll('input[name="compSrc"]').forEach(function(r){
r.addEventListener("change", function(){
var useAss = document.querySelector('input[name="compSrc"]:checked').value === "ass";
$("compAssBtn").style.display = useAss? "": "none";
if(!useAss){ compLines = null; $("compSrcInfo").textContent = "使用目前的打點紀錄";}
else $("compSrcInfo").textContent = compLines? "已載入 ASS：" + compLines.length + " 句": "尚未選擇 ASS 檔";
});
});
$("compAssBtn").addEventListener("click", function(){ $("compAssInput").click();});
$("compAssInput").addEventListener("change", function(){
var f = this.files[0]; this.value = "";
if(!f) return;
f.text().then(function(text){
var parsed = parseASS(text);
if(!parsed.lines.length){ showCompMsg("這個 ASS 解析不到字幕句，請確認格式。", true); return;}
compLines = parsed.lines;
$("compSrcInfo").textContent = "已載入「" + f.name + "」：" + compLines.length + " 句（PlayRes " + parsed.playResX + "×" + parsed.playResY + "）";
var restored = "";
if(window.KTV && window.KTV.importLines){
var r = window.KTV.importLines(parsed.lines);
restored = "已回復打點紀錄：" + r.lines + " 句、已記 " + r.rec + " / " + r.total + " 字。";
}
showCompMsg("ASS 已載入。" + restored + "可先按「預覽一幀」確認位置。");
}).catch(function(){ showCompMsg("ASS 讀取失敗。", true);});
});
["barH","barOff"].forEach(function(id){ $(id).addEventListener("input", syncUI);});
$("compBg").addEventListener("change", syncUI);
$("compBarMode").addEventListener("change", syncUI);
$("compTitleAlways").addEventListener("change", syncUI);
$("compSubPos").addEventListener("change", syncUI);
$("compFont").addEventListener("change", function(){ widthCache = {};});
$("compPreviewBtn").addEventListener("click", previewFrame);
$("compRecBtn").addEventListener("click", startRecording);
$("compStopBtn").addEventListener("click", stopRecording);
document.addEventListener("ktv-media-changed", function(){
clearPreviewTimer();
previewSeq++; previewRestore = null;
syncUI();
var wasRecording = recording, wasStarting = starting;
if(dlUrl){ URL.revokeObjectURL(dlUrl); dlUrl = null;}
recChunks = [];
$("compDlRow").style.display = "none";
$("compDlInfo").textContent = "";
$("compProg").textContent = "";
if(ctx){ ctx.fillStyle = "#000000"; ctx.fillRect(0, 0, canvas.width, canvas.height);}
if(wasRecording){
recFailed = true;
recCancelReason = "媒體已更換，錄製已取消。請用新檔案重新合成。";
stopRecording();
}else if(wasStarting){
recFailed = true;
abortRecording("媒體已更換，錄製已取消。請用新檔案重新合成。");
}
});
$("copyCmd1").addEventListener("click", function(){ copyText($("ffmpegCmd1").textContent, "ffmpeg 指令 1 已複製。");});
$("copyCmd2").addEventListener("click", function(){ copyText(FFMPEG_CMD2, "音樂＋黑底字幕的 ffmpeg 指令已複製。");});
$("ffmpegCmd2").textContent = FFMPEG_CMD2;
$("compSrcInfo").textContent = "使用目前的打點紀錄";
// 字型載入完成後清掉寬度快取：載入前用備用字型量到的寬度會讓逐字上色邊界偏移
if(document.fonts && document.fonts.ready) document.fonts.ready.then(function(){ widthCache = {};});
syncUI();
setInterval(syncUI, 1000);

window.KTVComp = {
parseASS:parseASS, progressAt:progressAt, barGeometry:barGeometry,
layoutLine:layoutLine, activeLineAt:activeLineAt, drawFrame:drawFrame,
buildFfmpegCmd1:buildFfmpegCmd1, FFMPEG_CMD2:FFMPEG_CMD2, currentLines:currentLines, pickMime:pickMime
};
})();
