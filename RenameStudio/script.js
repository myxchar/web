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

var BUILTIN_TEMPLATES=[
 {name:"作品成果",text:"{班級}-{座號:2}-{姓名}-{活動}-{老師}"},
 {name:"活動照片",text:"{班級}-{活動}{流水:3}"},
 {name:"姓名",text:"{姓名}"},
 {name:"座號姓名",text:"{座號:2}{姓名}"},
 {name:"班級花絮",text:"{班級}-班級花絮{流水:3}"}
];
var RULE_LABELS={replace:"文字取代",delete:"刪除字串",prefix:"加前綴",suffix:"加後綴",upper:"轉大寫",lower:"轉小寫",width:"全形轉半形",trimSpaces:"去除空格",padnum:"數字補零",regex:"正規表達式取代"};
var RULE_HELP={
 replace:{desc:"在「尋找」填要找的文字，在「取代為」填新文字，檔名中所有相同文字都會被換掉。「取代為」可以用模板變數（如 {姓名}、{流水:3}），逐列代入；點「2 模板」看全部變數。",example:"尋找「美勞」、取代為「勞作」：505-美勞001 → 505-勞作001；取代為「{姓名}」：505-美勞001 → 505-姓名1"},
 delete:{desc:"在「尋找」填要刪掉的文字，檔名中所有相同文字都會被刪除。",example:"尋找「IMG_」：IMG_0001 → 0001"},
 prefix:{desc:"在「前綴」填文字，會加在檔名最前面。可以用模板變數（如 {班級}-、{流水:3}），逐列代入；點「2 模板」看全部變數。",example:"前綴「2025-」：美勞001 → 2025-美勞001；前綴「{班級}-」：美勞001 → 505-美勞001"},
 suffix:{desc:"在「後綴」填文字，會加在檔名最後面（副檔名之前）。可以用模板變數（如 {流水:3}、{姓名}），逐列代入；點「2 模板」看全部變數。",example:"後綴「-完成」：505-美勞001 → 505-美勞001-完成；後綴「{流水:3}」：505-美勞 → 505-美勞001"},
 upper:{desc:"把檔名中的英文字母全部轉成大寫，不用填任何欄位。",example:"abc-01 → ABC-01"},
 lower:{desc:"把檔名中的英文字母全部轉成小寫，不用填任何欄位。",example:"ABC-01 → abc-01"},
 width:{desc:"把全形英文字母、數字與符號轉成半形，全形空格轉成半形空格，不用填任何欄位。",example:"ＡＢ１２ → AB12"},
 trimSpaces:{desc:"刪除檔名中所有空格（包含全形空格），不用填任何欄位。",example:"505 - 美勞 001 → 505-美勞001"},
 padnum:{desc:"在「補零位數」填數字，檔名中每一段數字都會在前面補 0 到指定位數。",example:"補零位數填 3：a1b22 → a001b022"},
 regex:{desc:"進階用法：在「尋找」填正規表達式，在「取代為」填取代內容；$1、$2 代表括號抓到的第 1、2 組文字。「取代為」也可以用模板變數（如 {流水:3}），逐列代入，可與 $1 一起用；點「2 模板」看全部變數。寫錯會在規則區下方報錯，該條規則會被略過。下面範例點一下就直接填入這條規則。",example:"尋找「^(\\d+)-」、取代為「[$1]」：505-美勞001 → [505]美勞001",examples:[
  {name:"去 IMG_／DSC_ 前綴",find:"^(IMG_|DSC_)",replace:"",result:"IMG_0001 → 0001；DSC_0002 → 0002"},
  {name:"日期正規化（20251225）",find:"^(\\d{4})(\\d{2})(\\d{2})",replace:"$1-$2-$3",result:"20251225美勞 → 2025-12-25美勞"},
  {name:"日期正規化（點/底線分隔）",find:"(\\d{4})[._](\\d{2})[._](\\d{2})",replace:"$1-$2-$3",result:"2025.12.25 → 2025-12-25"},
  {name:"數字補零（一位數補成三位）",find:"-(\\d)-",replace:"-00$1-",result:"505-1-姓名 → 505-001-姓名（一般補零也可直接用「數字補零」規則）"},
  {name:"去除括號內容",find:"[\\(（][^\\)）]*[\\)）]",replace:"",result:"美勞(副本)001 → 美勞001；美勞（第2張）→ 美勞"},
  {name:"連續空格／底線整理成一個底線",find:"[\\s_]+",replace:"_",result:"505  美勞__001 → 505_美勞_001"},
  {name:"連續底線整理成一個",find:"_{2,}",replace:"_",result:"505__美勞___001 → 505_美勞_001"},
  {name:"副檔名轉小寫",find:"\\.JPG$",replace:".jpg",result:"505-美勞001.JPG → 505-美勞001.jpg（其他副檔名把 JPG 換掉即可）"},
  {name:"副檔名轉大寫",find:"\\.jpg$",replace:".JPG",result:"505-美勞001.jpg → 505-美勞001.JPG"},
  {name:"只保留數字",find:"\\D+",replace:"",result:"505-美勞001 → 505001（分隔符也會被刪）"},
  {name:"保留數字與底線",find:"[^\\d_]+",replace:"",result:"505-美勞_001 → 505_001"},
  {name:"去開頭流水號",find:"^\\d+[-_ ]*",replace:"",result:"001-美勞 → 美勞"},
  {name:"班級加中括號（$1 用法）",find:"^(\\d+)-",replace:"[$1]",result:"505-美勞001 → [505]美勞001"}
 ]}
};
var TEMPLATE_VARS=[
 {token:"{班級}",desc:"目前選的班級代碼",example:"505"},
 {token:"{老師}",desc:"「指導老師」欄位內容",example:"指導老師-王小明"},
 {token:"{活動}",desc:"左欄「活動名稱」欄位內容",example:"美勞"},
 {token:"{姓名}",desc:"依座號查班級名單的姓名；多人以 _ 連接",example:"姓名1（多人：姓名1_姓名3）"},
 {token:"{座號:2}",desc:"座號補零到指定位數（:2 可改，如 {座號:3}；不寫位數預設 2 位）；多人以 _ 連接",example:"01（多人：01_03）"},
 {token:"{流水:3}",desc:"第幾列的流水號補零到指定位數（:3 可改，如 {流水:2}；不寫位數預設 3 位）",example:"001、002、003…"},
 {token:"{原名}",desc:"原檔名（不含副檔名），選資料夾後才有",example:"IMG_0001"}
];
var LS_KEY="renamestudio-v1";
var UNDO_RECORD_FILE="_RenameStudio-還原紀錄.json";
var UNDO_KEEP_MS=60*24*60*60*1000;
var state={dirHandle:null,files:[],otherNames:[],rows:[],rules:[],savedTemplates:[],undoLog:null,undoNames:null,undoMissing:[],undoAt:null,running:false,classes:[{code:"505",names:""}],currentClass:"505",editClass:"505"};

function $(id){return document.getElementById(id);}
function esc(s){return String(s==null?"":s).replace(/[&<>"']/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];});}
function pad(n,w){var s=String(n);while(s.length<w)s="0"+s;return s;}
function currentClassObj(){return state.classes.find(function(c){return c.code===state.currentClass;})||state.classes[0]||{code:"",names:""};}
function namesList(){return String(currentClassObj().names||"").split(/\r?\n/);}
function nameFor(seat){var n=namesList()[seat-1];return n?n.trim():"";}
function occupiedSeats(){return namesList().map(function(n,i){return n.trim()?i+1:0;}).filter(Boolean);}
function seatForRow(idx){
 var seats=occupiedSeats();
 if(!seats.length)return String(idx+1);
 return idx<seats.length?String(seats[idx]):"";
}
function resetSeats(){
 state.rows.forEach(function(row,idx){row.seats=seatForRow(idx);});
}
function parseSeats(text){var seen={},out=[];
 String(text||"").split(/[,，\s]+/).filter(Boolean).forEach(function(x){
  var n=parseInt(x,10);if(n>0&&!seen[n]){seen[n]=true;out.push(n);}});
 return out;}
function nameKey(name){return String(name).toLowerCase();}
function splitExt(name){var i=name.lastIndexOf(".");if(i<=0)return{base:name,ext:""};return{base:name.slice(0,i),ext:name.slice(i)};}

function expandVars(text,row,idx,file,escapeDollar){
 row=row||{seats:"",activity:""};idx=idx||0;
 var seats=parseSeats(row.seats);
 var names=seats.map(nameFor);
 var vars={"班級":state.currentClass,"老師":$("teacher").value.trim(),
  "活動":$("activity").value.trim(),
  "前置":"","姓名":names.join("_"),
  "原名":file?splitExt(file.name).base:""};
 function out(v){return escapeDollar?String(v).replace(/\$/g,"$$$$"):v;}
 return String(text==null?"":text).replace(/\{([^}:]+)(?::(\d+))?\}/g,function(m,key,w){
  if(key==="座號")return out(seats.map(function(s){return pad(s,parseInt(w||"2",10));}).join("_"));
  if(key==="流水")return out(pad(idx+1,parseInt(w||"3",10)));
  return vars.hasOwnProperty(key)?out(vars[key]):m;
 });
}
function applyTemplate(tpl,row,idx,file){return expandVars(tpl,row,idx,file);}
function applyRule(rule,text,ctx){
 ctx=ctx||{};
 var find=rule.find||"",rep=rule.replace||"";
 switch(rule.type){
  case "replace":return find?text.split(find).join(expandVars(rep,ctx.row,ctx.idx,ctx.file)):text;
  case "delete":return find?text.split(find).join(""):text;
  case "prefix":return expandVars(find,ctx.row,ctx.idx,ctx.file)+text;
  case "suffix":return text+expandVars(find,ctx.row,ctx.idx,ctx.file);
  case "upper":return text.toUpperCase();
  case "lower":return text.toLowerCase();
  case "width":return text.replace(/[\uFF01-\uFF5E]/g,function(c){return String.fromCharCode(c.charCodeAt(0)-0xFEE0);}).replace(/\u3000/g," ");
  case "trimSpaces":return text.replace(/[\s\u3000]+/g,"");
  case "padnum":var w=parseInt(find,10)||2;return text.replace(/\d+/g,function(d){return pad(d,w);});
  case "regex":return text.replace(new RegExp(find,"g"),expandVars(rep,ctx.row,ctx.idx,ctx.file,true));
 }
 return text;
}
function applyRulesWithExt(text,ext,steps,ctx){
 var cur=text,curExt=ext||"";
 state.rules.forEach(function(rule){
  if(!rule.enabled)return;
  try{
   var next,nextExt=curExt;
   if(rule.type==="regex"&&curExt){
    // 正規表達式可處理副檔名（如 \.JPG$ → .jpg），其他規則只處理主檔名
    var joined=applyRule(rule,cur+curExt,ctx);
    var parts=splitExt(joined);next=parts.base;nextExt=parts.ext;
   }else next=applyRule(rule,cur,ctx);
   if(steps)steps.push({name:rule.name||RULE_LABELS[rule.type],before:cur+curExt,after:next+nextExt});
   cur=next;curExt=nextExt;
  }catch(e){if(steps)steps.push({name:rule.name||RULE_LABELS[rule.type],error:String(e.message||e),before:cur+curExt,after:cur+curExt});}
 });
 return{base:cur,ext:curExt};
}
function applyRules(text,steps,ctx){return applyRulesWithExt(text,"",steps,ctx).base;}
var WINDOWS_RESERVED={CON:1,PRN:1,AUX:1,NUL:1,COM1:1,COM2:1,COM3:1,COM4:1,COM5:1,COM6:1,COM7:1,COM8:1,COM9:1,LPT1:1,LPT2:1,LPT3:1,LPT4:1,LPT5:1,LPT6:1,LPT7:1,LPT8:1,LPT9:1};
function computeRows(){
 var tpl=$("templateText").value;
 // 既有名稱:清單檔案+子資料夾/隱藏系統檔+還原紀錄檔,大小寫不敏感比對(Windows)
 var existingNames=state.files.map(function(f){return f.name;})
  .concat(state.otherNames||[]).concat([UNDO_RECORD_FILE]);
 var ruleText=state.rules.filter(function(r){return r.enabled;})
  .map(function(r){return (r.find||"")+" "+(r.replace||"");}).join(" ");
 var usesName=(tpl+" "+ruleText).indexOf("{姓名}")>=0;
 var usesSeat=/\{座號(?::\d+)?\}/.test(tpl+" "+ruleText);
 var seen={},out=[];
 state.rows.forEach(function(row,idx){
  var file=state.files[idx]||null;
  var applied=applyRulesWithExt(applyTemplate(tpl,row,idx,file),file?splitExt(file.name).ext:"",null,{row:row,idx:idx,file:file});
  var base=applied.base;
  var ext=applied.ext;
  var newName=base+ext;
  var problems=[];
  // 沒檔案的列問題照顯示供預覽,但不算衝突、不擋更名(見 renderPreview)
  {
   if(!base.trim())problems.push("新檔名空白");
   if(/[\\/:*?"<>|]/.test(newName))problems.push("含非法字元");
   if(/[\u0000-\u001f]/.test(newName))problems.push("含控制字元");
   if(base==="."||base==="..")problems.push("檔名不可為 . 或 ..");
   if(WINDOWS_RESERVED[newName.split(".")[0].toUpperCase()])problems.push("Windows 保留檔名");
   if(/[. ]$/.test(base)||/[. ]$/.test(newName))problems.push("檔名結尾不可為點或空格");
   if(newName.length>255)problems.push("檔名超過 255 字元");
   if(nameKey(newName)===nameKey(UNDO_RECORD_FILE))problems.push("不可更名為還原紀錄檔名");
   var seats=parseSeats(row.seats);
   if(usesName&&(!seats.length||seats.some(function(s){return !nameFor(s);})))problems.push("座號查無姓名");
   else if(usesSeat&&!seats.length)problems.push("座號未填");
   if(file&&seen[nameKey(newName)])problems.push("新檔名重複");
   if(file)seen[nameKey(newName)]=true;
   // 與既有名稱撞名(大小寫不敏感);只改自己大小寫不算撞名
   if(file&&existingNames.some(function(n){return n!==file.name&&nameKey(n)===nameKey(newName);}))
    problems.push("與既有檔案同名");
  }
  out.push({idx:idx,file:file,newName:newName,problems:problems});
 });
 return out;
}

function renderPreview(){
 var computed=computeRows();
 var html=computed.map(function(c){
  var row=state.rows[c.idx];
  return '<tr class="'+(c.file&&c.problems.length?"bad":"")+'"><td>'+(c.idx+1)+'</td>'+
   '<td>'+esc(c.file?c.file.name:"（無檔案）")+'</td>'+
   '<td><input data-seat="'+c.idx+'" value="'+esc(row.seats)+'" aria-label="座號"></td>'+

   '<td>'+esc(c.newName)+'</td>'+
   '<td class="status">'+esc(c.problems.length?c.problems.join("、"):(c.file?(c.newName===c.file.name?"不變":"可更名"):"預覽"))+'</td></tr>';
 }).join("");
 $("previewBody").innerHTML=html;
 var bad=computed.filter(function(c){return c.file&&c.problems.length;}).length;
 var ready=computed.filter(function(c){return c.file&&!c.problems.length&&c.newName!==c.file.name;}).length;
 $("summary").textContent="共 "+computed.length+" 列"+(state.files.length?"、檔案 "+state.files.length+" 個":"")+"、可更名 "+ready+" 個"+(bad?"、衝突 "+bad+" 列":"");
 $("renameBtn").disabled=!state.dirHandle||!ready||bad>0||state.running;
 $("undoBtn").disabled=!state.undoLog||state.running;
 $("pickFolderBtn").disabled=state.running||isMobileDevice;
 document.querySelectorAll("[data-seat]").forEach(function(inp){
  inp.addEventListener("input",function(){state.rows[+inp.dataset.seat].seats=inp.value;save();renderPreviewKeepFocus(inp);});
  inp.addEventListener("focus",function(){inp.dataset.justFocused="1";inp.select();});
  inp.addEventListener("mouseup",function(e){if(inp.dataset.justFocused){e.preventDefault();delete inp.dataset.justFocused;}});
  inp.addEventListener("keydown",function(e){
   if(e.key!=="Enter")return;
   e.preventDefault();
   var next=document.querySelector('[data-seat="'+(+inp.dataset.seat+1)+'"]');
   if(next){next.focus();next.select();}
  });
 });
}
function renderPreviewKeepFocus(inp){
 var key="seat",idx=inp.dataset.seat;
 var pos=inp.selectionStart;
 renderPreview();
 var next=document.querySelector("[data-"+key+'="'+idx+'"]');
 if(next){next.focus();try{next.setSelectionRange(pos,pos);}catch(e){}}
}

var ruleHelpIndex=-1;
function showRuleHelp(type,index){
 var help=RULE_HELP[type];if(!help)return;
 ruleHelpIndex=(typeof index==="number")?index:-1;
 $("ruleHelpTitle").textContent=RULE_LABELS[type]+"：使用說明";
 var html="<p>"+esc(help.desc)+"</p><p><strong>範例：</strong>"+esc(help.example)+"</p>";
 if(help.examples&&help.examples.length){
  html+='<p><strong>常用範例（點一下直接填入這條規則）：</strong></p><div class="rule-examples">'+
   help.examples.map(function(ex,i){
    return '<button type="button" class="rule-example" data-rule-example="'+i+'">'+
     '<strong>'+esc(ex.name)+'</strong><br>'+
     '尋找：<code>'+esc(ex.find)+'</code>　取代為：<code>'+esc(ex.replace||"（空白）")+'</code><br>'+
     '<span class="muted">'+esc(ex.result)+'</span></button>';
   }).join("")+"</div>";
 }
 html+=type==="regex"
  ?"<p>正規表達式套用在完整檔名上，可以處理副檔名（如尋找「\\.JPG$」）；其他規則只處理主檔名、副檔名自動保留。右邊預覽會即時顯示結果。</p>"
  :"<p>規則套用在模板產生的檔名上，副檔名（如 .jpg）會自動保留、不受影響；右邊預覽會即時顯示結果。</p>";
 $("ruleHelpBody").innerHTML=html;
 $("ruleHelpBody").querySelectorAll("[data-rule-example]").forEach(function(btn){
  btn.addEventListener("click",function(){
   var ex=help.examples[+btn.dataset.ruleExample];
   var rule=state.rules[ruleHelpIndex];
   if(!ex||!rule||rule.type!==type)return;
   rule.find=ex.find;rule.replace=ex.replace;rule.enabled=true;
   save();renderRules();renderPreview();renderRuleError();
   $("ruleHelpDialog").close();
   $("appStatus").textContent="已填入範例「"+ex.name+"」，請看右邊預覽。";
  });
 });
 $("ruleHelpDialog").showModal();
}
function showTemplateHelp(kind){
 var isRules=kind==="rules";
 $("templateHelpTitle").textContent=isRules?"自訂規則：使用說明":"模板：使用說明";
 var html=(isRules
  ?"<p>自訂規則依清單順序套用在模板產生的檔名上，右邊預覽即時顯示結果。"+
   "「加前綴」「加後綴」的文字、「文字取代」與「正規表達式取代」的「取代為」欄位，都可以用下面這些模板變數，逐列代入；"+
   "例：加後綴填 <code>{流水:3}</code> 每列自動加 001、002…，取代為填 <code>{姓名}</code>，"+
   "正規表達式取代為可與 $1 一起用，如 <code>[$1]-{流水:3}</code>。點每條規則的名稱，還有該規則自己的說明與範例。</p>"
  :"<p>模板就是把固定文字和變數拼在一起，逐列產生新檔名；副檔名（如 .jpg）會自動保留。點下方變數清單照著打即可，寫錯的變數會原樣保留在檔名裡，一看就知道。</p>")+
  "<p><strong>範例：</strong><br>"+
  "<code>{班級}-{活動}{流水:3}</code> → 505-美勞001<br>"+
  "<code>{班級}-{座號:2}-{姓名}-{活動}-{老師}</code> → 505-01-姓名1-美勞-指導老師-王小明<br>"+
  "<code>{座號:2}{姓名}</code> → 01姓名1</p>"+
  "<p><strong>可用變數：</strong></p><ul>"+
  TEMPLATE_VARS.map(function(v){
   return "<li><code>"+esc(v.token)+"</code> "+esc(v.desc)+"（例："+esc(v.example)+"）</li>";
  }).join("")+"</ul>"+
  "<p><strong>自訂規則也能用變數：</strong>「加前綴」「加後綴」的文字、「文字取代」與「正規表達式取代」的「取代為」都可以填變數，逐列代入。"+
  "例：加後綴填 <code>{流水:3}</code>，每列自動加 001、002…；文字取代「取代為」填 <code>{姓名}</code>；"+
  "正規表達式「取代為」可與 $1 一起用，如 <code>[$1]-{流水:3}</code>。</p>"+
  "<p>每列座號可填多人（逗號分隔，如 3,5,6），{姓名} 與 {座號:2} 會以 _ 連接；活動統一用左欄活動名稱。選班級或按「重置座號」時，會依名單依序填座號並跳過空號。</p>";
 $("templateHelpBody").innerHTML=html;
 $("templateHelpDialog").showModal();
}
function showSeatHelp(){
 $("templateHelpTitle").textContent="座號：使用說明";
 $("templateHelpBody").innerHTML=
  "<p>座號欄平常填一個座號，如 <code>3</code>。</p>"+
  "<p><strong>兩人以上合照：</strong>用半形逗號把座號連在一起，如 <code>3,5,6</code>。"+
  "模板的 <code>{姓名}</code> 會依序帶出三人的姓名並以 <code>_</code> 連接，"+
  "<code>{座號:2}</code> 會變成 <code>03_05_06</code>。</p>"+
  "<p>選班級或按預覽區「重置座號」時，座號會依目前班級名單依序重填；"+
  "名單中的空行是空號，會自動跳過，不會把照片分給空號。</p>";
 $("templateHelpDialog").showModal();
}
function renderRules(){
 $("ruleList").innerHTML=state.rules.map(function(r,i){
  var needFind=["replace","delete","prefix","suffix","padnum","regex"].indexOf(r.type)>=0;
  var needRep=["replace","regex"].indexOf(r.type)>=0;
  return '<div class="rule'+(r.enabled?"":" off")+'" data-rule="'+i+'">'+
   '<input type="checkbox" data-r="enabled" '+(r.enabled?"checked":"")+' aria-label="啟用">'+
   '<button type="button" class="rtype rtype-help" data-rule-help="'+esc(r.type)+'" data-rule-index="'+i+'" title="點看使用說明" aria-label="'+esc(RULE_LABELS[r.type])+'使用說明">'+esc(RULE_LABELS[r.type])+'</button>'+
   (needFind?'<input class="rfind" data-r="find" value="'+esc(r.find)+'" placeholder="'+(r.type==="padnum"?"補零位數":r.type==="prefix"?"前綴":r.type==="suffix"?"後綴":"尋找")+'" aria-label="尋找">':"")+
   (needRep?'<input class="rreplace" data-r="replace" value="'+esc(r.replace)+'" placeholder="取代為" aria-label="取代為">':"")+
   '<button type="button" data-act="up" title="上移">↑</button>'+
   '<button type="button" data-act="down" title="下移">↓</button>'+
   '<button type="button" data-act="copy" title="複製">複製</button>'+
   '<button type="button" data-act="del" title="刪除">刪除</button></div>';
 }).join("")||'<p class="muted">尚無規則，從下方新增。</p>';
 document.querySelectorAll("[data-rule]").forEach(function(el){
  var i=+el.dataset.rule;
  el.querySelectorAll("[data-r]").forEach(function(inp){
   inp.addEventListener("input",function(){
    state.rules[i][inp.dataset.r]=inp.type==="checkbox"?inp.checked:inp.value;
    save();renderPreview();renderRuleError();
    if(inp.dataset.r==="enabled")renderRules();
   });
  });
  el.querySelectorAll("[data-rule-help]").forEach(function(btn){
   btn.addEventListener("click",function(){showRuleHelp(btn.dataset.ruleHelp,+btn.dataset.ruleIndex);});
  });
  el.querySelectorAll("[data-act]").forEach(function(btn){
   btn.addEventListener("click",function(){
    var a=btn.dataset.act;
    if(a==="up"&&i>0){var t=state.rules[i-1];state.rules[i-1]=state.rules[i];state.rules[i]=t;}
    if(a==="down"&&i<state.rules.length-1){var t2=state.rules[i+1];state.rules[i+1]=state.rules[i];state.rules[i]=t2;}
    if(a==="copy")state.rules.splice(i+1,0,JSON.parse(JSON.stringify(state.rules[i])));
    if(a==="del")state.rules.splice(i,1);
    save();renderRules();renderPreview();renderRuleError();
   });
  });
 });
}
function renderRuleError(){
 var el=$("ruleError");if(!el)return;
 var errs=[];
 state.rules.forEach(function(r){
  if(r.enabled&&r.type==="regex"&&r.find){
   try{new RegExp(r.find,"g");}catch(e){errs.push("正規表達式錯誤："+e.message);}
  }
 });
 el.textContent=errs.join("；");
}
function renderTemplates(){
 var all=BUILTIN_TEMPLATES.concat(state.savedTemplates);
 $("templateSelect").innerHTML=all.map(function(t,i){return '<option value="'+i+'">'+esc(t.name)+"</option>";}).join("");
 var cur=all.findIndex(function(t){return t.text===$("templateText").value;});
 if(cur>=0)$("templateSelect").value=String(cur);
 renderSavedTemplates();
}
function renderSavedTemplates(){
 var list=$("savedTemplateList");if(!list)return;
 list.innerHTML=state.savedTemplates.map(function(t,i){
  return '<div class="saved-template" data-saved-template="'+i+'">'+
   '<input data-tpl-name="'+i+'" value="'+esc(t.name)+'" aria-label="常用模板名稱" title="'+esc(t.text)+'">'+
   '<button type="button" data-tpl-apply="'+i+'">套用</button>'+
   '<button type="button" data-tpl-del="'+i+'">刪除</button></div>';
 }).join("");
 list.querySelectorAll("[data-tpl-name]").forEach(function(inp){
  inp.addEventListener("input",function(){
   var i=+inp.dataset.tplName;
   state.savedTemplates[i].name=inp.value;
   save();
   var opt=$("templateSelect").options[BUILTIN_TEMPLATES.length+i];
   if(opt)opt.textContent=inp.value;
  });
  inp.addEventListener("change",function(){
   var i=+inp.dataset.tplName;
   if(!inp.value.trim()){state.savedTemplates[i].name="常用模板"+(i+1);save();renderTemplates();}
  });
 });
 list.querySelectorAll("[data-tpl-apply]").forEach(function(btn){
  btn.addEventListener("click",function(){
   var i=+btn.dataset.tplApply;
   $("templateText").value=state.savedTemplates[i].text;
   $("templateSelect").value=String(BUILTIN_TEMPLATES.length+i);
   save();renderPreview();
  });
 });
 list.querySelectorAll("[data-tpl-del]").forEach(function(btn){
  btn.addEventListener("click",async function(){
   var i=+btn.dataset.tplDel;
   var ok=await askConfirm("刪除常用模板","確定刪除常用模板「"+state.savedTemplates[i].name+"」嗎？");
   if(!ok)return;
   state.savedTemplates.splice(i,1);
   save();renderTemplates();
   $("appStatus").textContent="已刪除常用模板。";
  });
 });
}
function makeRows(n){
 var old=state.rows;state.rows=[];
 for(var i=0;i<n;i++)state.rows.push(old[i]||{seats:seatForRow(i)});
}
var lastSaveOk=true;
function save(){
 try{localStorage.setItem(LS_KEY,JSON.stringify({
  teacher:$("teacher").value,activity:$("activity").value,
  classes:state.classes,currentClass:state.currentClass,template:$("templateText").value,
  savedTemplates:state.savedTemplates,rules:state.rules,rows:state.rows,rowCount:$("rowCount").value,
  undoNames:state.undoNames||(state.undoLog?state.undoLog.map(function(x){return{oldName:x.oldName,newName:x.newName};}):null),
  undoAt:state.undoAt||null
 }));lastSaveOk=true;return true;}
 catch(e){
  if(lastSaveOk){lastSaveOk=false;
   var el=$("appStatus");if(el)el.textContent="警告：本機設定保存失敗（瀏覽器儲存空間可能已滿），關閉後設定可能不見。";}
  return false;}
}
function cleanupExpiredUndo(now){
 now=now||Date.now();
 if(state.undoAt&&now-state.undoAt>UNDO_KEEP_MS){
  state.undoNames=null;state.undoAt=null;state.undoMissing=[];
  if(state.undoLog)state.undoLog=null;
  save();return true;
 }
 return false;
}
function load(){
 try{var d=JSON.parse(localStorage.getItem(LS_KEY)||"null");
  if(!d||typeof d!=="object"||Array.isArray(d))return false;
  function str(v){return typeof v==="string"?v:"";}
  $("teacher").value=str(d.teacher);
  $("activity").value=str(d.activity);
  var classes=Array.isArray(d.classes)?d.classes.filter(function(c){
   return c&&typeof c.code==="string"&&c.code&&typeof c.names==="string";}):[];
  if(classes.length){state.classes=classes;
   state.currentClass=classes.some(function(c){return c.code===d.currentClass;})?d.currentClass:classes[0].code;}
  else if(typeof d.classCode==="string"||typeof d.names==="string"){
   state.classes=[{code:str(d.classCode)||"505",names:str(d.names)}];state.currentClass=state.classes[0].code;}
  state.editClass=state.currentClass;
  function stripPrefixVar(t){return String(t).split("{前置}").join("");}
  $("templateText").value=stripPrefixVar(str(d.template))||BUILTIN_TEMPLATES[0].text;
  state.savedTemplates=(Array.isArray(d.savedTemplates)?d.savedTemplates:[])
   .filter(function(t){return t&&typeof t.name==="string"&&typeof t.text==="string";})
   .map(function(t){var nm=t.name==="完整版"?"作品成果":t.name==="前置+姓名"?"姓名":t.name==="前置+座號姓名"?"座號姓名":t.name;
    return{name:nm,text:stripPrefixVar(t.text)};});
  state.rules=(Array.isArray(d.rules)?d.rules:[])
   .filter(function(r){return r&&RULE_LABELS[r.type];})
   .map(function(r){return{name:str(r.name)||RULE_LABELS[r.type],type:r.type,
    find:stripPrefixVar(str(r.find)),replace:stripPrefixVar(str(r.replace)),enabled:r.enabled!==false};});
  state.rows=(Array.isArray(d.rows)?d.rows:[])
   .filter(function(r){return r&&typeof r==="object";})
   .map(function(r){return{seats:typeof r.seats==="string"?r.seats:""};});
  var rc=parseInt(d.rowCount,10);
  $("rowCount").value=(rc>=1&&rc<=999)?rc:30;
  state.undoNames=Array.isArray(d.undoNames)?d.undoNames.filter(function(x){
   return x&&typeof x.oldName==="string"&&typeof x.newName==="string";}):null;
  if(state.undoNames&&!state.undoNames.length)state.undoNames=null;
  state.undoAt=typeof d.undoAt==="number"?d.undoAt:null;
  return true;}catch(e){return false;}
}
function askConfirm(title,text){
 return new Promise(function(resolve){
  $("confirmTitle").textContent=title;$("confirmText").textContent=text;
  var dlg=$("confirmDialog");
  function done(v){$("confirmOkBtn").onclick=null;$("confirmCancelBtn").onclick=null;dlg.close();resolve(v);}
  $("confirmOkBtn").onclick=function(){done(true);};
  $("confirmCancelBtn").onclick=function(){done(false);};
  dlg.showModal();
 });
}
function undoItems(){
 if(state.undoLog)return state.undoLog.map(function(x){return{oldName:x.oldName,newName:x.newName};});
 return state.undoNames||[];
}
async function writeUndoRecord(items){
 if(!state.dirHandle||typeof state.dirHandle.getFileHandle!=="function")return false;
 items=items||undoItems();if(!items.length)return false;
 try{
  var fh=await state.dirHandle.getFileHandle(UNDO_RECORD_FILE,{create:true});
  var w=await fh.createWritable();
  await w.write(JSON.stringify({app:"RenameStudio",version:1,
   renamedAt:new Date(state.undoAt||Date.now()).toISOString(),items:items},null,2));
  await w.close();return true;
 }catch(e){return false;}
}
// 回傳 {status:"none"|"ok"|"foreign", items, renamedAt};foreign=同名檔不是本程式紀錄
async function readUndoRecordFull(){
 if(!state.dirHandle||typeof state.dirHandle.getFileHandle!=="function")return{status:"none"};
 var fh;
 try{fh=await state.dirHandle.getFileHandle(UNDO_RECORD_FILE);}
 catch(e){return{status:"none"};}
 try{
  var file=await fh.getFile();
  var d=JSON.parse(await file.text());
  var items=Array.isArray(d)?d:(d&&d.app==="RenameStudio"?d.items:null);
  if(!Array.isArray(items))return{status:"foreign"};
  items=items.filter(function(x){return x&&typeof x.oldName==="string"&&typeof x.newName==="string";});
  if(!items.length)return{status:"foreign"};
  return{status:"ok",items:items,renamedAt:d.renamedAt?Date.parse(d.renamedAt)||null:null};
 }catch(e){return{status:"foreign"};}
}
async function readUndoRecord(){
 var r=await readUndoRecordFull();
 return r.status==="ok"?{items:r.items,renamedAt:r.renamedAt}:null;
}
async function deleteUndoRecord(){
 if(!state.dirHandle||typeof state.dirHandle.removeEntry!=="function")return false;
 try{await state.dirHandle.removeEntry(UNDO_RECORD_FILE);return true;}catch(e){return false;}
}
var SYSTEM_FILES={"desktop.ini":1,"thumbs.db":1,".ds_store":1};
async function pickFolder(){
 if(state.running)return;
 if(typeof window.showDirectoryPicker!=="function"||isMobileDevice)return;
 try{
  var handle=await window.showDirectoryPicker({mode:"readwrite"});
  state.dirHandle=handle;state.files=[];state.otherNames=[];
  var skipped=0;
  for await(var entry of handle.values()){
   if(entry.kind==="file"&&entry.name!==UNDO_RECORD_FILE&&
      !SYSTEM_FILES[nameKey(entry.name)]&&entry.name.charAt(0)!==".")
    state.files.push({name:entry.name,handle:entry});
   else{
    // 子資料夾/隱藏系統檔/紀錄檔不進清單占座號,但名稱納入撞名檢查
    if(entry.name!==UNDO_RECORD_FILE)state.otherNames.push(entry.name);
    if(entry.kind==="file"&&entry.name!==UNDO_RECORD_FILE)skipped++;
   }
  }
  state.files.sort(function(a,b){return a.name.localeCompare(b.name,"zh-Hant",{numeric:true});});
  if(state.files.length>state.rows.length){$("rowCount").value=state.files.length;makeRows(state.files.length);}
  $("folderInfo").textContent="「"+handle.name+"」"+state.files.length+" 個檔案";$("folderInfo").title="資料夾「"+handle.name+"」共 "+state.files.length+" 個檔案，依檔名排序對應清單列";
  // 換資料夾先清掉上一批還原對照,避免拿別的資料夾紀錄配同名檔案
  state.undoLog=null;state.undoNames=null;state.undoMissing=[];state.undoAt=null;
  var rec=await readUndoRecordFull();
  var notes=[];
  if(skipped)notes.push("已略過 "+skipped+" 個隱藏/系統檔");
  if(rec.status==="foreign")
   notes.push("資料夾裡的「"+UNDO_RECORD_FILE+"」不是本程式的還原紀錄，無法用它還原");
  else if(rec.status==="ok"){
   state.undoNames=rec.items;if(rec.renamedAt)state.undoAt=rec.renamedAt;
   var log=[],missing=[];
   rec.items.forEach(function(x){
    var f=state.files.find(function(y){return y.name===x.newName;});
    if(f)log.push({file:f,oldName:x.oldName,newName:x.newName});else missing.push(x);
   });
   state.undoLog=log.length?log:null;
   state.undoMissing=missing;
   if(missing.length)notes.push("還原紀錄有 "+missing.length+" 個檔案找不到（"+
    missing.map(function(x){return x.newName;}).join("、")+"），其餘 "+log.length+" 個可還原");
  }
  if(notes.length)$("appStatus").textContent=notes.join("；")+"。";
  save();renderPreview();
 }catch(e){if(e&&e.name!=="AbortError")$("appStatus").textContent="選資料夾失敗："+e.message;}
}
async function targetExists(name){
 if(!state.dirHandle||typeof state.dirHandle.getFileHandle!=="function")return false;
 try{await state.dirHandle.getFileHandle(name);return true;}catch(e){return false;}
}
async function copyToNew(fileObj,name){
 if(await targetExists(name))throw new Error("目標檔案已存在："+name);
 var f=await fileObj.handle.getFile();
 var nh=await state.dirHandle.getFileHandle(name,{create:true});
 var w=await nh.createWritable();await w.write(f);await w.close();
 return nh;
}
async function renameOne(file,newName){
 var oldName=file.name;
 if(oldName===newName)return;
 // 目標已被別的檔案占用就停,絕不覆寫(只改自己大小寫除外)
 if(nameKey(newName)!==nameKey(oldName)&&await targetExists(newName))
  throw new Error("目標檔案已存在："+newName);
 if(file.handle.move){await file.handle.move(newName);file.name=newName;return;}
 // copy 備援:先複製到暫存名、刪原檔、再複製到新名,避免截斷既有檔/大小寫撞名
 var tmp=".__RenameStudio_tmp_"+Date.now()+"_"+Math.floor(Math.random()*1e6);
 var tmpHandle=await copyToNew(file,tmp);
 try{
  await state.dirHandle.removeEntry(oldName);
  var nh=await copyToNew({handle:tmpHandle},newName);
  await state.dirHandle.removeEntry(tmp);
  file.handle=nh;file.name=newName;
 }catch(e){
  throw new Error(e.message+"（原檔內容保留在暫存檔 "+tmp+"，請勿刪除）");
 }
}
async function doRename(){
 var computed=computeRows().filter(function(c){return c.file&&!c.problems.length&&c.newName!==c.file.name;});
 if(!computed.length)return;
 // 連續更名:合併對照鏈回最初原名(A→B→C 還原直接回 A),不覆寫上一批紀錄
 var prevItems=undoItems();
 var prevByNew={};prevItems.forEach(function(x){prevByNew[nameKey(x.newName)]=x;});
 var touched={};
 var mergedItems=computed.map(function(c){
  touched[nameKey(c.file.name)]=true;
  var prev=prevByNew[nameKey(c.file.name)];
  return{oldName:prev?prev.oldName:c.file.name,newName:c.newName};
 }).filter(function(x){return nameKey(x.oldName)!==nameKey(x.newName);});
 prevItems.forEach(function(x){
  if(!touched[nameKey(x.newName)])mergedItems.push(x);});
 var confirmText="將更名 "+computed.length+" 個檔案（本機作業，可復原）。"+
  (prevItems.length?"\n已有上一批還原紀錄，將合併對照，還原可回到最初原名。":"")+
  "\n確定嗎？";
 var ok=await askConfirm("確認更名",confirmText);
 if(!ok)return;
 // 資料夾裡同名檔若不是本程式紀錄,寫 journal 前先警告會覆寫它
 var existingRec=await readUndoRecordFull();
 if(existingRec.status==="foreign"){
  var okForeign=await askConfirm("還原紀錄檔名被占用",
   "資料夾裡已有「"+UNDO_RECORD_FILE+"」，但它不是本程式的還原紀錄。\n繼續更名會覆寫這個檔案，確定嗎？");
  if(!okForeign)return;
 }
 state.running=true;renderPreview();
 // journal:動手前先寫完整對照,途中關分頁/當掉也留有紀錄
 state.undoAt=Date.now();
 var journalOk=mergedItems.length?await writeUndoRecord(mergedItems):true;
 if(!journalOk){
  var okNoJournal=await askConfirm("還原紀錄寫入失敗",
   "還原紀錄無法寫入資料夾，繼續更名後可能無法還原。\n仍要繼續嗎？");
  if(!okNoJournal){state.running=false;renderPreview();return;}
 }
 var done=[];
 try{
  for(var i=0;i<computed.length;i++){
   var c=computed[i],old=c.file.name;
   await renameOne(c.file,c.newName);
   done.push(c);
  }
  state.undoNames=mergedItems.length?mergedItems:null;
  state.undoMissing=[];
  state.undoLog=mergedItems.map(function(x){
   var f=state.files.find(function(y){return y.name===x.newName;});
   return f?{file:f,oldName:x.oldName,newName:x.newName}:null;}).filter(Boolean);
  if(!state.undoLog.length)state.undoLog=null;
  if(!mergedItems.length)await deleteUndoRecord();
  $("appStatus").textContent="已更名 "+done.length+" 個檔案。"+
   (journalOk?"還原紀錄已存入資料夾。":"警告：還原紀錄寫入失敗，請勿關閉程式，還原只能靠本頁面。");
 }catch(e){
  // 中斷:紀錄改成實際狀態(已完成的用合併對照,未動的保留上一批對照)
  var doneKeys={};done.forEach(function(c){doneKeys[nameKey(c.newName)]=true;});
  var actualItems=mergedItems.filter(function(x){
   return doneKeys[nameKey(x.newName)]||prevItems.some(function(p){
    return nameKey(p.newName)===nameKey(x.newName)&&nameKey(p.oldName)===nameKey(x.oldName);});
  });
  state.undoNames=actualItems.length?actualItems:null;
  state.undoLog=actualItems.map(function(x){
   var f=state.files.find(function(y){return y.name===x.newName;});
   return f?{file:f,oldName:x.oldName,newName:x.newName}:null;}).filter(Boolean);
  if(!state.undoLog.length)state.undoLog=null;
  var wrote=actualItems.length?await writeUndoRecord(actualItems):false;
  $("appStatus").textContent="更名中斷（已完成 "+done.length+" 個，可復原）："+e.message+
   (actualItems.length&&!wrote?" 警告：還原紀錄更新失敗。":"");
 }
 state.running=false;save();renderPreview();
}
async function doUndo(){
 if(!state.undoLog)return;
 var inLog={};state.undoLog.forEach(function(x){inLog[nameKey(x.newName)]=true;});
 var conflicts=state.undoLog.filter(function(x){
  return state.files.concat((state.otherNames||[]).map(function(n){return{name:n};}))
   .some(function(f){return nameKey(f.name)===nameKey(x.oldName)&&!inLog[nameKey(f.name)];});});
 var lines=state.undoLog.map(function(x){return x.newName+" -> "+x.oldName;}).join("\n");
 if(conflicts.length){
  await askConfirm("無法還原","以下原檔名已被其他檔案占用，請先處理：\n"+
   conflicts.map(function(x){return x.oldName;}).join("\n"));
  return;
 }
 var missing=state.undoMissing||[];
 var ok=await askConfirm("還原預覽（目前檔名 -> 原檔名）",lines+
  (missing.length?"\n\n另有 "+missing.length+" 個檔案找不到（"+
   missing.map(function(x){return x.newName;}).join("、")+"），無法還原，紀錄會保留。":"")+
  "\n\n確定還原 "+state.undoLog.length+" 個檔案嗎？");
 if(!ok)return;
 state.running=true;renderPreview();
 var total=state.undoLog.length,remaining=state.undoLog.slice();
 try{
  while(remaining.length){
   // 先還原目標名沒被其他待還原檔案占用的,避免鏈狀撞名
   var idx=-1;
   for(var i=remaining.length-1;i>=0;i--){
    var occupied=remaining.some(function(x,j){
     return j!==i&&nameKey(x.newName)===nameKey(remaining[i].oldName);});
    if(!occupied){idx=i;break;}
   }
   if(idx<0)throw new Error("檔名互相占用，無法自動還原");
   var item=remaining[idx];
   await renameOne(item.file,item.oldName);
   remaining.splice(idx,1);
  }
  state.undoLog=null;
  if(missing.length){
   state.undoNames=missing;
   var wroteMissing=await writeUndoRecord(missing);
   $("appStatus").textContent="已復原 "+total+" 個檔案；另有 "+missing.length+
    " 個找不到無法還原，紀錄保留。"+(wroteMissing?"":"警告：紀錄更新失敗。");
  }else{
   state.undoNames=null;state.undoAt=null;state.undoMissing=[];
   await deleteUndoRecord();
   $("appStatus").textContent="已復原 "+total+" 個檔案。";
  }
 }catch(e){
  state.undoLog=remaining.length?remaining:null;
  var leftItems=remaining.map(function(x){return{oldName:x.oldName,newName:x.newName};}).concat(missing);
  state.undoNames=leftItems.length?leftItems:null;
  if(!leftItems.length){state.undoAt=null;state.undoMissing=[];}
  var wrote=leftItems.length?await writeUndoRecord(leftItems):false;
  $("appStatus").textContent="復原失敗（尚有 "+remaining.length+" 個未復原）："+e.message+
   (leftItems.length&&!wrote?" 警告：還原紀錄更新失敗。":"");
 }
 state.running=false;save();renderPreview();
}
function download(name,text){
 var a=document.createElement("a");
 a.href=URL.createObjectURL(new Blob([text],{type:"application/json"}));
 a.download=name;document.body.appendChild(a);a.click();a.remove();
 setTimeout(function(){URL.revokeObjectURL(a.href);},1000);
}

function renderClasses(){
 var opts=state.classes.map(function(c){return '<option value="'+esc(c.code)+'">'+esc(c.code)+"</option>";}).join("");
 $("classSelect").innerHTML=opts;$("classSelect").value=state.currentClass;
 $("optClassSelect").innerHTML=opts;$("optClassSelect").value=state.editClass;
 var cur=currentClassObj();
 var count=String(cur.names||"").split(/\r?\n/).filter(function(x){return x.trim();}).length;
 $("classInfo").textContent=count+" 人（「選項」管理班級名單）";
 var edit=state.classes.find(function(c){return c.code===state.editClass;});
 if(edit&&document.activeElement!==$("optNames"))$("optNames").value=edit.names||"";
 $("optInfo").textContent="共 "+state.classes.length+" 個班級；名單修改自動保存。";
 $("deleteClassBtn").disabled=state.classes.length<=1;
}
function init(){
 if(!load()){$("templateText").value=BUILTIN_TEMPLATES[0].text;makeRows(30);}
 cleanupExpiredUndo();
 if(!state.rows.length)makeRows(parseInt($("rowCount").value,10)||30);
 if(isMobileDevice){$("mobileBanner").hidden=false;$("pickFolderBtn").disabled=true;}
 if(!folderPickerSupported&&!isMobileDevice)$("folderInfo").textContent="請用電腦 Chrome／Edge";
 renderClasses();renderTemplates();renderRules();renderPreview();renderRuleError();
 ["teacher","activity","templateText"].forEach(function(id){
  $(id).addEventListener("input",function(){save();renderPreview();if(id==="templateText")renderTemplates();});
 });
 $("teacherFillBtn").addEventListener("click",function(e){
  e.preventDefault();$("teacher").value="指導老師-王小明";save();renderPreview();$("teacher").focus();});
 $("activityFillBtn").addEventListener("click",function(e){
  e.preventDefault();$("activity").value="美勞";save();renderPreview();$("activity").focus();});
 $("templateSelect").addEventListener("change",function(){
  var all=BUILTIN_TEMPLATES.concat(state.savedTemplates);
  $("templateText").value=all[+$("templateSelect").value].text;save();renderPreview();
 });
 $("saveTemplateBtn").addEventListener("click",function(){
  var text=$("templateText").value.trim();if(!text)return;
  var n=state.savedTemplates.length+1;
  while(state.savedTemplates.some(function(t){return t.name==="常用模板"+n;}))n++;
  state.savedTemplates.push({name:"常用模板"+n,text:text});
  save();renderTemplates();$("appStatus").textContent="已存為常用模板。";
 });
 $("addRuleBtn").addEventListener("click",function(){
  var type=$("newRuleType").value;
  state.rules.push({name:RULE_LABELS[type],type:type,find:"",replace:"",enabled:true});
  save();renderRules();renderPreview();renderRuleError();
 });
 $("exportRulesBtn").addEventListener("click",function(){
  download("RenameStudio-規則包.json",JSON.stringify({app:"RenameStudio",version:1,rules:state.rules},null,2));
 });
 $("importRulesFile").addEventListener("change",function(){
  var f=$("importRulesFile").files[0];if(!f)return;
  f.text().then(function(text){
   try{var d=JSON.parse(text);var rules=Array.isArray(d)?d:d.rules;
    if(!Array.isArray(rules))throw new Error("格式不對");
    state.rules=rules.filter(function(r){return r&&RULE_LABELS[r.type];}).map(function(r){
     return{name:r.name||RULE_LABELS[r.type],type:r.type,find:r.find||"",replace:r.replace||"",enabled:r.enabled!==false};});
    save();renderRules();renderPreview();renderRuleError();
    $("appStatus").textContent="已匯入 "+state.rules.length+" 條規則。";
   }catch(e){$("appStatus").textContent="匯入失敗："+e.message;}
  });
 });
 $("applyRowCountBtn").addEventListener("click",function(){
  makeRows(Math.max(1,Math.min(999,parseInt($("rowCount").value,10)||30)));
  save();renderPreview();
 });
 $("classSelect").addEventListener("change",function(){
  state.currentClass=$("classSelect").value;resetSeats();save();renderClasses();renderPreview();
 });
 $("resetSeatsBtn").addEventListener("click",function(){
  resetSeats();save();renderPreview();
  $("appStatus").textContent="已依目前班級名單重置座號，空號已跳過。";
 });
 $("seatHelpBtn").addEventListener("click",showSeatHelp);
 $("optionsBtn").addEventListener("click",function(){state.editClass=state.currentClass;$("renameClassRow").hidden=true;renderClasses();$("optionsDialog").showModal();});
 $("optionsCloseBtn").addEventListener("click",function(){$("optionsDialog").close();renderClasses();renderPreview();});
 $("optClassSelect").addEventListener("change",function(){state.editClass=$("optClassSelect").value;$("renameClassRow").hidden=true;renderClasses();});
 $("renameClassBtn").addEventListener("click",function(){
  $("renameClassRow").hidden=false;
  $("renameClassInput").value=state.editClass;
  $("renameClassInput").focus();$("renameClassInput").select();
 });
 $("renameClassCancelBtn").addEventListener("click",function(){$("renameClassRow").hidden=true;renderClasses();});
 function confirmRenameClass(){
  var oldCode=state.editClass;
  var code=$("renameClassInput").value.trim();
  if(!code){$("optInfo").textContent="請輸入新的班級名稱。";$("renameClassInput").focus();return;}
  if(code===oldCode){$("renameClassRow").hidden=true;renderClasses();return;}
  if(state.classes.some(function(c){return c.code===code;})){
   $("optInfo").textContent="班級 "+code+" 已存在，不能更名。";$("renameClassInput").focus();$("renameClassInput").select();return;}
  var edit=state.classes.find(function(c){return c.code===oldCode;});
  if(!edit)return;
  edit.code=code;
  if(state.currentClass===oldCode)state.currentClass=code;
  state.editClass=code;
  $("renameClassRow").hidden=true;
  save();renderClasses();renderPreview();
  $("optInfo").textContent="已更名為 "+code+"。共 "+state.classes.length+" 個班級；名單修改自動保存。";
 }
 $("renameClassOkBtn").addEventListener("click",confirmRenameClass);
 $("renameClassInput").addEventListener("keydown",function(e){
  if(e.key==="Enter"){e.preventDefault();confirmRenameClass();}
  else if(e.key==="Escape"){$("renameClassRow").hidden=true;renderClasses();}
 });
 $("optNames").addEventListener("input",function(){
  var edit=state.classes.find(function(c){return c.code===state.editClass;});
  if(edit){edit.names=$("optNames").value;save();renderClasses();renderPreview();}
 });
 $("addClassBtn").addEventListener("click",function(){
  var code=$("newClassCode").value.trim();if(!code)return;
  if(state.classes.some(function(c){return c.code===code;})){$("optInfo").textContent="班級 "+code+" 已存在。";return;}
  state.classes.push({code:code,names:""});state.editClass=code;$("newClassCode").value="";
  save();renderClasses();
 });
 $("deleteClassBtn").addEventListener("click",async function(){
  if(state.classes.length<=1)return;
  var code=state.editClass;
  var ok=await askConfirm("刪除班級","確定刪除班級 "+code+" 與其學生名單嗎？");
  if(!ok)return;
  state.classes=state.classes.filter(function(c){return c.code!==code;});
  if(state.currentClass===code){state.currentClass=state.classes[0].code;resetSeats();}
  state.editClass=state.classes[0].code;
  save();renderClasses();renderPreview();
 });
 $("pickFolderBtn").addEventListener("click",pickFolder);
 $("renameBtn").addEventListener("click",doRename);
 $("undoBtn").addEventListener("click",doUndo);
 $("helpBtn").addEventListener("click",function(){$("helpDialog").showModal();});
 $("helpCloseBtn").addEventListener("click",function(){$("helpDialog").close();});
 $("templateHelpBtn").addEventListener("click",function(){showTemplateHelp();});
 $("ruleTitleHelpBtn").addEventListener("click",function(){showTemplateHelp("rules");});
 $("templateHelpCloseBtn").addEventListener("click",function(){$("templateHelpDialog").close();});
 $("ruleHelpCloseBtn").addEventListener("click",function(){$("ruleHelpDialog").close();});
 $("brandHomeBtn").addEventListener("click",function(){window.scrollTo({top:0,behavior:"smooth"});});
}
window.RenameStudio={applyTemplate:applyTemplate,applyRule:applyRule,applyRules:applyRules,applyRulesWithExt:applyRulesWithExt,
 RULE_LABELS:RULE_LABELS,RULE_HELP:RULE_HELP,showRuleHelp:showRuleHelp,TEMPLATE_VARS:TEMPLATE_VARS,expandVars:expandVars,showTemplateHelp:showTemplateHelp,
 computeRows:computeRows,occupiedSeats:occupiedSeats,resetSeats:resetSeats,showSeatHelp:showSeatHelp,state:state,renderClasses:renderClasses,BUILTIN_TEMPLATES:BUILTIN_TEMPLATES,isMobileDevice:isMobileDevice,
 pickFolder:pickFolder,writeUndoRecord:writeUndoRecord,readUndoRecord:readUndoRecord,
 renameOne:renameOne,renderPreview:renderPreview,parseSeats:parseSeats,doRename:doRename,doUndo:doUndo,
 cleanupExpiredUndo:cleanupExpiredUndo,UNDO_RECORD_FILE:UNDO_RECORD_FILE};
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init);else init();
