"use strict";
if(typeof HTMLDialogElement!=="undefined"&&!HTMLDialogElement.prototype.showModal){
 HTMLDialogElement.prototype.showModal=function(){this.open=true;};
 HTMLDialogElement.prototype.close=function(){this.open=false;};
}
var isMobileDevice=(function(){try{if(navigator.userAgentData&&navigator.userAgentData.mobile)return true;}catch(e){}
 var ua=navigator.userAgent||"";
 if(/Android|iPhone|iPad|iPod|Mobile/i.test(ua))return true;
 if(/Macintosh/i.test(ua)&&navigator.maxTouchPoints>1)return true;
 return false;})();
var folderPickerSupported=typeof window.showDirectoryPicker==="function"&&!isMobileDevice;

var LS_KEY="folderstudio-v1";
var MAX_CREATE=2000;
var MAX_SCAN_DEPTH=32;
var MAX_SCAN_ENTRIES=20000;
var MAX_RENDER_ROWS=500;
var SYSTEM_FILES={"desktop.ini":1,"thumbs.db":1,".ds_store":1};
var RESERVED=/^(con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])$/i;
var DEFAULTS={mode:"number",numStart:1,numEnd:30,numPad:2,numPrefix:"",numSuffix:"",
 listText:"",listPrefix:"",listSuffix:"",
 listScope:"top",listKind:"all",extFilter:"",listDisplay:"name",listFormat:"txt",
 includeHidden:false,confirmBefore:true,autoRefresh:true,downloadName:"list.txt",
 entryCols:1};
var settings=Object.assign({},DEFAULTS);
var state={dirHandle:null,entries:[],dirPaths:new Set(),filePaths:new Set(),
 createRows:[],listEntries:[],listText:"",listTextReady:true,running:false,
 scanning:false,scanned:false,renderGen:0,scanGen:0,selected:new Set()};

function $(id){return document.getElementById(id);}
function esc(s){return String(s).replace(/[&<>"']/g,function(c){
 return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];});}
function nameKey(s){return String(s).toLowerCase();}

/* ---------- 名稱檢查 ---------- */
// 回傳 "" 表示合法，否則回傳不合法原因（單一層名稱，不含路徑分隔）
function validateSegment(name){
 if(name==null||String(name).trim()==="")return "名稱空白";
 name=String(name);
 if(name==="."||name==="..")return "不能是 . 或 ..";
 if(/[\x00-\x1f\x7f]/.test(name))return "含控制字元";
 if(/[\\\/:*?"<>|]/.test(name))return "含非法字元";
 if(name.charAt(0)===" ")return "開頭不能是空格";
 if(/[. ]$/.test(name))return "結尾不能是點或空格";
 if(RESERVED.test(name.split(".")[0].trim()))return "Windows 保留名";
 if(name.length>255)return "超過 255 字元";
 return "";
}
// 把一行清單文字拆成路徑片段；回傳 {segments:[...]} 或 {error:"..."}
function parsePathLine(line){
 var s=String(line).trim();
 if(!s)return{error:"空白"};
 if(/^[a-zA-Z]:/.test(s)||s.charAt(0)==="\\"||s.charAt(0)==="/")
  return{error:"不能用絕對路徑"};
 s=s.replace(/^(\.[\\/])+/,"").replace(/\/+$/,"").replace(/\\+$/,"");
 var segs=s.split(/[\\\/]+/).map(function(x){return x.trim();});
 if(segs.some(function(x){return x==="";}))return{error:"路徑有空白段"};
 for(var i=0;i<segs.length;i++){
  var err=validateSegment(segs[i]);
  if(err)return{error:err,segments:segs};
 }
 return{segments:segs};
}
function applyAffix(name,prefix,suffix){
 return (prefix||"")+name+(suffix||"");
}
// 清單文字 -> 目標路徑陣列（前置/後置加在最後一層）
function parseListText(text,prefix,suffix){
 var out=[];
 String(text||"").split(/\r?\n/).forEach(function(line){
  if(!line.trim())return;
  var p=parsePathLine(line);
  if(p.error&&!p.segments){out.push({raw:line.trim(),path:line.trim(),error:p.error});return;}
  var segs=p.segments.slice();
  if(prefix||suffix){
   segs[segs.length-1]=applyAffix(segs[segs.length-1],prefix,suffix);
   var err=validateSegment(segs[segs.length-1]);
   out.push({raw:line.trim(),path:segs.join("/"),segments:segs,error:err||p.error||""});
  }else{
   out.push({raw:line.trim(),path:segs.join("/"),segments:segs,error:p.error||""});
  }
 });
 return out;
}
// 編號模式 -> 目標路徑陣列；回傳 {items:[...]} 或 {error:"..."}
function buildNumberNames(start,end,pad,prefix,suffix){
 start=parseInt(start,10);end=parseInt(end,10);pad=parseInt(pad,10);
 if(isNaN(start)||isNaN(end))return{error:"起始號與結束號要填數字"};
 if(start<0||end<0)return{error:"編號不能是負數"};
 if(end<start)return{error:"結束號不能小於起始號"};
 if(end-start+1>MAX_CREATE)return{error:"一次最多建立 "+MAX_CREATE+" 個，請縮小範圍"};
 if(isNaN(pad)||pad<0)pad=0;if(pad>10)pad=10;
 prefix=prefix||"";suffix=suffix||"";
 var hasToken=prefix.indexOf("{編號}")>=0||suffix.indexOf("{編號}")>=0;
 var items=[];
 for(var n=start;n<=end;n++){
  var num=String(n);
  while(num.length<pad)num="0"+num;
  var name=hasToken
   ?(prefix+suffix).split("{編號}").join(num)
   :prefix+num+suffix;
  items.push({raw:name,path:name,segments:[name],error:validateSegment(name)});
 }
 return{items:items};
}
// 依目前設定算建立預覽列：status = create|exists|bad，含重複/檔案占用檢查
function computeCreateRows(){
 var built=settings.mode==="list"
  ?{items:parseListText(settings.listText,settings.listPrefix,settings.listSuffix)}
  :buildNumberNames(settings.numStart,settings.numEnd,settings.numPad,settings.numPrefix,settings.numSuffix);
 if(built.error)return{rows:[],error:built.error};
 if(built.items.length>MAX_CREATE)return{rows:[],error:"一次最多建立 "+MAX_CREATE+
  " 個，請縮小範圍（目前 "+built.items.length+" 個）"};
 var seen=new Set();
 var rows=built.items.map(function(it){
  var row={path:it.path,segments:it.segments||null,status:"create",reason:"將建立"};
  if(it.error){row.status="bad";row.reason="不合法："+it.error;return row;}
  var key=nameKey(it.path);
  if(seen.has(key)){row.status="bad";row.reason="不合法：重複";return row;}
  seen.add(key);
  if(state.scanned){
   if(state.filePaths.has(key)){row.status="bad";row.reason="不合法：與既有檔案同名";return row;}
   // 祖先是檔案也建不了
   var parts=it.path.split("/");
   for(var i=1;i<parts.length;i++){
    if(state.filePaths.has(nameKey(parts.slice(0,i).join("/")))){
     row.status="bad";row.reason="不合法：上層與既有檔案同名";return row;
    }
   }
   if(state.dirPaths.has(key)){row.status="exists";row.reason="已存在";return row;}
  }
  return row;
 });
 return{rows:rows,error:""};
}

/* ---------- 清單產生 ---------- */
function parseExtFilter(text){
 return String(text||"").split(/[,，\s]+/).map(function(x){
  return x.trim().toLowerCase().replace(/^\./,"");
 }).filter(Boolean);
}
function isHiddenEntry(entry){
 return entry.relPath.split("/").some(function(seg){
  return seg.charAt(0)==="."||SYSTEM_FILES[nameKey(seg)];
 });
}
function filterEntries(entries,opts){
 var exts=parseExtFilter(opts.extFilter);
 return entries.filter(function(e){
  if(opts.scope==="top"&&e.relPath.indexOf("/")>=0)return false;
  if(opts.kind!=="all"&&e.kind!==opts.kind)return false;
  if(!opts.includeHidden&&isHiddenEntry(e))return false;
  if(exts.length){
   if(e.kind!=="file")return false;
   var dot=e.name.lastIndexOf(".");
   var ext=dot>=0?e.name.slice(dot+1).toLowerCase():"";
   if(exts.indexOf(ext)<0)return false;
  }
  return true;
 }).slice().sort(function(a,b){
  return a.relPath.localeCompare(b.relPath,"zh-Hant",{numeric:true});
 });
}
function csvEscape(v){
 v=String(v==null?"":v);
 if(/^[=+\-@\t\r]/.test(v))v="'"+v;
 return /[",\n\r]/.test(v)?'"'+v.replace(/"/g,'""')+'"':v;
}
function fmtTime(ms){
 if(!ms)return "";
 var d=new Date(ms),p=function(n){return(n<10?"0":"")+n;};
 return d.getFullYear()+"-"+p(d.getMonth()+1)+"-"+p(d.getDate())+" "+
  p(d.getHours())+":"+p(d.getMinutes())+":"+p(d.getSeconds());
}
// entries 已篩選排序；回傳 Promise<string>
async function buildListText(entries,opts){
 var label=function(e){return opts.display==="path"?e.relPath:e.name;};
 if(opts.format!=="csv")
  return entries.map(label).join("\r\n")+(entries.length?"\r\n":"");
 var rows=await Promise.all(entries.map(async function(e){
  var size="",mtime="";
  if(e.kind==="file"&&e.handle&&typeof e.handle.getFile==="function"){
   try{var f=await e.handle.getFile();size=f.size;mtime=fmtTime(f.lastModified);}
   catch(err){/* 讀不到就留空 */}
  }
  return [csvEscape(label(e)),e.kind==="directory"?"資料夾":"檔案",size,mtime].join(",");
 }));
 return ["路徑,類型,大小(bytes),修改時間"].concat(rows).join("\r\n")+"\r\n";
}
// 匯入 txt/csv 文字 -> 清單文字（csv 只取第一欄，處理引號）
function parseImportText(text,isCsv){
 text=String(text||"").replace(/^\ufeff/,"");
 var lines=text.split(/\r?\n/);
 if(isCsv){
  var first=lines.findIndex(function(l){return l.trim()!=="";});
  if(first>=0&&/^"?路徑"?\s*,\s*"?類型/.test(lines[first].trim()))
   lines.splice(first,1);
 }
 if(!isCsv)return lines.map(function(l){return l.trim();}).filter(Boolean).join("\n");
 return lines.map(function(l){
  l=l.trim();if(!l)return "";
  if(l.charAt(0)==='"'){
   var m=l.match(/^"((?:[^"]|"")*)"/);
   return m?m[1].replace(/""/g,'"').trim():"";
  }
  return l.split(",")[0].trim();
 }).filter(Boolean).join("\n");
}

// 匯入檔解碼：UTF-8 / UTF-16(BOM 或 NUL 特徵) / Big5 fallback
function decodeImportBuffer(buf){
 if(typeof TextDecoder==="undefined")return null;
 var bytes=new Uint8Array(buf);
 if(bytes.length>=3&&bytes[0]===0xEF&&bytes[1]===0xBB&&bytes[2]===0xBF)
  return new TextDecoder("utf-8").decode(bytes.subarray(3));
 if(bytes.length>=2&&bytes[0]===0xFF&&bytes[1]===0xFE)
  return new TextDecoder("utf-16le").decode(bytes.subarray(2));
 if(bytes.length>=2&&bytes[0]===0xFE&&bytes[1]===0xFF)
  return new TextDecoder("utf-16be").decode(bytes.subarray(2));
 var oddNul=0,evenNul=0,pairs=Math.min(bytes.length,2000);
 for(var i=0;i<pairs;i++){if(bytes[i]===0){if(i%2)oddNul++;else evenNul++;}}
 if(pairs>=20&&oddNul>pairs/4&&evenNul===0)
  return new TextDecoder("utf-16le").decode(bytes);
 if(pairs>=20&&evenNul>pairs/4&&oddNul===0)
  return new TextDecoder("utf-16be").decode(bytes);
 try{return new TextDecoder("utf-8",{fatal:true}).decode(bytes);}
 catch(e){
  try{return new TextDecoder("big5").decode(bytes);}
  catch(e2){return new TextDecoder("utf-8").decode(bytes);}
 }
}

/* ---------- 設定保存 ---------- */
function save(){
 try{localStorage.setItem(LS_KEY,JSON.stringify(settings));}catch(e){}
}
function load(){
 try{
  var d=JSON.parse(localStorage.getItem(LS_KEY)||"null");
  if(!d||typeof d!=="object")return false;
  Object.keys(DEFAULTS).forEach(function(k){
   var v=d[k];
   if(typeof DEFAULTS[k]==="number"){if(typeof v==="number"&&isFinite(v))settings[k]=v;}
   else if(typeof DEFAULTS[k]==="boolean"){if(typeof v==="boolean")settings[k]=v;}
   else if(typeof v==="string")settings[k]=v;
  });
  if(settings.mode!=="list")settings.mode="number";
  if(["top","all"].indexOf(settings.listScope)<0)settings.listScope="top";
  if(["all","file","directory"].indexOf(settings.listKind)<0)settings.listKind="all";
  if(["name","path"].indexOf(settings.listDisplay)<0)settings.listDisplay="name";
  if(["txt","csv"].indexOf(settings.listFormat)<0)settings.listFormat="txt";
  settings.entryCols=settings.entryCols===2?2:1;
  return true;
 }catch(e){return false;}
}
function syncInputsFromSettings(){
 $("numStart").value=settings.numStart;$("numEnd").value=settings.numEnd;
 $("numPad").value=settings.numPad;$("numPrefix").value=settings.numPrefix;
 $("numSuffix").value=settings.numSuffix;
 $("listPrefix").value=settings.listPrefix;$("listSuffix").value=settings.listSuffix;
 if(document.activeElement!==$("listText"))$("listText").value=settings.listText;
 $("listScope").value=settings.listScope;$("listKind").value=settings.listKind;
 $("extFilter").value=settings.extFilter;$("listDisplay").value=settings.listDisplay;
 $("listFormat").value=settings.listFormat;$("includeHidden").checked=settings.includeHidden;
 $("optConfirmBefore").checked=settings.confirmBefore;
 $("optAutoRefresh").checked=settings.autoRefresh;
 $("optDownloadName").value=settings.downloadName;
 applyEntryCols();
 renderMode();
}
function readSettingsFromInputs(){
 settings.numStart=parseInt($("numStart").value,10);
 settings.numEnd=parseInt($("numEnd").value,10);
 settings.numPad=parseInt($("numPad").value,10);
 if(isNaN(settings.numStart))settings.numStart=DEFAULTS.numStart;
 if(isNaN(settings.numEnd))settings.numEnd=DEFAULTS.numEnd;
 if(isNaN(settings.numPad))settings.numPad=DEFAULTS.numPad;
 settings.numPrefix=$("numPrefix").value;settings.numSuffix=$("numSuffix").value;
 settings.listPrefix=$("listPrefix").value;settings.listSuffix=$("listSuffix").value;
 settings.listText=$("listText").value;
 settings.listScope=$("listScope").value;settings.listKind=$("listKind").value;
 settings.extFilter=$("extFilter").value;settings.listDisplay=$("listDisplay").value;
 settings.listFormat=$("listFormat").value;settings.includeHidden=$("includeHidden").checked;
 settings.confirmBefore=$("optConfirmBefore").checked;
 settings.autoRefresh=$("optAutoRefresh").checked;
 settings.downloadName=$("optDownloadName").value.trim()||"list.txt";
}

/* ---------- 畫面 ---------- */
function renderMode(){
 var isList=settings.mode==="list";
 $("numberPanel").hidden=isList;$("listPanel").hidden=!isList;
 $("modeNumberBtn").setAttribute("aria-pressed",String(!isList));
 $("modeListBtn").setAttribute("aria-pressed",String(isList));
}
function renderCreate(){
 var r=computeCreateRows();
 state.createRows=r.rows;
 var create=0,exists=0,bad=0;
 r.rows.forEach(function(row){
  if(row.status==="create")create++;else if(row.status==="exists")exists++;else bad++;});
 var shown=r.rows.slice(0,MAX_RENDER_ROWS);
 $("createBody").innerHTML=shown.map(function(row){
  var cls=row.status==="bad"?"bad":(row.status==="exists"?"exists":"");
  return '<tr class="'+cls+'"><td title="'+esc(row.path)+'">'+esc(row.path)+
   '</td><td class="status">'+esc(row.reason)+"</td></tr>";
 }).join("")+(r.rows.length>shown.length?
  '<tr><td colspan="2" class="muted">…其餘 '+(r.rows.length-shown.length)+
  " 項未顯示（上方摘要計數完整）</td></tr>":"");
 $("createSummary").textContent=r.error?r.error:
  "共 "+r.rows.length+" 項：將建立 "+create+"、已存在 "+exists+"、不合法 "+bad+
  (!state.dirHandle?"（尚未選資料夾）":
   (!state.scanned?"（尚未成功掃描，請重新整理）":""));
 $("createBtn").disabled=state.running||state.scanning||isMobileDevice||
  !state.dirHandle||!state.scanned||create===0;
 return r;
}
function selectedEntries(){
 return state.listEntries.filter(function(e){return state.selected.has(nameKey(e.relPath));});
}
function updateDeleteToolbar(){
 var n=selectedEntries().length;
 $("selectedSummary").textContent="已選 "+n+" 筆";
 var lock=state.running||state.scanning||isMobileDevice||!state.dirHandle||!state.scanned;
 $("selectAllBtn").disabled=lock||state.listEntries.length===0;
 $("clearSelectBtn").disabled=lock||n===0;
 $("deleteSelectedBtn").disabled=lock||n===0;
 $("deleteSelectedBtn").textContent=n?"刪除選取（"+n+"）":"刪除選取";
}
function renderEntryList(){
 var box=$("entryList");
 if(!state.dirHandle){
  box.innerHTML='<p class="muted small entry-empty">選資料夾後，這裡會列出可勾選刪除的檔案與資料夾。</p>';
 }else if(!state.scanned){
  box.innerHTML='<p class="muted small entry-empty">尚未成功掃描，請按「重新整理」或重選資料夾；掃描成功前不能建立或刪除。</p>';
 }else if(!state.listEntries.length){
  box.innerHTML='<p class="muted small entry-empty">目前篩選下沒有檔案或資料夾。</p>';
 }else{
  box.innerHTML=state.listEntries.map(function(e,i){
   var sel=state.selected.has(nameKey(e.relPath));
   return '<label class="entry-row'+(sel?" selected":"")+'">'+
    '<input type="checkbox" class="entry-check" data-idx="'+i+'" data-path="'+
    esc(e.relPath)+'"'+(sel?" checked":"")+
    (state.running||state.scanning||isMobileDevice?" disabled":"")+
    ' aria-label="選取 '+esc(e.relPath)+'">'+
    '<span class="entry-kind">'+(e.kind==="directory"?"📁":"📄")+"</span>"+
    '<span class="entry-path" title="'+esc(e.relPath)+'">'+esc(e.relPath)+"</span></label>";
  }).join("");
 }
 updateDeleteToolbar();
}
function applyEntryCols(){
 var two=settings.entryCols===2;
 $("entryList").classList.toggle("cols-2",two);
 $("entryCols1Btn").setAttribute("aria-pressed",String(!two));
 $("entryCols2Btn").setAttribute("aria-pressed",String(two));
}
// 拉框圈選：把框（client 座標）圈到的列打勾；回傳新增勾選數
function applyDragSelection(box){
 var added=0;
 document.querySelectorAll("#entryList .entry-row").forEach(function(row){
  var r=row.getBoundingClientRect();
  var hit=r.left<box.right&&r.right>box.left&&r.top<box.bottom&&r.bottom>box.top;
  if(!hit)return;
  var cb=row.querySelector(".entry-check");
  if(!cb)return;
  var path=cb.getAttribute("data-path");
  var entry=state.listEntries.find(function(e){
   return nameKey(e.relPath)===nameKey(path||"");});
  if(!entry)return;
  if(!state.selected.has(nameKey(entry.relPath))){
   state.selected.add(nameKey(entry.relPath));added++;
  }
  cb.checked=true;row.classList.add("selected");
 });
 if(added)updateDeleteToolbar();
 return added;
}
async function renderList(){
 var gen=++state.renderGen;
 var opts={scope:settings.listScope,kind:settings.listKind,extFilter:settings.extFilter,
  display:settings.listDisplay,format:settings.listFormat,includeHidden:settings.includeHidden};
 state.listEntries=state.scanned?filterEntries(state.entries,opts):[];
 // 勾選只保留目前清單看得到的項目，避免刪到被篩選藏起來的
 var visible=new Set(state.listEntries.map(function(e){return nameKey(e.relPath);}));
 state.selected.forEach(function(k){if(!visible.has(k))state.selected.delete(k);});
 // 勾選清單同步重繪，文字預覽產生中先清空，避免複製/下載到舊內容
 state.listText="";state.listTextReady=false;
 $("listPreview").value="";
 var files=state.listEntries.filter(function(e){return e.kind==="file";}).length;
 $("listSummary").textContent=!state.dirHandle?"尚未選擇資料夾":
  (!state.scanned?"尚未成功掃描，請按重新整理或重選資料夾":
  "共 "+state.listEntries.length+" 筆（檔案 "+files+"、資料夾 "+(state.listEntries.length-files)+"）");
 $("downloadListBtn").textContent="下載 "+downloadFileName();
 $("refreshListBtn").disabled=state.running||state.scanning||isMobileDevice||!state.dirHandle;
 $("copyListBtn").disabled=!!state.dirHandle&&state.scanned;
 $("downloadListBtn").disabled=!!state.dirHandle&&state.scanned;
 renderEntryList();
 if(!state.dirHandle||!state.scanned){
  state.listTextReady=true;
  $("copyListBtn").disabled=false;$("downloadListBtn").disabled=false;
  return;
 }
 var text=await buildListText(state.listEntries,opts);
 if(gen!==state.renderGen)return; // 過期結果丟棄，不覆寫新預覽
 state.listText=text;state.listTextReady=true;
 $("listPreview").value=text;
 $("copyListBtn").disabled=false;$("downloadListBtn").disabled=false;
}
function downloadFileName(){
 var name=(settings.downloadName||"list.txt").replace(/[\\\/:*?"<>|\x00-\x1f]/g,"_")
  .replace(/^[. ]+/,"").replace(/[. ]+$/,"")||"list";
 var wantExt=settings.listFormat==="csv"?".csv":".txt";
 if(/\.(txt|csv)$/i.test(name))name=name.replace(/\.(txt|csv)$/i,wantExt);
 else if(!/\.[^.]+$/.test(name))name+=wantExt;
 else name=name.replace(/\.[^.]+$/,wantExt);
 return name;
}
function renderAll(){renderMode();renderCreate();return renderList();}

/* ---------- 資料夾掃描 ---------- */
function friendlyError(e){
 if(!e)return "未知錯誤";
 if(e.name==="NotAllowedError"||e.name==="SecurityError")
  return "權限被拒，請重新選資料夾並允許讀寫，或確認資料夾沒有被其他程式鎖定";
 if(e.name==="NotFoundError")return "找不到項目（可能已被移動、改名或刪除）";
 if(e.name==="InvalidModificationError")return "無法修改（資料夾非空、被占用或唯讀）";
 if(e.name==="TypeMismatchError")return "同名項目類型不同（已有同名檔案或資料夾）";
 if(e.name==="QuotaExceededError")return "空間不足或超過配額";
 if(e.name==="AbortError")return "已取消";
 return e.message||String(e);
}
async function ensurePermission(handle){
 if(!handle)return false;
 try{
  if(typeof handle.queryPermission==="function"){
   var q=await handle.queryPermission({mode:"readwrite"});
   if(q==="granted")return true;
   if(q==="denied")return false;
  }
  if(typeof handle.requestPermission==="function"){
   var r=await handle.requestPermission({mode:"readwrite"});
   return r==="granted";
  }
  return true;
 }catch(e){return false;}
}
async function scanInto(handle,prefix,entries,depth){
 if(depth>MAX_SCAN_DEPTH){
  var err=new Error("超過掃描深度上限 "+MAX_SCAN_DEPTH+
   " 層（可能有 junction 循環指向祖先），已中止掃描，清單未更新");
  err.name="ScanLimitError";throw err;
 }
 var iter=typeof handle.values==="function"?handle.values():handle.entries();
 for await(var item of iter){
  var entry=Array.isArray(item)?item[1]:item;
  if(!entry||!entry.name)continue;
  var rel=prefix?prefix+"/"+entry.name:entry.name;
  entries.push({name:entry.name,relPath:rel,kind:entry.kind,handle:entry});
  if(entries.length>MAX_SCAN_ENTRIES){
   var err2=new Error("超過掃描筆數上限 "+MAX_SCAN_ENTRIES+
    " 項，已中止掃描，清單未更新；請選範圍較小的資料夾");
   err2.name="ScanLimitError";throw err2;
  }
  if(entry.kind==="directory")await scanInto(entry,rel,entries,depth+1);
 }
}
async function scanHandle(handle){
 var entries=[];
 await scanInto(handle,"",entries,1);
 return entries;
}
function commitScan(handle,entries){
 state.dirHandle=handle;state.entries=entries;
 state.dirPaths=new Set();state.filePaths=new Set();
 entries.forEach(function(e){
  (e.kind==="directory"?state.dirPaths:state.filePaths).add(nameKey(e.relPath));
 });
 state.scanned=true;
 var files=entries.filter(function(e){return e.kind==="file";}).length;
 $("folderInfo").textContent="「"+handle.name+"」檔案 "+files+
  "、資料夾 "+(entries.length-files);
 $("folderInfo").title="資料夾「"+handle.name+"」共 "+entries.length+" 項（含子目錄）";
}
function clearScan(){
 state.entries=[];state.dirPaths=new Set();state.filePaths=new Set();
 state.listEntries=[];state.selected.clear();state.scanned=false;
 if(state.dirHandle){
  $("folderInfo").textContent="「"+state.dirHandle.name+"」掃描失敗，請重新整理";
  $("folderInfo").title="掃描失敗，清單已清空；掃描成功前不能建立或刪除";
 }
}
// 重新掃描目前資料夾；成功才提交，失敗丟出錯誤（呼叫端負責清空並停用）
async function scanFolder(){
 if(!state.dirHandle)return false;
 var gen=++state.scanGen;
 var handle=state.dirHandle;
 var entries=await scanHandle(handle);
 if(gen!==state.scanGen)return false;
 commitScan(handle,entries);
 return true;
}
async function pickFolder(){
 if(state.running||state.scanning)return;
 if(typeof window.showDirectoryPicker!=="function"||isMobileDevice){
  $("appStatus").textContent="這個瀏覽器不能選資料夾，請用電腦 Win11 Edge／Chrome 開啟。";
  return;
 }
 var gen=++state.scanGen;
 try{
  var handle=await window.showDirectoryPicker({mode:"readwrite"});
  state.scanning=true;renderCreate();renderEntryList();
  var entries=await scanHandle(handle); // 先掃描，成功才切換，避免刪錯資料夾
  if(gen!==state.scanGen)return;
  commitScan(handle,entries);
  state.selected.clear();
  $("createResult").textContent="";$("deleteResult").textContent="";
  $("appStatus").textContent="已選資料夾「"+handle.name+"」，預覽與清單已更新。";
 }catch(e){
  if(e&&e.name==="AbortError"){
   $("appStatus").textContent="已取消選資料夾。";
  }else{
   $("appStatus").textContent="選資料夾失敗："+friendlyError(e)+
    (state.dirHandle&&state.scanned?
     " 仍保留原資料夾「"+state.dirHandle.name+"」，清單未切換。":"");
  }
 }finally{
  state.scanning=false;
  await renderAll();
 }
}

/* ---------- 建立 ---------- */
function askConfirm(title,text,okText){
 return new Promise(function(resolve){
  $("confirmTitle").textContent=title;$("confirmText").textContent=text;
  $("confirmOkBtn").textContent=okText||"確認";
  $("confirmOkBtn").classList.toggle("danger",okText==="刪除");
  $("confirmOkBtn").classList.toggle("primary",okText!=="刪除");
  var dlg=$("confirmDialog");
  var settled=false;
  function done(v){
   if(settled)return;settled=true;
   $("confirmOkBtn").onclick=null;$("confirmCancelBtn").onclick=null;
   dlg.onclose=null;
   try{dlg.close();}catch(e){}
   resolve(v);
  }
  dlg.onclose=function(){done(false);};
  $("confirmOkBtn").onclick=function(){done(true);};
  $("confirmCancelBtn").onclick=function(){done(false);};
  dlg.showModal();
 });
}
async function doCreate(){
 if(state.running||state.scanning||!state.dirHandle||!state.scanned)return;
 var r=renderCreate();
 var todo=r.rows.filter(function(x){return x.status==="create";});
 var exists=r.rows.filter(function(x){return x.status==="exists";});
 var bad=r.rows.filter(function(x){return x.status==="bad";});
 if(!todo.length)return;
 if(!await ensurePermission(state.dirHandle)){
  $("appStatus").textContent="沒有資料夾讀寫權限，請重新選資料夾並允許讀寫後再建立。";
  return;
 }
 // 巢狀路徑會一併建立的上層資料夾（既有與清單本身除外）
 var todoKeys=new Set(todo.map(function(x){return nameKey(x.path);}));
 var implicit=[],implicitSeen=new Set();
 todo.forEach(function(x){
  var parts=x.path.split("/");
  for(var i=1;i<parts.length;i++){
   var anc=parts.slice(0,i).join("/"),key=nameKey(anc);
   if(!state.dirPaths.has(key)&&!todoKeys.has(key)&&!implicitSeen.has(key)){
    implicitSeen.add(key);implicit.push(anc);
   }
  }
 });
 if(settings.confirmBefore){
  var ok=await askConfirm("確認建立資料夾",
   "在「"+state.dirHandle.name+"」建立 "+todo.length+" 個資料夾：\n"+
   todo.map(function(x){return x.path;}).join("\n")+
   (implicit.length?"\n\n另會一併建立上層資料夾 "+implicit.length+" 個："+
    implicit.join("、"):"")+
   (exists.length?"\n\n已存在略過 "+exists.length+" 個。":"")+
   (bad.length?"\n不合法不建立 "+bad.length+" 個。":""));
  if(!ok)return;
 }
 state.running=true;renderCreate();await renderList();
 var done=[],skipped=exists.map(function(x){return x.path;}),failed=[];
 var createdPaths=[];
 for(var i=0;i<todo.length;i++){
  var row=todo[i];
  try{
   var cur=state.dirHandle,pathSoFar="";
   for(var j=0;j<row.segments.length;j++){
    pathSoFar=pathSoFar?pathSoFar+"/"+row.segments[j]:row.segments[j];
    try{
     cur=await cur.getDirectoryHandle(row.segments[j]);
    }catch(e){
     if(!e||e.name!=="NotFoundError")throw e;
     cur=await cur.getDirectoryHandle(row.segments[j],{create:true});
     createdPaths.push(pathSoFar);
    }
   }
   done.push(row.path);
  }catch(e){failed.push(row.path+"（"+friendlyError(e)+"）");}
 }
 var implicitCreated=createdPaths.filter(function(x){
  return !todoKeys.has(nameKey(x));}).length;
 var lines=["成功建立 "+createdPaths.length+" 個"+
  (implicitCreated?"（含上層 "+implicitCreated+" 個）":"")+
  (done.length?"："+done.join("、"):""),
  "略過（已存在）"+skipped.length+" 個"+(skipped.length?"："+skipped.join("、"):"")];
 if(bad.length)lines.push("不合法未建立 "+bad.length+" 個："+
  bad.map(function(x){return x.path;}).join("、"));
 if(failed.length)lines.push("失敗 "+failed.length+" 個："+failed.join("、"));
 if(failed.length&&createdPaths.length)
  lines.push("部分完成：已建立的資料夾不會自動復原，請看上方清單確認。");
 $("createResult").textContent=lines.join("\n");
 $("appStatus").textContent="建立完成：成功 "+createdPaths.length+"、略過 "+
  skipped.length+"、失敗 "+failed.length+"。";
 if(settings.autoRefresh){
  try{await scanFolder();}
  catch(e){
   clearScan();
   $("appStatus").textContent+=" 重新掃描失敗："+friendlyError(e)+
    " 清單已清空，請按重新整理或重選資料夾。";
  }
 }else{
  // 不自動重新整理時，把剛建立的資料夾補進已知清單，預覽與刪除清單保持正確
  createdPaths.forEach(function(path){
   var key=nameKey(path);
   if(!state.dirPaths.has(key)){
    state.dirPaths.add(key);
    state.entries.push({name:path.split("/").pop(),relPath:path,
     kind:"directory",handle:null});
   }
  });
 }
 state.running=false;
 await renderAll();
}

/* ---------- 刪除選取 ---------- */
// 安全檢查：只能刪已選資料夾底下的相對路徑，每段名稱都要合法
function isSafeRelPath(relPath){
 if(!relPath||typeof relPath!=="string")return false;
 if(/^[a-zA-Z]:(\/|$)/.test(relPath)||relPath.charAt(0)==="/"||relPath.charAt(0)==="\\")
  return false;
 var segs=relPath.split("/");
 // 掃描到的既有特殊名稱（如 a:b.txt、abc.、CON.txt）也要能刪；
 // 只擋空段、.、.. 與控制字元，路徑逃逸不可能。
 return segs.length>0&&segs.every(function(s){
  return s!==""&&s!=="."&&s!==".."&&!/[\x00-\x1f\x7f\\]/.test(s);});
}
// 刪除實際波及範圍（含勾選資料夾的全部後代，依掃描結果計）
function descendantStats(todo){
 var seen=new Map(),perDir={};
 todo.forEach(function(e){
  seen.set(nameKey(e.relPath),e);
  if(e.kind!=="directory")return;
  var prefix=nameKey(e.relPath)+"/",df=0,dd=0;
  state.entries.forEach(function(x){
   if(nameKey(x.relPath).indexOf(prefix)===0){
    seen.set(nameKey(x.relPath),x);
    if(x.kind==="directory")dd++;else df++;
   }
  });
  perDir[nameKey(e.relPath)]={files:df,dirs:dd};
 });
 var files=0,dirs=0;
 seen.forEach(function(e){if(e.kind==="directory")dirs++;else files++;});
 return{total:seen.size,files:files,dirs:dirs,perDir:perDir};
}
// 已勾選目錄底下的子項目不用另外刪（遞迴刪除會一併處理）
function effectiveDeleteEntries(list){
 var dirs=list.filter(function(e){return e.kind==="directory";})
  .map(function(e){return nameKey(e.relPath);});
 return list.filter(function(e){
  var key=nameKey(e.relPath);
  return !dirs.some(function(d){return key!==d&&key.indexOf(d+"/")===0;});
 });
}
async function deleteOneEntry(entry){
 if(!isSafeRelPath(entry.relPath))throw new Error("路徑不安全，已略過");
 var segs=entry.relPath.split("/");
 var parent=state.dirHandle;
 for(var i=0;i<segs.length-1;i++)
  parent=await parent.getDirectoryHandle(segs[i]);
 await parent.removeEntry(segs[segs.length-1],
  {recursive:entry.kind==="directory"});
}
async function doDeleteSelected(){
 if(state.running||state.scanning||isMobileDevice||!state.dirHandle||!state.scanned)return;
 // 只認掃描到的項目，且必須在目前清單勾選中
 var scanned=new Map(state.entries.map(function(e){return[nameKey(e.relPath),e];}));
 var picked=selectedEntries().map(function(e){return scanned.get(nameKey(e.relPath));})
  .filter(Boolean);
 if(!picked.length)return;
 if(!await ensurePermission(state.dirHandle)){
  $("appStatus").textContent="沒有資料夾讀寫權限，請重新選資料夾並允許讀寫後再刪除。";
  return;
 }
 var todo=effectiveDeleteEntries(picked);
 var dirs=todo.filter(function(e){return e.kind==="directory";});
 var covered=picked.length-todo.length;
 var stats=descendantStats(todo);
 var ok=await askConfirm("確認刪除",
  "確定要刪除「"+state.dirHandle.name+"」裡面這 "+todo.length+" 項嗎？\n"+
  todo.map(function(e){
   var line=(e.kind==="directory"?"📁 資料夾 ":"📄 檔案 ")+e.relPath;
   var pd=stats.perDir[nameKey(e.relPath)];
   if(pd&&(pd.files||pd.dirs))
    line+="（含內含檔案 "+pd.files+"、資料夾 "+pd.dirs+"）";
   return line;}).join("\n")+
  "\n\n實際波及共 "+stats.total+" 項（檔案 "+stats.files+
  "、資料夾 "+stats.dirs+"）。"+
  (covered?"\n（另有 "+covered+" 項已勾選在資料夾裡面，已計入波及總數。）":"")+
  (dirs.length?"\n\n⚠️ 其中有 "+dirs.length+" 個資料夾，會遞迴刪除，"+
   "裡面所有子檔案與子資料夾都會一併刪除！":"")+
  "\n\n刪除是直接永久刪除、不進資源回收筒，無法復原。",
  "刪除");
 if(!ok)return;
 state.running=true;renderCreate();await renderList();
 var done=[],doneEntries=[],failed=[],failedDirs=0;
 // 深的先刪，避免上層先刪掉後下層找不到
 var ordered=todo.slice().sort(function(a,b){
  return b.relPath.split("/").length-a.relPath.split("/").length;});
 for(var i=0;i<ordered.length;i++){
  try{await deleteOneEntry(ordered[i]);done.push(ordered[i].relPath);doneEntries.push(ordered[i]);}
  catch(e){
   failed.push(ordered[i].relPath+"（"+friendlyError(e)+"）");
   if(ordered[i].kind==="directory")failedDirs++;
  }
 }
 var doneStats=descendantStats(doneEntries);
 state.selected.clear();
 var lines=["已刪除 "+done.length+" 項"+
  (dirs.length?"（實際含內含共 "+doneStats.total+" 項：檔案 "+doneStats.files+
   "、資料夾 "+doneStats.dirs+"）":"")+
  (done.length?"："+done.join("、"):"")];
 if(covered&&!failed.length)lines.push("勾選資料夾內的 "+covered+" 項已一併刪除。");
 if(failed.length){
  lines.push("刪除失敗 "+failed.length+" 項："+failed.join("、"));
  if(failedDirs)lines.push("部分完成：失敗的資料夾可能已被刪掉一部分，"+
   "內含項目不保證還在，請重新整理確認實際狀態。");
 }
 $("deleteResult").textContent=lines.join("\n");
 $("appStatus").textContent="刪除完成：成功 "+done.length+"、失敗 "+failed.length+"。";
 try{await scanFolder();}
 catch(e){
  clearScan();
  $("appStatus").textContent+=" 重新掃描失敗："+friendlyError(e)+
   " 清單已清空，請按重新整理或重選資料夾。";
 }
 state.running=false;
 await renderAll();
}

/* ---------- 清單動作 ---------- */
function download(name,text){
 var blob=new Blob(["\ufeff"+text],{type:"text/plain;charset=utf-8"});
 var url=URL.createObjectURL(blob);
 var a=document.createElement("a");a.href=url;a.download=name;
 document.body.appendChild(a);a.click();a.remove();
 setTimeout(function(){URL.revokeObjectURL(url);},1000);
}
async function copyList(){
 if(!state.listTextReady){
  $("appStatus").textContent="清單產生中，請稍候再複製。";return;}
 if(!state.listText){$("appStatus").textContent="清單是空的，沒有可複製的內容。";return;}
 try{
  await navigator.clipboard.writeText(state.listText);
  $("appStatus").textContent="已複製清單 "+state.listEntries.length+" 筆。";
 }catch(e){
  var ta=$("listPreview");ta.focus();ta.select();
  var ok=false;
  try{ok=document.execCommand("copy");}catch(err){}
  $("appStatus").textContent=ok?"已複製清單 "+state.listEntries.length+" 筆。":
   "複製失敗，請在預覽區全選後手動複製。";
 }
}
/* ---------- 初始化 ---------- */
function init(){
 load();
 if(isMobileDevice){$("mobileBanner").hidden=false;$("pickFolderBtn").disabled=true;}
 if(!folderPickerSupported&&!isMobileDevice)$("folderInfo").textContent="請用電腦 Chrome／Edge";
 syncInputsFromSettings();
 renderAll();
 function onCreateInput(){readSettingsFromInputs();save();renderCreate();}
 function onListChange(){readSettingsFromInputs();save();renderList();}
 var listDebounce=null;
 function onExtInput(){
  readSettingsFromInputs();save();
  clearTimeout(listDebounce);
  listDebounce=setTimeout(renderList,60);
 }
 ["numStart","numEnd","numPad","numPrefix","numSuffix","listPrefix","listSuffix",
  "listText"].forEach(function(id){$(id).addEventListener("input",onCreateInput);});
 $("extFilter").addEventListener("input",onExtInput);
 ["listScope","listKind","listDisplay","listFormat","includeHidden"].forEach(function(id){
  $(id).addEventListener("change",onListChange);});
 $("modeNumberBtn").addEventListener("click",function(){
  settings.mode="number";save();renderMode();renderCreate();});
 $("modeListBtn").addEventListener("click",function(){
  settings.mode="list";save();renderMode();renderCreate();});
 $("clearListBtn").addEventListener("click",function(){
  settings.listText="";$("listText").value="";save();renderCreate();
  $("appStatus").textContent="已清除清單。";});
 $("importListFile").addEventListener("change",async function(){
  var f=$("importListFile").files[0];
  $("importListFile").value="";
  if(!f)return;
  try{
   var text=null;
   if(typeof f.arrayBuffer==="function")text=decodeImportBuffer(await f.arrayBuffer());
   if(text==null)text=await f.text();
   var isCsv=/\.csv$/i.test(f.name);
   var imported=parseImportText(text,isCsv);
   if(settings.listText.trim()&&settings.listText!==imported){
    var ok=await askConfirm("覆寫建立清單",
     "建立清單目前有內容，匯入會覆寫它。確定覆寫嗎？");
    if(!ok){
     $("appStatus").textContent="已取消匯入，原建立清單保留。";
     return;
    }
   }
   settings.listText=imported;
   $("listText").value=settings.listText;save();renderCreate();
   var n=settings.listText?settings.listText.split("\n").length:0;
   $("appStatus").textContent="已匯入 "+n+" 行到清單。"+
    (n>MAX_CREATE?" ⚠️ 超過一次建立上限 "+MAX_CREATE+" 個，請刪減後再建立。":"");
  }catch(e){$("appStatus").textContent="匯入失敗："+friendlyError(e);}
 });
 $("pickFolderBtn").addEventListener("click",pickFolder);
 $("createBtn").addEventListener("click",doCreate);
 $("refreshListBtn").addEventListener("click",async function(){
  if(!state.dirHandle||state.running||state.scanning)return;
  state.scanning=true;renderCreate();renderEntryList();
  try{
   await scanFolder();
   $("appStatus").textContent="清單已重新整理。";
  }catch(e){
   clearScan();
   $("appStatus").textContent="重新整理失敗："+friendlyError(e)+
    " 清單已清空，建立與刪除暫停，請再按重新整理或重選資料夾。";
  }finally{
   state.scanning=false;
   await renderAll();
  }
 });
 $("entryList").addEventListener("change",function(ev){
  var cb=ev.target;
  if(!cb.classList||!cb.classList.contains("entry-check"))return;
  // 以路徑核對目前清單，舊畫面的勾選不會選錯刪除對象
  var path=cb.getAttribute("data-path");
  var entry=state.listEntries.find(function(e){
   return nameKey(e.relPath)===nameKey(path||"");});
  if(!entry){renderEntryList();return;}
  if(cb.checked)state.selected.add(nameKey(entry.relPath));
  else state.selected.delete(nameKey(entry.relPath));
  var row=cb.closest(".entry-row");
  if(row)row.classList.toggle("selected",cb.checked);
  updateDeleteToolbar();
 });
 $("selectAllBtn").addEventListener("click",function(){
  state.listEntries.forEach(function(e){state.selected.add(nameKey(e.relPath));});
  renderEntryList();
 });
 $("clearSelectBtn").addEventListener("click",function(){
  state.selected.clear();renderEntryList();
 });
 $("deleteSelectedBtn").addEventListener("click",doDeleteSelected);
 $("entryCols1Btn").addEventListener("click",function(){
  settings.entryCols=1;save();applyEntryCols();});
 $("entryCols2Btn").addEventListener("click",function(){
  settings.entryCols=2;save();applyEntryCols();});
 // 拖曳拉框圈選（右邊勾選區）
 var dragState=null,suppressEntryClick=false;
 var entryBox=$("entryList");
 entryBox.addEventListener("pointerdown",function(ev){
  if(ev.button!==undefined&&ev.button!==0)return;
  if(state.running||state.scanning||isMobileDevice||!state.scanned)return;
  if(!state.listEntries.length)return;
  dragState={startX:ev.clientX,startY:ev.clientY,dragging:false,boxEl:null,
   pointerId:ev.pointerId};
  // 不在 pointerdown 就 setPointerCapture：capture 會把 click 改送到容器，
  // label／勾選框收不到點擊，單擊打勾會失效。超過門檻確定是拉框才 capture。
 });
 entryBox.addEventListener("pointermove",function(ev){
  if(!dragState)return;
  var dx=ev.clientX-dragState.startX,dy=ev.clientY-dragState.startY;
  if(!dragState.dragging&&Math.abs(dx)+Math.abs(dy)<5)return;
  if(!dragState.dragging){
   dragState.dragging=true;
   // 確定是拉框才 capture，拖到區外也追蹤得到；放開的 click 由下方抑制
   try{entryBox.setPointerCapture(dragState.pointerId);}catch(e){}
  }
  var rect=entryBox.getBoundingClientRect();
  if(ev.clientY<rect.top+24)entryBox.scrollTop-=14;
  else if(ev.clientY>rect.bottom-24)entryBox.scrollTop+=14;
  if(!dragState.boxEl){
   dragState.boxEl=document.createElement("div");
   dragState.boxEl.className="drag-box";
   entryBox.appendChild(dragState.boxEl);
  }
  var left=Math.min(dragState.startX,ev.clientX);
  var right=Math.max(dragState.startX,ev.clientX);
  var top=Math.min(dragState.startY,ev.clientY);
  var bottom=Math.max(dragState.startY,ev.clientY);
  var el=dragState.boxEl;
  el.style.left=(left-rect.left+entryBox.scrollLeft)+"px";
  el.style.top=(top-rect.top+entryBox.scrollTop)+"px";
  el.style.width=(right-left)+"px";
  el.style.height=(bottom-top)+"px";
  applyDragSelection({left:left,right:right,top:top,bottom:bottom});
  ev.preventDefault();
 });
 function endDrag(){
  if(!dragState)return;
  if(dragState.dragging){
   suppressEntryClick=true;
   // click 在 pointerup 後立即派送，仍會被抑制；若放開在區外沒有 click，
   // 下一個 tick 自動解除，不吃掉之後真正的單擊
   setTimeout(function(){suppressEntryClick=false;},0);
  }
  if(dragState.boxEl)dragState.boxEl.remove();
  dragState=null;
 }
 entryBox.addEventListener("pointerup",endDrag);
 entryBox.addEventListener("pointercancel",endDrag);
 entryBox.addEventListener("click",function(ev){
  if(suppressEntryClick){
   suppressEntryClick=false;
   ev.preventDefault();ev.stopPropagation();
  }
 },true);
 $("copyListBtn").addEventListener("click",copyList);
 $("downloadListBtn").addEventListener("click",function(){
  if(!state.listTextReady){
   $("appStatus").textContent="清單產生中，請稍候再下載。";return;}
  if(!state.listText){$("appStatus").textContent="清單是空的，沒有可下載的內容。";return;}
  download(downloadFileName(),state.listText);
  $("appStatus").textContent="已下載 "+downloadFileName()+"（UTF-8 加 BOM）。";
 });
 $("optionsBtn").addEventListener("click",function(){
  syncInputsFromSettings();$("optionsDialog").showModal();});
 $("optionsCloseBtn").addEventListener("click",function(){
  readSettingsFromInputs();save();$("optionsDialog").close();renderAll();});
 ["optConfirmBefore","optAutoRefresh","optDownloadName"].forEach(function(id){
  $(id).addEventListener("change",function(){readSettingsFromInputs();save();renderList();});});
 $("resetSettingsBtn").addEventListener("click",async function(){
  var ok=await askConfirm("重置全部設定","確定把模式、編號、清單、篩選與選項全部回到預設值嗎？");
  if(!ok)return;
  settings=Object.assign({},DEFAULTS);state.selected.clear();
  save();syncInputsFromSettings();renderAll();
  $("optInfo").textContent="已重置為預設設定。";
 });
 $("helpBtn").addEventListener("click",function(){$("helpDialog").showModal();});
 $("helpCloseBtn").addEventListener("click",function(){$("helpDialog").close();});
 var AFFIX_HELP={
  prefix:{title:"前置詞說明",html:
   "<p><b>清單模式：</b>加在每一行最後一層名稱的最前面。例如清單寫「601/美勞」、前置詞填「第」，會建立「601/第美勞」；清單寫「甲班」，會建立「第甲班」。</p>"+
   "<p><b>編號模式：</b>加在編號前面。例如前置詞填「第」，會建立「第01」「第02」…。可用 {編號} 指定編號位置，例如前置詞填「第{編號}組-」，會建立「第01組-」。</p>"+
   "<p>留空就是不加。</p>"},
  suffix:{title:"後置詞說明",html:
   "<p><b>清單模式：</b>加在每一行最後一層名稱的最後面。例如清單寫「601/美勞」、後置詞填「組」，會建立「601/美勞組」；清單寫「甲班」，會建立「甲班組」。</p>"+
   "<p><b>編號模式：</b>加在編號後面。例如後置詞填「組」，會建立「01組」「02組」…。可用 {編號} 指定編號位置，例如後置詞填「-{編號}號」，會建立「-01號」。</p>"+
   "<p>留空就是不加。</p>"}
 };
 document.querySelectorAll("[data-affix-help]").forEach(function(btn){
  btn.addEventListener("click",function(ev){
   ev.preventDefault();
   var h=AFFIX_HELP[btn.getAttribute("data-affix-help")];
   if(!h)return;
   $("affixHelpTitle").textContent=h.title;
   $("affixHelpBody").innerHTML=h.html;
   $("affixHelpDialog").showModal();
  });
 });
 $("affixHelpCloseBtn").addEventListener("click",function(){$("affixHelpDialog").close();});
 $("brandHomeBtn").addEventListener("click",function(){window.scrollTo({top:0,behavior:"smooth"});});
}
window.FolderStudio={validateSegment:validateSegment,parsePathLine:parsePathLine,
 parseListText:parseListText,buildNumberNames:buildNumberNames,
 computeCreateRows:computeCreateRows,parseExtFilter:parseExtFilter,
 filterEntries:filterEntries,buildListText:buildListText,csvEscape:csvEscape,
 parseImportText:parseImportText,decodeImportBuffer:decodeImportBuffer,
 downloadFileName:downloadFileName,friendlyError:friendlyError,
 descendantStats:descendantStats,ensurePermission:ensurePermission,
 MAX_SCAN_DEPTH:MAX_SCAN_DEPTH,MAX_SCAN_ENTRIES:MAX_SCAN_ENTRIES,
 state:state,get settings(){return settings;},isMobileDevice:isMobileDevice,
 pickFolder:pickFolder,scanFolder:scanFolder,doCreate:doCreate,
 doDeleteSelected:doDeleteSelected,isSafeRelPath:isSafeRelPath,
 effectiveDeleteEntries:effectiveDeleteEntries,selectedEntries:selectedEntries,
 applyDragSelection:applyDragSelection,
 applyEntryCols:applyEntryCols,
 renderAll:renderAll,renderCreate:renderCreate,
 renderList:renderList,LS_KEY:LS_KEY};
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init);else init();
