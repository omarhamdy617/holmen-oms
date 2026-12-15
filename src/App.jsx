import { useState, useEffect, useCallback, createContext, useContext } from "react";

// ─── SUPABASE ────────────────────────────────────────────────────────────────
const SUPABASE_URL = "https://asyoohmjfwcfzrydxykb.supabase.co";
const SUPABASE_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImFzeW9vaG1qZndjZnpyeWR4eWtiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODEyODA2NjAsImV4cCI6MjA5Njg1NjY2MH0.FOAZKbRGaYQpbCsYizpcNRCjfkPFp-WlljTnn2EZ7Qg";

// ─── PUSH NOTIFICATIONS via Service Worker ──────────────────────────────────
async function registerSW(){
  if(!("serviceWorker" in navigator)) return;
  try{
    const reg = await navigator.serviceWorker.register("/sw.js");
    console.log("SW registered:", reg.scope);
    return reg;
  }catch(e){ console.log("SW error:", e); }
}

async function requestNotifPermission(){
  if(!("Notification" in window)) return false;
  if(Notification.permission==="granted") return true;
  const perm = await Notification.requestPermission();
  return perm==="granted";
}

async function sendPushNotification(title, body){
  if(!("Notification" in window)) return;
  if(Notification.permission!=="granted") return;
  try{
    // Try via Service Worker first (works in background)
    if("serviceWorker" in navigator){
      const reg = await navigator.serviceWorker.ready;
      await reg.showNotification(title, {
        body,
        icon:"/icon-192.png",
        dir:"rtl",
        lang:"ar",
        vibrate:[200,100,200],
        tag:"holmen-"+Date.now(),
        renotify:true,
      });
    } else {
      new Notification(title, { body, icon:"/icon-192.png", dir:"rtl" });
    }
  }catch(e){
    // Fallback
    try{ new Notification(title, { body, icon:"/icon-192.png", dir:"rtl" }); }catch{}
  }
}

async function sb(path, method="GET", body=null){
  const opts = {
    method,
    headers: {
      "Content-Type": "application/json",
      "apikey": SUPABASE_KEY,
      "Authorization": "Bearer " + SUPABASE_KEY,
      "Prefer": method==="POST" ? "return=representation" : method==="PATCH" ? "return=representation" : method==="DELETE" ? "return=minimal" : "",
    }
  };
  if(body) opts.body = JSON.stringify(body);
  const r = await fetch(SUPABASE_URL + "/rest/v1/" + path, opts);
  if(!r.ok){ const t=await r.text(); throw new Error(t); }
  if(!r.ok){ const t=await r.text(); throw new Error(t); }
  if(r.status===204||method==="DELETE"){ return []; }
  const txt = await r.text();
  return txt ? JSON.parse(txt) : [];
}

// Fetch ALL orders in pages (Supabase caps one request at 1000 rows), newest first by numeric timestamp
async function fetchAllOrders(){
  const PAGE=1000;
  let all=[],offset=0;
  while(true){
    const rows=await sb("orders?select=*&order=_created_ts.desc,id.desc&limit="+PAGE+"&offset="+offset);
    all=all.concat(rows);
    if(rows.length<PAGE) break;
    offset+=PAGE;
    if(offset>200000) break;
  }
  return all;
}

// Light sync: newest N orders only (full refresh happens less often)
const RECENT_ORDERS_LIMIT=300;
async function fetchRecentOrders(){
  return sb("orders?select=*&order=_created_ts.desc,id.desc&limit="+RECENT_ORDERS_LIMIT);
}
// Merge the recent window into the current list: replace/add what came back, drop window orders deleted elsewhere, keep older ones untouched
function mergeRecentOrders(prevOrders,recent,windowIsEverything){
  if(windowIsEverything) return recent;
  const ids=new Set(recent.map(o=>o.id));
  const oldestTs=recent.reduce((m,o)=>Math.min(m,o._createdTs||0),Infinity);
  const kept=prevOrders.filter(o=>!ids.has(o.id)&&(o._createdTs||0)<oldestTs);
  return [...recent,...kept].sort((a,b)=>(b._createdTs||0)-(a._createdTs||0));
}

// Map DB row → app order
function dbToOrder(row, usersArr){
  return {
    id: row.id,
    customerName: row.customer_name,
    phone: row.phone,
    governorate: row.governorate||"",
    address: row.address,
    notes: row.notes||"",
    items: row.items||[],
    status: row.status,
    salesId: row.sales_id,
    confirmedBy: row.confirmed_by,
    confirmedAt: row.confirmed_at||"",
    shippedBy: row.shipped_by,
    shippingCompany: row.shipping_company||"",
    shippedAt: row.shipped_at||"",
    deliveredAt: row.delivered_at||"",
    rejectReason: row.reject_reason||"",
    rejectNote: row.reject_note||"",
    rejectedAt: row.rejected_at||"",
    commission: parseFloat(row.commission)||0,
    commPaid: row.comm_paid||false,
    commSettings: row.comm_settings||{type:"percent",value:3},
    internalNotes: row.internal_notes||[],
    auditLog: row.audit_log||[],
    createdAt: row.created_at||"",
    lastActionAt: row.last_action_at||0,
    _createdTs: row._created_ts||0,
    source: row.source||"phone",
    orderType: row.order_type||"delivery",
    cancelReason: row.cancel_reason||"",
    prepaid: parseFloat(row.prepaid)||0,
    financeCompany: row.finance_company||"",
    financeAmount: parseFloat(row.finance_amount)||0,
    financeRate: parseFloat(row.finance_rate)||0,
    shippingCost: parseFloat(row.shipping_cost)||0,
    returnFee: parseFloat(row.return_fee)||0,
    closedTs: parseInt(row.closed_ts)||0,
    warehouseId: row.warehouse_id||1,
  };
}

// Map app order → DB row
function orderToDb(order){
  return {
    id: order.id,
    customer_name: order.customerName,
    phone: order.phone,
    governorate: order.governorate||"",
    address: order.address,
    notes: order.notes||"",
    items: order.items||[],
    status: order.status,
    sales_id: order.salesId||null,
    confirmed_by: order.confirmedBy||null,
    confirmed_at: order.confirmedAt||"",
    shipped_by: order.shippedBy||null,
    shipping_company: order.shippingCompany||"",
    shipped_at: order.shippedAt||"",
    delivered_at: order.deliveredAt||"",
    reject_reason: order.rejectReason||"",
    reject_note: order.rejectNote||"",
    rejected_at: order.rejectedAt||"",
    commission: order.commission||0,
    comm_paid: order.commPaid||false,
    comm_settings: order.commSettings||{type:"percent",value:3},
    internal_notes: order.internalNotes||[],
    audit_log: order.auditLog||[],
    created_at: order.createdAt||"",
    last_action_at: order.lastActionAt||0,
    _created_ts: order._createdTs||0,
    source: order.source||"phone",
    order_type: order.orderType||"delivery",
    cancel_reason: order.cancelReason||"",
    prepaid: order.prepaid||0,
    finance_company: order.financeCompany||"",
    finance_amount: order.financeAmount||0,
    finance_rate: order.financeRate||0,
    shipping_cost: order.shippingCost||0,
    return_fee: order.returnFee||0,
    closed_ts: order.closedTs||0,
    warehouse_id: order.warehouseId||1,
  };
}

const INITIAL_USERS = [
  { id:1, name:"أحمد سالم",   username:"ahmed",   password:"1234",  roles:["sales"] },
  { id:2, name:"محمد علي",    username:"mohamed", password:"1234",  roles:["sales"] },
  { id:3, name:"سارة خالد",  username:"sara",    password:"1234",  roles:["supervisor"] },
  { id:4, name:"كريم حسن",   username:"karim",   password:"1234",  roles:["shipping"] },
  { id:5, name:"عمر — أدمن", username:"admin",   password:"admin", roles:["admin"] },
];
const INITIAL_SHIPPING = [
  { id:1, type:"company",  name:"بريد مصر",            phone:"" },
  { id:2, type:"company",  name:"Aramex",               phone:"" },
  { id:3, type:"company",  name:"J&T Express",          phone:"" },
  { id:4, type:"company",  name:"DHL",                  phone:"" },
  { id:5, type:"delegate", name:"محمد — مندوب داخلي",  phone:"01012345678" },
  { id:6, type:"delegate", name:"علي — مندوب داخلي",   phone:"01087654321" },
  { id:7, type:"other",    name:"استلام من الفرع",       phone:"" },
];
const INITIAL_PRODUCTS = [
  "مضخة سطحية 1HP","مضخة سطحية 1.5HP","مضخة سطحية 2HP",
  "غواطس عادية 0.5HP","غواطس عادية 1HP","غواطس أعماق 2HP",
  "غواطس ستانلس ستيل","غواطس Cast Iron","مضخة صرف صحي WQAS"
];
const EGYPT_GOVS = [
  "القاهرة","الجيزة","الإسكندرية","الدقهلية","البحيرة","الشرقية","المنوفية",
  "الغربية","كفر الشيخ","دمياط","بورسعيد","الإسماعيلية","السويس","شمال سيناء",
  "جنوب سيناء","الفيوم","بني سويف","المنيا","أسيوط","سوهاج","قنا","الأقصر",
  "أسوان","البحر الأحمر","الوادي الجديد","مطروح"
];
const REJECTION_REASONS = ["العميل غير متواجد","العميل رفض الاستلام","المنتج تالف أثناء الشحن","خطأ في الطلب","سعر مختلف عن المتفق عليه","أخرى"];
const ALL_ROLES = [
  {value:"sales",      label:"مبيعات",  color:"#3b82f6", bg:"#dbeafe"},
  {value:"supervisor", label:"مشرف",    color:"#f59e0b", bg:"#fef3c7"},
  {value:"shipping",   label:"شحن",     color:"#8b5cf6", bg:"#ede9fe"},
  {value:"admin",      label:"أدمن",    color:"#ef4444", bg:"#fee2e2"},
];
const ROLE_DESC = {
  sales:"يسجل طلبات جديدة ويتابع طلباته",
  supervisor:"يؤكد الطلبات المعلقة",
  shipping:"يشحن ويسجل الاستلام أو الرفض",
  admin:"وصول كامل + تعديل أي أوردر + الإعدادات",
};
const STATUS_MAP = {
  pending:   {label:"في الانتظار",color:"#f59e0b",bg:"#fef3c7"},
  confirmed: {label:"مؤكد",       color:"#3b82f6",bg:"#dbeafe"},
  shipped:   {label:"تم الشحن",   color:"#8b5cf6",bg:"#ede9fe"},
  delivered: {label:"مُسلَّم",    color:"#10b981",bg:"#d1fae5"},
  rejected:  {label:"مرتجع",      color:"#ef4444",bg:"#fee2e2"},
  cancelled: {label:"ملغي",       color:"#6b7280",bg:"#f3f4f6"},
};

function genId(){return "HLM-"+Date.now().toString().slice(-6);}
function today(){return new Date().toLocaleDateString("ar-EG");}
function now(){return today()+" "+new Date().toLocaleTimeString("ar-EG",{hour:"2-digit",minute:"2-digit"});}
function hasRole(u,r){return u.roles?.includes(r)||u.roles?.includes("admin");}
function roleColor(roles=[]){const r=ALL_ROLES.find(x=>roles.includes(x.value));return r?r.color:"#64748b";}
function calcTotal(items){return items?.reduce((s,i)=>s+(parseFloat(i.price)||0)*(parseInt(i.qty)||1),0)||0;}
function calcComm(total,cs){if(!cs)return total*0.03;return cs.type==="fixed"?cs.value:total*(cs.value/100);}

function buildWAMessage(order,type,delegatePhone=""){
  const total=calcTotal(order.items).toLocaleString();
  const items=order.items?.map(i=>`• ${i.name} × ${i.qty}`).join("\n")||"";
  if(type==="confirmed") return `السلام عليكم ${order.customerName} 👋\n\n✅ تم تأكيد طلبك بنجاح!\n\n📋 رقم الطلب: ${order.id}\n📦 المنتجات:\n${items}\n💰 الإجمالي: ${total} ج.م\n\nسيتم التواصل معك قريباً لترتيب الشحن.\nهولمن — تكنولوجيا ألمانية 🇩🇪\nwww.holmenpump.com`;
  if(type==="shipped"){
    const shLine=delegatePhone?`📞 رقم المندوب: ${delegatePhone}`:`🚚 شركة الشحن: ${order.shippingCompany||"—"}`;
    return `السلام عليكم ${order.customerName} 👋\n\n🚚 طلبك في الطريق إليك!\n\n📋 رقم الطلب: ${order.id}\n📦 المنتجات:\n${items}\n${shLine}\n💰 الإجمالي: ${total} ج.م\n\nيرجى الاستعداد للاستلام.\nهولمن — ضمان 5 سنين ✅\nwww.holmenpump.com`;
  }
  return "";
}
function openWhatsApp(phone,message){
  const digits=phone?.replace(/\D/g,"")||"";
  const intl=digits.startsWith("0")?"2"+digits:digits;
  window.open(`https://wa.me/${intl}?text=${encodeURIComponent(message)}`,"_blank");
}

function printInvoice(order,users){
  const su=users.find(u=>u.id===order.salesId);
  const total=calcTotal(order.items);
  const stLabels={pending:"في الانتظار",confirmed:"مؤكد",shipped:"تم الشحن",delivered:"مُسلَّم",rejected:"مرتجع"};
  const stColors={pending:"#f59e0b",confirmed:"#3b82f6",shipped:"#8b5cf6",delivered:"#10b981",rejected:"#ef4444"};
  const rows=(order.items||[]).map((item,i)=>{
    const p=parseFloat(item.price)||0,q=parseInt(item.qty)||1;
    return `<tr style="background:${i%2===0?"#f8fafc":"#fff"}"><td style="padding:10px 14px;font-size:13px;border-bottom:1px solid #f1f5f9">${item.name||"-"}</td><td style="padding:10px 14px;text-align:center;font-size:13px;color:#64748b;border-bottom:1px solid #f1f5f9">${q}</td><td style="padding:10px 14px;text-align:center;font-size:13px;color:#64748b;border-bottom:1px solid #f1f5f9">${p.toLocaleString()} ج.م</td><td style="padding:10px 14px;text-align:left;font-size:13px;font-weight:700;color:#0f2744;border-bottom:1px solid #f1f5f9">${(p*q).toLocaleString()} ج.م</td></tr>`;
  }).join("");
  const html=`<!DOCTYPE html><html dir="rtl" lang="ar"><head><meta charset="UTF-8"/><title>فاتورة ${order.id}</title><style>*{box-sizing:border-box;margin:0;padding:0}body{font-family:'Segoe UI',Tahoma,Arial,sans-serif;background:#f8fafc;padding:24px}.page{background:#fff;max-width:700px;margin:0 auto;border-radius:12px;box-shadow:0 4px 24px rgba(0,0,0,.1);overflow:hidden}.hdr{background:#0f2744;padding:24px 28px;display:flex;justify-content:space-between;align-items:center}.logo{font-size:26px;font-weight:800;color:#fff}.logo-sub{font-size:11px;color:#94a3b8;margin-top:2px}.hdr-r{text-align:left;font-size:12px;color:#94a3b8}.hdr-r b{color:#fff;font-size:13px;display:block}.body{padding:28px}.top{display:flex;justify-content:space-between;margin-bottom:24px}.title{font-size:24px;font-weight:700;color:#0f2744}.badge{display:inline-block;padding:3px 12px;border-radius:16px;font-size:11px;font-weight:700;color:#fff;margin-top:6px;background:${stColors[order.status]||"#64748b"}}.meta{text-align:left;font-size:12px;color:#64748b;line-height:1.8}.meta b{color:#1e293b}.sec{font-size:10px;font-weight:700;color:#94a3b8;letter-spacing:1px;margin-bottom:8px;margin-top:20px}.info{background:#f8fafc;border-radius:8px;padding:16px;display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:16px}.il{font-size:10px;color:#94a3b8;margin-bottom:2px}.iv{font-size:13px;color:#1e293b;font-weight:500}table{width:100%;border-collapse:collapse}th{background:#0f2744;color:#fff;padding:9px 14px;font-size:11px;text-align:right}th:last-child{text-align:left}.tot{background:#f0fdf4;padding:12px 16px;display:flex;justify-content:space-between;border-top:2px solid #0f2744}.tl{font-size:14px;font-weight:700;color:#15803d}.tv{font-size:18px;font-weight:800;color:#15803d}.comm{background:#fefce8;padding:9px 16px;display:flex;justify-content:space-between;border-top:1px solid #fef08a;font-size:12px;color:#92400e}.ftr{background:#0f2744;padding:14px;text-align:center;color:#94a3b8;font-size:11px}.btn{display:block;margin:16px auto 0;padding:11px 28px;background:#0f2744;color:#fff;border:none;border-radius:8px;font-size:14px;cursor:pointer;font-family:inherit}@media print{body{padding:0;background:#fff}.page{box-shadow:none;max-width:100%}.btn{display:none}}</style></head><body><div class="page"><div class="hdr"><div><div class="logo">HOLMEN</div><div class="logo-sub">Germany Technology 🇩🇪</div></div><div class="hdr-r"><b>holmenpump.com</b>ضمان 5 سنين</div></div><div class="body"><div class="top"><div><div class="title">فاتورة</div><span class="badge">${stLabels[order.status]||order.status}</span></div><div class="meta"><div><span>رقم الطلب: </span><b>${order.id}</b></div><div><span>التاريخ: </span><b>${order.createdAt||""}</b></div>${order.shippingCompany?`<div><span>الشحن: </span><b>${order.shippingCompany}</b></div>`:""}${su?`<div><span>المبيعات: </span><b>${su.name}</b></div>`:""}</div></div><div class="sec">بيانات العميل</div><div class="info"><div><div class="il">الاسم</div><div class="iv">${order.customerName||"-"}</div></div><div><div class="il">التليفون</div><div class="iv">${order.phone||"-"}</div></div>${order.governorate?`<div><div class="il">المحافظة</div><div class="iv">${order.governorate}</div></div>`:""}<div><div class="il">العنوان</div><div class="iv">${order.address||"-"}</div></div>${order.notes?`<div><div class="il">ملاحظات</div><div class="iv">${order.notes}</div></div>`:""}</div><div class="sec">المنتجات</div><table><thead><tr><th>المنتج</th><th style="text-align:center">الكمية</th><th style="text-align:center">سعر الوحدة</th><th style="text-align:left">الإجمالي</th></tr></thead><tbody>${rows}</tbody></table><div class="tot"><div class="tl">الإجمالي الكلي</div><div class="tv">${total.toLocaleString()} ج.م</div></div>${order.commission>0?`<div class="comm"><span>🏆 العمولة</span><span>${Math.round(order.commission).toLocaleString()} ج.م</span></div>`:""}</div><div class="ftr">Holmen — Germany Technology | www.holmenpump.com | جميع الحقوق محفوظة</div></div><button class="btn" onclick="window.print()">🖨️ طباعة / حفظ PDF</button></body></html>`;
  const w=window.open("","_blank");
  if(w){w.document.write(html);w.document.close();}
  else alert("من فضلك اسمح للمتصفح بفتح نوافذ جديدة (Pop-up)");
}

// ─── QUOTATION ───────────────────────────────────────────────────────────────
const DEFAULT_QUOTE_SETTINGS={companyName:"HOLMEN",tagline:"Germany Technology 🇩🇪",details:"",terms:"",validityDays:7,signatory:"",stamp:"",showStamp:true};
function escHtml(t){return String(t==null?"":t).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");}
function nl2br(t){return escHtml(t).replace(/\n/g,"<br/>");}
function resizeImageToDataUrl(file,maxSize=360){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onerror=()=>reject(new Error("تعذر قراءة الصورة"));
    reader.onload=()=>{
      const img=new Image();
      img.onerror=()=>reject(new Error("الملف ليس صورة صالحة"));
      img.onload=()=>{
        const k=Math.min(1,maxSize/Math.max(img.width,img.height));
        const c=document.createElement("canvas");
        c.width=Math.round(img.width*k);c.height=Math.round(img.height*k);
        c.getContext("2d").drawImage(img,0,0,c.width,c.height);
        resolve(c.toDataURL("image/png"));
      };
      img.src=reader.result;
    };
    reader.readAsDataURL(file);
  });
}
function quoteTotals(q){
  const sub=calcTotal(q.items);
  const disc=Math.min(sub,parseFloat(q.discount)||0);
  return {sub,disc,total:sub-disc};
}
function printQuote(q,qs,users){
  const cfg={...DEFAULT_QUOTE_SETTINGS,...(qs||{})};
  const {sub,disc,total}=quoteTotals(q);
  const su=(users||[]).find(u=>u.id===q.createdBy);
  const rows=(q.items||[]).map((item,i)=>{
    const p=parseFloat(item.price)||0,n=parseInt(item.qty)||1;
    return `<tr style="background:${i%2===0?"#f8fafc":"#fff"}"><td style="padding:10px 14px;font-size:13px;border-bottom:1px solid #f1f5f9;text-align:center;color:#94a3b8">${i+1}</td><td style="padding:10px 14px;font-size:13px;border-bottom:1px solid #f1f5f9">${escHtml(item.name||"-")}</td><td style="padding:10px 14px;text-align:center;font-size:13px;color:#64748b;border-bottom:1px solid #f1f5f9">${n}</td><td style="padding:10px 14px;text-align:center;font-size:13px;color:#64748b;border-bottom:1px solid #f1f5f9">${p.toLocaleString()} ج.م</td><td style="padding:10px 14px;text-align:left;font-size:13px;font-weight:700;color:#0f2744;border-bottom:1px solid #f1f5f9">${(p*n).toLocaleString()} ج.م</td></tr>`;
  }).join("");
  const validUntil=(()=>{
    const days=parseInt(q.validityDays)||cfg.validityDays||7;
    const d=new Date(q.createdTs||Date.now());d.setDate(d.getDate()+days);
    return d.toLocaleDateString("ar-EG");
  })();
  const stamp=cfg.showStamp&&cfg.stamp?`<img src="${cfg.stamp}" style="max-width:150px;max-height:150px;object-fit:contain;transform:rotate(-6deg);opacity:.92"/>`:"";
  const html=`<!DOCTYPE html><html dir="rtl" lang="ar"><head><meta charset="UTF-8"/><title>عرض سعر ${escHtml(q.number)}</title><style>*{box-sizing:border-box;margin:0;padding:0}body{font-family:'Segoe UI',Tahoma,Arial,sans-serif;background:#f8fafc;padding:24px}.page{background:#fff;max-width:760px;margin:0 auto;border-radius:12px;box-shadow:0 4px 24px rgba(0,0,0,.1);overflow:hidden}.hdr{background:#0f2744;padding:24px 28px;display:flex;justify-content:space-between;align-items:flex-start;gap:16px}.logo{font-size:26px;font-weight:800;color:#fff}.logo-sub{font-size:11px;color:#94a3b8;margin-top:2px}.hdr-r{text-align:left;font-size:12px;color:#cbd5e1;line-height:1.8;max-width:55%}.body{padding:28px}.top{display:flex;justify-content:space-between;margin-bottom:20px}.title{font-size:24px;font-weight:700;color:#0f2744}.meta{text-align:left;font-size:12px;color:#64748b;line-height:1.8}.meta b{color:#1e293b}.sec{font-size:10px;font-weight:700;color:#94a3b8;letter-spacing:1px;margin-bottom:8px;margin-top:20px}.info{background:#f8fafc;border-radius:8px;padding:16px;display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:16px}.il{font-size:10px;color:#94a3b8;margin-bottom:2px}.iv{font-size:13px;color:#1e293b;font-weight:500}table{width:100%;border-collapse:collapse}th{background:#0f2744;color:#fff;padding:9px 14px;font-size:11px;text-align:right}th:last-child{text-align:left}.sum{display:flex;justify-content:space-between;padding:8px 16px;font-size:13px;color:#475569;border-top:1px solid #f1f5f9}.tot{background:#f0fdf4;padding:12px 16px;display:flex;justify-content:space-between;border-top:2px solid #0f2744}.tl{font-size:14px;font-weight:700;color:#15803d}.tv{font-size:18px;font-weight:800;color:#15803d}.box{background:#f8fafc;border-radius:8px;padding:14px 16px;font-size:12px;color:#475569;line-height:1.9}.sign{display:flex;justify-content:space-between;align-items:flex-end;margin-top:28px;min-height:130px}.sign .nm{font-size:13px;color:#1e293b;font-weight:600}.sign .sl{font-size:11px;color:#94a3b8;margin-bottom:6px}.ftr{background:#0f2744;padding:14px;text-align:center;color:#94a3b8;font-size:11px}.btn{display:block;margin:16px auto 0;padding:11px 28px;background:#0f2744;color:#fff;border:none;border-radius:8px;font-size:14px;cursor:pointer;font-family:inherit}@media print{body{padding:0;background:#fff}.page{box-shadow:none;max-width:100%}.btn{display:none}}</style></head><body><div class="page"><div class="hdr"><div><div class="logo">${escHtml(cfg.companyName)}</div><div class="logo-sub">${escHtml(cfg.tagline)}</div></div><div class="hdr-r">${nl2br(cfg.details)}</div></div><div class="body"><div class="top"><div><div class="title">عرض سعر</div></div><div class="meta"><div><span>رقم العرض: </span><b>${escHtml(q.number)}</b></div><div><span>التاريخ: </span><b>${escHtml(q.date||"")}</b></div><div><span>صالح حتى: </span><b>${validUntil}</b></div>${su?`<div><span>المسؤول: </span><b>${escHtml(su.name)}</b></div>`:""}</div></div><div class="sec">بيانات العميل</div><div class="info"><div><div class="il">الاسم / الشركة</div><div class="iv">${escHtml(q.customerName||"-")}</div></div><div><div class="il">التليفون</div><div class="iv">${escHtml(q.phone||"-")}</div></div>${q.address?`<div style="grid-column:1/-1"><div class="il">العنوان</div><div class="iv">${escHtml(q.address)}</div></div>`:""}</div><div class="sec">البنود</div><table><thead><tr><th style="text-align:center;width:40px">#</th><th>المنتج</th><th style="text-align:center">الكمية</th><th style="text-align:center">سعر الوحدة</th><th style="text-align:left">الإجمالي</th></tr></thead><tbody>${rows}</tbody></table>${disc>0?`<div class="sum"><span>المجموع</span><span>${sub.toLocaleString()} ج.م</span></div><div class="sum"><span>خصم</span><span>- ${disc.toLocaleString()} ج.م</span></div>`:""}<div class="tot"><div class="tl">الإجمالي النهائي</div><div class="tv">${total.toLocaleString()} ج.م</div></div>${q.notes?`<div class="sec">ملاحظات</div><div class="box">${nl2br(q.notes)}</div>`:""}${cfg.terms?`<div class="sec">الشروط والأحكام</div><div class="box">${nl2br(cfg.terms)}</div>`:""}<div class="sign"><div>${cfg.signatory?`<div class="sl">المسؤول</div><div class="nm">${escHtml(cfg.signatory)}</div>`:""}</div><div style="text-align:center">${stamp}</div></div></div><div class="ftr">${escHtml(cfg.companyName)} — ${escHtml(cfg.tagline)}</div></div><button class="btn" onclick="window.print()">🖨️ طباعة / حفظ PDF</button></body></html>`;
  const w=window.open("","_blank");
  if(w){w.document.write(html);w.document.close();}
  else alert("من فضلك اسمح للمتصفح بفتح نوافذ جديدة (Pop-up)");
}

function QuotationPage({user,users,quotes,setQuotes,quoteSettings,products,dbSaveSettings,showToast}){
  const isAdm=hasRole(user,"admin");
  const blank=()=>({id:"",number:"",customerName:"",phone:"",address:"",items:[{name:"",qty:1,price:""}],discount:"",notes:"",validityDays:quoteSettings.validityDays||7});
  const [form,setForm]=useState(null);
  const [search,setSearch]=useState("");
  const list=(quotes||[]).filter(q=>isAdm||q.createdBy===user.id).filter(q=>{
    const t=search.trim().toLowerCase();
    return !t||(q.customerName||"").toLowerCase().includes(t)||(q.phone||"").includes(t)||(q.number||"").toLowerCase().includes(t);
  });
  async function persist(next){
    setQuotes(next);
    await dbSaveSettings("quotes",next);
  }
  function nextNumber(){
    const nums=(quotes||[]).map(q=>parseInt(String(q.number||"").replace(/\D/g,""))||0);
    return "QT-"+String((nums.length?Math.max(...nums):0)+1).padStart(4,"0");
  }
  function setItem(i,k,v){setForm(f=>({...f,items:f.items.map((it,x)=>x===i?{...it,[k]:v}:it)}));}
  async function save(){
    if(!form.customerName.trim()){showToast("اكتب اسم العميل","error");return;}
    const items=form.items.filter(it=>(it.name||"").trim());
    if(!items.length){showToast("أضف بند واحد على الأقل","error");return;}
    const q={...form,items,customerName:form.customerName.trim()};
    let next;
    if(q.id){
      next=quotes.map(x=>x.id===q.id?q:x);
    }else{
      q.id="Q"+Date.now();q.number=nextNumber();q.createdBy=user.id;q.createdTs=Date.now();q.date=today();
      next=[q,...(quotes||[])];
    }
    await persist(next);
    setForm(null);
    showToast("تم حفظ عرض السعر ✅");
    printQuote(q,quoteSettings,users);
  }
  async function del(q){
    if(!window.confirm("مسح عرض السعر "+q.number+"؟"))return;
    await persist(quotes.filter(x=>x.id!==q.id));
    showToast("تم المسح");
  }
  if(form){
    const t=quoteTotals(form);
    return(
      <div style={S.pageWrap}>
        <div style={S.pageHeader}><h1 style={S.pageTitle}>{form.id?"تعديل عرض السعر "+form.number:"عرض سعر جديد"}</h1></div>
        <div style={{maxWidth:820}}>
          <div style={{...S.dashCard,marginBottom:16}}>
            <div style={S.dashCardTitle}>بيانات العميل</div>
            <div style={S.formGrid}>
              <div><div style={S.subLabel}>الاسم / الشركة *</div><input style={S.input} value={form.customerName} onChange={e=>setForm({...form,customerName:e.target.value})}/></div>
              <div><div style={S.subLabel}>التليفون</div><input style={S.input} value={form.phone} onChange={e=>setForm({...form,phone:e.target.value})}/></div>
              <div><div style={S.subLabel}>مدة الصلاحية (أيام)</div><input style={S.input} type="number" min="1" value={form.validityDays} onChange={e=>setForm({...form,validityDays:e.target.value})}/></div>
            </div>
            <div style={{marginTop:12}}><div style={S.subLabel}>العنوان</div><input style={S.input} value={form.address} onChange={e=>setForm({...form,address:e.target.value})}/></div>
          </div>
          <div style={{...S.dashCard,marginBottom:16}}>
            <div style={S.dashCardTitle}>البنود</div>
            <datalist id="q-products">{(products||[]).map(p=><option key={p} value={p}/>)}</datalist>
            {form.items.map((it,i)=>(
              <div key={i} style={{display:"grid",gridTemplateColumns:"minmax(140px,3fr) 70px 110px 36px",gap:8,marginBottom:8,alignItems:"center"}}>
                <input style={S.input} list="q-products" placeholder="المنتج" value={it.name} onChange={e=>setItem(i,"name",e.target.value)}/>
                <input style={S.input} type="number" min="1" placeholder="كمية" value={it.qty} onChange={e=>setItem(i,"qty",e.target.value)}/>
                <input style={S.input} type="number" min="0" placeholder="السعر" value={it.price} onChange={e=>setItem(i,"price",e.target.value)}/>
                <button style={{background:"#fee2e2",color:"#dc2626",border:"none",borderRadius:8,height:44,cursor:"pointer"}} onClick={()=>setForm(f=>({...f,items:f.items.length>1?f.items.filter((_,x)=>x!==i):f.items}))}>✕</button>
              </div>
            ))}
            <button style={{background:"#f1f5f9",border:"none",borderRadius:8,padding:"8px 14px",cursor:"pointer",fontFamily:"inherit",fontSize:13}} onClick={()=>setForm(f=>({...f,items:[...f.items,{name:"",qty:1,price:""}]}))}>+ إضافة بند</button>
            <div style={{display:"flex",gap:12,flexWrap:"wrap",marginTop:14,alignItems:"flex-end"}}>
              <div style={{width:160}}><div style={S.subLabel}>خصم (ج.م)</div><input style={S.input} type="number" min="0" value={form.discount} onChange={e=>setForm({...form,discount:e.target.value})}/></div>
              <div style={{background:"#f0fdf4",border:"1px solid #bbf7d0",borderRadius:8,padding:"10px 14px",fontSize:14,color:"#15803d",fontWeight:700}}>الإجمالي: {t.total.toLocaleString()} ج.م</div>
            </div>
          </div>
          <div style={{...S.dashCard,marginBottom:16}}>
            <div style={S.dashCardTitle}>ملاحظات (تظهر في العرض)</div>
            <textarea style={{...S.input,minHeight:80,resize:"vertical"}} value={form.notes} onChange={e=>setForm({...form,notes:e.target.value})}/>
          </div>
          <div style={{display:"flex",gap:10}}>
            <button style={{...S.btn,flex:2}} onClick={save}>💾 حفظ وطباعة</button>
            <button style={{...S.btn,flex:1,background:"#e2e8f0",color:"#334155"}} onClick={()=>setForm(null)}>إلغاء</button>
          </div>
        </div>
      </div>
    );
  }
  return(
    <div style={S.pageWrap}>
      <div style={S.pageHeader}><h1 style={S.pageTitle}>🧾 عروض الأسعار</h1>
        <div style={{display:"flex",gap:10,flexWrap:"wrap"}}>
          <input style={{...S.input,flex:1,minWidth:200}} placeholder="بحث بالاسم / الرقم / التليفون..." value={search} onChange={e=>setSearch(e.target.value)}/>
          <button style={{...S.btn,width:"auto",padding:"12px 22px"}} onClick={()=>setForm(blank())}>➕ عرض سعر جديد</button>
        </div>
      </div>
      {list.length===0&&<div style={{...S.dashCard,textAlign:"center",color:"#94a3b8"}}>لا توجد عروض أسعار</div>}
      <div style={{display:"grid",gap:10,maxWidth:900}}>
        {list.map(q=>{
          const t=quoteTotals(q);const cr=(users||[]).find(u=>u.id===q.createdBy);
          return(
            <div key={q.id} style={S.dashCard}>
              <div style={{display:"flex",justifyContent:"space-between",gap:10,flexWrap:"wrap"}}>
                <div>
                  <div style={{fontWeight:700,color:"#0f2744"}}>{q.number} — {q.customerName}</div>
                  <div style={{fontSize:12,color:"#64748b",marginTop:4}}>{q.date}{q.phone?" • "+q.phone:""}{cr?" • "+cr.name:""} • {q.items.length} بند</div>
                </div>
                <div style={{fontWeight:800,color:"#15803d",fontSize:16}}>{t.total.toLocaleString()} ج.م</div>
              </div>
              <div style={{display:"flex",gap:8,marginTop:12,flexWrap:"wrap"}}>
                <button style={{background:"#0f2744",color:"#fff",border:"none",borderRadius:8,padding:"8px 14px",cursor:"pointer",fontFamily:"inherit"}} onClick={()=>printQuote(q,quoteSettings,users)}>🖨️ طباعة / PDF</button>
                <button style={{background:"#f1f5f9",border:"none",borderRadius:8,padding:"8px 14px",cursor:"pointer",fontFamily:"inherit"}} onClick={()=>setForm({...q,discount:q.discount||"",notes:q.notes||"",address:q.address||"",phone:q.phone||""})}>✏️ تعديل</button>
                <button style={{background:"#f1f5f9",border:"none",borderRadius:8,padding:"8px 14px",cursor:"pointer",fontFamily:"inherit"}} onClick={()=>setForm({...q,id:"",number:"",createdTs:undefined})}>📄 نسخ</button>
                {isAdm&&<button style={{background:"#fee2e2",color:"#dc2626",border:"none",borderRadius:8,padding:"8px 14px",cursor:"pointer",fontFamily:"inherit"}} onClick={()=>del(q)}>🗑️ مسح</button>}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default function App(){
  const [users,setUsers]=useState([]);
  const [shipping,setShipping]=useState([]);
  const [financeCompanies,setFinanceCompanies]=useState([]);
  const [warehouses,setWarehouses]=useState([]);
  const [stockBal,setStockBal]=useState([]);
  const [stockMins,setStockMins]=useState([]);
  const [returnReceipts,setReturnReceipts]=useState([]);
  async function refreshReturns(){
    try{setReturnReceipts(await sb("return_receipts?select=*&order=id.desc&limit=5000"));}catch(e){}
  }
  async function refreshStock(){
    try{
      const [w,b,m]=await Promise.all([sb("warehouses?select=*&order=id"),sb("stock_balance?select=*"),sb("stock_min?select=*")]);
      setWarehouses(w);setStockBal(b);setStockMins(m);
    }catch(e){}
  }
  const [products,setProducts]=useState([]);
  const [currentUser,setCurrentUser]=useState(()=>{
    try{
      const saved=localStorage.getItem("holmen_user");
      return saved?JSON.parse(saved):null;
    }catch{return null;}
  });
  const [orders,setOrders]=useState([]);
  const [page,setPage]=useState("orders");
  const [toast,setToast]=useState(null);
  const [commSettings,setCommSettings]=useState({type:"percent",value:3});
  const [reminderSettings,setReminderSettings]=useState({pending:24,confirmed:12,shipped:48});
  const [quoteSettings,setQuoteSettings]=useState(DEFAULT_QUOTE_SETTINGS);
  const [quotes,setQuotes]=useState([]);
  const [alerts,setAlerts]=useState([]);
  const [loading,setLoading]=useState(true);
  const [dbError,setDbError]=useState(null);

  // ── Register Service Worker
  useEffect(()=>{
    registerSW();
  },[]);

  // ── Load all data from Supabase on start
  useEffect(()=>{
    async function loadAll(){
      try{
        setLoading(true);
        const [u,s,p,o,sets,fcs]=await Promise.all([
          sb("users?select=*&order=id"),
          sb("shipping_options?select=*&order=id"),
          sb("products?select=*&order=id"),
          fetchAllOrders(),
          sb("settings?select=*"),
          sb("finance_companies?select=*&order=id").catch(()=>[]),
        ]);
        setFinanceCompanies(Array.isArray(fcs)?fcs:[]);
        refreshStock();
        refreshReturns();
        const loadedUsers = u.length > 0 ? u.map(x=>({...x,roles:x.roles||["sales"]})) : INITIAL_USERS;
        setUsers(loadedUsers);
        setShipping(s.length > 0 ? s : INITIAL_SHIPPING);
        setProducts(p.length > 0 ? p.map(x=>x.name) : INITIAL_PRODUCTS);
        setOrders(o.map(row=>dbToOrder(row,loadedUsers)));
        const cs=sets.find(x=>x.key==="comm_settings");
        const rs=sets.find(x=>x.key==="reminder_settings");
        if(cs)setCommSettings(cs.value);
        if(rs)setReminderSettings(rs.value);
        const qsRow=sets.find(x=>x.key==="quote_settings");
        const qRow=sets.find(x=>x.key==="quotes");
        if(qsRow&&qsRow.value)setQuoteSettings({...DEFAULT_QUOTE_SETTINGS,...qsRow.value});
        if(qRow&&Array.isArray(qRow.value))setQuotes(qRow.value);
        // Verify saved user still exists in DB
        if(currentUser){
          const stillExists=u.find(x=>x.id===currentUser.id&&x.username===currentUser.username);
          if(!stillExists){
            setCurrentUser(null);
            try{localStorage.removeItem("holmen_user");}catch{}
          }
        }
        setDbError(null);
      }catch(e){
        setDbError("تعذر الاتصال بقاعدة البيانات: "+e.message);
      }finally{
        setLoading(false);
      }
    }
    loadAll();
  },[]);

  // ── Auto-sync every 10 seconds — sync across devices + notifications
  useEffect(()=>{
    if(!currentUser) return;
    let tick=0;
    const interval = setInterval(async ()=>{
      try{
        tick++;
        const fullRefresh = tick%30===0; // full pull every ~5 minutes, light pull every 10s
        const o = fullRefresh ? await fetchAllOrders() : await fetchRecentOrders();
        setUsers(prev=>{
          const mapped = o.map(row=>dbToOrder(row,prev));
          // Detect changes and create notifications
          setOrders(prevOrders=>{
            const newOrders = fullRefresh ? mapped : mergeRecentOrders(prevOrders,mapped,o.length<RECENT_ORDERS_LIMIT);
            const newNotifs=[];
            newOrders.forEach(newO=>{
              const oldO=prevOrders.find(x=>x.id===newO.id);
              if(!oldO){
                // Brand new order from website
                if(newO.id?.startsWith("WOO-")){
                  newNotifs.push({id:Date.now()+Math.random(),orderId:newO.id,customerName:newO.customerName,text:`أوردر جديد من الموقع — ${newO.customerName}`,time:now(),read:false});
                  sendPushNotification("🌐 أوردر جديد من الموقع — هولمن",`العميل: ${newO.customerName}
الإجمالي: ${(newO.items||[]).reduce((s,i)=>s+(parseFloat(i.price)||0)*(parseInt(i.qty)||1),0).toLocaleString()} ج.م`);
                }
                return;
              }
              // Status changed
              if(oldO.status!==newO.status){
                newNotifs.push({id:Date.now()+Math.random(),orderId:newO.id,customerName:newO.customerName,text:`تغيرت حالة الأوردر إلى "${STATUS_MAP[newO.status]?.label}"`,time:now(),read:false});
                sendPushNotification(`${STATUS_MAP[newO.status]?.label} — هولمن`,`أوردر ${newO.customerName} أصبح ${STATUS_MAP[newO.status]?.label}`);
              }
              // New internal note added
              const oldNotes=(oldO.internalNotes||[]).length;
              const newNotes=(newO.internalNotes||[]).length;
              if(newNotes>oldNotes){
                const lastNote=newO.internalNotes[newNotes-1];
                if(lastNote?.by!==currentUser?.name){
                  newNotifs.push({id:Date.now()+Math.random(),orderId:newO.id,customerName:newO.customerName,text:`ملاحظة جديدة من ${lastNote?.by}: "${lastNote?.text?.slice(0,40)}..."`,time:now(),read:false});
                  sendPushNotification("💬 ملاحظة جديدة — هولمن",`${lastNote?.by} أضاف ملاحظة على أوردر ${newO.customerName}`);
                }
              }
            });
            if(newNotifs.length>0) setNotifications(prev=>[...newNotifs,...prev].slice(0,50));
            return newOrders;
          });
          return prev;
        });
      }catch{}
    }, 10000);
    return ()=>clearInterval(interval);
  },[currentUser]);

  // ── Alert checker
  useEffect(()=>{
    function checkAlerts(){
      const now=Date.now();
      const newAlerts=[];
      orders.forEach(o=>{
        if(!["pending","confirmed","shipped"].includes(o.status))return;
        const limit=reminderSettings[o.status]||24;
        const created=o.lastActionAt||o._createdTs||now;
        const hoursElapsed=(now-created)/(1000*60*60);
        if(hoursElapsed>=limit) newAlerts.push({orderId:o.id,status:o.status,hours:Math.round(hoursElapsed),customerName:o.customerName,limit});
      });
      setAlerts(newAlerts);
    }
    checkAlerts();
    const interval=setInterval(checkAlerts,60000);
    return()=>clearInterval(interval);
  },[orders,reminderSettings]);

  // ── Supabase CRUD helpers exposed to child components
  async function dbAddOrder(order){
    try{
      const rows=await sb("orders","POST",orderToDb(order));
      const saved=rows[0]?dbToOrder(rows[0],users):order;
      setOrders(p=>[saved,...p]);
    }catch(e){ showToast("خطأ في حفظ الطلب: "+e.message,"error"); }
  }

  async function dbDeleteOrder(orderId){
    try{
      await sb("orders?id=eq."+orderId,"DELETE");
      setOrders(p=>p.filter(o=>o.id!==orderId));
      showToast("تم مسح الأوردر ✅");
    }catch(e){
      showToast("خطأ في المسح: "+e.message,"error");
    }
  }

  async function dbUpdateOrder(order){
    try{
      await sb("orders?id=eq."+order.id,"PATCH",orderToDb(order));
      setOrders(p=>p.map(o=>o.id===order.id?order:o));
      refreshStock();
      return true;
    }catch(e){ showToast("خطأ في تحديث الطلب: "+e.message,"error"); return false; }
  }

  async function dbAddUser(user){
    try{
      const rows=await sb("users","POST",{name:user.name,username:user.username,password:user.password,roles:user.roles});
      if(rows[0])setUsers(p=>[...p,{...rows[0],roles:rows[0].roles||["sales"]}]);
    }catch(e){ throw e; }
  }

  async function dbUpdateUser(user){
    try{
      await sb("users?id=eq."+user.id,"PATCH",{name:user.name,username:user.username,password:user.password,roles:user.roles});
      setUsers(p=>p.map(u=>u.id===user.id?user:u));
    }catch(e){ throw e; }
  }

  async function dbDeleteUser(id){
    try{
      await sb("users?id=eq."+id,"DELETE");
      setUsers(p=>p.filter(u=>u.id!==id));
    }catch(e){ throw e; }
  }

  async function dbAddShipping(item){
    try{
      const rows=await sb("shipping_options","POST",{name:item.name,type:item.type,phone:item.phone||""});
      if(rows[0])setShipping(p=>[...p,rows[0]]);
    }catch(e){ throw e; }
  }

  async function dbAddFinance(name,pct){
    const rows=await sb("finance_companies","POST",{name,commission_pct:pct});
    if(rows[0])setFinanceCompanies(p=>[...p,rows[0]]);
  }
  async function dbUpdateFinance(id,patch){
    const rows=await sb("finance_companies?id=eq."+id,"PATCH",patch);
    if(rows[0])setFinanceCompanies(p=>p.map(c=>c.id===id?rows[0]:c));
  }
  async function dbUpdateShipping(id,patch){
    const rows=await sb("shipping_options?id=eq."+id,"PATCH",patch);
    if(rows[0])setShipping(p=>p.map(x=>x.id===id?rows[0]:x));
  }

  async function dbDeleteShipping(id){
    try{
      await sb("shipping_options?id=eq."+id,"DELETE");
      setShipping(p=>p.filter(s=>s.id!==id));
    }catch(e){ throw e; }
  }

  async function dbAddProduct(name){
    try{
      await sb("products","POST",{name});
      setProducts(p=>[...p,name]);
    }catch(e){ throw e; }
  }

  async function dbDeleteProduct(name){
    try{
      await sb("products?name=eq."+encodeURIComponent(name),"DELETE");
      setProducts(p=>p.filter(x=>x!==name));
    }catch(e){ throw e; }
  }

  async function dbSaveSettings(key,value){
    try{
      const r=await sb("settings?key=eq."+key,"PATCH",{value});
      if(!r||r.length===0) await sb("settings","POST",{key,value});
    }catch(e){ console.error("settings save error",e); throw e; }
  }

  const [sidebarOpen,setSidebarOpen]=useState(false);
  const [notifications,setNotifications]=useState([]);
  const [notifOpen,setNotifOpen]=useState(false);
  const prevOrdersRef = useState({})[0];

  // Inject responsive CSS
  useEffect(()=>{
    const style=document.createElement("style");
    style.textContent=`
      @media (min-width: 768px) {
        .sidebar { transform: translateX(0) !important; position: fixed !important; }
        .close-sidebar { display: none !important; }
        .mobile-topbar { display: none !important; }
        main { margin-right: 220px !important; }
      }
      @media (max-width: 767px) {
        .mobile-topbar { display: flex !important; }
        main { padding-top: 52px !important; }
        .sidebar { transform: translateX(100%); }
        .sidebar.open { transform: translateX(0); }
      }
    `;
    document.head.appendChild(style);
    return()=>document.head.removeChild(style);
  },[]);
  function showToast(msg,type="success"){setToast({msg,type});setTimeout(()=>setToast(null),3000);}

  function requestNotificationPermission(){
    if(typeof window!=="undefined"&&window.OneSignalDeferred){
      window.OneSignalDeferred.push(async function(OneSignal){
        await OneSignal.Notifications.requestPermission();
      });
    }
  }

  if(loading) return(
    <div style={{minHeight:"100vh",display:"flex",alignItems:"center",justifyContent:"center",background:"#f8fafc",fontFamily:"Cairo,sans-serif",flexDirection:"column",gap:16}}>
      <div style={{width:48,height:48,background:"#0f4c81",borderRadius:12,display:"flex",alignItems:"center",justifyContent:"center",color:"#fff",fontSize:24,fontWeight:800}}>H</div>
      <div style={{fontSize:15,color:"#64748b"}}>جارٍ تحميل البيانات...</div>
      {dbError&&<div style={{fontSize:13,color:"#ef4444",maxWidth:400,textAlign:"center",padding:"0 20px"}}>{dbError}</div>}
    </div>
  );

  if(!currentUser)return <Login users={users} onLogin={u=>{
    setCurrentUser(u);
    setPage("orders");
    try{localStorage.setItem("holmen_user",JSON.stringify(u));}catch{}
  }}/>;
  const liveUser=users.find(u=>u.id===currentUser.id)||currentUser;
  const stockReserved={};
  orders.forEach(o=>{if(o.status==="confirmed")(o.items||[]).forEach(i=>{const n=(i.name||"").trim();if(n)stockReserved[n]=(stockReserved[n]||0)+(parseInt(i.qty)||1);});});
  return(
    <FinanceContext.Provider value={financeCompanies}>
    <StockContext.Provider value={{warehouses,bal:stockBal,mins:stockMins,reserved:stockReserved,refresh:refreshStock}}>
    <div style={S.app}>
      <Sidebar user={liveUser} page={page} setPage={p=>{setPage(p);setSidebarOpen(false);}} onLogout={()=>{setCurrentUser(null);try{localStorage.removeItem("holmen_user");}catch{}}} alerts={alerts} isOpen={sidebarOpen} onClose={()=>setSidebarOpen(false)} onBell={()=>{setNotifOpen(p=>!p);setNotifications(p=>p.map(n=>({...n,read:true})));}} unreadCount={notifications.filter(n=>!n.read).length}/>
      {/* Notifications Panel */}
      {notifOpen&&(
        <div style={{position:"fixed",top:0,left:220,width:320,height:"100vh",background:"var(--bg,#fff)",boxShadow:"4px 0 20px rgba(0,0,0,.15)",zIndex:98,display:"flex",flexDirection:"column",direction:"rtl",fontFamily:"Cairo,sans-serif"}} className="notif-panel">
          <div style={{padding:"16px 20px",borderBottom:"1px solid #f1f5f9",display:"flex",justifyContent:"space-between",alignItems:"center"}}>
            <div style={{fontSize:15,fontWeight:600,color:"#0f2744"}}>الإشعارات</div>
            <div style={{display:"flex",gap:8,alignItems:"center"}}>
              <button onClick={()=>setNotifications([])} style={{fontSize:11,color:"#94a3b8",background:"none",border:"none",cursor:"pointer"}}>مسح الكل</button>
              <button onClick={()=>setNotifOpen(false)} style={{background:"none",border:"none",fontSize:18,cursor:"pointer",color:"#94a3b8"}}>✕</button>
            </div>
          </div>
          <div style={{flex:1,overflowY:"auto",padding:"8px 0"}}>
            {notifications.length===0?(
              <div style={{textAlign:"center",color:"#94a3b8",padding:40,fontSize:13}}>🔔 لا توجد إشعارات</div>
            ):(
              notifications.map((n,i)=>(
                <div key={n.id||i} style={{padding:"12px 20px",borderBottom:"0.5px solid #f8fafc",background:n.read?"transparent":"#f0fdf4"}}>
                  <div style={{fontSize:12,fontWeight:500,color:"#0f2744",marginBottom:3}}>{n.customerName} — <span style={{fontFamily:"monospace",fontSize:11,color:"#94a3b8"}}>{n.orderId}</span></div>
                  <div style={{fontSize:12,color:"#64748b",lineHeight:1.5}}>{n.text}</div>
                  <div style={{fontSize:11,color:"#94a3b8",marginTop:4}}>{n.time}</div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
      {notifOpen&&<div onClick={()=>setNotifOpen(false)} style={{position:"fixed",inset:0,zIndex:97}}/>}
      {/* Mobile overlay */}
      {sidebarOpen&&<div onClick={()=>setSidebarOpen(false)} style={{position:"fixed",inset:0,background:"rgba(0,0,0,.5)",zIndex:98,display:"block"}}/>}
      {/* Mobile top bar */}
      <div style={{display:"none",position:"fixed",top:0,right:0,left:0,height:52,background:"#0f2744",alignItems:"center",justifyContent:"space-between",padding:"0 16px",zIndex:97,}} className="mobile-topbar">
        <button onClick={()=>setSidebarOpen(p=>!p)} style={{background:"none",border:"none",color:"#fff",fontSize:22,cursor:"pointer",padding:4}}>☰</button>
        <span style={{color:"#fff",fontWeight:700,fontSize:16}}>هولمن</span>
        <div style={{width:30}}/>
      </div>
      <main style={S.main}>
        {page==="orders"    &&<OrdersPage user={liveUser} orders={orders} setOrders={setOrders} showToast={showToast} users={users} shipping={shipping} alerts={alerts} dbUpdateOrder={dbUpdateOrder} setNotifications={setNotifications} notifications={notifications}/>}
        {page==="new-order" &&hasRole(liveUser,"sales")&&<NewOrderPage user={liveUser} orders={orders} setOrders={setOrders} showToast={showToast} setPage={setPage} products={products} commSettings={commSettings} dbAddOrder={dbAddOrder} setNotifications={setNotifications}/>}
        {page==="dashboard" &&hasRole(liveUser,"admin")&&<Dashboard orders={orders} users={users} setOrders={setOrders} dbUpdateOrder={dbUpdateOrder} dbDeleteOrder={dbDeleteOrder}/>}
        {page==="users"     &&hasRole(liveUser,"admin")&&<UsersPage users={users} setUsers={setUsers} currentUser={liveUser} showToast={showToast} dbAddUser={dbAddUser} dbUpdateUser={dbUpdateUser} dbDeleteUser={dbDeleteUser}/>}
        {page==="customers" &&<CustomersPage orders={orders} users={users} setPage={setPage}/> }
        {page==="performance"&&hasRole(liveUser,"admin")&&<PerformancePage orders={orders} users={users}/> }
        {page==="analytics"   &&hasRole(liveUser,"admin")&&<AnalyticsPage orders={orders}/> }
        {page==="quotes"    &&hasRole(liveUser,"sales")&&<QuotationPage user={liveUser} users={users} quotes={quotes} setQuotes={setQuotes} quoteSettings={quoteSettings} products={products} dbSaveSettings={dbSaveSettings} showToast={showToast}/>}
        {page==="settings"  &&hasRole(liveUser,"admin")&&<SettingsPage quoteSettings={quoteSettings} setQuoteSettings={setQuoteSettings} shipping={shipping} setShipping={setShipping} products={products} setProducts={setProducts} commSettings={commSettings} setCommSettings={setCommSettings} reminderSettings={reminderSettings} setReminderSettings={setReminderSettings} showToast={showToast} dbAddShipping={dbAddShipping} dbDeleteShipping={dbDeleteShipping} dbAddFinance={dbAddFinance} dbUpdateFinance={dbUpdateFinance} dbUpdateShipping={dbUpdateShipping} dbAddProduct={dbAddProduct} dbDeleteProduct={dbDeleteProduct} dbSaveSettings={dbSaveSettings}/>}
        {page==="returns"&&hasRole(liveUser,"shipping")&&<ReturnsPage orders={orders} user={liveUser} showToast={showToast} receipts={returnReceipts} refreshReturns={refreshReturns}/>}
        {page==="stock"&&hasRole(liveUser,"shipping")&&<StockPage user={liveUser} products={products} orders={orders} showToast={showToast}/>}
        {page==="settlements"&&hasRole(liveUser,"admin")&&<SettlementsPage orders={orders} shipping={shipping} user={liveUser} users={users} dbUpdateOrder={dbUpdateOrder} showToast={showToast}/>}
      </main>
      {toast&&<div style={{...S.toast,background:toast.type==="success"?"#10b981":"#ef4444"}}>{toast.msg}</div>}
    </div>
    </StockContext.Provider>
    </FinanceContext.Provider>
  );
}

function Login({users,onLogin}){
  const [username,setUsername]=useState("");
  const [password,setPassword]=useState("");
  const [err,setErr]=useState("");
  function handle(){const u=users.find(u=>u.username===username&&u.password===password);if(u){setErr("");onLogin(u);}else setErr("اسم المستخدم أو الباسورد غلط");}
  return(
    <div style={S.loginWrap}><div style={S.loginCard}>
      <div style={S.loginLogo}><span style={S.logoMark}>H</span><div><div style={S.logoName}>هولمن</div><div style={S.logoSub}>نظام إدارة الطلبات</div></div></div>
      <input style={S.input} placeholder="اسم المستخدم" value={username} onChange={e=>setUsername(e.target.value)} onKeyDown={e=>e.key==="Enter"&&handle()}/>
      <input style={S.input} placeholder="الباسورد" type="password" value={password} onChange={e=>setPassword(e.target.value)} onKeyDown={e=>e.key==="Enter"&&handle()}/>
      {err&&<div style={S.err}>{err}</div>}
      <button style={S.btn} onClick={handle}>دخول</button>
      <div style={{fontSize:12,color:"#94a3b8",textAlign:"center",marginTop:4,lineHeight:1.8}}>💰 كل أوردر بتسجله = عمولة في جيبك<br/>بيع أكتر، اكسب أكتر 🚀</div>
    </div></div>
  );
}

function Sidebar({user,page,setPage,onLogout,alerts=[],isOpen,onClose,onBell,unreadCount=0}){
  const nav=[
    {id:"orders",    label:"الطلبات",          icon:"📋",check:"any",alertCount:true},
    {id:"new-order", label:"طلب جديد",         icon:"➕",check:"sales"},
    {id:"dashboard", label:"لوحة التحكم",      icon:"📊",check:"admin"},
    {id:"users",     label:"المستخدمين",        icon:"👥",check:"admin"},
    {id:"customers", label:"العملاء",            icon:"👥",check:"any"},
    {id:"returns",label:"المرتجعات",icon:"↩️",check:"shipping"},
    {id:"stock",label:"المخزن",icon:"📦",check:"shipping"},
    {id:"settlements",label:"التسويات",icon:"🏦",check:"admin"},
    {id:"quotes",    label:"عروض الأسعار",      icon:"🧾",check:"sales"},
    {id:"performance",label:"أداء الفريق",      icon:"🏆",check:"admin"},
    {id:"analytics",   label:"تحليلات",            icon:"📈",check:"admin"},
    {id:"settings",  label:"الإعدادات",         icon:"⚙️",check:"admin"},
  ].filter(n=>n.check==="any"||hasRole(user,n.check));
  const pr=ALL_ROLES.find(r=>user.roles?.includes(r.value));
  return(
    <aside style={{
      ...S.sidebar,
      position:"fixed", top:0, right:0, height:"100vh", zIndex:99,
      transition:"transform .25s ease",
    }} className={"sidebar"+(isOpen?" open":"")}>
      <div style={S.sideTop}>
        <div style={{...S.sideLogoWrap,justifyContent:"space-between"}}>
          <div style={{display:"flex",alignItems:"center",gap:10}}>
            <span style={{...S.logoMark,fontSize:18,width:36,height:36}}>H</span>
            <span style={{color:"#fff",fontWeight:700,fontSize:16}}>هولمن</span>
          </div>
          <div style={{display:"flex",alignItems:"center",gap:6}}>
            <button onClick={onBell} style={{background:"none",border:"none",color:"#94a3b8",fontSize:18,cursor:"pointer",padding:4,position:"relative"}}>
              🔔{unreadCount>0&&<span style={{position:"absolute",top:-2,right:-2,background:"#ef4444",color:"#fff",borderRadius:"50%",width:16,height:16,fontSize:9,display:"flex",alignItems:"center",justifyContent:"center",fontWeight:700}}>{unreadCount>9?"9+":unreadCount}</span>}
            </button>
            <button onClick={onClose} style={{background:"none",border:"none",color:"#94a3b8",fontSize:20,cursor:"pointer",padding:4}} className="close-sidebar">✕</button>
          </div>
        </div>
        <div style={S.userBadge}>
          <div style={{...S.avatar,background:pr?.color||"#475569"}}>{user.name[0]}</div>
          <div>
            <div style={{color:"#fff",fontSize:13,fontWeight:600}}>{user.name}</div>
            <div style={{display:"flex",gap:3,flexWrap:"wrap",marginTop:3}}>{user.roles?.map(r=>{const rd=ALL_ROLES.find(x=>x.value===r);return <span key={r} style={{background:"rgba(255,255,255,.12)",padding:"1px 6px",borderRadius:8,fontSize:10,color:"#e2e8f0"}}>{rd?.label}</span>;})}</div>
          </div>
        </div>
        <nav>{nav.map(n=><button key={n.id} style={{...S.navBtn,...(page===n.id?S.navBtnActive:{})}} onClick={()=>setPage(n.id)}>
          <span>{n.icon}</span>{n.label}
          {n.alertCount&&alerts.length>0&&<span style={{marginRight:"auto",background:"#ef4444",color:"#fff",borderRadius:10,padding:"1px 7px",fontSize:10,fontWeight:700}}>{alerts.length}</span>}
        </button>)}</nav>
      </div>
      <button style={S.logoutBtn} onClick={onLogout}>خروج ↩</button>
      <button style={{...S.logoutBtn,marginTop:6,fontSize:11,color:"#f59e0b"}} onClick={async()=>{const ok=await requestNotifPermission();if(ok)sendPushNotification("هولمن OMS","✅ الإشعارات شغالة!");}}>🔔 تفعيل الإشعارات</button>
    </aside>
  );
}


// ─── SETTLEMENTS (couriers + installment companies) ─────────────────────────
const FinanceContext = createContext([]);

function codOf(o){ return Math.max(0,calcTotal(o.items)-(parseFloat(o.prepaid)||0)-(parseFloat(o.financeAmount)||0)); }

function PaymentFields({total,prepaid,setPrepaid,company,setCompany,amount,setAmount}){
  const companies=useContext(FinanceContext).filter(c=>c.active!==false);
  const pre=parseFloat(prepaid)||0;
  const fin=company?(parseFloat(amount)||0):0;
  const cod=Math.max(0,total-pre-fin);
  const rate=(companies.find(c=>c.name===company)||{}).commission_pct||0;
  return(
    <div style={{borderTop:"1px solid #f1f5f9",paddingTop:16,marginTop:12}}>
      <div style={{...S.dashCardTitle,marginBottom:12}}>💳 طريقة الدفع</div>
      <div style={S.formGrid}>
        <div><div style={S.subLabel}>مدفوع مقدماً (كاشير / إنستاباي...)</div>
          <input style={S.input} type="number" min="0" value={prepaid} onChange={e=>setPrepaid(e.target.value)} placeholder="0"/></div>
        <div><div style={S.subLabel}>شركة تقسيط (لو في)</div>
          <select style={S.input} value={company} onChange={e=>{setCompany(e.target.value);if(!e.target.value)setAmount("");}}>
            <option value="">— بدون —</option>
            {companies.map(c=><option key={c.id} value={c.name}>{c.name} ({c.commission_pct}%)</option>)}
          </select></div>
        {company&&<div><div style={S.subLabel}>المبلغ اللي هتدفعه الشركة</div>
          <input style={S.input} type="number" min="0" value={amount} onChange={e=>setAmount(e.target.value)} placeholder="0"/></div>}
      </div>
      <div style={{marginTop:10,padding:"9px 12px",background:"#f0fdf4",border:"1px solid #bbf7d0",borderRadius:8,fontSize:13,color:"#15803d"}}>
        المندوب هيحصّل: <b>{cod.toLocaleString()} ج.م</b>
        {company&&fin>0&&<span style={{color:"#64748b"}}> — الشركة هتحوّل لك {Math.round(fin*(1-rate/100)).toLocaleString()} ج.م بعد عمولة {rate}%</span>}
      </div>
    </div>
  );
}

function SettlementsPage({orders,shipping,user,users,dbUpdateOrder,showToast}){
  const financeCompanies=useContext(FinanceContext);
  const [tab,setTab]=useState("couriers");
  const [ledger,setLedger]=useState([]);
  const [loaded,setLoaded]=useState(false);
  const [sel,setSel]=useState(null);       // {type,name}
  const [amount,setAmount]=useState("");
  const [note,setNote]=useState("");
  const [kind,setKind]=useState("received");
  const [busy,setBusy]=useState(false);

  async function loadLedger(){
    try{ setLedger(await sb("settlement_ledger?select=*&order=id.desc&limit=5000")); }
    catch(e){ showToast("تعذر تحميل السجل: "+e.message,"error"); }
    setLoaded(true);
  }
  useEffect(()=>{loadLedger();},[]);

  const closed=orders.filter(o=>(o.closedTs||0)>0);
  const fmt=n=>Math.round(n).toLocaleString();
  const ledSum=(type,name,k)=>ledger.filter(l=>l.party_type===type&&l.party===name&&l.kind===k).reduce((s,l)=>s+(parseFloat(l.amount)||0),0);

  const courierNames=shipping.filter(s=>s.type!=="other").map(s=>s.name);
  const courierRows=courierNames.map(name=>{
    const mine=closed.filter(o=>o.shippingCompany===name);
    const del=mine.filter(o=>o.status==="delivered");
    const rej=mine.filter(o=>o.status==="rejected");
    const cod=del.reduce((s,o)=>s+codOf(o),0);
    const ship=del.reduce((s,o)=>s+(o.shippingCost||0),0);
    const ret=rej.reduce((s,o)=>s+(o.returnFee||0),0);
    const received=ledSum("courier",name,"received");
    const adj=ledSum("courier",name,"adjustment");
    return{name,del,rej,cod,ship,ret,received,adj,missingShip:del.filter(o=>!o.shippingCost).length,balance:cod-ship-ret-received+adj};
  }).filter(r=>r.del.length||r.rej.length||r.received||r.adj);

  const financeRows=financeCompanies.map(c=>{
    const del=closed.filter(o=>o.status==="delivered"&&o.financeCompany===c.name);
    const financed=del.reduce((s,o)=>s+(o.financeAmount||0),0);
    const commission=del.reduce((s,o)=>s+(o.financeAmount||0)*((o.financeRate||0)/100),0);
    const received=ledSum("finance",c.name,"received");
    const adj=ledSum("finance",c.name,"adjustment");
    return{name:c.name,del,financed,commission,net:financed-commission,received,adj,balance:financed-commission-received+adj};
  }).filter(r=>r.del.length||r.received||r.adj);

  const totalCourier=courierRows.reduce((s,r)=>s+r.balance,0);
  const totalFinance=financeRows.reduce((s,r)=>s+r.balance,0);

  async function addEntry(){
    const v=parseFloat(amount);
    if(!v||(kind==="received"&&v<=0)){showToast("اكتب مبلغ صحيح","error");return;}
    if(!window.confirm((kind==="received"?"تسجيل استلام ":"تسجيل تسوية ")+fmt(v)+" ج.م من "+sel.name+"؟"))return;
    setBusy(true);
    try{
      await sb("settlement_ledger","POST",{party_type:sel.type,party:sel.name,kind,amount:v,note:note.trim(),created_by:user.name});
      setAmount("");setNote("");showToast("تم التسجيل ✅");await loadLedger();
    }catch(e){showToast("خطأ: "+e.message,"error");}
    setBusy(false);
  }
  async function voidEntry(l){
    if(!window.confirm("إلغاء القيد ده؟ (هيتسجل قيد عكسي ومش هيتمسح)"))return;
    setBusy(true);
    try{
      await sb("settlement_ledger","POST",{party_type:l.party_type,party:l.party,kind:l.kind,amount:-parseFloat(l.amount),note:"إلغاء قيد #"+l.id+(l.note?" — "+l.note:""),created_by:user.name,reversal_of:l.id});
      showToast("تم الإلغاء");await loadLedger();
    }catch(e){showToast("خطأ: "+e.message,"error");}
    setBusy(false);
  }
  function saveShipCost(o,val){
    const v=parseFloat(val)||0;
    if(v===(o.shippingCost||0))return;
    dbUpdateOrder({...o,shippingCost:v,lastActionAt:Date.now(),auditLog:[...(o.auditLog||[]),{by:user.name,at:now(),action:"تعديل تكلفة الشحن",details:(o.shippingCost||0)+" ← "+v}]});
  }

  const cardS={...S.dashCard,marginBottom:12,cursor:"pointer"};
  const balColor=b=>b>0?"#b45309":b<0?"#1d4ed8":"#15803d";

  // ── statement of one party
  if(sel){
    const isC=sel.type==="courier";
    const row=(isC?courierRows:financeRows).find(r=>r.name===sel.name)||{del:[],rej:[],balance:0,received:0,adj:0};
    const entries=ledger.filter(l=>l.party_type===sel.type&&l.party===sel.name);
    const reversed=new Set(entries.filter(l=>l.reversal_of).map(l=>l.reversal_of));
    return(
      <div style={S.pageWrap}>
        <button style={{...S.iconBtn,marginBottom:12}} onClick={()=>setSel(null)}>← رجوع</button>
        <h1 style={S.pageTitle}>{isC?"🚚":"🏦"} {sel.name}</h1>
        <div style={{...S.dashCard,marginBottom:14}}>
          {isC?(<div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(130px,1fr))",gap:10,fontSize:13}}>
            <div>مطلوب تحصيله<br/><b>{fmt(row.cod)}</b></div><div>تكلفة الشحن<br/><b>− {fmt(row.ship)}</b></div>
            <div>رسوم المرتجع<br/><b>− {fmt(row.ret)}</b></div><div>استلمت منه<br/><b>− {fmt(row.received)}</b></div>
            <div>تسويات<br/><b>{fmt(row.adj)}</b></div>
          </div>):(<div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(130px,1fr))",gap:10,fontSize:13}}>
            <div>إجمالي التقسيط<br/><b>{fmt(row.financed)}</b></div><div>العمولة<br/><b>− {fmt(row.commission)}</b></div>
            <div>صافي المستحق<br/><b>{fmt(row.net)}</b></div><div>حوّلوا لي<br/><b>− {fmt(row.received)}</b></div>
            <div>تسويات<br/><b>{fmt(row.adj)}</b></div>
          </div>)}
          <div style={{marginTop:12,fontSize:17,fontWeight:800,color:balColor(row.balance)}}>
            {isC?(row.balance>=0?"عليه لهولمن: ":"لهولمن عليه فرق: "):"باقي لي عند الشركة: "}{fmt(Math.abs(row.balance))} ج.م{isC&&row.balance<0?" (هولمن مدينة له)":""}
          </div>
          {isC&&row.missingShip>0&&<div style={{marginTop:8,fontSize:12,color:"#b45309"}}>⚠️ في {row.missingShip} أوردر متسلّم من غير تكلفة شحن مسجّلة — اكتبها في الجدول تحت.</div>}
        </div>

        <div style={{...S.dashCard,marginBottom:14}}>
          <div style={S.dashCardTitle}>{isC?"تسجيل استلام فلوس من المندوب/الشركة":"تسجيل تحويل من الشركة"}</div>
          <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
            <select style={{...S.input,flex:"0 0 150px"}} value={kind} onChange={e=>setKind(e.target.value)}>
              <option value="received">{isC?"استلمت فلوس":"حوّلوا لي"}</option>
              <option value="adjustment">تسوية / رصيد افتتاحي (+ عليهم / − لهم)</option>
            </select>
            <input style={{...S.input,flex:"0 0 140px"}} type="number" placeholder="المبلغ" value={amount} onChange={e=>setAmount(e.target.value)}/>
            <input style={{...S.input,flex:1,minWidth:150}} placeholder="ملاحظة (اختياري)" value={note} onChange={e=>setNote(e.target.value)}/>
            <button style={{...S.btn,width:"auto",padding:"10px 18px"}} disabled={busy} onClick={addEntry}>تسجيل</button>
          </div>
        </div>

        <div style={{...S.dashCard,marginBottom:14}}>
          <div style={S.dashCardTitle}>سجل الحركات</div>
          {entries.length===0&&<div style={{color:"#94a3b8",fontSize:13}}>لا توجد حركات</div>}
          {entries.map(l=>{
            const isRev=!!l.reversal_of,wasRev=reversed.has(l.id);
            return(<div key={l.id} style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,padding:"8px 0",borderBottom:"1px solid #f1f5f9",opacity:(isRev||wasRev)?.55:1,fontSize:13}}>
              <div><b>{l.kind==="received"?(isC?"استلام":"تحويل"):"تسوية"}</b> {fmt(parseFloat(l.amount))} ج.م{wasRev?" (ملغي)":""}
                <div style={{fontSize:11,color:"#94a3b8"}}>{new Date(l.created_at).toLocaleString("ar-EG")} — {l.created_by}{l.note?" — "+l.note:""}</div></div>
              {!isRev&&!wasRev&&<button style={{...S.iconBtn,color:"#ef4444",borderColor:"#fecaca",padding:"3px 8px",fontSize:11}} disabled={busy} onClick={()=>voidEntry(l)}>إلغاء</button>}
            </div>);
          })}
        </div>

        <div style={S.dashCard}>
          <div style={S.dashCardTitle}>الأوردرات ({row.del.length+(row.rej?row.rej.length:0)})</div>
          <div style={{overflowX:"auto"}}>
          <table style={S.table}><thead><tr>
            <th style={S.th}>الأوردر</th><th style={S.th}>العميل</th><th style={S.th}>الحالة</th>
            {isC?<><th style={S.th}>التحصيل</th><th style={S.th}>الشحن</th><th style={S.th}>رسم المرتجع</th></>:<><th style={S.th}>المبلغ</th><th style={S.th}>العمولة</th></>}
          </tr></thead><tbody>
            {[...row.del,...(row.rej||[])].sort((a,b)=>(b.closedTs||0)-(a.closedTs||0)).map(o=>(
              <tr key={o.id}>
                <td style={S.td}>{o.id}</td><td style={S.td}>{o.customerName}</td>
                <td style={S.td}>{o.status==="delivered"?"✅ تم":"↩️ مرتجع"}</td>
                {isC?<>
                  <td style={S.td}>{o.status==="delivered"?fmt(codOf(o)):"—"}</td>
                  <td style={S.td}>{o.status==="delivered"?<input style={{...S.input,width:80,padding:"4px 6px",fontSize:12}} type="number" defaultValue={o.shippingCost||""} placeholder="0" onBlur={e=>saveShipCost(o,e.target.value)}/>:"—"}</td>
                  <td style={S.td}>{o.status==="rejected"?fmt(o.returnFee||0):"—"}</td>
                </>:<>
                  <td style={S.td}>{fmt(o.financeAmount||0)}</td>
                  <td style={S.td}>{fmt((o.financeAmount||0)*((o.financeRate||0)/100))} ({o.financeRate||0}%)</td>
                </>}
              </tr>
            ))}
          </tbody></table></div>
        </div>
      </div>
    );
  }

  return(
    <div style={S.pageWrap}>
      <div style={S.pageHeader}><h1 style={S.pageTitle}>🏦 التسويات</h1>
        <div style={{fontSize:12,color:"#64748b"}}>بتحسب من الأوردرات اللي اتسلّمت أو رجعت بعد تفعيل الميزة بس. الأرصدة القديمة تتسجّل كـ «تسوية / رصيد افتتاحي» جوه كل طرف.</div>
      </div>
      <div style={{display:"flex",gap:8,marginBottom:14}}>
        <button style={{...S.tabBtn,...(tab==="couriers"?S.tabBtnActive:{})}} onClick={()=>setTab("couriers")}>🚚 شركات الشحن والمناديب</button>
        <button style={{...S.tabBtn,...(tab==="finance"?S.tabBtnActive:{})}} onClick={()=>setTab("finance")}>🏦 شركات التقسيط</button>
      </div>
      {!loaded&&<div style={{color:"#94a3b8"}}>جاري التحميل...</div>}
      {tab==="couriers"&&<>
        <div style={{...S.dashCard,marginBottom:12,fontWeight:800,color:balColor(totalCourier)}}>إجمالي اللي عند الشحن لهولمن: {fmt(totalCourier)} ج.م</div>
        {courierRows.length===0&&loaded&&<div style={{...S.dashCard,color:"#94a3b8",textAlign:"center"}}>لسه مفيش أوردرات متسلّمة بعد التفعيل. أو افتح أي مندوب من القائمة بعد أول تسليم.</div>}
        {courierRows.map(r=>(
          <div key={r.name} style={cardS} onClick={()=>setSel({type:"courier",name:r.name})}>
            <div style={{display:"flex",justifyContent:"space-between",gap:8}}>
              <b>{r.name}</b><b style={{color:balColor(r.balance)}}>{fmt(r.balance)} ج.م</b>
            </div>
            <div style={{fontSize:12,color:"#64748b",marginTop:4}}>{r.del.length} متسلّم • {r.rej.length} مرتجع • تحصيل {fmt(r.cod)} − شحن {fmt(r.ship)} − مرتجع {fmt(r.ret)} − استلمت {fmt(r.received)}{r.missingShip>0?" • ⚠️ "+r.missingShip+" من غير تكلفة شحن":""}</div>
          </div>))}
        {courierNames.filter(n=>!courierRows.find(r=>r.name===n)).length>0&&<div style={{fontSize:12,color:"#94a3b8",marginTop:8}}>
          لسه ماظهرش حركة: {courierNames.filter(n=>!courierRows.find(r=>r.name===n)).map(n=><button key={n} style={{...S.iconBtn,margin:3,fontSize:11}} onClick={()=>setSel({type:"courier",name:n})}>{n}</button>)}</div>}
      </>}
      {tab==="finance"&&<>
        <div style={{...S.dashCard,marginBottom:12,fontWeight:800,color:balColor(totalFinance)}}>إجمالي المتبقي لك عند شركات التقسيط: {fmt(totalFinance)} ج.م</div>
        {financeCompanies.length===0&&<div style={{...S.dashCard,color:"#94a3b8",textAlign:"center"}}>ضيف شركات التقسيط (أمان، فاليو...) من الإعدادات أولاً.</div>}
        {financeRows.map(r=>(
          <div key={r.name} style={cardS} onClick={()=>setSel({type:"finance",name:r.name})}>
            <div style={{display:"flex",justifyContent:"space-between",gap:8}}><b>{r.name}</b><b style={{color:balColor(r.balance)}}>باقي {fmt(r.balance)} ج.م</b></div>
            <div style={{fontSize:12,color:"#64748b",marginTop:4}}>{r.del.length} أوردر • تقسيط {fmt(r.financed)} − عمولة {fmt(r.commission)} = {fmt(r.net)} • حوّلوا {fmt(r.received)}</div>
          </div>))}
        {financeCompanies.filter(c=>!financeRows.find(r=>r.name===c.name)).length>0&&<div style={{fontSize:12,color:"#94a3b8",marginTop:8}}>
          لسه ماظهرش حركة: {financeCompanies.filter(c=>!financeRows.find(r=>r.name===c.name)).map(c=><button key={c.id} style={{...S.iconBtn,margin:3,fontSize:11}} onClick={()=>setSel({type:"finance",name:c.name})}>{c.name}</button>)}</div>}
      </>}
    </div>
  );
}

// ─── STOCK (multi-warehouse, append-only ledger) ────────────────────────────
const StockContext = createContext({warehouses:[],bal:[],mins:[],reserved:{},refresh:()=>{}});
function balOf(bal,product,wh){ // wh null = all warehouses; returns null if never counted
  const rows=bal.filter(b=>b.product===product&&(wh==null||b.warehouse_id===wh));
  return rows.length?rows.reduce((s,b)=>s+(parseFloat(b.qty)||0),0):null;
}

function StockAvailability({items,warehouseId}){
  const {warehouses,bal,reserved}=useContext(StockContext);
  const rows=(items||[]).filter(i=>i.name&&i.name.trim());
  if(!rows.length)return null;
  const wname=warehouseId?((warehouses.find(w=>w.id===warehouseId)||{}).name||""):"كل المخازن";
  return(
    <div style={{background:"#f8fafc",border:"1px solid #e2e8f0",borderRadius:8,padding:"8px 12px",marginBottom:10,fontSize:12}}>
      <div style={{color:"#64748b",marginBottom:4}}>المخزون ({wname})</div>
      {rows.map((it,i)=>{
        const name=it.name.trim(),q=parseInt(it.qty)||1;
        const b=balOf(bal,name,warehouseId||null);
        const res=reserved[name]||0;
        if(b===null)return <div key={i} style={{color:"#94a3b8"}}>{name}: غير مُجرد (مش هيتخصم)</div>;
        const short=b<q;
        return <div key={i} style={{color:short?"#dc2626":"#15803d",fontWeight:short?700:400}}>{name}: متاح {b} • محجوز (مؤكد) {res} • مطلوب {q}{short?" ⚠️ مش كفاية":""}</div>;
      })}
    </div>
  );
}

function StockPage({user,products,orders,showToast}){
  const {warehouses,bal,mins,reserved,refresh}=useContext(StockContext);
  const isAdmin=(user.roles||[]).includes("admin");
  const [panel,setPanel]=useState(null); // {type:'count'|'transfer'|'history',product}
  const [counts,setCounts]=useState({});
  const [tf,setTf]=useState({from:"",to:"",qty:""});
  const [hist,setHist]=useState([]);
  const [busy,setBusy]=useState(false);
  useEffect(()=>{refresh();},[]);
  const names=[...new Set([...(products||[]),...bal.map(b=>b.product)])].filter(Boolean);
  const minOf=n=>{const m=mins.find(x=>x.product===n);return m?parseFloat(m.min_qty)||0:0;};
  const rows=names.map(n=>{
    const per=warehouses.map(w=>balOf(bal,n,w.id));
    const tracked=per.some(x=>x!==null);
    const total=per.reduce((s,x)=>s+(x||0),0);
    const res=reserved[n]||0;
    return{n,per,tracked,total,res,avail:total-res,min:minOf(n)};
  });
  const low=rows.filter(r=>r.tracked&&r.min>0&&r.avail<=r.min);
  const untracked=rows.filter(r=>!r.tracked).length;

  async function saveCount(){
    const p=panel.product,out=[];
    warehouses.forEach(w=>{
      const v=counts[w.id];
      if(v===undefined||v==="")return;
      const target=parseFloat(v);
      if(isNaN(target)||target<0)return;
      const cur=balOf(bal,p,w.id)||0;
      out.push({product:p,warehouse_id:w.id,qty:target-cur,kind:"count",note:"جرد: الكمية الفعلية "+target+" (كان "+cur+")",created_by:user.name});
    });
    if(!out.length){showToast("اكتب الكمية الفعلية في مخزن واحد على الأقل","error");return;}
    if(!window.confirm("تأكيد الجرد لـ "+p+"؟"))return;
    setBusy(true);
    try{await sb("stock_ledger","POST",out);showToast("تم الجرد ✅");setPanel(null);setCounts({});await refresh();}
    catch(e){showToast("خطأ: "+e.message,"error");}
    setBusy(false);
  }
  async function saveTransfer(){
    const q=parseFloat(tf.qty),from=parseInt(tf.from),to=parseInt(tf.to);
    if(!from||!to||from===to||!(q>0)){showToast("اختار مخزنين مختلفين وكمية صحيحة","error");return;}
    const have=balOf(bal,panel.product,from)||0;
    if(q>have){showToast("الكمية أكبر من المتاح في المخزن المصدر ("+have+")","error");return;}
    setBusy(true);
    try{
      const note="تحويل من "+(warehouses.find(w=>w.id===from)||{}).name+" إلى "+(warehouses.find(w=>w.id===to)||{}).name;
      await sb("stock_ledger","POST",[
        {product:panel.product,warehouse_id:from,qty:-q,kind:"transfer",note,created_by:user.name},
        {product:panel.product,warehouse_id:to,qty:q,kind:"transfer",note,created_by:user.name}]);
      showToast("تم التحويل ✅");setPanel(null);setTf({from:"",to:"",qty:""});await refresh();
    }catch(e){showToast("خطأ: "+e.message,"error");}
    setBusy(false);
  }
  async function openHistory(p){
    setPanel({type:"history",product:p});setHist([]);
    try{setHist(await sb("stock_ledger?select=*&product=eq."+encodeURIComponent(p)+"&order=id.desc&limit=100"));}catch(e){showToast("تعذر تحميل الحركات","error");}
  }
  async function saveMin(n,val){
    const v=parseFloat(val)||0;
    if(v===minOf(n))return;
    try{
      const r=await sb("stock_min?product=eq."+encodeURIComponent(n),"PATCH",{min_qty:v});
      if(!r.length)await sb("stock_min","POST",{product:n,min_qty:v});
      showToast("تم حفظ الحد الأدنى");await refresh();
    }catch(e){showToast("خطأ: "+e.message,"error");}
  }
  const wn=id=>(warehouses.find(w=>w.id===id)||{}).name||id;

  return(
    <div style={S.pageWrap}>
      <div style={S.pageHeader}><h1 style={S.pageTitle}>📦 المخزن</h1>
        <div style={{fontSize:12,color:"#64748b"}}>الخصم بيحصل لما الأوردر يتحوّل «تم الشحن» من المخزن اللي بتختاره. المحجوز = أوردرات مؤكدة لسه ماتشحنتش. المنتج اللي ماتجردش مش بيتخصم.</div>
      </div>
      {low.length>0&&<div style={{...S.dashCard,marginBottom:12,background:"#fef2f2",borderColor:"#fecaca"}}>
        <b style={{color:"#b91c1c"}}>⚠️ نقص في {low.length} منتج</b>
        {low.map(r=><div key={r.n} style={{fontSize:13,color:"#b91c1c",marginTop:4}}>{r.n}: متاح {r.avail} (الحد الأدنى {r.min})</div>)}
      </div>}
      {untracked>0&&<div style={{fontSize:12,color:"#b45309",marginBottom:10}}>{untracked} منتج لسه ماتجردش — اضغط «جرد» عليه عشان يبدأ يتتبّع.</div>}
      <div style={{...S.dashCard,overflowX:"auto"}}>
        <table style={S.table}><thead><tr>
          <th style={S.th}>المنتج</th>
          {warehouses.map(w=><th key={w.id} style={S.th}>{w.name}</th>)}
          <th style={S.th}>الإجمالي</th><th style={S.th}>محجوز</th><th style={S.th}>المتاح</th><th style={S.th}>حد أدنى</th><th style={S.th}></th>
        </tr></thead><tbody>
          {rows.map(r=>{const isLow=r.tracked&&r.min>0&&r.avail<=r.min;return(
            <tr key={r.n} style={{background:isLow?"#fef2f2":undefined}}>
              <td style={S.td}>{r.n}</td>
              {r.per.map((x,i)=><td key={i} style={S.td}>{x===null?"—":x}</td>)}
              <td style={S.td}>{r.tracked?r.total:"—"}</td>
              <td style={S.td}>{r.res||0}</td>
              <td style={{...S.td,fontWeight:700,color:r.tracked&&r.avail<0?"#dc2626":"#0f172a"}}>{r.tracked?r.avail:"غير مُجرد"}</td>
              <td style={S.td}>{isAdmin?<input style={{...S.input,width:64,padding:"3px 6px",fontSize:12}} type="number" min="0" defaultValue={r.min||""} placeholder="0" onBlur={e=>saveMin(r.n,e.target.value)}/>:(r.min||"—")}</td>
              <td style={S.td}><div style={{display:"flex",gap:4,flexWrap:"wrap"}}>
                {isAdmin&&<button style={{...S.iconBtn,fontSize:11,padding:"3px 8px"}} onClick={()=>{setCounts({});setPanel({type:"count",product:r.n});}}>جرد</button>}
                {isAdmin&&r.tracked&&<button style={{...S.iconBtn,fontSize:11,padding:"3px 8px"}} onClick={()=>{setTf({from:"",to:"",qty:""});setPanel({type:"transfer",product:r.n});}}>تحويل</button>}
                <button style={{...S.iconBtn,fontSize:11,padding:"3px 8px"}} onClick={()=>openHistory(r.n)}>حركات</button>
              </div></td>
            </tr>);})}
        </tbody></table>
      </div>

      {panel&&<div style={{...S.dashCard,marginTop:14}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
          <div style={S.dashCardTitle}>{panel.type==="count"?"جرد":panel.type==="transfer"?"تحويل بين المخازن":"حركات"} — {panel.product}</div>
          <button style={{...S.iconBtn,fontSize:12}} onClick={()=>setPanel(null)}>✕</button>
        </div>
        {panel.type==="count"&&<>
          <div style={{fontSize:12,color:"#64748b",marginBottom:8}}>اكتب الكمية الفعلية اللي عدّيتها في كل مخزن (سيب الخانة فاضية لو مش هتجرد المخزن ده). السيستم بيسجّل الفرق.</div>
          <div style={S.formGrid}>{warehouses.map(w=>(
            <div key={w.id}><div style={S.subLabel}>{w.name} (دلوقتي: {balOf(bal,panel.product,w.id)===null?"غير مُجرد":balOf(bal,panel.product,w.id)})</div>
              <input style={S.input} type="number" min="0" value={counts[w.id]??""} onChange={e=>setCounts({...counts,[w.id]:e.target.value})}/></div>))}</div>
          <button style={{...S.btn,marginTop:10,width:"auto",padding:"10px 20px"}} disabled={busy} onClick={saveCount}>حفظ الجرد</button>
        </>}
        {panel.type==="transfer"&&<>
          <div style={S.formGrid}>
            <div><div style={S.subLabel}>من</div><select style={S.input} value={tf.from} onChange={e=>setTf({...tf,from:e.target.value})}><option value="">—</option>{warehouses.map(w=><option key={w.id} value={w.id}>{w.name} ({balOf(bal,panel.product,w.id)??0})</option>)}</select></div>
            <div><div style={S.subLabel}>إلى</div><select style={S.input} value={tf.to} onChange={e=>setTf({...tf,to:e.target.value})}><option value="">—</option>{warehouses.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}</select></div>
            <div><div style={S.subLabel}>الكمية</div><input style={S.input} type="number" min="1" value={tf.qty} onChange={e=>setTf({...tf,qty:e.target.value})}/></div>
          </div>
          <button style={{...S.btn,marginTop:10,width:"auto",padding:"10px 20px"}} disabled={busy} onClick={saveTransfer}>تحويل</button>
        </>}
        {panel.type==="history"&&<div style={{maxHeight:320,overflowY:"auto"}}>
          {hist.length===0&&<div style={{color:"#94a3b8",fontSize:13}}>لا توجد حركات</div>}
          {hist.map(h=><div key={h.id} style={{display:"flex",justifyContent:"space-between",gap:8,padding:"6px 0",borderBottom:"1px solid #f1f5f9",fontSize:13}}>
            <div>{wn(h.warehouse_id)} • {h.kind==="count"?"جرد":h.kind==="ship"?"شحن":h.kind==="transfer"?"تحويل":h.kind}
              <div style={{fontSize:11,color:"#94a3b8"}}>{new Date(h.created_at).toLocaleString("ar-EG")} — {h.created_by}{h.note?" — "+h.note:""}</div></div>
            <b style={{color:h.qty<0?"#dc2626":"#15803d",direction:"ltr"}}>{h.qty>0?"+":""}{parseFloat(h.qty)}</b></div>)}
        </div>}
      </div>}
    </div>
  );
}

// ─── RETURNS (receive rejected orders back) ─────────────────────────────────
function ReturnsPage({orders,user,showToast,receipts,refreshReturns}){
  const {warehouses,refresh}=useContext(StockContext);
  const [tab,setTab]=useState("pending");
  const [open,setOpen]=useState(null);
  const [form,setForm]=useState({});   // {product:{good,damaged}}
  const [wh,setWh]=useState(1);
  const [note,setNote]=useState("");
  const [busy,setBusy]=useState(false);
  const done=new Set(receipts.map(r=>r.order_id));
  const pending=orders.filter(o=>o.status==="rejected"&&(o.closedTs||0)>0&&!done.has(o.id)).sort((a,b)=>(a.closedTs||0)-(b.closedTs||0));
  const grouped={};
  receipts.forEach(r=>{(grouped[r.order_id]=grouped[r.order_id]||[]).push(r);});
  const doneIds=Object.keys(grouped);
  const orderOf=id=>orders.find(o=>o.id===id);
  const ageDays=o=>Math.floor((Date.now()-(o.closedTs||Date.now()))/86400000);

  function start(o){
    const f={};
    (o.items||[]).forEach(i=>{const n=(i.name||"").trim();if(n)f[n]={good:String((f[n]?parseInt(f[n].good):0)+(parseInt(i.qty)||1)),damaged:"0"};});
    setForm(f);setWh(o.warehouseId||1);setNote("");setOpen(o.id);
  }
  function expected(o,n){return (o.items||[]).filter(i=>(i.name||"").trim()===n).reduce((s,i)=>s+(parseInt(i.qty)||1),0);}
  async function submit(o){
    const items=Object.keys(form).map(n=>({product:n,good:parseFloat(form[n].good)||0,damaged:parseFloat(form[n].damaged)||0}));
    for(const it of items){
      const ex=expected(o,it.product);
      if(it.good<0||it.damaged<0||it.good+it.damaged>ex){showToast("كميات "+it.product+" غلط (المباع "+ex+")","error");return;}
    }
    const missing=items.reduce((s,it)=>s+expected(o,it.product)-it.good-it.damaged,0);
    if(!window.confirm("تأكيد استلام المرتجع؟"+(missing>0?"\n⚠️ في "+missing+" قطعة ناقصة (ماتستلمتش) — هتتسجّل كفرق.":"")+"\nالعملية ماتتلغيش."))return;
    setBusy(true);
    try{
      await sb("rpc/receive_return","POST",{p_order:o.id,p_wh:wh,p_items:items,p_by:user.name,p_note:note});
      showToast("تم استلام المرتجع ✅");setOpen(null);await refreshReturns();await refresh();
    }catch(e){showToast("خطأ: "+e.message,"error");}
    setBusy(false);
  }
  return(
    <div style={S.pageWrap}>
      <div style={S.pageHeader}><h1 style={S.pageTitle}>↩️ المرتجعات</h1>
        <div style={{fontSize:12,color:"#64748b"}}>السليم بيرجع للمخزن اللي تختاره (لو المنتج كان اتخصم وقت الشحن). التالف بيتسجّل بس ومابيرجعش للرصيد. الأوردرات القديمة قبل التفعيل مش بتظهر هنا.</div>
      </div>
      <div style={{display:"flex",gap:8,marginBottom:14}}>
        <button style={{...S.tabBtn,...(tab==="pending"?S.tabBtnActive:{})}} onClick={()=>setTab("pending")}>بانتظار الاستلام ({pending.length})</button>
        <button style={{...S.tabBtn,...(tab==="done"?S.tabBtnActive:{})}} onClick={()=>setTab("done")}>تم الاستلام ({doneIds.length})</button>
      </div>
      {tab==="pending"&&<>
        {pending.length===0&&<div style={{...S.dashCard,color:"#94a3b8",textAlign:"center"}}>مفيش مرتجعات مستنية استلام</div>}
        {pending.map(o=>{const age=ageDays(o);return(
          <div key={o.id} style={{...S.dashCard,marginBottom:10}}>
            <div style={{display:"flex",justifyContent:"space-between",gap:8,flexWrap:"wrap"}}>
              <div><b>{o.id}</b> — {o.customerName}
                <div style={{fontSize:12,color:"#64748b"}}>مع: {o.shippingCompany||"—"} • السبب: {o.rejectReason||"—"} • من {age} يوم{age>=3?" ⚠️":""}</div>
                <div style={{fontSize:12,color:"#64748b"}}>{(o.items||[]).map(i=>i.name+" ×"+i.qty).join("، ")}</div></div>
              {open!==o.id&&<button style={{...S.btn,width:"auto",padding:"8px 16px"}} onClick={()=>start(o)}>استلام المرتجع</button>}
            </div>
            {open===o.id&&<div style={{marginTop:12,borderTop:"1px solid #f1f5f9",paddingTop:12}}>
              {Object.keys(form).map(n=>(
                <div key={n} style={{display:"grid",gridTemplateColumns:"1fr 90px 90px",gap:8,alignItems:"center",marginBottom:6}}>
                  <div style={{fontSize:13}}>{n} <span style={{color:"#94a3b8"}}>(المباع {expected(o,n)})</span></div>
                  <div><div style={S.subLabel}>سليم</div><input style={S.input} type="number" min="0" value={form[n].good} onChange={e=>setForm({...form,[n]:{...form[n],good:e.target.value}})}/></div>
                  <div><div style={S.subLabel}>تالف</div><input style={S.input} type="number" min="0" value={form[n].damaged} onChange={e=>setForm({...form,[n]:{...form[n],damaged:e.target.value}})}/></div>
                </div>))}
              <div style={S.formGrid}>
                <div><div style={S.subLabel}>يتسلّم في مخزن</div><select style={S.input} value={wh} onChange={e=>setWh(parseInt(e.target.value))}>{warehouses.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}</select></div>
                <div><div style={S.subLabel}>ملاحظة</div><input style={S.input} value={note} onChange={e=>setNote(e.target.value)}/></div>
              </div>
              <div style={{display:"flex",gap:8,marginTop:10}}>
                <button style={{...S.btn,width:"auto",padding:"10px 20px"}} disabled={busy} onClick={()=>submit(o)}>تأكيد الاستلام</button>
                <button style={{...S.iconBtn}} onClick={()=>setOpen(null)}>إلغاء</button>
              </div>
            </div>}
          </div>);})}
      </>}
      {tab==="done"&&<div style={S.dashCard}>
        {doneIds.length===0&&<div style={{color:"#94a3b8"}}>لا يوجد</div>}
        {doneIds.map(id=>{const rs=grouped[id],o=orderOf(id);return(
          <div key={id} style={{padding:"8px 0",borderBottom:"1px solid #f1f5f9",fontSize:13}}>
            <b>{id}</b>{o?" — "+o.customerName:""} • {new Date(rs[0].created_at).toLocaleString("ar-EG")} • {rs[0].created_by}
            {rs.map(r=><div key={r.id} style={{fontSize:12,color:"#64748b"}}>{r.product}: سليم {parseFloat(r.qty_good)} • تالف {parseFloat(r.qty_damaged)}{parseFloat(r.qty_expected)-parseFloat(r.qty_good)-parseFloat(r.qty_damaged)>0?" • ⚠️ ناقص "+(parseFloat(r.qty_expected)-parseFloat(r.qty_good)-parseFloat(r.qty_damaged)):""}</div>)}
          </div>);})}
      </div>}
    </div>
  );
}

function SettingsPage({quoteSettings,setQuoteSettings,shipping,setShipping,products,setProducts,commSettings,setCommSettings,reminderSettings,setReminderSettings,showToast,dbAddShipping,dbDeleteShipping,dbAddProduct,dbDeleteProduct,dbSaveSettings,dbAddFinance,dbUpdateFinance,dbUpdateShipping}){
  const [qf,setQf]=useState({...DEFAULT_QUOTE_SETTINGS,...(quoteSettings||{})});
  async function uploadStamp(e){
    const f=e.target.files&&e.target.files[0];
    if(!f)return;
    try{const d=await resizeImageToDataUrl(f);setQf(p=>({...p,stamp:d}));}
    catch(err){showToast(err.message,"error");}
  }
  async function saveQuoteSettings(){
    const v={...qf,validityDays:parseInt(qf.validityDays)||7};
    try{await dbSaveSettings("quote_settings",v);setQuoteSettings(v);showToast("تم حفظ إعدادات عرض السعر ✅");}
    catch(err){showToast("خطأ في الحفظ","error");}
  }
  const [shForm,setShForm]=useState({name:"",type:"company",phone:""});
  const [shErr,setShErr]=useState("");
  const financeCompanies=useContext(FinanceContext);
  const [fcForm,setFcForm]=useState({name:"",pct:""});
  async function addFc(){
    const name=fcForm.name.trim();
    if(!name){showToast("اكتب اسم الشركة","error");return;}
    if(financeCompanies.some(c=>c.name===name)){showToast("الشركة موجودة","error");return;}
    try{await dbAddFinance(name,parseFloat(fcForm.pct)||0);setFcForm({name:"",pct:""});showToast("تمت الإضافة ✅");}catch(e){showToast("خطأ: "+e.message,"error");}
  }
  const [pForm,setPForm]=useState("");
  const [pErr,setPErr]=useState("");
  async function addShipping(){
    if(!shForm.name.trim()){setShErr("اكتب الاسم");return;}
    if(shipping.find(s=>s.name===shForm.name.trim())){setShErr("موجود بالفعل");return;}
    try{await dbAddShipping({name:shForm.name.trim(),type:shForm.type,phone:shForm.phone.trim()});setShForm({name:"",type:"company",phone:""});setShErr("");showToast("تمت الإضافة ✅");}catch(e){setShErr("خطأ: "+e.message);}
  }
  async function delShipping(id){try{await dbDeleteShipping(id);showToast("تم الحذف");}catch(e){showToast("خطأ في الحذف","error");}}
  async function addProduct(){
    if(!pForm.trim()){setPErr("اكتب اسم المنتج");return;}
    if(products.includes(pForm.trim())){setPErr("المنتج موجود بالفعل");return;}
    try{await dbAddProduct(pForm.trim());setPForm("");setPErr("");showToast("تمت إضافة المنتج ✅");}catch(e){setPErr("خطأ: "+e.message);}
  }
  async function delProduct(name){try{await dbDeleteProduct(name);showToast("تم الحذف");}catch(e){showToast("خطأ في الحذف","error");}}
  const TL={company:"شركة شحن",delegate:"مندوب",other:"أخرى"};
  const TC={company:"#3b82f6",delegate:"#10b981",other:"#94a3b8"};
  const TB={company:"#dbeafe",delegate:"#d1fae5",other:"#f1f5f9"};
  return(
    <div style={S.pageWrap}>
      <div style={S.pageHeader}><h1 style={S.pageTitle}>الإعدادات</h1></div>
      <div style={{maxWidth:760}}>
        <div style={{...S.dashCard,marginBottom:16}}>
          <div style={S.dashCardTitle}>🏦 شركات التقسيط</div>
          <div style={{fontSize:12,color:"#64748b",marginBottom:10}}>أمان، فاليو، كونتات، سهولة... أي شركة بتدفع لك بدل العميل. العمولة بتتحسب وتتخزن على كل أوردر وقت تسجيله.</div>
          <div style={{display:"flex",gap:8,marginBottom:10,flexWrap:"wrap"}}>
            <input style={{...S.input,flex:1,minWidth:140}} placeholder="اسم الشركة" value={fcForm.name} onChange={e=>setFcForm({...fcForm,name:e.target.value})}/>
            <input style={{...S.input,flex:"0 0 110px"}} type="number" min="0" step="0.1" placeholder="العمولة %" value={fcForm.pct} onChange={e=>setFcForm({...fcForm,pct:e.target.value})}/>
            <button style={{...S.btn,width:"auto",padding:"10px 14px"}} onClick={addFc}>+ إضافة</button>
          </div>
          {financeCompanies.map(c=>(
            <div key={c.id} style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,padding:"7px 10px",background:"#f8fafc",borderRadius:7,border:"0.5px solid #e2e8f0",marginBottom:4,opacity:c.active===false?.5:1}}>
              <span style={{fontSize:13}}>{c.name}{c.active===false?" (موقوفة)":""}</span>
              <div style={{display:"flex",gap:6,alignItems:"center"}}>
                <input style={{...S.input,width:80,padding:"4px 6px",fontSize:12}} type="number" min="0" step="0.1" defaultValue={c.commission_pct} onBlur={e=>{const v=parseFloat(e.target.value)||0;if(v!==parseFloat(c.commission_pct))dbUpdateFinance(c.id,{commission_pct:v}).then(()=>showToast("تم حفظ النسبة")).catch(()=>showToast("خطأ","error"));}}/>
                <span style={{fontSize:12}}>%</span>
                <button style={{...S.iconBtn,fontSize:11,padding:"3px 8px"}} onClick={()=>dbUpdateFinance(c.id,{active:c.active===false}).catch(()=>showToast("خطأ","error"))}>{c.active===false?"تفعيل":"إيقاف"}</button>
              </div>
            </div>))}
        </div>
        <div style={{...S.dashCard,marginBottom:16}}>
          <div style={S.dashCardTitle}>↩️ رسم المرتجع لكل شركة/مندوب</div>
          <div style={{fontSize:12,color:"#64748b",marginBottom:10}}>بيتسجل تلقائي على الأوردر لما يتحوّل مرتجع، ويتخصم من حساب الشركة/المندوب.</div>
          {shipping.filter(s=>s.type!=="other").map(s=>(
            <div key={s.id} style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"7px 10px",background:"#f8fafc",borderRadius:7,border:"0.5px solid #e2e8f0",marginBottom:4}}>
              <span style={{fontSize:13}}>{s.name}</span>
              <div style={{display:"flex",gap:6,alignItems:"center"}}>
                <input style={{...S.input,width:90,padding:"4px 6px",fontSize:12}} type="number" min="0" defaultValue={s.return_fee||0} onBlur={e=>{const v=parseFloat(e.target.value)||0;if(v!==(parseFloat(s.return_fee)||0))dbUpdateShipping(s.id,{return_fee:v}).then(()=>showToast("تم الحفظ")).catch(()=>showToast("خطأ","error"));}}/>
                <span style={{fontSize:12}}>ج.م</span>
              </div>
            </div>))}
        </div>
      </div>
      <div style={{maxWidth:900}}>
        <div style={{...S.dashCard,marginBottom:16}}>
          <div style={S.dashCardTitle}>⏰ إعدادات التذكيرات</div>
          <div style={{fontSize:12,color:"#64748b",marginBottom:12}}>تنبيه لما أوردر يتجاوز الوقت المحدد من غير حركة</div>
          <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(160px,1fr))",gap:12}}>
            {[{key:"pending",label:"في الانتظار",color:"#f59e0b"},{key:"confirmed",label:"مؤكد",color:"#3b82f6"},{key:"shipped",label:"تم الشحن",color:"#8b5cf6"}].map(item=>(
              <div key={item.key} style={{background:"#f8fafc",borderRadius:8,padding:"12px 14px",border:"0.5px solid #e2e8f0"}}>
                <div style={{display:"flex",alignItems:"center",gap:6,marginBottom:8}}>
                  <span style={{...S.statusBadge,color:item.color,background:"#f8fafc",border:"1px solid "+item.color,fontSize:10}}>{item.label}</span>
                </div>
                <div style={S.subLabel}>حد التنبيه (ساعات)</div>
                <input style={S.input} type="number" min="1" max="168" value={reminderSettings[item.key]} onChange={e=>{const v={...reminderSettings,[item.key]:parseInt(e.target.value)||24};setReminderSettings(v);dbSaveSettings("reminder_settings",v);}}/>
                <div style={{fontSize:11,color:"#94a3b8",marginTop:4}}>لو عدى {reminderSettings[item.key]} ساعة بيظهر تنبيه</div>
              </div>
            ))}
          </div>
        </div>
        <div style={{...S.dashCard,marginBottom:16}}>
          <div style={S.dashCardTitle}>💰 إعدادات العمولة</div>
          <div style={{display:"flex",gap:12,alignItems:"flex-end",flexWrap:"wrap"}}>
            <div style={{flex:1,minWidth:160}}>
              <div style={S.subLabel}>نوع العمولة</div>
              <select style={S.input} value={commSettings.type} onChange={e=>{const v={...commSettings,type:e.target.value};setCommSettings(v);dbSaveSettings("comm_settings",v);}}>
                <option value="percent">نسبة مئوية (%)</option>
                <option value="fixed">مبلغ ثابت (ج.م)</option>
              </select>
            </div>
            <div style={{flex:1,minWidth:120}}>
              <div style={S.subLabel}>{commSettings.type==="percent"?"النسبة %":"المبلغ ج.م"}</div>
              <input style={S.input} type="number" min="0" value={commSettings.value} onChange={e=>{const v={...commSettings,value:parseFloat(e.target.value)||0};setCommSettings(v);dbSaveSettings("comm_settings",v);}}/>
            </div>
            <div style={{background:"#f0fdf4",border:"1px solid #bbf7d0",borderRadius:8,padding:"10px 14px",fontSize:13,color:"#15803d"}}>
              {commSettings.type==="percent"?"مثال: 1000 ج.م → "+Math.round(1000*commSettings.value/100)+" ج.م":"كل أوردر → "+commSettings.value+" ج.م ثابت"}
            </div>
          </div>
        </div>
        <div style={{...S.dashCard,marginBottom:16}}>
          <div style={S.dashCardTitle}>🧾 إعدادات عرض السعر</div>
          <div style={{fontSize:12,color:"#64748b",marginBottom:12}}>البيانات دي بتظهر في أعلى كل عرض سعر، والختم بيظهر في آخره</div>
          <div style={S.formGrid}>
            <div><div style={S.subLabel}>اسم الشركة</div><input style={S.input} value={qf.companyName} onChange={e=>setQf({...qf,companyName:e.target.value})}/></div>
            <div><div style={S.subLabel}>السطر الفرعي</div><input style={S.input} value={qf.tagline} onChange={e=>setQf({...qf,tagline:e.target.value})}/></div>
            <div><div style={S.subLabel}>صلاحية العرض الافتراضية (أيام)</div><input style={S.input} type="number" min="1" value={qf.validityDays} onChange={e=>setQf({...qf,validityDays:e.target.value})}/></div>
            <div><div style={S.subLabel}>اسم المسؤول (التوقيع)</div><input style={S.input} value={qf.signatory} onChange={e=>setQf({...qf,signatory:e.target.value})}/></div>
          </div>
          <div style={{marginTop:12}}>
            <div style={S.subLabel}>بيانات الشركة (عنوان، تليفونات، سجل تجاري، ضريبي...) — كل سطر في سطر</div>
            <textarea style={{...S.input,minHeight:100,resize:"vertical"}} value={qf.details} onChange={e=>setQf({...qf,details:e.target.value})}/>
          </div>
          <div style={{marginTop:12}}>
            <div style={S.subLabel}>الشروط والأحكام (تظهر أسفل العرض)</div>
            <textarea style={{...S.input,minHeight:100,resize:"vertical"}} value={qf.terms} onChange={e=>setQf({...qf,terms:e.target.value})}/>
          </div>
          <div style={{marginTop:12}}>
            <div style={S.subLabel}>صورة الختم (يفضل PNG بخلفية شفافة)</div>
            <div style={{display:"flex",alignItems:"center",gap:14,flexWrap:"wrap"}}>
              {qf.stamp?<img src={qf.stamp} alt="stamp" style={{width:90,height:90,objectFit:"contain",border:"1px dashed #cbd5e1",borderRadius:8,background:"#f8fafc"}}/>:<div style={{width:90,height:90,border:"1px dashed #cbd5e1",borderRadius:8,display:"flex",alignItems:"center",justifyContent:"center",color:"#94a3b8",fontSize:11}}>لا يوجد ختم</div>}
              <div style={{display:"flex",flexDirection:"column",gap:8}}>
                <input type="file" accept="image/*" onChange={uploadStamp}/>
                {qf.stamp&&<button style={{background:"#fee2e2",color:"#dc2626",border:"none",borderRadius:8,padding:"6px 12px",cursor:"pointer",fontFamily:"inherit",width:"fit-content"}} onClick={()=>setQf({...qf,stamp:""})}>مسح الختم</button>}
                <label style={{fontSize:13,display:"flex",gap:6,alignItems:"center"}}><input type="checkbox" checked={qf.showStamp!==false} onChange={e=>setQf({...qf,showStamp:e.target.checked})}/> إظهار الختم في العرض</label>
              </div>
            </div>
          </div>
          <button style={{...S.btn,marginTop:16,width:"auto",padding:"12px 28px"}} onClick={saveQuoteSettings}>💾 حفظ إعدادات عرض السعر</button>
        </div>
        <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(300px,1fr))",gap:16}}>
          <div style={S.dashCard}>
            <div style={S.dashCardTitle}>📦 إدارة المنتجات</div>
            <div style={{display:"flex",gap:8,marginBottom:10}}>
              <input style={{...S.input,flex:1}} placeholder="اسم المنتج..." value={pForm} onChange={e=>setPForm(e.target.value)} onKeyDown={e=>e.key==="Enter"&&addProduct()}/>
              <button style={{...S.btn,width:"auto",padding:"10px 14px"}} onClick={addProduct}>+ إضافة</button>
            </div>
            {pErr&&<div style={{...S.err,marginBottom:8}}>{pErr}</div>}
            <div style={{maxHeight:300,overflowY:"auto",display:"flex",flexDirection:"column",gap:4}}>
              {products.map(p=>(
                <div key={p} style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"7px 10px",background:"#f8fafc",borderRadius:7,border:"0.5px solid #e2e8f0"}}>
                  <span style={{fontSize:13,color:"#374151"}}>📦 {p}</span>
                  <button style={{...S.iconBtn,color:"#ef4444",borderColor:"#fecaca",padding:"3px 8px",fontSize:11}} onClick={()=>delProduct(p)}>🗑️</button>
                </div>
              ))}
            </div>
          </div>
          <div style={S.dashCard}>
            <div style={S.dashCardTitle}>🚚 شركات الشحن والمناديب</div>
            <div style={{display:"flex",gap:6,marginBottom:8,flexWrap:"wrap"}}>
              <select style={{...S.input,width:"auto",flex:"0 0 110px"}} value={shForm.type} onChange={e=>setShForm(p=>({...p,type:e.target.value,phone:""}))}>
                <option value="company">شركة شحن</option>
                <option value="delegate">مندوب</option>
                <option value="other">أخرى</option>
              </select>
              <input style={{...S.input,flex:1,minWidth:110}} placeholder="الاسم..." value={shForm.name} onChange={e=>setShForm(p=>({...p,name:e.target.value}))}/>
              {shForm.type==="delegate"&&<input style={{...S.input,flex:"0 0 120px"}} placeholder="رقم التليفون" value={shForm.phone} onChange={e=>setShForm(p=>({...p,phone:e.target.value}))}/>}
              <button style={{...S.btn,width:"auto",padding:"10px 12px"}} onClick={addShipping}>+ إضافة</button>
            </div>
            {shErr&&<div style={{...S.err,marginBottom:8}}>{shErr}</div>}
            <div style={{maxHeight:300,overflowY:"auto",display:"flex",flexDirection:"column",gap:4}}>
              {shipping.map(s=>(
                <div key={s.id} style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"7px 10px",background:"#f8fafc",borderRadius:7,border:"0.5px solid #e2e8f0"}}>
                  <div style={{display:"flex",alignItems:"center",gap:6}}>
                    <span style={{...S.statusBadge,color:TC[s.type],background:TB[s.type],fontSize:10}}>{TL[s.type]}</span>
                    <span style={{fontSize:13,color:"#374151"}}>{s.name}</span>
                    {s.type==="delegate"&&s.phone&&<span style={{fontSize:11,color:"#64748b"}}>📞 {s.phone}</span>}
                  </div>
                  <button style={{...S.iconBtn,color:"#ef4444",borderColor:"#fecaca",padding:"3px 8px",fontSize:11}} onClick={()=>delShipping(s.id)}>🗑️</button>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function UsersPage({users,setUsers,currentUser,showToast,dbAddUser,dbUpdateUser,dbDeleteUser}){
  const [showForm,setShowForm]=useState(false);
  const [editUser,setEditUser]=useState(null);
  const [form,setForm]=useState({name:"",username:"",password:"",roles:["sales"]});
  const [err,setErr]=useState("");
  function openAdd(){setEditUser(null);setForm({name:"",username:"",password:"",roles:["sales"]});setErr("");setShowForm(true);}
  function openEdit(u){setEditUser(u);setForm({name:u.name,username:u.username,password:u.password,roles:[...u.roles]});setErr("");setShowForm(true);}
  function toggleRole(r){setForm(p=>{const has=p.roles.includes(r);if(has&&p.roles.length===1)return p;return{...p,roles:has?p.roles.filter(x=>x!==r):[...p.roles,r]};});}
  async function save(){
    if(!form.name.trim()||!form.username.trim()||!form.password.trim()){setErr("من فضلك املأ كل الحقول");return;}
    if(users.find(u=>u.username===form.username.trim()&&u.id!==editUser?.id)){setErr("اسم المستخدم موجود بالفعل");return;}
    try{
      if(editUser){await dbUpdateUser({...editUser,...form,username:form.username.trim()});showToast("تم تعديل المستخدم ✅");}
      else{await dbAddUser({...form,username:form.username.trim()});showToast("تم إضافة المستخدم ✅");}
      setShowForm(false);
    }catch(e){setErr("خطأ: "+e.message);}
  }
  async function del(u){
    if(u.id===currentUser.id){showToast("مش تقدر تمسح نفسك","error");return;}
    if(!window.confirm("هتمسح "+u.name+"؟"))return;
    try{await dbDeleteUser(u.id);showToast("تم مسح المستخدم");}catch(e){showToast("خطأ في المسح","error");}
  }
  return(
    <div style={S.pageWrap}>
      <div style={{...S.pageHeader,display:"flex",justifyContent:"space-between",alignItems:"flex-start"}}>
        <h1 style={S.pageTitle}>إدارة المستخدمين</h1>
        <button style={{...S.btn,width:"auto",padding:"10px 20px"}} onClick={openAdd}>+ إضافة مستخدم</button>
      </div>
      <div style={{background:"#fff",borderRadius:12,border:"1px solid #e2e8f0",overflow:"hidden"}}>
        <table style={{...S.table,width:"100%"}}>
          <thead><tr style={{background:"#f8fafc"}}>{["المستخدم","يوزرنيم","الصلاحيات","إجراءات"].map(h=><th key={h} style={S.th}>{h}</th>)}</tr></thead>
          <tbody>{users.map(u=>(
            <tr key={u.id} style={{background:u.id===currentUser.id?"#f0fdf4":"#fff"}}>
              <td style={S.td}><div style={{display:"flex",alignItems:"center",gap:10}}><div style={{...S.avatar,background:roleColor(u.roles)}}>{u.name[0]}</div><div><div style={{fontWeight:600,fontSize:13,color:"#0f2744"}}>{u.name}</div>{u.id===currentUser.id&&<div style={{fontSize:11,color:"#10b981"}}>حسابك الحالي</div>}</div></div></td>
              <td style={S.td}><code style={{background:"#f1f5f9",padding:"2px 8px",borderRadius:6,fontSize:12}}>{u.username}</code></td>
              <td style={S.td}><div style={{display:"flex",gap:4,flexWrap:"wrap"}}>{u.roles.map(r=>{const rd=ALL_ROLES.find(x=>x.value===r);return <span key={r} style={{...S.statusBadge,color:rd?.color,background:rd?.bg,fontSize:10}}>{rd?.label}</span>;})}</div></td>
              <td style={S.td}><div style={{display:"flex",gap:6}}><button style={S.iconBtn} onClick={()=>openEdit(u)}>✏️ تعديل</button><button style={{...S.iconBtn,color:"#ef4444",borderColor:"#fecaca"}} onClick={()=>del(u)} disabled={u.id===currentUser.id}>🗑️ مسح</button></div></td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      {showForm&&(
        <div style={S.modalOverlay} onClick={e=>e.target===e.currentTarget&&setShowForm(false)}>
          <div style={{...S.modal,maxWidth:440}}>
            <div style={S.modalHeader}><div style={{fontSize:16,fontWeight:700,color:"#0f2744"}}>{editUser?"تعديل مستخدم":"إضافة مستخدم جديد"}</div><button style={S.closeBtn} onClick={()=>setShowForm(false)}>✕</button></div>
            <div style={S.modalBody}>
              {err&&<div style={S.err}>{err}</div>}
              <Field label="الاسم الكامل *"><input style={S.input} value={form.name} onChange={e=>setForm(p=>({...p,name:e.target.value}))} placeholder="مثال: أحمد سالم"/></Field>
              <Field label="اسم المستخدم *"><input style={S.input} value={form.username} onChange={e=>setForm(p=>({...p,username:e.target.value}))} placeholder="مثال: ahmed" dir="ltr"/></Field>
              <Field label="الباسورد *"><input style={S.input} value={form.password} onChange={e=>setForm(p=>({...p,password:e.target.value}))} placeholder="الباسورد"/></Field>
              <Field label="الصلاحيات * (ممكن أكتر من واحدة)">
                <div style={{display:"flex",flexDirection:"column",gap:8,marginTop:4}}>
                  {ALL_ROLES.map(r=>{const active=form.roles.includes(r.value);return(
                    <div key={r.value} onClick={()=>toggleRole(r.value)} style={{display:"flex",alignItems:"flex-start",gap:12,padding:"10px 12px",borderRadius:8,border:"1.5px solid "+(active?r.color:"#e2e8f0"),background:active?r.bg:"#fff",cursor:"pointer"}}>
                      <div style={{width:18,height:18,borderRadius:4,border:"2px solid "+(active?r.color:"#cbd5e1"),background:active?r.color:"transparent",display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0,marginTop:1}}>{active&&<span style={{color:"#fff",fontSize:11,fontWeight:700}}>✓</span>}</div>
                      <div><div style={{fontSize:13,fontWeight:600,color:active?r.color:"#374151"}}>{r.label}</div><div style={{fontSize:11,color:"#94a3b8",marginTop:1}}>{ROLE_DESC[r.value]}</div></div>
                    </div>
                  );})}
                </div>
              </Field>
              <button style={{...S.btn,marginTop:12}} onClick={save}>{editUser?"حفظ التعديلات":"إضافة المستخدم"} ✅</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function OrdersPage({user,orders,setOrders,showToast,users,shipping,alerts=[],dbUpdateOrder,setNotifications,notifications,dbDeleteOrder}){
  const [filter,setFilter]=useState("all");
  const [myOrders,setMyOrders]=useState(false);
  const [search,setSearch]=useState("");
  const [govFilter,setGovFilter]=useState([]);
  const [salesFilter,setSalesFilter]=useState("all");
  const [dateFrom,setDateFrom]=useState("");
  const [dateTo,setDateTo]=useState("");
  const [showFilters,setShowFilters]=useState(false);
  const [selected,setSelected]=useState(null);
  const isAdmin=hasRole(user,"admin");

  const salesUsers=users.filter(u=>u.roles?.includes("sales"));
  const allGovs=[...new Set(orders.map(o=>o.governorate).filter(Boolean))].sort();

  const q=search.trim().toLowerCase();
  const visible=orders.filter(o=>{
    // All users see all orders (permissions control actions, not visibility)
    // My orders filter
    if(myOrders&&o.salesId!==user.id)return false;
    // Status filter
    if(filter!=="all"&&o.status!==filter)return false;
    // Governorate filter
    if(govFilter.length>0&&!govFilter.includes(o.governorate))return false;
    // Sales filter (admin only)
    if(isAdmin&&salesFilter!=="all"&&o.salesId!==parseInt(salesFilter))return false;
    // Date range
    if(dateFrom||dateTo){
      const parts=o.createdAt?.split("/");
      // Use _createdTs for accurate date filtering
    if(o._createdTs){
      const orderDate=new Date(o._createdTs).toISOString().slice(0,10);
      if(dateFrom&&orderDate<dateFrom)return false;
      if(dateTo&&orderDate>dateTo)return false;
    } else if(parts&&parts.length===3){
      const d=new Date(parts[2],parts[1]-1,parts[0]);
      if(dateFrom&&d<new Date(dateFrom))return false;
      if(dateTo&&d>new Date(dateTo))return false;
    }
    }
    // Text search
    if(q){
      const su=users.find(u=>u.id===o.salesId);
      const haystack=[o.id,o.customerName,o.phone,o.governorate,o.address,su?.name,o.shippingCompany,...(o.items||[]).map(i=>i.name)].join(" ").toLowerCase();
      if(!haystack.includes(q))return false;
    }
    return true;
  });

  const activeFilters=(govFilter!=="all"?1:0)+(salesFilter!=="all"?1:0)+(dateFrom||dateTo?1:0);

  function clearAll(){setSearch("");setFilter("all");setGovFilter([]);setSalesFilter("all");setDateFrom("");setDateTo("");setMyOrders(false);}

  return(
    <div style={S.pageWrap}>
      <div style={S.pageHeader}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:14}}>
          <h1 style={{...S.pageTitle,marginBottom:0}}>الطلبات</h1>
          <div style={{fontSize:13,color:visible.length===orders.length?"#94a3b8":"#3b82f6",fontWeight:500}}>{visible.length} من {orders.length}</div>
        </div>

        {/* Search bar */}
        <div style={{position:"relative",marginBottom:12}}>
          <span style={{position:"absolute",right:12,top:"50%",transform:"translateY(-50%)",fontSize:16,color:"#94a3b8",pointerEvents:"none"}}>🔍</span>
          <input
            style={{...S.input,paddingRight:38,paddingLeft:search?38:14}}
            placeholder="ابحث بالاسم، رقم الأوردر، التليفون، المنتج، المندوب..."
            value={search} onChange={e=>setSearch(e.target.value)}
          />
          {search&&<button onClick={()=>setSearch("")} style={{position:"absolute",left:10,top:"50%",transform:"translateY(-50%)",background:"none",border:"none",fontSize:16,cursor:"pointer",color:"#94a3b8"}}>✕</button>}
        </div>

        {/* My orders toggle */}
        <div style={{display:"flex",gap:8,marginBottom:10}}>
          <button style={{...S.filterBtn,...(myOrders?{background:"#0f2744",color:"#fff",borderColor:"#0f2744"}:{})}} onClick={()=>setMyOrders(p=>!p)}>
            👤 {myOrders?"طلباتي فقط ✓":"طلباتي فقط"}
          </button>
          <button style={{...S.filterBtn,...(govFilter.length===2&&govFilter.includes("القاهرة")&&govFilter.includes("الجيزة")?{background:"#0f2744",color:"#fff",borderColor:"#0f2744"}:{})}}
            onClick={()=>{const active=govFilter.length===2&&govFilter.includes("القاهرة")&&govFilter.includes("الجيزة");setGovFilter(active?[]:["القاهرة","الجيزة"]);}}>
            📍 القاهرة والجيزة
          </button>
        </div>
        {/* Status pills */}
        <div style={{fontSize:12,color:"#64748b",marginBottom:8,textAlign:"right"}}>
          {filter!=="all"||search||govFilter.length>0||dateFrom||dateTo||salesFilter!=="all"
            ? <span>نتائج الفلاتر: <b style={{color:"#0f2744"}}>{visible.length}</b> أوردر</span>
            : <span>إجمالي: <b style={{color:"#0f2744"}}>{orders.length}</b> أوردر</span>}
        </div>
        <div style={{...S.filterRow,marginBottom:10}}>
          {["all","pending","confirmed","shipped","delivered","rejected","cancelled"].map(f=>(
            <button key={f} style={{...S.filterBtn,...(filter===f?S.filterBtnActive:{})}} onClick={()=>setFilter(f)}>
              {f==="all"?"الكل":STATUS_MAP[f]?.label}
              <span style={S.filterCount}>{orders.filter(o=>f==="all"?true:o.status===f).length}</span>
            </button>
          ))}
        </div>

        {/* Advanced filters toggle */}
        <div style={{display:"flex",alignItems:"center",gap:8}}>
          <button onClick={()=>setShowFilters(p=>!p)} style={{...S.iconBtn,fontSize:12,color:activeFilters>0?"#3b82f6":"#64748b",borderColor:activeFilters>0?"#bfdbfe":"#e2e8f0",background:activeFilters>0?"#eff6ff":"#fff"}}>
            ⚙️ فلاتر متقدمة {activeFilters>0&&<span style={{background:"#3b82f6",color:"#fff",borderRadius:10,padding:"1px 6px",fontSize:10,marginRight:4}}>{activeFilters}</span>}
          </button>
          {(q||filter!=="all"||activeFilters>0)&&<button onClick={clearAll} style={{...S.iconBtn,fontSize:12,color:"#ef4444",borderColor:"#fecaca"}}>✕ مسح الكل</button>}
        </div>

        {/* Advanced filters panel */}
        {showFilters&&(
          <div style={{background:"#f8fafc",borderRadius:10,padding:14,marginTop:10,border:"0.5px solid #e2e8f0",display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(160px,1fr))",gap:10}}>
            <div>
              <div style={S.subLabel}>المحافظة</div>
              <select style={S.input} value="" onChange={e=>{const v=e.target.value;if(!v)setGovFilter([]);else setGovFilter(p=>p.includes(v)?p.filter(x=>x!==v):[...p,v]);}}>
                <option value="">📍 {govFilter.length===0?"كل المحافظات":govFilter.length+" محافظة"}</option>
                {allGovs.map(g=><option key={g} value={g}>{govFilter.includes(g)?"✓ ":""}{g}</option>)}
              </select>
              {govFilter.length>0&&<button onClick={()=>setGovFilter([])} style={{fontSize:11,color:"#ef4444",background:"none",border:"none",cursor:"pointer",marginTop:4}}>× مسح</button>}
            </div>
            {isAdmin&&(
              <div>
                <div style={S.subLabel}>الموظف</div>
                <select style={S.input} value={salesFilter} onChange={e=>setSalesFilter(e.target.value)}>
                  <option value="all">كل الموظفين</option>
                  {salesUsers.map(u=><option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
              </div>
            )}
            <div style={{gridColumn:"1/-1"}}>
              <div style={{...S.subLabel,marginBottom:6}}>فترة سريعة</div>
              <div style={{display:"flex",gap:4,flexWrap:"wrap"}}>
                {[
                  {l:"اليوم",    f:()=>{const t=new Date().toISOString().slice(0,10);setDateFrom(t);setDateTo(t);}},
                  {l:"أمس",     f:()=>{const t=new Date(Date.now()-86400000).toISOString().slice(0,10);setDateFrom(t);setDateTo(t);}},
                  {l:"٧ أيام",  f:()=>{setDateFrom(new Date(Date.now()-7*86400000).toISOString().slice(0,10));setDateTo(new Date().toISOString().slice(0,10));}},
                  {l:"١٤ يوم",  f:()=>{setDateFrom(new Date(Date.now()-14*86400000).toISOString().slice(0,10));setDateTo(new Date().toISOString().slice(0,10));}},
                  {l:"٣٠ يوم",  f:()=>{setDateFrom(new Date(Date.now()-30*86400000).toISOString().slice(0,10));setDateTo(new Date().toISOString().slice(0,10));}},
                  {l:"هذا الشهر",f:()=>{const n=new Date();setDateFrom(new Date(n.getFullYear(),n.getMonth(),1).toISOString().slice(0,10));setDateTo(n.toISOString().slice(0,10));}},
                  {l:"الشهر الماضي",f:()=>{const n=new Date();setDateFrom(new Date(n.getFullYear(),n.getMonth()-1,1).toISOString().slice(0,10));setDateTo(new Date(n.getFullYear(),n.getMonth(),0).toISOString().slice(0,10));}},
                  {l:"الكل",    f:()=>{setDateFrom("");setDateTo("");}},
                ].map(p=>(
                  <button key={p.l} type="button" onClick={p.f} style={{fontSize:11,padding:"4px 10px",borderRadius:6,border:"1px solid #e2e8f0",background:"#f8fafc",cursor:"pointer",fontFamily:"inherit",color:"#374151"}}>{p.l}</button>
                ))}
              </div>
            </div>
            <div>
              <div style={S.subLabel}>من تاريخ</div>
              <input style={S.input} type="date" value={dateFrom} onChange={e=>setDateFrom(e.target.value)}/>
            </div>
            <div>
              <div style={S.subLabel}>إلى تاريخ</div>
              <input style={S.input} type="date" value={dateTo} onChange={e=>setDateTo(e.target.value)}/>
            </div>
          </div>
        )}
      </div>

      {alerts.length>0&&(
        <div style={{background:"#fff7ed",border:"0.5px solid #fed7aa",borderRadius:10,padding:"12px 16px",marginBottom:16}}>
          <div style={{fontSize:13,fontWeight:500,color:"#c2410c",marginBottom:8}}>⏰ {alerts.length} أوردر تجاوز وقت المتابعة</div>
          <div style={{display:"flex",flexDirection:"column",gap:6}}>
            {alerts.map((a,i)=>{
              const st=STATUS_MAP[a.status];
              return(
                <div key={i} style={{display:"flex",justifyContent:"space-between",alignItems:"center",background:"#fff",borderRadius:8,padding:"8px 12px",border:"0.5px solid #fed7aa"}}>
                  <div style={{display:"flex",alignItems:"center",gap:10}}>
                    <span style={{...S.statusBadge,color:st.color,background:st.bg}}>{st.label}</span>
                    <div>
                      <div style={{fontSize:13,fontWeight:500,color:"#1e293b"}}>{a.customerName}</div>
                      <div style={{fontSize:11,color:"#94a3b8"}}>منذ {a.hours} ساعة — تجاوز حد {a.limit} ساعة</div>
                    </div>
                  </div>
                  <span style={{fontSize:11,color:"#ef4444",fontWeight:600}}>⚠️ عاجل</span>
                </div>
              );
            })}
          </div>
        </div>
      )}
      {visible.length===0?(
        <div style={{...S.empty,flexDirection:"column",display:"flex",alignItems:"center",gap:8}}>
          <span style={{fontSize:32}}>🔍</span>
          <div>{q||activeFilters>0?"مفيش نتائج تطابق البحث":"لا توجد طلبات"}</div>
          {(q||activeFilters>0)&&<button onClick={clearAll} style={{...S.iconBtn,fontSize:12,color:"#3b82f6",borderColor:"#bfdbfe",background:"#eff6ff",marginTop:4}}>مسح الفلاتر</button>}
        </div>
      ):(
        <div style={S.orderList}>{visible.map(o=><OrderCard key={o.id} order={o} users={users} onSelect={()=>setSelected(o)}/>)}</div>
      )}
      {selected&&<OrderModal order={selected} user={user} users={users} shipping={shipping} onClose={()=>setSelected(null)} dbDeleteOrder={dbDeleteOrder} onUpdate={async u=>{
  const ok=await dbUpdateOrder(u);
  if(ok===false)return;
  setSelected(u);
  showToast("تم تحديث الطلب ✅");
  // Push immediate notification to all
  if(u.status !== selected?.status){
    setNotifications(prev=>[{
      id:Date.now(),
      orderId:u.id,
      customerName:u.customerName,
      text:`${user.name} غيّر حالة الأوردر إلى "${STATUS_MAP[u.status]?.label}"`,
      time:now(),
      read:false
    },...prev].slice(0,50));
  }
}}/>}
    </div>
  );
}

function OrderCard({order,users,onSelect}){
  const st=STATUS_MAP[order.status];
  const su=users.find(u=>u.id===order.salesId);
  return(
    <div style={S.orderCard} onClick={onSelect}>
      <div style={S.orderCardTop}><span style={S.orderId}>{order.id}</span><span style={{...S.statusBadge,color:st.color,background:st.bg}}>{st.label}</span></div>
      <div style={S.orderCustomer}>{order.customerName}</div>
      <div style={{display:"flex",gap:6,alignItems:"center",marginBottom:4}}>
        {order.governorate&&<span style={{fontSize:11,color:"#3b82f6"}}>📍 {order.governorate}</span>}
        {order.orderType&&order.orderType!=="delivery"&&<span style={{fontSize:10,padding:"2px 7px",borderRadius:10,fontWeight:600,color:order.orderType==="return"?"#ef4444":"#f59e0b",background:order.orderType==="return"?"#fee2e2":"#fef3c7"}}>{order.orderType==="return"?"↩️ مرتجع":"🔄 تبديل"}</span>}
      </div>
      <div style={S.orderMeta}><span>📦 {order.items?.length||0} منتج</span><span>💰 {calcTotal(order.items).toLocaleString()} ج.م</span></div>
      {order.source&&order.source!=="phone"&&<div style={{fontSize:10,color:"#94a3b8",marginTop:2}}>
        {order.source==="whatsapp"?"واتساب":order.source==="facebook"?"فيسبوك":order.source==="instagram"?"انستجرام":order.source==="tiktok"?"تيكتوك":order.source==="website"?"الموقع":"مكالمة"}
      </div>}
      <div style={S.orderMeta}><span>👤 {su?.name||"—"}</span><span style={{color:"#94a3b8",fontSize:11}}>{order.createdAt}</span></div>
      {order.internalNotes?.length>0&&<div style={{fontSize:11,color:"#64748b",marginTop:4}}>💬 {order.internalNotes.length} ملاحظة داخلية</div>}
      <button style={{...S.waBtn,marginTop:8}} onClick={e=>{e.stopPropagation();printInvoice(order,users);}}>🖨️ فاتورة PDF</button>
    </div>
  );
}

function OrderModal({order,user,users,shipping,onClose,onUpdate,dbDeleteOrder}){
  const isAdmin=hasRole(user,"admin");
  const [tab,setTab]=useState("action");
  const [shippingCompany,setShippingCompany]=useState(order.shippingCompany||"");
  const [rejectReason,setRejectReason]=useState(order.rejectReason||"");
  const [rejectNote,setRejectNote]=useState(order.rejectNote||"");
  const [showReject,setShowReject]=useState(false);
  const [noteText,setNoteText]=useState("");
  const [editForm,setEditForm]=useState({customerName:order.customerName,phone:order.phone,address:order.address,notes:order.notes||"",status:order.status,salesId:order.salesId,items:JSON.parse(JSON.stringify(order.items||[])),prepaid:order.prepaid||"",financeCompany:order.financeCompany||"",financeAmount:order.financeAmount||"",shippingCost:order.shippingCost||""});
  const fcAll=useContext(FinanceContext);
  const [shipCostInput,setShipCostInput]=useState("");
  const stockCtx=useContext(StockContext);
  const [warehouseId,setWarehouseId]=useState(order.warehouseId||1);
  function setEF(k,v){setEditForm(p=>({...p,[k]:v}));}

  function withAudit(updated,action,details=""){
    const entry={by:user.name,at:now(),action,details};
    return{...updated,lastActionAt:Date.now(),auditLog:[...(order.auditLog||[]),entry]};
  }
  function auditUpdate(updated,action,details=""){onUpdate(withAudit(updated,action,details));}

  function addNote(){
    if(!noteText.trim())return;
    const note={id:Date.now(),by:user.name,role:user.roles?.[0]||"sales",at:now(),text:noteText.trim()};
    const updated={...order,internalNotes:[...(order.internalNotes||[]),note]};
    onUpdate(updated);
    setNoteText("");
  }

  function deleteNote(noteId){
    onUpdate({...order,internalNotes:(order.internalNotes||[]).filter(n=>n.id!==noteId)});
  }

  function saveEdit(){
    const total=calcTotal(editForm.items);
    const commission=editForm.status==="delivered"?calcComm(total,order.commSettings):editForm.status==="rejected"?0:order.commission;
    const changes=[];
    const FL={customerName:"اسم العميل",phone:"التليفون",address:"العنوان",notes:"ملاحظات",status:"الحالة",salesId:"الموظف"};
    Object.keys(FL).forEach(k=>{
      const ov=k==="salesId"?(users.find(u=>u.id===order[k])?.name||order[k]):(k==="status"?STATUS_MAP[order[k]]?.label:order[k]||"");
      const nv=k==="salesId"?(users.find(u=>u.id===editForm[k])?.name||editForm[k]):(k==="status"?STATUS_MAP[editForm[k]]?.label:editForm[k]||"");
      if(String(order[k])!==String(editForm[k]))changes.push(`${FL[k]}: "${ov}" ← "${nv}"`);
    });
    if(JSON.stringify(order.items)!==JSON.stringify(editForm.items))changes.push("المنتجات: تم تعديل قائمة المنتجات");
    const _pre=parseFloat(editForm.prepaid)||0,_fin=editForm.financeCompany?(parseFloat(editForm.financeAmount)||0):0;
    if(_pre<0||_fin<0||_pre+_fin>total){alert("المدفوع مقدماً + مبلغ التقسيط لازم ما يزيدوش عن إجمالي الأوردر");return;}
    const finChanged=editForm.financeCompany!==(order.financeCompany||"");
    const financeRate=editForm.financeCompany?(finChanged?(parseFloat((fcAll.find(c=>c.name===editForm.financeCompany)||{}).commission_pct)||0):(order.financeRate||0)):0;
    const isClosed=editForm.status==="delivered"||editForm.status==="rejected";
    const closedTs=isClosed?(order.closedTs||(editForm.status!==order.status?Date.now():0)):0;
    if(_pre!==(order.prepaid||0))changes.push("المدفوع مقدماً: "+(order.prepaid||0)+" ← "+_pre);
    if(editForm.financeCompany!==(order.financeCompany||"")||_fin!==(order.financeAmount||0))changes.push("شركة التقسيط: "+(order.financeCompany||"—")+" "+(order.financeAmount||0)+" ← "+(editForm.financeCompany||"—")+" "+_fin);
    const _ship=parseFloat(editForm.shippingCost)||0;
    if(_ship!==(order.shippingCost||0))changes.push("تكلفة الشحن: "+(order.shippingCost||0)+" ← "+_ship);
    auditUpdate({...order,...editForm,prepaid:_pre,financeAmount:_fin,financeRate,shippingCost:_ship,closedTs,commission},"تعديل إداري",changes.length?changes.join(" | "):"لا تغييرات");
  }

  const st=STATUS_MAP[order.status];
  const su=users.find(u=>u.id===order.salesId);
  const cu=users.find(u=>u.id===order.confirmedBy);
  const shu=users.find(u=>u.id===order.shippedBy);
  const salesUsers=users.filter(u=>u.roles?.includes("sales"));
  const total=calcTotal(order.items);

  return(
    <div style={S.modalOverlay} onClick={e=>e.target===e.currentTarget&&onClose()}>
      <div style={S.modal}>
        <div style={S.modalHeader}>
          <div><div style={S.orderId}>{order.id}</div><span style={{...S.statusBadge,color:st.color,background:st.bg,fontSize:13}}>{st.label}</span></div>
          <div style={{display:"flex",gap:8,alignItems:"center"}}>
            <div style={{display:"flex",gap:4,flexWrap:"wrap"}}>
              <button style={{...S.tabBtn,...(tab==="action"?S.tabBtnActive:{})}} onClick={()=>setTab("action")}>تفاصيل</button>
              <button style={{...S.tabBtn,...(tab==="notes"?S.tabBtnActive:{})}} onClick={()=>setTab("notes")}>💬 ملاحظات{order.internalNotes?.length>0&&<span style={{background:"#ef4444",color:"#fff",borderRadius:10,padding:"1px 5px",fontSize:9,marginRight:3}}>{order.internalNotes.length}</span>}</button>
              {isAdmin&&<button style={{...S.tabBtn,...(tab==="edit"?S.tabBtnActive:{})}} onClick={()=>setTab("edit")}>✏️ تعديل</button>}
              {isAdmin&&<button style={{...S.tabBtn,...(tab==="audit"?S.tabBtnActive:{})}} onClick={()=>setTab("audit")}>🕐 سجل</button>}
            {isAdmin&&dbDeleteOrder&&<button onClick={async()=>{if(window.confirm("هتمسح الأوردر "+order.id+" نهائياً؟")){await dbDeleteOrder(order.id);onClose();}}} style={{...S.tabBtn,color:"#ef4444",borderColor:"#fecaca",background:"#fff5f5"}}>🗑️ مسح</button>}
            </div>
            <button onClick={()=>{
              const txt=`🛒 أوردر هولمن #${order.id}\n👤 ${order.customerName}\n📞 ${order.phone}\n📍 ${order.governorate||""}\n📦 ${(order.items||[]).map(i=>`${i.name} × ${i.qty}`).join(" | ")}\n💰 الإجمالي: ${calcTotal(order.items).toLocaleString()} ج.م\n📋 الحالة: ${STATUS_MAP[order.status]?.label||order.status}`;
              if(navigator.share){navigator.share({title:"أوردر هولمن "+order.id,text:txt});}
              else{navigator.clipboard?.writeText(txt);alert("تم نسخ بيانات الأوردر ✅");}
            }} style={{background:"none",border:"1px solid #e2e8f0",borderRadius:6,color:"#64748b",fontSize:13,cursor:"pointer",padding:"3px 8px",lineHeight:1}} title="مشاركة">
              🔗
            </button>
            <button style={S.closeBtn} onClick={onClose}>✕</button>
          </div>
        </div>
        <div style={S.modalBody}>

          {tab==="action"&&<>
            <button style={{...S.waBtn,marginBottom:14}} onClick={()=>printInvoice(order,users)}>🖨️ تحميل فاتورة PDF</button>
            <Section title="بيانات الطلب">
              <Row label="العميل" value={order.customerName}/><Row label="التليفون" value={order.phone}/>
              {order.governorate&&<Row label="المحافظة" value={order.governorate}/>}
              <Row label="العنوان" value={order.address}/>{order.notes&&<Row label="ملاحظات" value={order.notes}/>}
            </Section>
            <Section title="المنتجات">
              {order.items?.map((item,i)=>(
                <div key={i} style={{display:"flex",justifyContent:"space-between",padding:"7px 0",borderBottom:"1px solid #f8fafc",fontSize:13}}>
                  <span style={{color:"#374151"}}>📦 {item.name} <span style={{color:"#94a3b8"}}>× {item.qty}</span></span>
                  <span style={{fontWeight:500,color:"#0f2744"}}>{((parseFloat(item.price)||0)*(parseInt(item.qty)||1)).toLocaleString()} ج.م</span>
                </div>
              ))}
              <div style={{display:"flex",justifyContent:"space-between",padding:"8px 0",fontWeight:700,fontSize:14,borderTop:"1.5px solid #e2e8f0",marginTop:4}}>
                <span style={{color:"#94a3b8"}}>الإجمالي</span><span style={{color:"#0f2744"}}>{total.toLocaleString()} ج.م</span>
              </div>
            </Section>
            <Section title="تتبع الطلب">
              <Row label="المبيعات" value={su?.name||"—"} tag={su?.name?.[0]}/><Row label="تاريخ الإنشاء" value={order.createdAt}/>
              {cu&&<Row label="أُكِّد بواسطة" value={cu.name} sub={order.confirmedAt}/>}
              {shu&&<Row label="شُحن بواسطة" value={shu.name} sub={order.shippingCompany+" — "+order.shippedAt}/>}
              {order.status==="delivered"&&<Row label="تاريخ الاستلام" value={order.deliveredAt}/>}
              {order.status==="rejected"&&<Row label="سبب الرفض" value={order.rejectReason} sub={order.rejectNote}/>}
            </Section>
            {order.commission>0&&<div style={S.commissionBox}><span>🏆 العمولة المستحقة</span><span style={{fontWeight:700,fontSize:18}}>{Math.round(order.commission).toLocaleString()} ج.م</span></div>}

            {hasRole(user,"supervisor")&&order.status==="pending"&&(
              <ActionBox title="تأكيد الطلب">
                <StockAvailability items={order.items} warehouseId={null}/>
                <button style={S.actionBtn} onClick={()=>auditUpdate({...order,status:"confirmed",confirmedBy:user.id,confirmedAt:today()},"تأكيد الطلب")}>✅ تأكيد الطلب</button>
                <button style={{...S.waBtn,marginTop:8}} onClick={()=>openWhatsApp(order.phone,buildWAMessage({...order,status:"confirmed"},"confirmed"))}>📲 إرسال إشعار واتساب للعميل</button>
              </ActionBox>
            )}
            {hasRole(user,"supervisor")&&(order.status==="pending"||order.status==="confirmed")&&(
              <ActionBox title="إلغاء الطلب">
                <button style={{...S.actionBtn,background:"#f9fafb",color:"#6b7280",borderColor:"#e5e7eb"}} onClick={()=>{const r=window.prompt("سبب الإلغاء:");if(r!==null)auditUpdate({...order,status:"cancelled",cancelReason:r},"إلغاء الطلب","السبب: "+r);}}>🚫 إلغاء الطلب</button>
              </ActionBox>
            )}
            {hasRole(user,"shipping")&&order.status==="confirmed"&&(
              <ActionBox title="تسليم للشحن">
                <div style={S.subLabel}>اختار شركة الشحن أو المندوب *</div>
                <select style={S.input} value={shippingCompany} onChange={e=>setShippingCompany(e.target.value)}>
                  <option value="">— اختار —</option>
                  {["company","delegate","other"].map(t=>{const items=shipping.filter(s=>s.type===t);if(!items.length)return null;return <optgroup key={t} label={t==="company"?"شركات الشحن":t==="delegate"?"مناديب":"أخرى"}>{items.map(s=><option key={s.id} value={s.name}>{s.name}</option>)}</optgroup>;})}
                </select>
                {shippingCompany&&<div style={{fontSize:12,color:"#10b981",marginTop:4}}>✓ اخترت: {shippingCompany}</div>}
                {stockCtx.warehouses.length>0&&<div style={{marginTop:10}}><div style={S.subLabel}>الشحنة هتطلع من أنهي مخزن؟ *</div>
                  <select style={S.input} value={warehouseId} onChange={e=>setWarehouseId(parseInt(e.target.value))}>{stockCtx.warehouses.filter(w=>w.active!==false).map(w=><option key={w.id} value={w.id}>{w.name}</option>)}</select>
                  <div style={{marginTop:8}}><StockAvailability items={order.items} warehouseId={warehouseId}/></div></div>}
                <button style={{...S.actionBtn,marginTop:8}} onClick={()=>{if(!shippingCompany)return alert("لازم تختار أولاً");auditUpdate({...order,status:"shipped",shippedBy:user.id,shippingCompany,shippedAt:today(),warehouseId},"تسليم للشحن","مع: "+shippingCompany+" — من: "+((stockCtx.warehouses.find(w=>w.id===warehouseId)||{}).name||"المخزن"));}}>🚚 تسليم للشحن</button>
                {shippingCompany&&<button style={{...S.waBtn,marginTop:8}} onClick={()=>{const del=shipping.find(s=>s.name===shippingCompany&&s.type==="delegate");openWhatsApp(order.phone,buildWAMessage({...order,shippingCompany},"shipped",del?.phone||""));}}>📲 إرسال إشعار الشحن للعميل</button>}
              </ActionBox>
            )}
            {hasRole(user,"shipping")&&order.status==="shipped"&&(
              <ActionBox title="تسجيل نتيجة التسليم">
                <div style={{background:"#f8fafc",borderRadius:8,padding:"8px 12px",fontSize:12,color:"#64748b",marginBottom:10}}>شُحن مع: <strong>{order.shippingCompany}</strong></div>
                <div style={{marginBottom:8}}><div style={S.subLabel}>تكلفة الشحن على هولمن (ج.م) — اكتبها لو عارفها</div><input style={S.input} type="number" min="0" value={shipCostInput} onChange={e=>setShipCostInput(e.target.value)} placeholder="0"/></div>
                <div style={{display:"flex",gap:8,marginBottom:8}}>
                  <button style={{...S.actionBtn,flex:1}} onClick={()=>auditUpdate({...order,status:"delivered",deliveredAt:today(),shippingCost:parseFloat(shipCostInput)||0,closedTs:Date.now(),commission:order.orderType==="delivery"||!order.orderType?calcComm(calcTotal(order.items),order.commSettings&&order.commSettings.value>0?order.commSettings:commSettings):0},"تسجيل الاستلام")}>✅ تم الاستلام</button>
                  <button style={{...S.actionBtn,flex:1,background:"#fee2e2",color:"#ef4444",borderColor:"#fecaca"}} onClick={()=>setShowReject(r=>!r)}>❌ مرتجع</button>
                </div>
                {showReject&&(
                  <div style={{background:"#fff5f5",borderRadius:8,padding:12,border:"1px solid #fecaca"}}>
                    <div style={S.subLabel}>سبب الرفض *</div>
                    <select style={S.input} value={rejectReason} onChange={e=>setRejectReason(e.target.value)}><option value="">اختار السبب</option>{REJECTION_REASONS.map(r=><option key={r} value={r}>{r}</option>)}</select>
                    <input style={{...S.input,marginTop:8}} placeholder="ملاحظة إضافية (اختياري)" value={rejectNote} onChange={e=>setRejectNote(e.target.value)}/>
                    {rejectReason&&<button style={{...S.actionBtn,background:"#fee2e2",color:"#ef4444",borderColor:"#fecaca",marginTop:8}} onClick={()=>auditUpdate({...order,status:"rejected",rejectReason,rejectNote,rejectedAt:today(),returnFee:parseFloat((shipping.find(x=>x.name===order.shippingCompany)||{}).return_fee)||0,closedTs:Date.now(),commission:0},"تسجيل مرتجع",rejectReason)}>تأكيد المرتجع</button>}
                  </div>
                )}
              </ActionBox>
            )}
          </>}

          {tab==="audit"&&isAdmin&&(
            <div>
              <div style={{...S.sectionTitle,marginBottom:14}}>سجل التعديلات</div>
              {(!order.auditLog||order.auditLog.length===0)?<div style={S.empty}>لا توجد تسجيلات</div>:
                <div style={{display:"flex",flexDirection:"column",gap:8}}>
                  {[...order.auditLog].reverse().map((log,i)=>(
                    <div key={i} style={{background:"#f8fafc",borderRadius:8,padding:"10px 14px",border:"0.5px solid #e2e8f0"}}>
                      <div style={{display:"flex",justifyContent:"space-between",marginBottom:4}}>
                        <span style={{fontSize:12,fontWeight:600,color:"#0f2744"}}>{log.by}</span>
                        <span style={{fontSize:11,color:"#94a3b8"}}>{log.at}</span>
                      </div>
                      <div style={{fontSize:12,color:"#374151",fontWeight:500}}>{log.action}</div>
                      {log.details&&<div style={{fontSize:11,color:"#64748b",marginTop:3}}>{log.details}</div>}
                    </div>
                  ))}
                </div>}
            </div>
          )}

          {tab==="notes"&&(
            <div>
              <div style={{...S.sectionTitle,marginBottom:14}}>ملاحظات داخلية (مش بيشوفها العميل)</div>

              {/* Add note */}
              <div style={{background:"#f8fafc",borderRadius:10,padding:14,marginBottom:16,border:"0.5px solid #e2e8f0"}}>
                <textarea
                  style={{...S.input,height:80,resize:"vertical",marginBottom:8,fontSize:13}}
                  placeholder="اكتب ملاحظة للفريق... مثال: العميل طلب التوصيل الصبح، أو في مشكلة في العنوان"
                  value={noteText}
                  onChange={e=>setNoteText(e.target.value)}
                  onKeyDown={e=>{if(e.ctrlKey&&e.key==="Enter")addNote();}}
                />
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                  <span style={{fontSize:11,color:"#94a3b8"}}>Ctrl+Enter للإرسال</span>
                  <button style={{...S.btn,width:"auto",padding:"8px 18px",fontSize:13}} onClick={addNote} disabled={!noteText.trim()}>إضافة ملاحظة 💬</button>
                </div>
              </div>

              {/* Notes list */}
              {(!order.internalNotes||order.internalNotes.length===0)?(
                <div style={{...S.empty,padding:24}}>لا توجد ملاحظات — كن أول من يضيف ملاحظة</div>
              ):(
                <div style={{display:"flex",flexDirection:"column",gap:10}}>
                  {[...order.internalNotes].reverse().map((note,i)=>{
                    const rd=ALL_ROLES.find(r=>r.value===note.role);
                    const isOwn=note.by===user.name;
                    return(
                      <div key={note.id||i} style={{background:isOwn?"#f0fdf4":"#fff",borderRadius:10,padding:"12px 14px",border:"0.5px solid "+(isOwn?"#bbf7d0":"#e2e8f0"),position:"relative"}}>
                        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8}}>
                          <div style={{display:"flex",alignItems:"center",gap:8}}>
                            <div style={{width:26,height:26,borderRadius:"50%",background:rd?.color||"#64748b",color:"#fff",display:"flex",alignItems:"center",justifyContent:"center",fontSize:11,fontWeight:700}}>{note.by?.[0]||"؟"}</div>
                            <div>
                              <span style={{fontSize:12,fontWeight:600,color:"#0f2744"}}>{note.by}</span>
                              <span style={{...S.statusBadge,color:rd?.color||"#64748b",background:rd?.bg||"#f1f5f9",fontSize:9,marginRight:6}}>{rd?.label||note.role}</span>
                            </div>
                          </div>
                          <div style={{display:"flex",alignItems:"center",gap:6}}>
                            <span style={{fontSize:11,color:"#94a3b8"}}>{note.at}</span>
                            {(isOwn||isAdmin)&&<button onClick={()=>deleteNote(note.id||i)} style={{background:"none",border:"none",cursor:"pointer",color:"#94a3b8",fontSize:13,padding:2}} title="مسح الملاحظة">🗑️</button>}
                          </div>
                        </div>
                        <div style={{fontSize:13,color:"#374151",lineHeight:1.6,whiteSpace:"pre-wrap"}}>{note.text}</div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {tab==="edit"&&isAdmin&&(
            <>
              <div style={{background:"#fff7ed",border:"1px solid #fed7aa",borderRadius:8,padding:"8px 12px",fontSize:12,color:"#c2410c",marginBottom:16}}>⚠️ وضع التعديل — التغييرات تتطبق فوراً وتُسجَّل في السجل</div>
              <Section title="بيانات العميل">
                <Field label="اسم العميل"><input style={S.input} value={editForm.customerName} onChange={e=>setEF("customerName",e.target.value)}/></Field>
                <Field label="التليفون"><input style={S.input} value={editForm.phone} onChange={e=>setEF("phone",e.target.value)}/></Field>
                <Field label="العنوان"><input style={S.input} value={editForm.address} onChange={e=>setEF("address",e.target.value)}/></Field>
                <Field label="ملاحظات"><input style={S.input} value={editForm.notes} onChange={e=>setEF("notes",e.target.value)}/></Field>
              </Section>
              <Section title="المنتجات">
                {editForm.items.map((item,i)=>(
                  <div key={i} style={{display:"grid",gridTemplateColumns:"1fr 55px 85px 28px",gap:5,marginBottom:6,alignItems:"center"}}>
                    <input style={{...S.input,fontSize:12,padding:"7px 10px"}} value={item.name} onChange={e=>{const n=[...editForm.items];n[i]={...n[i],name:e.target.value};setEF("items",n);}} placeholder="اسم المنتج"/>
                    <input style={{...S.input,fontSize:12,padding:"7px 6px"}} type="number" min="1" value={item.qty} onChange={e=>{const n=[...editForm.items];n[i]={...n[i],qty:e.target.value};setEF("items",n);}}/>
                    <input style={{...S.input,fontSize:12,padding:"7px 8px"}} type="number" value={item.price} onChange={e=>{const n=[...editForm.items];n[i]={...n[i],price:e.target.value};setEF("items",n);}} placeholder="سعر"/>
                    <button style={{background:"#fee2e2",border:"1px solid #fecaca",borderRadius:6,cursor:"pointer",color:"#ef4444",fontSize:13,padding:"6px 7px"}} onClick={()=>setEF("items",editForm.items.filter((_,j)=>j!==i))}>✕</button>
                  </div>
                ))}
                <button style={{...S.iconBtn,width:"100%",padding:"7px",fontSize:12,color:"#3b82f6",borderColor:"#bfdbfe",background:"#eff6ff"}} onClick={()=>setEF("items",[...editForm.items,{name:"",qty:1,price:""}])}>+ إضافة منتج</button>
                <div style={{display:"flex",justifyContent:"space-between",marginTop:8,fontSize:13,color:"#64748b"}}>
                  <span>الإجمالي الجديد</span><span style={{fontWeight:700,color:"#0f2744"}}>{calcTotal(editForm.items).toLocaleString()} ج.م</span>
                </div>
              </Section>
              <Section title="التحكم الإداري">
                <Field label="نوع الطلب">
                  <select style={S.input} value={editForm.orderType||"delivery"} onChange={e=>setEF("orderType",e.target.value)}>
                    <option value="delivery">📦 تسليم</option>
                    <option value="return">↩️ مرتجع</option>
                    <option value="exchange">🔄 تبديل</option>
                  </select>
                </Field>
                <Field label="مصدر الأوردر">
                  <select style={S.input} value={editForm.source||"phone"} onChange={e=>setEF("source",e.target.value)}>
                    <option value="phone">📞 مكالمة</option>
                    <option value="whatsapp">💬 واتساب</option>
                    <option value="facebook">📘 فيسبوك</option>
                    <option value="instagram">📸 انستجرام</option>
                    <option value="tiktok">🎵 تيكتوك</option>
                    <option value="website">🌐 الموقع</option>
                  </select>
                </Field>
                <Field label="نقل العمولة إلى"><select style={S.input} value={editForm.salesId} onChange={e=>setEF("salesId",parseInt(e.target.value))}>{salesUsers.map(u=><option key={u.id} value={u.id}>{u.name}{u.id===order.salesId?" (الحالي)":""}</option>)}</select></Field>
                <Field label="تغيير حالة الأوردر"><select style={S.input} value={editForm.status} onChange={e=>setEF("status",e.target.value)}>{Object.entries(STATUS_MAP).map(([k,v])=><option key={k} value={k}>{v.label}</option>)}</select></Field>
                <PaymentFields total={calcTotal(editForm.items)} prepaid={editForm.prepaid} setPrepaid={v=>setEF("prepaid",v)} company={editForm.financeCompany} setCompany={v=>setEF("financeCompany",v)} amount={editForm.financeAmount} setAmount={v=>setEF("financeAmount",v)}/>
                <Field label="تكلفة الشحن (ج.م)"><input style={S.input} type="number" min="0" value={editForm.shippingCost} onChange={e=>setEF("shippingCost",e.target.value)}/></Field>
              </Section>
              <button style={{...S.btn,background:"#f59e0b"}} onClick={saveEdit}>💾 حفظ التعديلات</button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function NewOrderPage({user,orders,setOrders,showToast,setPage,products,commSettings,dbAddOrder,setNotifications}){
  const [customerName,setCustomerName]=useState("");
  const [phone,setPhone]=useState("");
  const [governorate,setGovernorate]=useState("");
  const [address,setAddress]=useState("");
  const [notes,setNotes]=useState("");
  const fcList=useContext(FinanceContext);
  const [prepaid,setPrepaid]=useState("");
  const [finCompany,setFinCompany]=useState("");
  const [finAmount,setFinAmount]=useState("");
  const [orderType,setOrderType]=useState("delivery");
  const [source,setSource]=useState("phone"); // delivery | return | exchange
  const [existingCustomer,setExistingCustomer]=useState(null);

  function lookupCustomer(phoneVal){
    const digits = phoneVal.replace(/\D/g,"");
    if(digits.length < 8){ setExistingCustomer(null); return; }
    // Search in existing orders
    const customerOrders = orders.filter(o=>o.phone?.replace(/\D/g,"")===digits);
    if(customerOrders.length===0){ setExistingCustomer(null); return; }
    const delivered = customerOrders.filter(o=>o.status==="delivered").length;
    const returned  = customerOrders.filter(o=>o.status==="rejected").length;
    const lastOrder = customerOrders[0];
    setExistingCustomer({
      name: lastOrder.customerName,
      governorate: lastOrder.governorate||"",
      address: lastOrder.address||"",
      total: customerOrders.length,
      delivered,
      returned,
    });
  }
  const [items,setItems]=useState([{name:"",qty:1,price:""}]);
  const [err,setErr]=useState("");
  function updateItem(i,k,v){const n=[...items];n[i]={...n[i],[k]:v};setItems(n);}
  function removeItem(i){if(items.length===1)return;setItems(items.filter((_,j)=>j!==i));}
  async function submit(){
    if(!customerName.trim()){setErr("من فضلك اكتب اسم العميل");return;}
    const digits=phone.replace(/\D/g,"");
    if(!phone.trim()){setErr("من فضلك اكتب رقم التليفون");return;}
    if(digits.length!==11){setErr("رقم التليفون لازم يكون 11 رقم (الرقم المكتوب: "+digits.length+" أرقام)");return;}
    if(!governorate){setErr("من فضلك اختار المحافظة");return;}
    if(!address.trim()){setErr("من فضلك اكتب العنوان التفصيلي");return;}
    if(items.some(i=>!i.name?.trim())){setErr("في منتج ناقص اسمه");return;}
    if(items.some(i=>!i.price||parseFloat(i.price)<=0)){setErr("في منتج ناقص سعره");return;}
    const _tot=calcTotal(items),_pre=parseFloat(prepaid)||0,_fin=finCompany?(parseFloat(finAmount)||0):0;
    if(_pre<0||_fin<0){setErr("المبالغ لازم تكون موجبة");return;}
    if(_pre+_fin>_tot){setErr("المدفوع مقدماً + مبلغ شركة التقسيط أكبر من إجمالي الأوردر");return;}
    if(finCompany&&_fin<=0){setErr("اكتب المبلغ اللي هتدفعه شركة التقسيط");return;}
    const orderTime = today()+" "+new Date().toLocaleTimeString("ar-EG",{hour:"2-digit",minute:"2-digit"});
    const order={id:genId(),customerName:customerName.trim(),phone:phone.trim(),governorate,address:address.trim(),notes,items,status:"pending",orderType,source,salesId:user.id,prepaid:_pre,financeCompany:finCompany,financeAmount:_fin,financeRate:finCompany?(parseFloat((fcList.find(c=>c.name===finCompany)||{}).commission_pct)||0):0,createdAt:orderTime,commission:0,commPaid:false,commSettings,_createdTs:Date.now(),lastActionAt:Date.now(),auditLog:[{by:user.name,at:now(),action:"تسجيل الطلب",details:"نوع الطلب: "+(orderType==="delivery"?"تسليم":orderType==="return"?"مرتجع":"تبديل")+" | المصدر: "+source}]};
    await dbAddOrder(order);
    setNotifications(prev=>[{
      id:Date.now(),
      orderId:order.id,
      customerName:order.customerName,
      text:`${user.name} سجّل أوردر جديد`,
      time:now(),
      read:false
    },...prev].slice(0,50));
    sendPushNotification(
      "🛒 أوردر جديد — هولمن",
      `${user.name} سجّل أوردر جديد
العميل: ${order.customerName}
الإجمالي: ${calcTotal(order.items).toLocaleString()} ج.م`
    );
    showToast("تم تسجيل الطلب ✅");setPage("orders");
  }
  const total=calcTotal(items);
  return(
    <div style={S.pageWrap}>
      <div style={S.pageHeader}><h1 style={S.pageTitle}>تسجيل طلب جديد</h1></div>
      <div style={{background:"#fff",borderRadius:16,padding:24,maxWidth:640,border:"1px solid #e2e8f0"}}>
        {err&&<div style={S.err}>{err}</div>}
        <div style={S.formGrid}>
          <Field label="اسم العميل *"><input style={S.input} value={customerName} onChange={e=>setCustomerName(e.target.value)}/></Field>
          <Field label="رقم التليفون * (11 رقم)">
            <input style={{...S.input,borderColor:phone&&phone.replace(/\D/g,"").length!==11&&phone.length>0?"#ef4444":"#e2e8f0"}}
              value={phone}
              onChange={e=>{setPhone(e.target.value);lookupCustomer(e.target.value);}}
              placeholder="01012345678" maxLength={14}/>
            {phone&&phone.replace(/\D/g,"").length!==11&&phone.length>0&&<div style={{fontSize:11,color:"#ef4444",marginTop:3}}>{phone.replace(/\D/g,"").length<11?"ناقص "+(11-phone.replace(/\D/g,"").length)+" أرقام":"زيادة "+(phone.replace(/\D/g,"").length-11)+" أرقام"}</div>}
            {phone&&phone.replace(/\D/g,"").length===11&&<div style={{fontSize:11,color:"#10b981",marginTop:3}}>✓ الرقم صح</div>}
            {existingCustomer&&(
              <div style={{marginTop:8,background:"#eff6ff",border:"1px solid #bfdbfe",borderRadius:8,padding:"10px 12px"}}>
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start"}}>
                  <div>
                    <div style={{fontSize:12,color:"#3b82f6",fontWeight:600,marginBottom:4}}>✅ عميل موجود — {existingCustomer.name}</div>
                    <div style={{fontSize:12,color:"#64748b"}}>
                      📦 {existingCustomer.total} طلب سابق &nbsp;|&nbsp;
                      <span style={{color:"#10b981"}}>✅ {existingCustomer.delivered} مُسلَّم</span>
                      {existingCustomer.returned>0&&<span style={{color:"#ef4444"}}> &nbsp;|&nbsp; ↩️ {existingCustomer.returned} مرتجع</span>}
                    </div>
                  </div>
                  <button type="button"
                    style={{fontSize:11,padding:"5px 10px",background:"#3b82f6",color:"#fff",border:"none",borderRadius:6,cursor:"pointer",fontFamily:"inherit",flexShrink:0,marginRight:8}}
                    onClick={()=>{
                      setCustomerName(existingCustomer.name);
                      if(existingCustomer.governorate)setGovernorate(existingCustomer.governorate);
                      if(existingCustomer.address)setAddress(existingCustomer.address);
                    }}>
                    تعبئة تلقائية ↗
                  </button>
                </div>
              </div>
            )}
          </Field>
        </div>
        <div style={S.formGrid}>
          <Field label="المحافظة *">
            <select style={S.input} value={governorate} onChange={e=>setGovernorate(e.target.value)}>
              <option value="">— اختار المحافظة —</option>
              {EGYPT_GOVS.map(g=><option key={g} value={g}>{g}</option>)}
            </select>
          </Field>
          <Field label="العنوان التفصيلي *"><textarea style={{...S.input,height:72,resize:"vertical"}} value={address} onChange={e=>setAddress(e.target.value)} placeholder="الشارع، الحي، رقم المبنى..."/></Field>
        </div>
        <Field label="نوع الطلب">
          <div style={{display:"flex",gap:8}}>
            {[{v:"delivery",l:"📦 تسليم",c:"#10b981",bg:"#d1fae5"},{v:"return",l:"↩️ مرتجع",c:"#ef4444",bg:"#fee2e2"},{v:"exchange",l:"🔄 تبديل",c:"#f59e0b",bg:"#fef3c7"}].map(t=>(
              <button key={t.v} type="button"
                style={{flex:1,padding:"10px 8px",borderRadius:8,border:"2px solid "+(orderType===t.v?t.c:"#e2e8f0"),background:orderType===t.v?t.bg:"#fff",color:orderType===t.v?t.c:"#64748b",fontSize:13,fontWeight:orderType===t.v?600:400,cursor:"pointer",fontFamily:"inherit",transition:"all .15s"}}
                onClick={()=>setOrderType(t.v)}>
                {t.l}
              </button>
            ))}
          </div>
        </Field>
        <Field label="مصدر الأوردر">
          <div style={{display:"grid",gridTemplateColumns:"repeat(3,1fr)",gap:6}}>
            {[
              {v:"phone",    c:"#0f2744", label:"مكالمة",   icon:<svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16"><path d="M6.62 10.79a15.05 15.05 0 006.59 6.59l2.2-2.2a1 1 0 011.01-.24 11.47 11.47 0 003.58.57 1 1 0 011 1V20a1 1 0 01-1 1A17 17 0 013 4a1 1 0 011-1h3.5a1 1 0 011 1c0 1.25.2 2.45.57 3.57a1 1 0 01-.25 1.02l-2.2 2.2z"/></svg>},
              {v:"whatsapp", c:"#25d366", label:"واتساب",   icon:<svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347z"/><path d="M12 0C5.373 0 0 5.373 0 12c0 2.125.557 4.126 1.527 5.856L.057 23.25a.75.75 0 00.916.917l5.395-1.47A11.952 11.952 0 0012 24c6.627 0 12-5.373 12-12S18.627 0 12 0zm0 22a9.95 9.95 0 01-5.073-1.384l-.362-.214-3.755 1.023 1.023-3.754-.214-.363A9.95 9.95 0 012 12C2 6.477 6.477 2 12 2s10 4.477 10 10-4.477 10-10 10z"/></svg>},
              {v:"facebook", c:"#1877f2", label:"فيسبوك",   icon:<svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16"><path d="M24 12.073C24 5.405 18.627 0 12 0S0 5.405 0 12.073C0 18.1 4.388 23.094 10.125 24v-8.437H7.078v-3.49h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.49h-2.796V24C19.612 23.094 24 18.1 24 12.073z"/></svg>},
              {v:"instagram",c:"#e1306c", label:"انستجرام", icon:<svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16"><path d="M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zM12 0C8.741 0 8.333.014 7.053.072 2.695.272.273 2.69.073 7.052.014 8.333 0 8.741 0 12c0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98C8.333 23.986 8.741 24 12 24c3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98C15.668.014 15.259 0 12 0zm0 5.838a6.162 6.162 0 100 12.324 6.162 6.162 0 000-12.324zM12 16a4 4 0 110-8 4 4 0 010 8zm6.406-11.845a1.44 1.44 0 100 2.881 1.44 1.44 0 000-2.881z"/></svg>},
              {v:"tiktok",   c:"#010101", label:"تيكتوك",   icon:<svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16"><path d="M19.59 6.69a4.83 4.83 0 01-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 01-2.88 2.5 2.89 2.89 0 01-2.89-2.89 2.89 2.89 0 012.89-2.89c.28 0 .54.04.79.1V9.01a6.33 6.33 0 00-.79-.05 6.34 6.34 0 00-6.34 6.34 6.34 6.34 0 006.34 6.34 6.34 6.34 0 006.33-6.34V8.69a8.18 8.18 0 004.78 1.52V6.76a4.85 4.85 0 01-1.01-.07z"/></svg>},
              {v:"website",  c:"#f59e0b", label:"الموقع",   icon:<svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 17.93c-3.95-.49-7-3.85-7-7.93 0-.62.08-1.21.21-1.79L9 15v1c0 1.1.9 2 2 2v1.93zm6.9-2.54c-.26-.81-1-1.39-1.9-1.39h-1v-3c0-.55-.45-1-1-1H8v-2h2c.55 0 1-.45 1-1V7h2c1.1 0 2-.9 2-2v-.41c2.93 1.19 5 4.06 5 7.41 0 2.08-.8 3.97-2.1 5.39z"/></svg>},
            ].map(t=>(
              <button key={t.v} type="button"
                style={{padding:"9px 6px",borderRadius:8,border:"2px solid "+(source===t.v?t.c:"#e2e8f0"),background:source===t.v?t.c+"18":"#fff",color:source===t.v?t.c:"#94a3b8",fontSize:11,fontWeight:source===t.v?600:400,cursor:"pointer",fontFamily:"inherit",transition:"all .15s",display:"flex",flexDirection:"column",alignItems:"center",gap:4}}
                onClick={()=>setSource(t.v)}>
                {t.icon}
                {t.label}
              </button>
            ))}
          </div>
        </Field>
        <Field label="ملاحظات"><input style={S.input} value={notes} onChange={e=>setNotes(e.target.value)}/></Field>
        <PaymentFields total={total} prepaid={prepaid} setPrepaid={setPrepaid} company={finCompany} setCompany={setFinCompany} amount={finAmount} setAmount={setFinAmount}/>
        <div style={{borderTop:"1px solid #f1f5f9",paddingTop:16,marginTop:4}}>
          <div style={{...S.dashCardTitle,marginBottom:12}}>📦 المنتجات</div>
          {items.map((item,i)=>(
            <div key={i} style={{background:"#f8fafc",borderRadius:8,padding:10,marginBottom:8,border:"0.5px solid #e2e8f0"}}>
              <div style={{display:"grid",gridTemplateColumns:"1fr 60px 100px 30px",gap:6,alignItems:"start"}}>
                <div>
                  <select style={{...S.input,fontSize:13,padding:"7px 10px",marginBottom:4}} value={products.includes(item.name)?item.name:"__custom__"} onChange={e=>{if(e.target.value!=="__custom__")updateItem(i,"name",e.target.value);else updateItem(i,"name","");}}>
                    <option value="__custom__">— اختار أو اكتب —</option>
                    {products.map(p=><option key={p} value={p}>{p}</option>)}
                  </select>
                  {(!products.includes(item.name)||item.name==="")&&<input style={{...S.input,fontSize:12,padding:"6px 10px"}} value={item.name} onChange={e=>updateItem(i,"name",e.target.value)} placeholder="اكتب اسم المنتج..."/>}
                </div>
                <input style={{...S.input,fontSize:12,padding:"7px 6px",textAlign:"center"}} type="number" min="1" value={item.qty} onChange={e=>updateItem(i,"qty",e.target.value)} placeholder="كمية"/>
                <input style={{...S.input,fontSize:12,padding:"7px 8px"}} type="number" value={item.price} onChange={e=>updateItem(i,"price",e.target.value)} placeholder="سعر ج.م"/>
                <button style={{background:"#fee2e2",border:"1px solid #fecaca",borderRadius:6,cursor:"pointer",color:"#ef4444",fontSize:14,padding:"7px 8px",marginTop:4}} onClick={()=>removeItem(i)} disabled={items.length===1}>✕</button>
              </div>
              {item.name&&item.price&&<div style={{fontSize:11,color:"#10b981",marginTop:4,textAlign:"left"}}>إجمالي: {((parseFloat(item.price)||0)*(parseInt(item.qty)||1)).toLocaleString()} ج.م</div>}
            </div>
          ))}
          <button style={{...S.iconBtn,width:"100%",padding:"8px",fontSize:13,color:"#3b82f6",borderColor:"#bfdbfe",background:"#eff6ff",marginBottom:12}} onClick={()=>setItems(p=>[...p,{name:"",qty:1,price:""}])}>+ إضافة منتج آخر</button>
          <div style={{display:"flex",justifyContent:"space-between",padding:"10px 12px",background:"#f0fdf4",borderRadius:8,border:"1px solid #bbf7d0",fontWeight:700,fontSize:15}}>
            <span style={{color:"#15803d"}}>الإجمالي</span><span style={{color:"#15803d"}}>{total.toLocaleString()} ج.م</span>
          </div>
        </div>
        <button style={{...S.btn,marginTop:16}} onClick={submit}>تسجيل الطلب ✅</button>
      </div>
    </div>
  );
}

function CustomersPage({orders,users,setPage}){
  const [search,setSearch]=useState("");
  const [sort,setSort]=useState("total_desc");
  const [selected,setSelected]=useState(null);

  // Build customer list from orders
  const customerMap={};
  orders.forEach(o=>{
    const key=o.phone?.replace(/\D/g,"")||o.customerName;
    if(!customerMap[key]){
      customerMap[key]={
        phone:o.phone, name:o.customerName,
        governorate:o.governorate||"",
        firstOrder:o.createdAt, lastOrder:o.createdAt,
        orders:[], totalSpent:0, deliveredCount:0,
      };
    }
    const c=customerMap[key];
    c.orders.push(o);
    if(o.status==="delivered"){
      c.totalSpent+=calcTotal(o.items);
      c.deliveredCount++;
    }
    // keep latest name / gov in case updated
    c.name=o.customerName;
    if(o.governorate)c.governorate=o.governorate;
    c.lastOrder=o.createdAt;
  });

  let customers=Object.values(customerMap);

  // Search
  const q=search.trim().toLowerCase();
  if(q) customers=customers.filter(c=>[c.name,c.phone,c.governorate].join(" ").toLowerCase().includes(q));

  // Sort
  customers.sort((a,b)=>{
    if(sort==="total_desc") return b.totalSpent-a.totalSpent;
    if(sort==="orders_desc") return b.orders.length-a.orders.length;
    if(sort==="name_asc") return a.name.localeCompare(b.name,"ar");
    if(sort==="last_order") return (b.lastOrder||"").localeCompare(a.lastOrder||"");
    return 0;
  });

  // VIP threshold — top 20% by spend
  const sorted=[...customers].sort((a,b)=>b.totalSpent-a.totalSpent);
  const vipThreshold=sorted[Math.floor(sorted.length*0.2)]?.totalSpent||0;

  const totalCustomers=customers.length;
  const totalRevenue=customers.reduce((s,c)=>s+c.totalSpent,0);
  const avgSpend=totalCustomers>0?Math.round(totalRevenue/totalCustomers):0;
  const vipCount=customers.filter(c=>c.totalSpent>=vipThreshold&&vipThreshold>0).length;

  return(
    <div style={S.pageWrap}>
      <div style={S.pageHeader}>
        <h1 style={S.pageTitle}>قاعدة بيانات العملاء</h1>
        <div style={S.metricsRow}>
          <Metric label="إجمالي العملاء" value={totalCustomers} icon="👥"/>
          <Metric label="إجمالي الإيرادات" value={totalRevenue.toLocaleString()+" ج.م"} icon="💰" color="#10b981"/>
          <Metric label="متوسط الإنفاق" value={avgSpend.toLocaleString()+" ج.م"} icon="📊" color="#3b82f6"/>
          <Metric label="عملاء VIP" value={vipCount} icon="⭐" color="#f59e0b"/>
        </div>
        <div style={{display:"flex",gap:10,flexWrap:"wrap",alignItems:"center"}}>
          <div style={{position:"relative",flex:1,minWidth:200}}>
            <span style={{position:"absolute",right:12,top:"50%",transform:"translateY(-50%)",color:"#94a3b8",pointerEvents:"none"}}>🔍</span>
            <input style={{...S.input,paddingRight:38}} placeholder="ابحث بالاسم أو التليفون أو المحافظة..." value={search} onChange={e=>setSearch(e.target.value)}/>
          </div>
          <select style={{...S.input,width:"auto",minWidth:160}} value={sort} onChange={e=>setSort(e.target.value)}>
            <option value="total_desc">الأعلى إنفاقاً</option>
            <option value="orders_desc">الأكثر طلبات</option>
            <option value="last_order">آخر طلب</option>
            <option value="name_asc">الاسم أبجدياً</option>
          </select>
          <div style={{fontSize:13,color:"#94a3b8"}}>{customers.length} عميل</div>
        </div>
      </div>

      {customers.length===0?(
        <div style={S.empty}>
          {q?"مفيش عملاء يطابقوا البحث":"لا توجد بيانات عملاء — ابدأ بتسجيل طلبات"}
        </div>
      ):(
        <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(280px,1fr))",gap:12}}>
          {customers.map((c,i)=>{
            const isVip=c.totalSpent>=vipThreshold&&vipThreshold>0&&c.totalSpent>0;
            const pendingOrders=c.orders.filter(o=>["pending","confirmed","shipped"].includes(o.status)).length;
            return(
              <div key={i} style={{...S.orderCard,cursor:"pointer",border:isVip?"1px solid #fcd34d":"0.5px solid #e2e8f0",background:isVip?"#fffbeb":"#fff"}} onClick={()=>setSelected(c)}>
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",marginBottom:8}}>
                  <div style={{display:"flex",alignItems:"center",gap:10}}>
                    <div style={{width:38,height:38,borderRadius:"50%",background:isVip?"#fcd34d":"#e2e8f0",display:"flex",alignItems:"center",justifyContent:"center",fontSize:16,fontWeight:700,color:isVip?"#92400e":"#475569",flexShrink:0}}>{c.name?.[0]||"؟"}</div>
                    <div>
                      <div style={{fontSize:14,fontWeight:600,color:"#0f2744"}}>{c.name}</div>
                      <div style={{fontSize:11,color:"#64748b"}}>{c.phone}</div>
                    </div>
                  </div>
                  {isVip&&<span style={{...S.statusBadge,color:"#92400e",background:"#fef3c7",fontSize:10}}>⭐ VIP</span>}
                </div>
                {c.governorate&&<div style={{fontSize:11,color:"#3b82f6",marginBottom:6}}>📍 {c.governorate}</div>}
                <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:6,marginTop:8}}>
                  <div style={{background:"#f8fafc",borderRadius:6,padding:"6px 8px",textAlign:"center"}}>
                    <div style={{fontSize:10,color:"#94a3b8"}}>الطلبات</div>
                    <div style={{fontSize:14,fontWeight:600,color:"#0f2744"}}>{c.orders.length}</div>
                  </div>
                  <div style={{background:"#f0fdf4",borderRadius:6,padding:"6px 8px",textAlign:"center"}}>
                    <div style={{fontSize:10,color:"#94a3b8"}}>الإنفاق</div>
                    <div style={{fontSize:12,fontWeight:600,color:"#10b981"}}>{c.totalSpent.toLocaleString()}</div>
                  </div>
                  <div style={{background:pendingOrders>0?"#fff7ed":"#f8fafc",borderRadius:6,padding:"6px 8px",textAlign:"center"}}>
                    <div style={{fontSize:10,color:"#94a3b8"}}>نشط</div>
                    <div style={{fontSize:14,fontWeight:600,color:pendingOrders>0?"#f59e0b":"#94a3b8"}}>{pendingOrders}</div>
                  </div>
                </div>
                <div style={{fontSize:11,color:"#94a3b8",marginTop:8}}>آخر طلب: {c.lastOrder}</div>
              </div>
            );
          })}
        </div>
      )}

      {selected&&(
        <div style={S.modalOverlay} onClick={e=>e.target===e.currentTarget&&setSelected(null)}>
          <div style={S.modal}>
            <div style={S.modalHeader}>
              <div style={{display:"flex",alignItems:"center",gap:12}}>
                <div style={{width:42,height:42,borderRadius:"50%",background:"#e2e8f0",display:"flex",alignItems:"center",justifyContent:"center",fontSize:18,fontWeight:700,color:"#475569"}}>{selected.name?.[0]||"؟"}</div>
                <div>
                  <div style={{fontSize:16,fontWeight:600,color:"#0f2744"}}>{selected.name}</div>
                  <div style={{fontSize:12,color:"#64748b"}}>{selected.phone} {selected.governorate&&"· "+selected.governorate}</div>
                </div>
              </div>
              <button style={S.closeBtn} onClick={()=>setSelected(null)}>✕</button>
            </div>
            <div style={S.modalBody}>
              <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:8,marginBottom:20}}>
                <div style={{background:"#f8fafc",borderRadius:8,padding:10,textAlign:"center"}}><div style={{fontSize:10,color:"#94a3b8",marginBottom:2}}>إجمالي الطلبات</div><div style={{fontSize:18,fontWeight:700,color:"#0f2744"}}>{selected.orders.length}</div></div>
                <div style={{background:"#f0fdf4",borderRadius:8,padding:10,textAlign:"center"}}><div style={{fontSize:10,color:"#94a3b8",marginBottom:2}}>إجمالي الإنفاق</div><div style={{fontSize:15,fontWeight:700,color:"#10b981"}}>{selected.totalSpent.toLocaleString()} ج.م</div></div>
                <div style={{background:"#eff6ff",borderRadius:8,padding:10,textAlign:"center"}}><div style={{fontSize:10,color:"#94a3b8",marginBottom:2}}>مُسلَّم</div><div style={{fontSize:18,fontWeight:700,color:"#3b82f6"}}>{selected.deliveredCount}</div></div>
              </div>

              <div style={{...S.sectionTitle,marginBottom:10}}>تاريخ الطلبات</div>
              <div style={{display:"flex",flexDirection:"column",gap:8,maxHeight:320,overflowY:"auto"}}>
                {[...selected.orders].reverse().map((o,i)=>{
                  const st=STATUS_MAP[o.status];
                  return(
                    <div key={i} style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"10px 12px",background:"#f8fafc",borderRadius:8,border:"0.5px solid #e2e8f0"}}>
                      <div>
                        <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:3}}>
                          <span style={S.orderId}>{o.id}</span>
                          <span style={{...S.statusBadge,color:st.color,background:st.bg}}>{st.label}</span>
                        </div>
                        <div style={{fontSize:11,color:"#64748b"}}>{o.items?.map(i=>i.name).join(" + ")||"—"}</div>
                        <div style={{fontSize:11,color:"#94a3b8",marginTop:2}}>{o.createdAt}</div>
                      </div>
                      <div style={{textAlign:"left"}}>
                        <div style={{fontSize:14,fontWeight:700,color:"#0f2744"}}>{calcTotal(o.items).toLocaleString()} ج.م</div>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div style={{marginTop:14,display:"flex",gap:8}}>
                <button style={{...S.waBtn,flex:1}} onClick={()=>{const msg="السلام عليكم "+selected.name+" 👋\nعايزين نطمن عليك ونعرف رأيك في المنتج 🙏\nهولمن — ضمان 5 سنين\nwww.holmenpump.com";const d=selected.phone?.replace(/\D/g,"");const intl=d?.startsWith("0")?"2"+d:d;window.open("https://wa.me/"+intl+"?text="+encodeURIComponent(msg),"_blank");}}>
                  📲 تواصل واتساب
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}


function Dashboard({orders,users,setOrders,dbUpdateOrder}){
  const [dashFrom,setDashFrom]=useState("");
  const [dashTo,setDashTo]=useState("");
  
  const dashOrders = (dashFrom||dashTo) ? orders.filter(o=>{
    if(!o._createdTs) return true;
    const d=new Date(o._createdTs).toISOString().slice(0,10);
    if(dashFrom&&d<dashFrom)return false;
    if(dashTo&&d>dashTo)return false;
    return true;
  }) : orders;
  const [activeTab,setActiveTab]=useState("overview");
  const [selectedSales,setSelectedSales]=useState("all");
  const delivered=dashOrders.filter(o=>o.status==="delivered");
  const rejected=dashOrders.filter(o=>o.status==="rejected");
  const totalSales=delivered.reduce((s,o)=>s+calcTotal(o.items),0);
  const paidComm=delivered.filter(o=>o.commPaid).reduce((s,o)=>s+o.commission,0);
  const unpaidComm=delivered.filter(o=>!o.commPaid).reduce((s,o)=>s+o.commission,0);
  const salesUsers=users.filter(u=>u.roles?.includes("sales"));
  const userStats=salesUsers.map(u=>{const uo=dashOrders.filter(o=>o.salesId===u.id);const ud=uo.filter(o=>o.status==="delivered");return{user:u,total:uo.length,delivered:ud.length,commission:ud.reduce((s,o)=>s+o.commission,0),paid:ud.filter(o=>o.commPaid).reduce((s,o)=>s+o.commission,0),unpaid:ud.filter(o=>!o.commPaid).reduce((s,o)=>s+o.commission,0)};});
  const reasons={};rejected.forEach(o=>{reasons[o.rejectReason]=(reasons[o.rejectReason]||0)+1;});
  const commOrders=delivered.filter(o=>selectedSales==="all"||o.salesId===parseInt(selectedSales));
  async function togglePaid(id){const o=orders.find(x=>x.id===id);if(!o)return;const updated={...o,commPaid:!o.commPaid};await dbUpdateOrder(updated);}
  function exportCSV(){
    const rows=[["رقم الأوردر","العميل","المحافظة","الإجمالي","العمولة","حالة الدفع","الموظف","التاريخ"]];
    commOrders.forEach(o=>{const su=users.find(u=>u.id===o.salesId);rows.push([o.id,o.customerName,o.governorate||"",calcTotal(o.items),Math.round(o.commission),o.commPaid?"مدفوعة":"معلقة",su?.name||"",o.createdAt]);});
    const csv=rows.map(r=>r.map(c=>'"'+String(c||"").replace(/"/g,'""')+'"').join(",")).join("\n");
    const blob=new Blob(["\uFEFF"+csv],{type:"text/csv;charset=utf-8"});
    const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download="holmen-commissions.csv";a.click();
  }
  return(
    <div style={S.pageWrap}>
      <div style={{...S.pageHeader,display:"flex",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",gap:10}}>
        <h1 style={{...S.pageTitle,marginBottom:0}}>لوحة التحكم</h1>
        <div style={{display:"flex",gap:6,alignItems:"center",flexWrap:"wrap"}}>
          {[
            {l:"اليوم",    f:()=>{const t=new Date().toISOString().slice(0,10);setDashFrom(t);setDashTo(t);}},
            {l:"٧ أيام",  f:()=>{setDashFrom(new Date(Date.now()-7*86400000).toISOString().slice(0,10));setDashTo(new Date().toISOString().slice(0,10));}},
            {l:"هذا الشهر",f:()=>{const n=new Date();setDashFrom(new Date(n.getFullYear(),n.getMonth(),1).toISOString().slice(0,10));setDashTo(n.toISOString().slice(0,10));}},
            {l:"الشهر الماضي",f:()=>{const n=new Date();setDashFrom(new Date(n.getFullYear(),n.getMonth()-1,1).toISOString().slice(0,10));setDashTo(new Date(n.getFullYear(),n.getMonth(),0).toISOString().slice(0,10));}},
            {l:"الكل",    f:()=>{setDashFrom("");setDashTo("");}},
          ].map(p=>(
            <button key={p.l} onClick={p.f} style={{...S.filterBtn,...(!dashFrom&&!dashTo&&p.l==="الكل"?S.filterBtnActive:dashFrom&&p.l!=="الكل"?{}:{})}}>{p.l}</button>
          ))}
          <input type="date" style={{...S.input,fontSize:11,padding:"4px 8px",width:"auto"}} value={dashFrom} onChange={e=>setDashFrom(e.target.value)}/>
          <span style={{fontSize:11,color:"#94a3b8"}}>→</span>
          <input type="date" style={{...S.input,fontSize:11,padding:"4px 8px",width:"auto"}} value={dashTo} onChange={e=>setDashTo(e.target.value)}/>
        </div>
      </div>
      <div style={S.metricsRow}>
        <Metric label="إجمالي الطلبات" value={dashOrders.length} icon="📋"/>
        <Metric label="مُسلَّم" value={delivered.length} icon="✅" color="#10b981"/>
        <Metric label="مرتجع" value={rejected.length} icon="↩️" color="#ef4444"/>
        <Metric label="إجمالي المبيعات" value={totalSales.toLocaleString()+" ج.م"} icon="💰" color="#3b82f6"/>
        <Metric label="عمولات مدفوعة" value={Math.round(paidComm).toLocaleString()+" ج.م"} icon="✅" color="#10b981"/>
        <Metric label="عمولات معلقة" value={Math.round(unpaidComm).toLocaleString()+" ج.م"} icon="⏳" color="#f59e0b"/>
      </div>
      <div style={{display:"flex",gap:6,marginBottom:20,borderBottom:"1px solid #e2e8f0"}}>
        {[{id:"overview",label:"نظرة عامة"},{id:"commissions",label:"العمولات"},{id:"orders_table",label:"كل الطلبات"}].map(t=>(
          <button key={t.id} style={{...S.tabBtn,padding:"9px 18px",borderRadius:"8px 8px 0 0",borderBottom:"none",...(activeTab===t.id?{...S.tabBtnActive}:{})}} onClick={()=>setActiveTab(t.id)}>{t.label}</button>
        ))}
      </div>
      {activeTab==="overview"&&(
        <div style={S.dashGrid}>
          <div style={S.dashCard}>
            <div style={S.dashCardTitle}>عمولات الفريق</div>
            <table style={S.table}><thead><tr>{["الموظف","الطلبات","مُسلَّم","الكل","مدفوع","معلق"].map(h=><th key={h} style={S.th}>{h}</th>)}</tr></thead>
            <tbody>{userStats.map(s=><tr key={s.user.id}><td style={S.td}><div style={{display:"flex",alignItems:"center",gap:8}}><span style={{...S.avatar,background:roleColor(s.user.roles)}}>{s.user.name[0]}</span>{s.user.name}</div></td><td style={S.td}>{s.total}</td><td style={S.td}>{s.delivered}</td><td style={{...S.td,fontWeight:700,color:"#0f2744"}}>{Math.round(s.commission).toLocaleString()}</td><td style={{...S.td,color:"#10b981",fontWeight:600}}>{Math.round(s.paid).toLocaleString()}</td><td style={{...S.td,color:"#f59e0b",fontWeight:600}}>{Math.round(s.unpaid).toLocaleString()}</td></tr>)}</tbody>
            </table>
          </div>
          <div style={S.dashCard}>
            <div style={S.dashCardTitle}>أسباب المرتجعات</div>
            {Object.keys(reasons).length===0?<div style={S.empty}>لا توجد مرتجعات</div>:Object.entries(reasons).sort((a,b)=>b[1]-a[1]).map(([r,c])=><div key={r} style={S.reasonRow}><span style={{fontSize:13,color:"#374151"}}>{r}</span><div style={{display:"flex",alignItems:"center",gap:8}}><div style={{width:Math.max(c*30,20),height:6,background:"#ef4444",borderRadius:3,opacity:.7}}/><span style={{fontWeight:600,fontSize:13,color:"#ef4444"}}>{c}</span></div></div>)}
          </div>
        </div>
      )}
      {activeTab==="commissions"&&(
        <div>
          <div style={{display:"flex",gap:10,marginBottom:14,flexWrap:"wrap",alignItems:"center"}}>
            <select style={{...S.input,width:"auto",minWidth:160}} value={selectedSales} onChange={e=>setSelectedSales(e.target.value)}>
              <option value="all">كل الموظفين</option>
              {salesUsers.map(u=><option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
            <div style={{marginRight:"auto",display:"flex",alignItems:"center",gap:12,flexWrap:"wrap"}}>
              <span style={{fontSize:13,color:"#64748b"}}>إجمالي: <b style={{color:"#0f2744"}}>{Math.round(commOrders.reduce((s,o)=>s+o.commission,0)).toLocaleString()} ج.م</b> | مدفوع: <b style={{color:"#10b981"}}>{Math.round(commOrders.filter(o=>o.commPaid).reduce((s,o)=>s+o.commission,0)).toLocaleString()} ج.م</b> | معلق: <b style={{color:"#f59e0b"}}>{Math.round(commOrders.filter(o=>!o.commPaid).reduce((s,o)=>s+o.commission,0)).toLocaleString()} ج.م</b></span>
              <button style={{...S.btn,width:"auto",padding:"8px 14px",fontSize:13,background:"#10b981"}} onClick={exportCSV}>⬇️ تصدير CSV</button>
            </div>
          </div>
          <div style={{background:"#fff",borderRadius:12,border:"1px solid #e2e8f0",overflow:"hidden"}}>
            <div style={{overflowX:"auto"}}>
              <table style={{...S.table,width:"100%",minWidth:700}}>
                <thead><tr style={{background:"#f8fafc"}}>{["رقم الأوردر","العميل","الموظف","الإجمالي","العمولة","حالة الدفع","تحديد"].map(h=><th key={h} style={S.th}>{h}</th>)}</tr></thead>
                <tbody>{commOrders.length===0?<tr><td colSpan={7} style={{...S.td,textAlign:"center",color:"#94a3b8"}}>لا توجد أوردرات</td></tr>:commOrders.map(o=>{const su=users.find(u=>u.id===o.salesId);return(
                  <tr key={o.id} style={{background:o.commPaid?"#f0fdf4":"#fff"}}>
                    <td style={S.td}><span style={S.orderId}>{o.id}</span></td>
                    <td style={S.td}><div style={{fontSize:13}}>{o.customerName}</div><div style={{fontSize:11,color:"#94a3b8"}}>{o.createdAt}</div></td>
                    <td style={S.td}><div style={{display:"flex",alignItems:"center",gap:6}}><span style={{...S.avatar,width:22,height:22,fontSize:10,background:roleColor(su?.roles||[])}}>{su?.name?.[0]}</span>{su?.name}</div></td>
                    <td style={S.td}>{calcTotal(o.items).toLocaleString()} ج.م</td>
                    <td style={{...S.td,fontWeight:700,color:"#f59e0b"}}>{Math.round(o.commission).toLocaleString()} ج.م</td>
                    <td style={S.td}><span style={{...S.statusBadge,color:o.commPaid?"#10b981":"#f59e0b",background:o.commPaid?"#d1fae5":"#fef3c7"}}>{o.commPaid?"✅ مدفوعة":"⏳ معلقة"}</span></td>
                    <td style={S.td}><button onClick={()=>togglePaid(o.id)} style={{...S.iconBtn,fontSize:12,color:o.commPaid?"#ef4444":"#10b981",borderColor:o.commPaid?"#fecaca":"#bbf7d0",background:o.commPaid?"#fff5f5":"#f0fdf4"}}>{o.commPaid?"↩️ إلغاء":"✅ سُدِّدت"}</button></td>
                  </tr>
                );})}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
      {activeTab==="orders_table"&&(
        <div style={S.dashCard}>
          <div style={S.dashCardTitle}>كل الطلبات</div>
          <div style={{overflowX:"auto"}}>
            <table style={{...S.table,width:"100%",minWidth:800}}>
              <thead><tr>{["رقم الطلب","العميل","المحافظة","المنتجات","الإجمالي","الحالة","المبيعات","الشحن","العمولة"].map(h=><th key={h} style={S.th}>{h}</th>)}</tr></thead>
              <tbody>{dashOrders.length===0?<tr><td colSpan={9} style={{...S.td,textAlign:"center",color:"#94a3b8"}}>لا توجد طلبات</td></tr>:orders.map(o=>{const st=STATUS_MAP[o.status];const su=users.find(u=>u.id===o.salesId);return(<tr key={o.id}><td style={S.td}><span style={S.orderId}>{o.id}</span></td><td style={S.td}>{o.customerName}</td><td style={S.td}>{o.governorate||"—"}</td><td style={S.td}><span style={{fontSize:11,color:"#64748b"}}>{o.items?.length||0} منتج</span></td><td style={S.td}>{calcTotal(o.items).toLocaleString()}</td><td style={S.td}><span style={{...S.statusBadge,color:st.color,background:st.bg}}>{st.label}</span></td><td style={S.td}>{su?.name||"—"}</td><td style={S.td}>{o.shippingCompany||"—"}</td><td style={{...S.td,color:"#10b981",fontWeight:600}}>{o.commission?Math.round(o.commission).toLocaleString()+" ج.م":"—"}</td></tr>);})}</tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function Section({title,children}){return <div style={{marginBottom:20}}><div style={S.sectionTitle}>{title}</div>{children}</div>;}
function Row({label,value,tag,sub}){return <div style={S.row}><span style={S.rowLabel}>{label}</span><span style={S.rowValue}>{tag&&<span style={{...S.avatar,width:20,height:20,fontSize:10,marginLeft:6}}>{tag}</span>}{value}{sub&&<span style={{color:"#94a3b8",fontSize:11,display:"block"}}>{sub}</span>}</span></div>;}
function Field({label,children}){return <div style={{marginBottom:12}}><div style={S.subLabel}>{label}</div>{children}</div>;}
function ActionBox({title,children}){return <div style={S.actionBox}><div style={S.sectionTitle}>{title}</div>{children}</div>;}
function Metric({label,value,icon,color="#374151"}){return <div style={S.metricCard}><div style={S.metricIcon}>{icon}</div><div style={{...S.metricVal,color}}>{value}</div><div style={S.metricLabel}>{label}</div></div>;}

function AnalyticsPage({orders}){
  const [period,setPeriod]=useState("all");
  const [customFrom,setCustomFrom]=useState("");
  const [customTo,setCustomTo]=useState(""); // all | month | week | 3months
  
  // Filter by period
  const now=Date.now(), day=86400000;
  const periodMap={week:7*day,month:30*day,"3months":90*day};
  const filteredOrders = (period==="custom"&&(customFrom||customTo)) ? orders.filter(o=>{
    if(!o._createdTs) return true;
    const d=new Date(o._createdTs).toISOString().slice(0,10);
    if(customFrom&&d<customFrom)return false;
    if(customTo&&d>customTo)return false;
    return true;
  }) : period==="all" ? orders : orders.filter(o=>{
    if(!o._createdTs) return true;
    return (now-o._createdTs) <= periodMap[period];
  });

  const delivered = filteredOrders.filter(o=>o.status==="delivered");
  const total = filteredOrders.length;

  // Source breakdown
  const sources = {};
  const sourceLabels = {phone:"مكالمة",whatsapp:"واتساب",facebook:"فيسبوك",instagram:"انستجرام",tiktok:"تيكتوك",website:"الموقع"};
  filteredOrders.forEach(o=>{const s=o.source||(o.id?.startsWith("WOO-")?"website":"phone");sources[s]=(sources[s]||0)+1;});
  const sourceData=Object.entries(sources).sort((a,b)=>b[1]-a[1]);
  const maxSource=sourceData[0]?.[1]||1;

  // Governorate breakdown
  const govs={};
  filteredOrders.forEach(o=>{if(o.governorate)govs[o.governorate]=(govs[o.governorate]||0)+1;});
  const govData=Object.entries(govs).sort((a,b)=>b[1]-a[1]).slice(0,8);
  const maxGov=govData[0]?.[1]||1;

  // Shipping breakdown — shipped + delivered
  const shippedOrDelivered=filteredOrders.filter(o=>o.status==="shipped"||o.status==="delivered");
  const ships={};
  shippedOrDelivered.forEach(o=>{if(o.shippingCompany)ships[o.shippingCompany]=(ships[o.shippingCompany]||0)+1;});
  const shipData=Object.entries(ships).sort((a,b)=>b[1]-a[1]);
  const maxShip=shipData[0]?.[1]||1;

  // Delivery rate by source
  const sourceDelivery={};
  Object.keys(sources).forEach(s=>{
    const sOrders=filteredOrders.filter(o=>(o.source||(o.id?.startsWith("WOO-")?"website":"phone"))===s);
    const sDel=sOrders.filter(o=>o.status==="delivered").length;
    sourceDelivery[s]=sOrders.length>0?Math.round((sDel/sOrders.length)*100):0;
  });

  // Order type breakdown
  const types={delivery:0,return:0,exchange:0};
  filteredOrders.forEach(o=>{const t=o.orderType||"delivery";types[t]=(types[t]||0)+1;});

  // Revenue by source
  const sourceRevenue={};
  delivered.forEach(o=>{const s=o.source||(o.id?.startsWith("WOO-")?"website":"phone");sourceRevenue[s]=(sourceRevenue[s]||0)+calcTotal(o.items);});

  const totalRevenue=delivered.reduce((s,o)=>s+calcTotal(o.items),0);

  // Products breakdown
  const products={};
  filteredOrders.forEach(o=>(o.items||[]).forEach(i=>{if(i.name){products[i.name]=(products[i.name]||{count:0,revenue:0});products[i.name].count+=(parseInt(i.qty)||1);if(o.status==="delivered")products[i.name].revenue+=(parseFloat(i.price)||0)*(parseInt(i.qty)||1);}}))
  const productData=Object.entries(products).sort((a,b)=>b[1].count-a[1].count).slice(0,10);
  const maxProduct=productData[0]?.[1].count||1;
  const deliveryRate=total>0?Math.round((delivered.length/total)*100):0;
  const returnRate=total>0?Math.round((orders.filter(o=>o.status==="rejected").length/total)*100):0;

  return(
    <div style={S.pageWrap}>
      <div style={{...S.pageHeader,display:"flex",justifyContent:"space-between",alignItems:"flex-start",flexWrap:"wrap",gap:10}}>
        <h1 style={{...S.pageTitle,marginBottom:0}}>📈 تحليلات المبيعات</h1>
        <div style={{display:"flex",gap:6,flexWrap:"wrap",alignItems:"center"}}>
          {[{v:"all",l:"الكل"},{v:"week",l:"٧ أيام"},{v:"month",l:"شهر"},{v:"3months",l:"٣ أشهر"}].map(p=>(
            <button key={p.v} style={{...S.filterBtn,...(period===p.v&&!customFrom?S.filterBtnActive:{})}} onClick={()=>{setPeriod(p.v);setCustomFrom("");setCustomTo("");}}>{p.l}</button>
          ))}
          <input type="date" style={{...S.input,fontSize:11,padding:"4px 8px",width:"auto"}} value={customFrom} onChange={e=>{setCustomFrom(e.target.value);setPeriod("custom");}}/>
          <span style={{fontSize:11,color:"#94a3b8"}}>→</span>
          <input type="date" style={{...S.input,fontSize:11,padding:"4px 8px",width:"auto"}} value={customTo} onChange={e=>{setCustomTo(e.target.value);setPeriod("custom");}}/>
        </div>
      </div>

      {/* Overview metrics */}
      <div style={S.metricsRow}>
        <Metric label="إجمالي الطلبات" value={total} icon="📋"/>
        <Metric label="مُسلَّم" value={delivered.length} icon="✅" color="#10b981"/>
        <Metric label="معدل التسليم" value={deliveryRate+"%"} icon="📊" color={deliveryRate>=70?"#10b981":"#f59e0b"}/>
        <Metric label="معدل المرتجع" value={returnRate+"%"} icon="↩️" color={returnRate>20?"#ef4444":"#64748b"}/>
        <Metric label="إجمالي الإيرادات" value={totalRevenue.toLocaleString()+" ج.م"} icon="💰" color="#3b82f6"/>
      </div>

      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(300px,1fr))",gap:16,marginBottom:16}}>

        {/* Source breakdown */}
        <div style={S.dashCard}>
          <div style={S.dashCardTitle}>📡 مصادر الطلبات</div>
          {sourceData.length===0?<div style={S.empty}>لا بيانات</div>:sourceData.map(([s,c])=>(
            <div key={s} style={{marginBottom:10}}>
              <div style={{display:"flex",justifyContent:"space-between",marginBottom:4}}>
                <span style={{fontSize:13,color:"#374151"}}>{sourceLabels[s]||s}</span>
                <div style={{display:"flex",gap:10,fontSize:12}}>
                  <span style={{color:"#64748b"}}>{c} طلب ({Math.round(c/total*100)}%)</span>
                  <span style={{color:"#10b981"}}>تسليم: {sourceDelivery[s]}%</span>
                </div>
              </div>
              <div style={{height:6,background:"#f1f5f9",borderRadius:3}}>
                <div style={{height:6,width:(c/maxSource*100)+"%",background:"#3b82f6",borderRadius:3}}/>
              </div>
            </div>
          ))}
        </div>

        {/* Governorate breakdown */}
        <div style={S.dashCard}>
          <div style={S.dashCardTitle}>📍 توزيع المحافظات</div>
          {govData.length===0?<div style={S.empty}>لا بيانات</div>:govData.map(([g,c])=>(
            <div key={g} style={{marginBottom:10}}>
              <div style={{display:"flex",justifyContent:"space-between",marginBottom:4}}>
                <span style={{fontSize:13,color:"#374151"}}>{g}</span>
                <span style={{fontSize:12,color:"#64748b"}}>{c} طلب ({Math.round(c/total*100)}%)</span>
              </div>
              <div style={{height:6,background:"#f1f5f9",borderRadius:3}}>
                <div style={{height:6,width:(c/maxGov*100)+"%",background:"#10b981",borderRadius:3}}/>
              </div>
            </div>
          ))}
        </div>

        {/* Shipping breakdown */}
        <div style={S.dashCard}>
          <div style={S.dashCardTitle}>🚚 شركات الشحن والمناديب</div>
          {shipData.length===0?<div style={S.empty}>لا توجد بيانات شحن بعد — لازم يتسجل شحن على الأوردرات أول</div>:shipData.map(([s,c])=>{
            const delByShip=filteredOrders.filter(o=>o.shippingCompany===s&&o.status==="delivered").length;
            return(
            <div key={s} style={{marginBottom:12}}>
              <div style={{display:"flex",justifyContent:"space-between",marginBottom:4,alignItems:"center"}}>
                <span style={{fontSize:13,color:"#374151",fontWeight:500}}>{s}</span>
                <div style={{display:"flex",gap:10,fontSize:12}}>
                  <span style={{color:"#6366f1"}}>📦 {c} شحنة</span>
                  <span style={{color:"#10b981"}}>✅ {delByShip} مُسلَّم</span>
                  {c>0&&<span style={{color:"#94a3b8"}}>{Math.round(delByShip/c*100)}%</span>}
                </div>
              </div>
              <div style={{height:6,background:"#f1f5f9",borderRadius:3}}>
                <div style={{height:6,width:(c/maxShip*100)+"%",background:"#8b5cf6",borderRadius:3}}/>
              </div>
            </div>
            );
          })}
        </div>

        {/* Order type breakdown */}
        <div style={S.dashCard}>
          <div style={S.dashCardTitle}>📦 أنواع الطلبات</div>
          <div style={{display:"flex",gap:10,flexWrap:"wrap",marginBottom:16}}>
            {[{k:"delivery",l:"تسليم",c:"#10b981",i:"📦"},{k:"return",l:"مرتجع",c:"#ef4444",i:"↩️"},{k:"exchange",l:"تبديل",c:"#f59e0b",i:"🔄"}].map(t=>(
              <div key={t.k} style={{flex:1,minWidth:80,background:t.c+"15",borderRadius:10,padding:"12px 8px",textAlign:"center",border:"1px solid "+t.c+"30"}}>
                <div style={{fontSize:20}}>{t.i}</div>
                <div style={{fontSize:18,fontWeight:700,color:t.c,marginTop:4}}>{types[t.k]||0}</div>
                <div style={{fontSize:11,color:"#64748b"}}>{t.l}</div>
                <div style={{fontSize:11,color:t.c}}>{total>0?Math.round(((types[t.k]||0)/total)*100):0}%</div>
              </div>
            ))}
          </div>

          {/* Revenue by source */}
          <div style={{...S.sectionTitle,marginBottom:10}}>إيرادات حسب المصدر</div>
          {Object.entries(sourceRevenue).sort((a,b)=>b[1]-a[1]).map(([s,rev])=>(
            <div key={s} style={{display:"flex",justifyContent:"space-between",padding:"6px 0",borderBottom:"0.5px solid #f8fafc",fontSize:13}}>
              <span style={{color:"#374151"}}>{sourceLabels[s]||s}</span>
              <span style={{fontWeight:600,color:"#10b981"}}>{rev.toLocaleString()} ج.م</span>
            </div>
          ))}
        </div>

        {/* Products breakdown */}
        <div style={{...S.dashCard,gridColumn:"1/-1"}}>
          <div style={S.dashCardTitle}>📦 أكثر المنتجات مبيعاً</div>
          {productData.length===0?<div style={S.empty}>لا بيانات</div>:productData.map(([name,data],i)=>(
            <div key={name} style={{marginBottom:12}}>
              <div style={{display:"flex",justifyContent:"space-between",marginBottom:4,alignItems:"center"}}>
                <div style={{display:"flex",alignItems:"center",gap:8}}>
                  <span style={{width:22,height:22,borderRadius:"50%",background:i<3?"#f59e0b":"#e2e8f0",color:i<3?"#fff":"#64748b",display:"flex",alignItems:"center",justifyContent:"center",fontSize:11,fontWeight:700,flexShrink:0}}>{i+1}</span>
                  <span style={{fontSize:13,color:"#374151",fontWeight:500}}>{name}</span>
                </div>
                <div style={{display:"flex",gap:12,fontSize:12}}>
                  <span style={{color:"#3b82f6",fontWeight:600}}>{data.count} قطعة</span>
                  {data.revenue>0&&<span style={{color:"#10b981",fontWeight:600}}>{data.revenue.toLocaleString()} ج.م</span>}
                </div>
              </div>
              <div style={{height:6,background:"#f1f5f9",borderRadius:3}}>
                <div style={{height:6,width:(data.count/maxProduct*100)+"%",background:i===0?"#f59e0b":i===1?"#94a3b8":i===2?"#d97706":"#3b82f6",borderRadius:3}}/>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function PerformancePage({orders,users}){
  const [period,setPeriod]=useState("month");
  const salesUsers=users.filter(u=>u.roles?.includes("sales"));
  const nowTs=Date.now(), day=86400000;
  const periodMap={week:7*day,month:30*day,"3months":90*day,all:9999*day};
  const filteredOrders=period==="all"?orders:orders.filter(o=>!o._createdTs||(nowTs-o._createdTs)<=periodMap[period]);
  function uStats(u){
    const my=filteredOrders.filter(o=>o.salesId===u.id);
    const del=my.filter(o=>o.status==="delivered");
    const rej=my.filter(o=>o.status==="rejected");
    const pen=my.filter(o=>o.status==="pending");
    const revenue=del.reduce((s,o)=>s+calcTotal(o.items),0);
    const commission=del.reduce((s,o)=>s+o.commission,0);
    const dRate=my.length>0?Math.round((del.length/my.length)*100):0;
    const recent=my.filter(o=>o._createdTs&&(nowTs-o._createdTs)<7*day).length;
    const last30=my.filter(o=>o._createdTs&&(nowTs-o._createdTs)<30*day).length;
    const score=Math.min(100,Math.round(dRate*0.5+Math.min(recent*10,30)+Math.min(del.length*2,20)));
    return{u,total:my.length,del:del.length,rej:rej.length,pen:pen.length,revenue,commission,dRate,recent,avg:(last30/30).toFixed(1),score};
  }
  const stats=salesUsers.map(uStats).sort((a,b)=>b.score-a.score);
  const sc=s=>s>=80?"#10b981":s>=60?"#f59e0b":"#ef4444";
  const sl=s=>s>=80?"ممتاز 🌟":s>=60?"جيد 👍":s>=40?"متوسط ⚠️":"يحتاج تحسين 🔴";
  const totDel=filteredOrders.filter(o=>o.status==="delivered").length;
  const totRev=filteredOrders.filter(o=>o.status==="delivered").reduce((s,o)=>s+calcTotal(o.items),0);
  const teamRate=filteredOrders.length>0?Math.round((totDel/filteredOrders.length)*100):0;
  return(
    <div style={S.pageWrap}>
      <div style={{...S.pageHeader,display:"flex",justifyContent:"space-between",alignItems:"flex-start",flexWrap:"wrap",gap:10}}>
        <h1 style={{...S.pageTitle,marginBottom:0}}>🏆 أداء الفريق</h1>
        <div style={{display:"flex",gap:6}}>
          {[{v:"week",l:"٧ أيام"},{v:"month",l:"شهر"},{v:"3months",l:"٣ أشهر"},{v:"all",l:"الكل"}].map(p=>(
            <button key={p.v} style={{...S.filterBtn,...(period===p.v?S.filterBtnActive:{})}} onClick={()=>setPeriod(p.v)}>{p.l}</button>
          ))}
        </div>
      </div>
      <div style={S.metricsRow}>
        <Metric label="الفريق" value={salesUsers.length+" موظف"} icon="👥"/>
        <Metric label="إجمالي الطلبات" value={filteredOrders.length} icon="📋"/>
        <Metric label="مُسلَّم" value={totDel} icon="✅" color="#10b981"/>
        <Metric label="معدل التسليم" value={teamRate+"%"} icon="📊" color={teamRate>=70?"#10b981":"#f59e0b"}/>
        <Metric label="إجمالي الإيرادات" value={totRev.toLocaleString()+" ج.م"} icon="💰" color="#3b82f6"/>
      </div>
      <div style={{display:"flex",flexDirection:"column",gap:14}}>
        {stats.length===0?<div style={S.empty}>لا يوجد موظفو مبيعات</div>:stats.map((s,rank)=>(
          <div key={s.u.id} style={{background:"#fff",borderRadius:12,border:"1px solid #e2e8f0",overflow:"hidden"}}>
            <div style={{padding:"14px 20px",display:"flex",alignItems:"center",gap:14,borderBottom:"1px solid #f1f5f9"}}>
              <div style={{width:38,height:38,borderRadius:"50%",background:sc(s.score),color:"#fff",display:"flex",alignItems:"center",justifyContent:"center",fontSize:15,fontWeight:700,flexShrink:0}}>
                {rank===0?"🥇":rank===1?"🥈":rank===2?"🥉":rank+1}
              </div>
              <div style={{flex:1}}>
                <div style={{fontSize:15,fontWeight:600,color:"#0f2744"}}>{s.u.name}</div>
                <div style={{fontSize:12,color:"#64748b"}}>آخر ٧ أيام: {s.recent} طلب | متوسط يومي: {s.avg}</div>
              </div>
              <div style={{textAlign:"center",minWidth:60}}>
                <div style={{fontSize:24,fontWeight:800,color:sc(s.score)}}>{s.score}</div>
                <div style={{fontSize:11,color:sc(s.score),fontWeight:500}}>{sl(s.score)}</div>
              </div>
            </div>
            <div style={{height:4,background:"#f1f5f9"}}>
              <div style={{height:4,width:s.score+"%",background:sc(s.score)}}/>
            </div>
            <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(90px,1fr))"}}>
              {[
                {l:"الطلبات",v:s.total,i:"📋",c:"#0f2744"},
                {l:"مُسلَّم",v:s.del,i:"✅",c:"#10b981"},
                {l:"مرتجع",v:s.rej,i:"↩️",c:"#ef4444"},
                {l:"معلق",v:s.pen,i:"⏳",c:"#f59e0b"},
                {l:"معدل التسليم",v:s.dRate+"%",i:"📊",c:s.dRate>=70?"#10b981":"#f59e0b"},
                {l:"الإيرادات",v:s.revenue.toLocaleString()+" ج.م",i:"💰",c:"#3b82f6"},
                {l:"العمولات",v:Math.round(s.commission).toLocaleString()+" ج.م",i:"🏆",c:"#8b5cf6"},
              ].map((item,i)=>(
                <div key={i} style={{padding:"12px 10px",textAlign:"center",borderRight:i<6?"0.5px solid #f1f5f9":"none"}}>
                  <div style={{fontSize:10,color:"#94a3b8",marginBottom:3}}>{item.i} {item.l}</div>
                  <div style={{fontSize:12,fontWeight:600,color:item.c}}>{item.v}</div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}


const S={
  app:{display:"block",minHeight:"100vh",fontFamily:"'Cairo',sans-serif",direction:"rtl",background:"#f8fafc"},
  main:{minHeight:"100vh",overflow:"auto"},
  loginWrap:{minHeight:"100vh",display:"flex",alignItems:"center",justifyContent:"center",background:"#f8fafc"},
  loginCard:{width:360,background:"#fff",borderRadius:16,padding:32,boxShadow:"0 4px 24px rgba(0,0,0,.08)",display:"flex",flexDirection:"column",gap:12},
  loginLogo:{display:"flex",alignItems:"center",gap:14,marginBottom:12},
  logoMark:{width:44,height:44,background:"#0f4c81",borderRadius:12,display:"flex",alignItems:"center",justifyContent:"center",color:"#fff",fontWeight:800,fontSize:22},
  logoName:{fontSize:22,fontWeight:800,color:"#0f4c81"},
  logoSub:{fontSize:12,color:"#94a3b8"},
  loginHint:{fontSize:11,color:"#94a3b8",textAlign:"center",marginTop:4},
  sidebar:{width:220,background:"#0f2744",display:"flex",flexDirection:"column",justifyContent:"space-between",padding:20,minHeight:"100vh",flexShrink:0},
  sideTop:{display:"flex",flexDirection:"column",gap:20},
  sideLogoWrap:{display:"flex",alignItems:"center",gap:10,paddingBottom:16,borderBottom:"1px solid rgba(255,255,255,.1)"},
  userBadge:{display:"flex",alignItems:"center",gap:10,padding:"10px 12px",background:"rgba(255,255,255,.07)",borderRadius:10},
  avatar:{width:28,height:28,borderRadius:"50%",background:"#0f4c81",color:"#fff",display:"flex",alignItems:"center",justifyContent:"center",fontSize:12,fontWeight:700,flexShrink:0},
  navBtn:{width:"100%",padding:"10px 14px",borderRadius:8,border:"none",background:"transparent",color:"#94a3b8",fontSize:14,textAlign:"right",cursor:"pointer",display:"flex",alignItems:"center",gap:8,marginBottom:4},
  navBtnActive:{background:"rgba(255,255,255,.1)",color:"#fff"},
  logoutBtn:{background:"rgba(255,255,255,.05)",border:"none",color:"#94a3b8",padding:"10px 14px",borderRadius:8,cursor:"pointer",fontSize:13,textAlign:"right"},
  pageWrap:{padding:"16px 16px 80px 16px"},
  pageHeader:{marginBottom:24},
  pageTitle:{fontSize:22,fontWeight:700,color:"#0f2744",marginBottom:16},
  filterRow:{display:"flex",gap:8,flexWrap:"wrap"},
  filterBtn:{padding:"6px 14px",borderRadius:20,border:"1px solid #e2e8f0",background:"#fff",fontSize:13,color:"#64748b",cursor:"pointer",display:"flex",alignItems:"center",gap:6},
  filterBtnActive:{background:"#0f2744",color:"#fff",borderColor:"#0f2744"},
  filterCount:{background:"rgba(255,255,255,.2)",borderRadius:10,padding:"1px 7px",fontSize:11},
  orderList:{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(260px,1fr))",gap:12},
  orderCard:{background:"#fff",borderRadius:12,padding:16,border:"1px solid #e2e8f0",cursor:"pointer"},
  orderCardTop:{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8},
  orderId:{fontFamily:"monospace",fontSize:12,background:"#f1f5f9",padding:"2px 8px",borderRadius:6,color:"#475569"},
  statusBadge:{fontSize:11,padding:"3px 10px",borderRadius:20,fontWeight:600},
  orderCustomer:{fontSize:15,fontWeight:600,color:"#0f2744",marginBottom:6},
  orderMeta:{display:"flex",gap:16,fontSize:12,color:"#64748b",marginTop:4},
  empty:{textAlign:"center",color:"#94a3b8",padding:48,fontSize:14},
  modalOverlay:{position:"fixed",inset:0,background:"rgba(0,0,0,.4)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:100,padding:16},
  modal:{background:"#fff",borderRadius:16,width:"100%",maxWidth:540,maxHeight:"90vh",overflow:"auto",boxShadow:"0 20px 60px rgba(0,0,0,.2)"},
  modalHeader:{display:"flex",justifyContent:"space-between",alignItems:"flex-start",padding:"20px 24px 16px",borderBottom:"1px solid #f1f5f9"},
  modalBody:{padding:24},
  closeBtn:{background:"none",border:"none",fontSize:18,cursor:"pointer",color:"#94a3b8",padding:4},
  tabBtn:{padding:"5px 14px",borderRadius:6,border:"1px solid #e2e8f0",background:"#fff",fontSize:12,cursor:"pointer",color:"#64748b",fontFamily:"inherit"},
  tabBtnActive:{background:"#0f2744",color:"#fff",borderColor:"#0f2744"},
  sectionTitle:{fontSize:12,fontWeight:700,color:"#94a3b8",textTransform:"uppercase",letterSpacing:1,marginBottom:10},
  row:{display:"flex",justifyContent:"space-between",alignItems:"flex-start",padding:"7px 0",borderBottom:"1px solid #f8fafc"},
  rowLabel:{fontSize:13,color:"#94a3b8"},
  rowValue:{fontSize:13,color:"#1e293b",fontWeight:500,textAlign:"left"},
  commissionBox:{background:"#f0fdf4",border:"1px solid #bbf7d0",borderRadius:10,padding:"12px 16px",display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:16,color:"#15803d"},
  actionBox:{background:"#f8fafc",borderRadius:10,padding:16,marginTop:8},
  subLabel:{fontSize:12,color:"#64748b",marginBottom:6,fontWeight:500},
  formGrid:{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(200px,1fr))",gap:12},
  input:{width:"100%",padding:"12px 14px",borderRadius:8,border:"1px solid #e2e8f0",fontSize:16,background:"#fff",color:"#1e293b",fontFamily:"inherit",outline:"none",boxSizing:"border-box"},
  btn:{width:"100%",padding:"12px",background:"#0f2744",color:"#fff",border:"none",borderRadius:10,fontSize:15,fontWeight:600,cursor:"pointer",fontFamily:"inherit"},
  actionBtn:{width:"100%",padding:"10px",background:"#f0fdf4",color:"#16a34a",border:"1px solid #bbf7d0",borderRadius:8,fontSize:14,fontWeight:600,cursor:"pointer",fontFamily:"inherit"},
  waBtn:{width:"100%",padding:"9px",background:"#dcfce7",color:"#15803d",border:"1px solid #86efac",borderRadius:8,fontSize:13,fontWeight:600,cursor:"pointer",fontFamily:"inherit",display:"flex",alignItems:"center",justifyContent:"center",gap:6},
  iconBtn:{padding:"5px 12px",borderRadius:6,border:"1px solid #e2e8f0",background:"#fff",fontSize:12,cursor:"pointer",color:"#475569",fontFamily:"inherit"},
  err:{background:"#fee2e2",color:"#ef4444",padding:"8px 12px",borderRadius:8,fontSize:13,marginBottom:8},
  metricsRow:{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(140px,1fr))",gap:12,marginBottom:20},
  metricCard:{background:"#fff",borderRadius:12,padding:16,textAlign:"center",border:"1px solid #e2e8f0"},
  metricIcon:{fontSize:22,marginBottom:4},
  metricVal:{fontSize:20,fontWeight:700,marginBottom:2},
  metricLabel:{fontSize:12,color:"#94a3b8"},
  dashGrid:{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(300px,1fr))",gap:16,marginBottom:20},
  dashCard:{background:"#fff",borderRadius:12,padding:20,border:"1px solid #e2e8f0"},
  dashCardTitle:{fontSize:14,fontWeight:700,color:"#0f2744",marginBottom:14},
  table:{width:"100%",borderCollapse:"collapse"},
  th:{fontSize:12,color:"#94a3b8",textAlign:"right",padding:"6px 10px",borderBottom:"1px solid #f1f5f9",fontWeight:600},
  td:{fontSize:13,color:"#374151",padding:"10px",borderBottom:"1px solid #f8fafc"},
  reasonRow:{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"8px 0",borderBottom:"1px solid #f8fafc"},
  toast:{position:"fixed",bottom:24,left:"50%",transform:"translateX(-50%)",color:"#fff",padding:"10px 24px",borderRadius:24,fontSize:14,fontWeight:600,zIndex:200,boxShadow:"0 4px 16px rgba(0,0,0,.15)"},
};
