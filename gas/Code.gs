/**
 * Risk Round — ENV Round + รายงานความเสี่ยง 3P Safety · โรงพยาบาลร้องกวาง
 * อ้างอิง: มาตรฐานโรงพยาบาลและบริการสุขภาพ ฉบับที่ 6 (สรพ.) II-1.2 ระบบบริหารความเสี่ยง, II-3 สิ่งแวดล้อมในการดูแลผู้ป่วย/ผู้รับผลงาน
 *         และ Thailand 3P Safety Goals 2024 (Patient / Personnel / People)
 * Google Apps Script backend (API + เสิร์ฟหน้าเว็บ)
 *
 * วิธีติดตั้ง
 * 1) สร้าง Google Sheet ใหม่ → ส่วนขยาย → Apps Script
 * 2) วางไฟล์ Code.gs และสร้างไฟล์ HTML ชื่อ Index แล้ววาง Index.html
 * 3) รันฟังก์ชัน setup (อนุญาตสิทธิ์) — สร้างชีตทั้งหมด + ใส่บัญชีที่รันเป็น admin
 *    (อัปเกรดจาก v1.0 ก็รัน setup ซ้ำได้ ชีตเดิมไม่ถูกลบ)
 * 4) Deploy → Web app · Execute as: Me · Who has access: Anyone
 *    (แก้โค้ดแล้วให้ Manage deployments → Edit → New version)
 * 5) ถ้าวางหน้าเว็บบน GitHub Pages ใส่ URL /exec ใน GAS_URL ของ Index.html
 * 6) รัน installTriggers — สรุปประจำวัน 07:00 + ดึงรายงาน LINE OA เข้า LineInbox ทุก 15 นาที
 *    (ไม่บังคับ) ใส่ TG_BOT_TOKEN / TG_CHAT_ID / DIGEST_EMAIL ในชีต Config
 *
 * บทบาท (ช่อง role ใส่ได้หลายค่า คั่นด้วย , เช่น inspector,unit)
 *  admin     ทำได้ทุกอย่าง
 *  inspector ทีม ENV — บันทึก/ประเมิน/ปิดเรื่อง ENV
 *  rm        ทีมบริหารความเสี่ยง — เห็นรายงานความเสี่ยงทุกหน่วย ปรับระดับ RCA HRMS ปิดเรื่อง
 *  unit      กรรมการความเสี่ยงหน่วยงาน — รายงาน/ติดตามความเสี่ยง 3P ของหน่วยงานตน (unit = ชื่อหน่วยงาน)
 *  owner     ผู้รับผิดชอบแก้ไข ENV (unit = ชื่อผู้รับผิดชอบ/หน่วยงาน)
 *  qm        ผู้จัดการคุณภาพ — เข้าถึงรายงานจาก LINE OA (คัดแยก) + ดูรายงาน 3P ทุกหน่วย
 *  viewer    ผู้บริหาร/กกบ. — ดูภาพรวม (ไม่เห็น HN และชื่อผู้รายงาน)
 *  ** ข้อมูลจาก LINE OA: เฉพาะ admin และ qm เท่านั้น **
 */

const VERSION = 'v1.4.4';   // v1.4.4: ส่งเมลในชื่อ noreply@pscloudlab.com · v1.4.3: รปภ. บันทึก "แก้ไขแล้ว" ใน SecureRound → งานที่รับเข้า Risk Round แล้วเลื่อนเป็นรอตรวจยืนยันอัตโนมัติ
// v1.4.2: ส่ง log OTP เข้า OTP Monitor
const TZ = 'Asia/Bangkok';
const SH = { F: 'Findings', I: 'Incidents', A: 'Actions', U: 'Users', C: 'Config', L: 'Lists', K: 'Checklist', T: 'ClinTypes', LI: 'LineInbox', SI: 'SecInbox' };
const FCOLS = ['id', 'createdAt', 'date', 'dept', 'team', 'cat', 'desc', 'loc', 'L', 'S', 'score', 'life',
  'level', 'levelName', 'owner', 'cost', 'status', 'due', 'closedDate', 'verify', 'rep', 'action',
  'photoUrl', 'photoAfterUrl', 'createdBy', 'updatedAt'];
const ICOLS = ['id', 'createdAt', 'eventDate', 'eventTime', 'unit', 'reportUnit', 'grp', 'type', 'title', 'desc', 'hn',
  'sev', 'sentinel', 'level', 'levelName', 'immediate', 'status', 'due', 'closedDate', 'summary', 'rca', 'hrms',
  'rep', 'reporter', 'reporterEmail', 'anon', 'updatedAt'];
const LEVELS = [
  { k: 4, n: 'สูงมาก', min: 17, days: 1 },
  { k: 3, n: 'สูง', min: 10, days: 7 },
  { k: 2, n: 'ปานกลาง', min: 5, days: 30 },
  { k: 1, n: 'ต่ำ', min: 1, days: 90 }];
const LVK = { 4: LEVELS[0], 3: LEVELS[1], 2: LEVELS[2], 1: LEVELS[3] };
/* ความรุนแรง → ระดับ: Patient ใช้ A–I · Personnel/People ใช้ 1–5 · และกำหนดทบทวน (วัน) */
const SEVK = { A: 1, B: 1, C: 2, D: 2, E: 3, F: 3, G: 4, H: 4, I: 4, '1': 1, '2': 2, '3': 3, '4': 4, '5': 4 };
const P3 = ['Patient', 'Personnel', 'People'];
const sevOk_ = (grp, sev) => grp === 'Patient' ? /^[A-I]$/.test(sev) : /^[1-5]$/.test(sev);
const CLIN_DAYS = { 4: 7, 3: 14, 2: 30, 1: 30 };
const NEXT = { open: 'doing', doing: 'verify', verify: 'closed' };
const ST = { open: 'รอดำเนินการ', doing: 'กำลังแก้ไข', verify: 'รอตรวจยืนยัน', closed: 'ปิดแล้ว' };
const STC = { open: 'รอทบทวน', doing: 'กำลังทบทวน/แก้ไข', verify: 'รอสรุปปิด', closed: 'ปิดแล้ว' };
const TOKEN_DAYS = 30;

/* ---------------- Web entry ---------------- */
function doGet() {
  try {
    return HtmlService.createHtmlOutputFromFile('Index')
      .setTitle('Risk Round รพ.ร้องกวาง')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1');
  } catch (e) {
    return ContentService.createTextOutput('Risk Round API ' + VERSION).setMimeType(ContentService.MimeType.TEXT);
  }
}
function doPost(e) {
  let req = {};
  try { req = JSON.parse(e.postData.contents); } catch (err) { }
  return ContentService.createTextOutput(JSON.stringify(handle_(req))).setMimeType(ContentService.MimeType.JSON);
}
function api(req) { return handle_(req || {}); }

function handle_(req) {
  try {
    const a = req.action;
    if (a === 'version') return ok_({ version: VERSION });
    if (a === 'requestOtp') return ok_(requestOtp_(req.email));
    if (a === 'verifyOtp') return ok_(verifyOtp_(req.email, req.code));
    const u = auth_(req.token);
    switch (a) {
      case 'bootstrap': return ok_(bootstrap_(u));
      case 'actions': return ok_(getActions_(u, req.id));
      case 'logout': PropertiesService.getScriptProperties().deleteProperty('tk_' + req.token); return ok_(true);
      // ENV
      case 'saveFinding': need_(u, ['admin', 'inspector']); return ok_(saveFinding_(u, req.f || {}));
      case 'advance': return ok_(advance_(u, req.id, req.note, req.photo));
      case 'note': return ok_(addNote_(u, req.id, req.note));
      case 'rescore': need_(u, ['admin', 'inspector']); return ok_(rescore_(u, req.id, req.L, req.S, req.life));
      case 'reopen': need_(u, ['admin', 'inspector']); return ok_(reopen_(u, req.id, req.note));
      // Clinical
      case 'saveIncident': need_(u, ['admin', 'rm', 'unit']); return ok_(saveIncident_(u, req.f || {}));
      case 'incAdvance': return ok_(incAdvance_(u, req.id, req.note));
      case 'incNote': return ok_(incNote_(u, req.id, req.note));
      case 'incRegrade': need_(u, ['admin', 'rm']); return ok_(incRegrade_(u, req.id, req.sev, req.sentinel));
      case 'incRca': need_(u, ['admin', 'rm']); return ok_(incSet_(u, req.id, 'rca', req.value));
      case 'incHrms': need_(u, ['admin', 'rm']); return ok_(incSet_(u, req.id, 'hrms', req.value));
      case 'incReopen': need_(u, ['admin', 'rm']); return ok_(incReopen_(u, req.id));
      // Admin
      case 'adminFinding': need_(u, ['admin']); return ok_(adminFinding_(u, req.id, req.f || {}));
      case 'adminIncident': need_(u, ['admin']); return ok_(adminIncident_(u, req.id, req.f || {}));
      case 'users': need_(u, ['admin']); return ok_(listUsers_());
      case 'saveUser': need_(u, ['admin']); return ok_(saveUser_(u, req.f || {}));
      // LINE OA inbox
      case 'lineSync': need_(u, ['admin', 'qm']); return ok_(Object.assign(syncLineInbox_(true), { inbox: inbox_() }));
      case 'lineTriage': need_(u, ['admin', 'qm']); return ok_(lineTriage_(u, req.rid, req.b || {}));
      // SecureRound (รปภ.) inbox
      case 'secSync': need_(u, SEC_ROLES); return ok_(Object.assign(syncSecInbox_(true), { sec: secInbox_() }));
      case 'secTriage': need_(u, SEC_ROLES); return ok_(secTriage_(u, req.rid, req.b || {}));
      case 'secPhotos': need_(u, SEC_ROLES); return ok_(secPhotos_(req.rid));
      // รูป ENV (ไฟล์ส่วนตัวใน Drive) ส่งเป็น data URL หลังตรวจ token แล้ว
      case 'photo': return ok_(findingPhoto_(req.id, req.which));
    }
    throw new Error('ไม่รู้จักคำสั่ง ' + a);
  } catch (err) {
    return { ok: false, error: String(err && err.message || err) };
  }
}
const ok_ = d => ({ ok: true, data: d });

/* ---------------- Setup ---------------- */
function setup() {
  const ss = SpreadsheetApp.getActive();
  const f = mk_(ss, SH.F, FCOLS); f.getRange(1, 1, f.getMaxRows(), FCOLS.length).setNumberFormat('@');
  const inc = mk_(ss, SH.I, ICOLS); inc.getRange(1, 1, inc.getMaxRows(), ICOLS.length).setNumberFormat('@');
  const a = mk_(ss, SH.A, ['ts', 'id', 'by', 'type', 'text']); a.getRange(1, 1, a.getMaxRows(), 5).setNumberFormat('@');
  const u = mk_(ss, SH.U, ['email', 'name', 'role', 'unit', 'active']);
  if (u.getLastRow() === 1) u.appendRow([Session.getEffectiveUser().getEmail(), 'ผู้ดูแลระบบ', 'admin', 'ENV', 'TRUE']);
  u.getRange('G1').setValue('role (หลายค่าคั่นด้วย ,): admin | inspector = ทีม ENV | rm = ทีมบริหารความเสี่ยง | qm = ผู้จัดการคุณภาพ (เข้าถึงข้อมูล LINE OA ได้ร่วมกับ admin เท่านั้น) | unit = กรรมการความเสี่ยงหน่วยงาน (ช่อง unit = ชื่อหน่วยงานให้ตรงชีต Lists) | owner = ผู้รับผิดชอบแก้ไข ENV | viewer = ผู้บริหาร/กกบ.');
  const c = mk_(ss, SH.C, ['key', 'value', 'note']);
  if (c.getLastRow() === 1) {
    c.getRange(2, 1, 5, 3).setValues([
      ['PHOTO_FOLDER_ID', '', 'เว้นว่าง = สร้างโฟลเดอร์ "ENV Round Photos" อัตโนมัติ'],
      ['TG_BOT_TOKEN', '', 'Telegram bot token (ไม่บังคับ)'],
      ['TG_CHAT_ID', '', 'Telegram chat/group id ที่รับแจ้งเตือน'],
      ['DIGEST_EMAIL', '', 'อีเมลรับสรุปประจำวัน (คั่นด้วย ,)'],
      ['WEB_URL', '', 'URL หน้าเว็บ (ใส่ในข้อความแจ้งเตือน)']]);
  }
  const l = mk_(ss, SH.L, ['depts', 'categories', 'owners']);
  if (l.getLastRow() === 1) {
    const depts = ['OPD', 'ER', 'IPD ชาย', 'IPD หญิง', 'ห้องคลอด (LR)', 'ห้องผ่าตัด (OR)', 'ชันสูตร (Lab)', 'รังสีวิทยา', 'เภสัชกรรม', 'ทันตกรรม', 'จ่ายกลาง', 'โภชนาการ/โรงครัว', 'ซักฟอก', 'แพทย์แผนไทย', 'กายภาพบำบัด', 'NCD/คลินิกพิเศษ', 'อาคารสำนักงาน/บริหาร', 'พื้นที่ภายนอกอาคาร'];
    const cats = ['อัคคีภัย', 'ไฟฟ้า', 'อาคารสถานที่', 'ก๊าซทางการแพทย์', 'น้ำ/สุขาภิบาล', 'ขยะ/ของเสีย', 'สารเคมี', 'IC/ความสะอาด', 'ป้องกันพลัดตก', 'เครื่องมือ/อุปกรณ์', 'ความปลอดภัย/รปภ.', 'อาชีวอนามัย'];
    const owners = ['งานซ่อมบำรุง', 'หน่วยงานเจ้าของพื้นที่', 'งานสุขาภิบาล/ENV', 'IC', 'ศูนย์เครื่องมือแพทย์', 'พัสดุ', 'รปภ.'];
    const n = Math.max(depts.length, cats.length, owners.length), rows = [];
    for (let i = 0; i < n; i++) rows.push([depts[i] || '', cats[i] || '', owners[i] || '']);
    l.getRange(2, 1, n, 3).setValues(rows);
  }
  const k = mk_(ss, SH.K, ['category', 'question', 'active']);
  if (k.getLastRow() === 1) {
    const q = [
      ['อัคคีภัย', 'ถังดับเพลิงแรงดันปกติ เข้าถึงได้ มีป้าย'], ['อัคคีภัย', 'ทางหนีไฟโล่ง ป้ายทางออกฉุกเฉินไฟติด'],
      ['ไฟฟ้า', 'ไม่มีปลั๊กพ่วงต่อทอด/สายไฟชำรุด'], ['ไฟฟ้า', 'ตู้ไฟล็อก หน้าตู้โล่ง 1 เมตร'],
      ['อาคารสถานที่', 'พื้น ผนัง ฝ้า ไม่ชำรุด/รั่วซึม'],
      ['ก๊าซทางการแพทย์', 'ถังก๊าซยึดโซ่ แยกถังเต็ม/ถังเปล่า'],
      ['น้ำ/สุขาภิบาล', 'ระบบน้ำใช้/น้ำทิ้งไม่รั่ว ไม่อุดตัน'],
      ['ขยะ/ของเสีย', 'แยกขยะถูกประเภท ถังติดเชื้อมีฝา'], ['ขยะ/ของเสีย', 'กล่องทิ้งเข็มไม่เกิน 3/4'],
      ['สารเคมี', 'สารเคมีมีฉลาก มี SDS เก็บแยก'],
      ['IC/ความสะอาด', 'จุดล้างมือพร้อมใช้ ตู้เย็นยาไม่มีอาหาร'],
      ['ป้องกันพลัดตก', 'ห้องน้ำมีราวจับมั่นคง พื้นไม่ลื่น ออดเรียกใช้ได้'],
      ['เครื่องมือ/อุปกรณ์', 'รถ emergency ตรวจเช็คครบ สติกเกอร์สอบเทียบไม่หมดอายุ'],
      ['ความปลอดภัย/รปภ.', 'CCTV ใช้งานได้ ประตูควบคุมการเข้าออก'],
      ['อาชีวอนามัย', 'แสงสว่าง/อุปกรณ์ทำงานเหมาะสม']].map(r => r.concat('TRUE'));
    k.getRange(2, 1, q.length, 3).setValues(q);
  }
  const t = mk_(ss, SH.T, ['group', 'code', 'title', 'active']);
  if (t.getLastRow() === 1) {
    /* Thailand 3P Safety Goals 2024 (สรพ.) — แก้ชื่อ/เพิ่มหัวข้อย่อยได้ในชีต ClinTypes */
    const g = {
      Patient: [['S1', 'Safe Surgery and Invasive Procedure'], ['S2', 'Safe Anesthesia'], ['S3', 'Safe Operating Room'],
        ['I1', 'Hand Hygiene'], ['I2', 'Prevention of Healthcare Associated Infection'], ['I3', 'Isolation Precautions'], ['I4', 'Prevention and Control Spread of MDRO'],
        ['M1', 'Safe from Adverse Drug Events (ADE)'], ['M2', 'Safe from Medication Error'], ['M3', 'Medication Reconciliation'], ['M4', 'Rational Drug Use (RDU)'], ['M5', 'Blood Transfusion Safety'],
        ['P1', 'Patient Identification'], ['P2', 'Communication'], ['P3', 'Reduction of Diagnostic Errors'], ['P4', 'Preventing Common Complications'], ['P5', 'Pain Management'], ['P6', 'Refer and Transfer Safety'],
        ['L1', 'Catheter, Tubing Connection, and Infusion Pump'], ['L2', 'Right and Accurate Laboratory Results'],
        ['E1', 'Response to the Deteriorating Patient'], ['E2', 'Medical Emergency'], ['E3', 'Maternal & Neonatal Morbidity'], ['E4', 'ER Safety']],
      Personnel: [['S1', 'Security and Privacy of Information'], ['S2', 'Social Media and Communication Professionalism'],
        ['I1', 'Fundamental of Infection Control and Prevention for Workforce'], ['I2', 'Specific Infection Control and Prevention for Workforce'],
        ['M1', 'Mental Health'], ['M2', 'Mediation'],
        ['P1', 'Fundamental Guideline for Prevention of Work-Related Disorder'], ['P2', 'Specific Guideline for Prevention of Work-Related Disorder'], ['P3', 'Fitness for Work or Duty Health Assessment'],
        ['L1', 'Ambulance and Referral Safety'], ['L2', 'Legal Issues'],
        ['E1', 'Safe Physical Environment'], ['E2', 'Working Conditions'], ['E3', 'Workplace Violence']],
      People: [['S1', 'Social Responsibility'], ['S2', 'Environment Protection'], ['S3', 'Surveillance of Diseases and Health Hazard'], ['S4', 'Community Empowerment for Strengthen Healthcare Systems'],
        ['I1', 'Information Privacy and Security'], ['I2', 'Medical Record Safety and Security'], ['I3', 'Information Visualization, Dissemination and Alert System'],
        ['M1', 'Medication Safety (RDU and Tele Pharmacy)'], ['M2', 'Healthy Food and Product Safety'],
        ['P1', 'Strategy and Plan of Action on Health Promotion'], ['P2', 'Promotion of Health in Hospital and Community'], ['P3', 'Process to Improve People Safety'],
        ['L1', 'Compliances of the Legislation/Regulations and Rules'],
        ['E1', 'Emergency Preparedness for any Disasters'], ['E2', 'Enhancement of Pre-hospital Emergency Medical Service']]
    };
    const rows = [];
    P3.forEach(k2 => g[k2].forEach(x => rows.push([k2, x[0], x[1], 'TRUE'])));
    t.getRange(2, 1, rows.length, 4).setValues(rows);
  }
  inboxSheet_(); secInboxSheet_();
  const cfgRows = rows_(SH.C).map(r => r.key);
  [['SEC_SHEET_ID', SEC_DEFAULT_ID, 'Google Sheet ของ SecureRound (รปภ.) — ดึงรายการผิดปกติเข้า SecInbox อัตโนมัติ'],
   ['SEC_ST_OPEN', 'รอดำเนินการ', 'ค่า "สถานะติดตาม" ใน รปภ. เมื่อรายการ Risk Round ยังรอดำเนินการ (ต้องตรงกับตัวเลือกใน SecureRound)'],
   ['SEC_ST_DOING', 'รอดำเนินการ', 'ค่า "สถานะติดตาม" ใน รปภ. ระหว่างแก้ไข/ทบทวน'],
   ['SEC_ST_DONE', 'แก้ไขแล้ว', 'ค่า "สถานะติดตาม" ใน รปภ. เมื่อปิดเรื่อง']].forEach(r => { if (cfgRows.indexOf(r[0]) < 0) c.appendRow(r); });
  if (cfgRows.indexOf('LINE_SHEET_ID') < 0) c.appendRow(['LINE_SHEET_ID', LINE_DEFAULT_ID, 'Google Sheet ของ LINE OA (รายงานความเสี่ยง) — ดึงเข้า LineInbox อัตโนมัติ']);
  const s1 = ss.getSheetByName('Sheet1') || ss.getSheetByName('ชีต1');
  if (s1 && ss.getSheets().length > 1 && s1.getLastRow() === 0) ss.deleteSheet(s1);
  return 'setup เสร็จ ' + VERSION;
}
function mk_(ss, name, header) {
  let s = ss.getSheetByName(name);
  if (!s) s = ss.insertSheet(name);
  if (s.getLastRow() === 0) {
    s.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold').setBackground('#0b5d55').setFontColor('#ffffff');
    s.setFrozenRows(1);
  }
  return s;
}

/* ---------------- Helpers ---------------- */
const sh_ = n => SpreadsheetApp.getActive().getSheetByName(n);
const today_ = () => Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
const now_ = () => Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');
function addDays_(s, n) {
  const p = s.split('-').map(Number);
  return Utilities.formatDate(new Date(Date.UTC(p[0], p[1] - 1, p[2] + n)), 'UTC', 'yyyy-MM-dd');
}
function diffDays_(a, b) {
  const pa = a.split('-').map(Number), pb = b.split('-').map(Number);
  return Math.round((Date.UTC(pb[0], pb[1] - 1, pb[2]) - Date.UTC(pa[0], pa[1] - 1, pa[2])) / 864e5);
}
const isDate_ = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
/** ตัดความยาวข้อความจากผู้ใช้ */
const clip_ = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
/** กันสูตรใน Google Sheet (formula injection) — ข้อความที่ขึ้นต้นด้วย = + - @ ให้เติมช่องว่างนำหน้า จึงไม่ถูกตีความเป็นสูตร */
const cell_ = v => { v = v == null ? '' : String(v); return /^[=+\-@\t\r]/.test(v) ? ' ' + v : v; };
const MAX_PHOTO = 4 * 1024 * 1024;
function levelOf_(L, S, life) { return life ? LEVELS[0] : LEVELS.find(l => L * S >= l.min); }
function clinLevel_(sev, sentinel) { return sentinel ? LVK[4] : LVK[SEVK[sev] || 1]; }
const truthy_ = v => ['true', '1', 'y', 'yes', 'ใช่'].indexOf(String(v).trim().toLowerCase()) >= 0;
function fyPrefix_(pre, date) {
  const p = date.split('-').map(Number);
  return pre + '-' + String((p[1] >= 10 ? p[0] + 1 : p[0]) + 543).slice(2) + '-';
}

function rows_(name) {
  const sh = sh_(name);
  if (!sh) return [];
  const v = sh.getDataRange().getDisplayValues();
  const h = v.shift();
  return v.filter(r => r[0] !== '').map(r => { const o = {}; h.forEach((k, i) => { if (k) o[k] = r[i]; }); return o; });
}
function config_() { const o = {}; rows_(SH.C).forEach(r => o[r.key] = r.value); return o; }
function lists_() {
  const v = sh_(SH.L).getDataRange().getDisplayValues(); v.shift();
  const col = i => v.map(r => r[i]).filter(x => x && String(x).trim());
  return { depts: col(0), cats: col(1), owners: col(2) };
}
const TBL = { F: { sh: SH.F, cols: FCOLS }, I: { sh: SH.I, cols: ICOLS } };
const tblOf_ = id => String(id).indexOf('CLN-') === 0 ? TBL.I : TBL.F;
function getRaw_(id) {
  const t = tblOf_(id), s = sh_(t.sh);
  const r = s.getRange('A:A').createTextFinder(String(id)).matchEntireCell(true).findNext();
  if (!r) throw new Error('ไม่พบรายการ ' + id);
  const v = s.getRange(r.getRow(), 1, 1, t.cols.length).getDisplayValues()[0];
  const o = {}; t.cols.forEach((k, i) => o[k] = v[i]);
  return { row: r.getRow(), o };
}
function writeRow_(o, row) {
  const t = tblOf_(o.id), s = sh_(t.sh);
  const vals = [t.cols.map(k => cell_(o[k]))];
  if (!row) row = s.getLastRow() + 1;
  s.getRange(row, 1, 1, t.cols.length).setNumberFormat('@').setValues(vals);
  return row;
}
function log_(id, u, type, text) { sh_(SH.A).appendRow([now_(), id, u.name || u.email, type, clip_(text, 2000)].map(cell_)); }

/* ---------------- Auth (Gmail OTP) ---------------- */
function findUser_(email) {
  email = String(email || '').trim().toLowerCase();
  const u = rows_(SH.U).find(r => String(r.email).trim().toLowerCase() === email);
  if (!u || (u.active !== '' && !truthy_(u.active))) return null;
  const roles = String(u.role || 'viewer').toLowerCase().split(/[,\s]+/).filter(Boolean);
  return { email, name: u.name || email, roles, role: roles[0], unit: String(u.unit || '').trim() };
}
function requestOtp_(email) {
  email = String(email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 120) throw new Error('รูปแบบอีเมลไม่ถูกต้อง');
  const c = CacheService.getScriptCache();
  if (c.get('otpwait_' + email)) throw new Error('ขอรหัสใหม่ได้ทุก 60 วินาที');
  c.put('otpwait_' + email, '1', 60);
  /* ตอบเหมือนกันทุกกรณี เพื่อไม่ให้ใช้ตรวจว่าอีเมลใดมีสิทธิ์ (email enumeration) */
  if (!findUser_(email)) return { sent: true };
  const dayKey = 'otpday_' + email + '_' + today_(), sentToday = Number(c.get(dayKey) || 0);
  if (sentToday >= 10) throw new Error('ขอรหัสเกินจำนวนที่กำหนดต่อวัน กรุณาลองใหม่พรุ่งนี้');
  c.put(dayKey, String(sentToday + 1), 21600);
  /* สุ่มจาก UUID (สุ่มเชิงรหัสลับ) แทน Math.random */
  const hex = (Utilities.getUuid() + Utilities.getUuid()).replace(/[^0-9a-f]/gi, '');
  const code = String(parseInt(hex.slice(0, 12), 16) % 1000000).padStart(6, '0');
  c.put('otp_' + email, code, 600); c.put('otpn_' + email, '0', 600);
  otpSendEmail_({
    to: email, subject: 'รหัสเข้าระบบ Risk Round: ' + code,
    htmlBody: '<div style="font-family:sans-serif;font-size:16px">รหัสเข้าระบบ Risk Round รพ.ร้องกวาง<br><b style="font-size:28px;letter-spacing:4px">' + code + '</b><br>ใช้ได้ภายใน 10 นาที</div>'
  });
  return { sent: true };
}
function verifyOtp_(email, code) {
  email = String(email || '').trim().toLowerCase();
  const c = CacheService.getScriptCache();
  const real = c.get('otp_' + email);
  if (!real) throw new Error('รหัสหมดอายุ กรุณาขอรหัสใหม่');
  const n = Number(c.get('otpn_' + email) || 0) + 1;
  if (n > 5) { c.remove('otp_' + email); throw new Error('ใส่รหัสผิดเกิน 5 ครั้ง กรุณาขอรหัสใหม่'); }
  c.put('otpn_' + email, String(n), 600);
  if (String(code).trim() !== real) throw new Error('รหัสไม่ถูกต้อง');
  c.remove('otp_' + email);
  if (!findUser_(email)) throw new Error('อีเมลนี้ไม่มีสิทธิ์ใช้งาน');
  const token = Utilities.getUuid(), p = PropertiesService.getScriptProperties();
  p.setProperty('tk_' + token, JSON.stringify({ email, exp: Date.now() + TOKEN_DAYS * 864e5 }));
  cleanTokens_(p);
  return { token, user: findUser_(email) };
}
function auth_(token) {
  if (!token) throw new Error('AUTH');
  const p = PropertiesService.getScriptProperties(), raw = p.getProperty('tk_' + token);
  if (!raw) throw new Error('AUTH');
  const t = JSON.parse(raw);
  if (t.exp < Date.now()) { p.deleteProperty('tk_' + token); throw new Error('AUTH'); }
  const u = findUser_(t.email);
  if (!u) throw new Error('AUTH');
  return u;
}
function cleanTokens_(p) {
  const all = p.getProperties(), now = Date.now();
  Object.keys(all).forEach(k => {
    if (k.indexOf('tk_') !== 0) return;
    try { if (JSON.parse(all[k]).exp < now) p.deleteProperty(k); } catch (e) { p.deleteProperty(k); }
  });
}
const has_ = (u, roles) => roles.some(r => u.roles.indexOf(r) >= 0);
function need_(u, roles) { if (!has_(u, roles)) throw new Error('ไม่มีสิทธิ์ทำรายการนี้'); }

/* ---------------- Bootstrap ---------------- */
function bootstrap_(u) {
  const check = rows_(SH.K).filter(r => r.active === '' || truthy_(r.active)).map(r => [r.category, r.question]);
  const ctypes = rows_(SH.T).filter(r => r.active === '' || truthy_(r.active)).map(r => [r.group, r.code + ': ' + r.title]);
  const incidents = rows_(SH.I).filter(o => canSeeInc_(u, o)).map(o => incClient_(u, o));
  let inbox = null, lineErr = '';
  if (has_(u, ['admin', 'qm'])) {
    try { syncLineInbox_(false); } catch (e) { lineErr = String(e.message || e); }
    inbox = inbox_();
  }
  let sec = null, secErr = '';
  if (has_(u, SEC_ROLES)) {
    try { syncSecInbox_(false); } catch (e) { secErr = String(e.message || e); }
    sec = secInbox_();
  }
  return { version: VERSION, user: u, lists: lists_(), check, ctypes, findings: rows_(SH.F).map(toClient_), incidents, inbox, lineErr, sec, secErr, today: today_() };
}

/* ================= ENV ================= */
function toClient_(o) {
  return {
    id: o.id, date: o.date, dept: o.dept, team: o.team, cat: o.cat, desc: o.desc, loc: o.loc,
    L: Number(o.L) || 1, S: Number(o.S) || 1, life: truthy_(o.life), owner: o.owner, cost: Number(o.cost) || 0,
    status: o.status || 'open', due: o.due, closed: o.closedDate || '', verify: o.verify || '', rep: truthy_(o.rep),
    action: o.action || '', photo: photoId_(o.photoUrl) ? 1 : 0, photoAfter: photoId_(o.photoAfterUrl) ? 1 : 0, createdBy: o.createdBy, updatedAt: o.updatedAt
  };
}
function canWork_(u, o) {
  if (has_(u, ['admin', 'inspector'])) return true;
  if (!has_(u, ['owner'])) return false;
  return u.unit === o.owner || (o.owner === 'หน่วยงานเจ้าของพื้นที่' && u.unit === o.dept);
}
function saveFinding_(u, f) {
  const L = Math.round(Number(f.L)), S = Math.round(Number(f.S));
  if (!(L >= 1 && L <= 5 && S >= 1 && S <= 5)) throw new Error('คะแนน L/S ต้องอยู่ระหว่าง 1–5');
  const desc = clip_(f.desc, 2000);
  if (!desc) throw new Error('กรุณาระบุสิ่งที่พบ');
  const date = isDate_(f.date) && f.date <= today_() ? f.date : today_();
  const ls = lists_();
  if (ls.depts.indexOf(f.dept) < 0) throw new Error('หน่วยงานไม่อยู่ในรายชื่อ');
  if (ls.cats.indexOf(f.cat) < 0) throw new Error('หมวดไม่อยู่ในรายชื่อ');
  if (ls.owners.indexOf(f.owner) < 0) throw new Error('ผู้รับผิดชอบไม่อยู่ในรายชื่อ');
  if (f.photo && String(f.photo).length > MAX_PHOTO) throw new Error('รูปใหญ่เกินไป');
  const life = !!f.life, lv = levelOf_(L, S, life);
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const all = rows_(SH.F), pre = fyPrefix_('ENV', date);
    const max = all.filter(r => r.id.indexOf(pre) === 0).reduce((m, r) => Math.max(m, Number(r.id.slice(pre.length)) || 0), 0);
    const id = pre + String(max + 1).padStart(4, '0');
    const rep = all.some(r => r.dept === f.dept && r.cat === f.cat && isDate_(r.date) && diffDays_(r.date, date) >= 0 && diffDays_(r.date, date) <= 120);
    const o = {
      id, createdAt: now_(), date, dept: f.dept, team: clip_(f.team, 100), cat: f.cat,
      desc, loc: clip_(f.loc, 200), L, S, score: L * S, life: life ? 'TRUE' : 'FALSE', level: lv.k, levelName: lv.n,
      owner: f.owner, cost: Math.min(Number(String(f.cost || '').replace(/[^\d.]/g, '')) || 0, 1e9), status: 'open',
      due: addDays_(date, lv.days), closedDate: '', verify: '', rep: rep ? 'TRUE' : 'FALSE', action: clip_(f.action, 1000),
      photoUrl: f.photo ? savePhoto_(f.photo, id + '_before') : '', photoAfterUrl: '', createdBy: u.name || u.email, updatedAt: now_()
    };
    writeRow_(o, 0);
    log_(id, u, 'create', 'บันทึกโดยทีม ' + o.team);
    if (lv.k === 4) notify_('🔴 ENV ความเสี่ยงสูงมาก ' + id + '\n' + o.dept + ' · ' + o.cat + '\n' + desc + '\nผู้รับผิดชอบ: ' + o.owner + '\nกำหนด: ภายใน 24 ชม.');
    return toClient_(o);
  } finally { lock.releaseLock(); }
}
function advance_(u, id, note, photo) {
  const { row, o } = getRaw_(id);
  if (!canWork_(u, o)) throw new Error('ไม่มีสิทธิ์แก้ไขรายการนี้');
  const next = NEXT[o.status];
  if (!next) throw new Error('รายการนี้ปิดแล้ว');
  note = clip_(note, 2000);
  if (photo && String(photo).length > MAX_PHOTO) throw new Error('รูปใหญ่เกินไป');
  if (next === 'closed') {
    need_(u, ['admin', 'inspector']);
    if (!note) throw new Error('กรุณาใส่ผลตรวจยืนยันก่อนปิดเรื่อง');
    o.verify = note; o.closedDate = today_();
  } else if (note) log_(id, u, 'note', note);
  if (photo) o.photoAfterUrl = savePhoto_(photo, id + '_after');
  o.status = next; o.updatedAt = now_();
  writeRow_(o, row);
  log_(id, u, 'status', 'สถานะ → ' + ST[next] + (next === 'closed' ? ' · ' + note : ''));
  lineSyncItem_(u, id); secSyncItem_(u, id);
  return toClient_(o);
}
function addNote_(u, id, note) {
  const { o } = getRaw_(id);
  if (!canWork_(u, o)) throw new Error('ไม่มีสิทธิ์แก้ไขรายการนี้');
  note = clip_(note, 2000);
  if (!note) throw new Error('กรุณาพิมพ์ข้อความ');
  log_(id, u, 'note', note);
  secSyncItem_(u, id);
  return toClient_(o);
}
function rescore_(u, id, L, S, life) {
  const { row, o } = getRaw_(id);
  L = Math.round(Number(L)); S = Math.round(Number(S));
  if (!(L >= 1 && L <= 5 && S >= 1 && S <= 5)) throw new Error('คะแนน L/S ต้องอยู่ระหว่าง 1–5');
  const old = o.levelName, lv = levelOf_(L, S, !!life);
  Object.assign(o, { L, S, score: L * S, life: life ? 'TRUE' : 'FALSE', level: lv.k, levelName: lv.n, due: addDays_(o.date, lv.days), updatedAt: now_() });
  writeRow_(o, row);
  log_(id, u, 'rescore', 'ประเมินใหม่ L' + L + '×S' + S + ' (' + old + ' → ' + lv.n + ')');
  if (lv.k === 4 && old !== 'สูงมาก') notify_('🔴 ENV ปรับเป็นความเสี่ยงสูงมาก ' + id + '\n' + o.dept + ' · ' + o.desc);
  return toClient_(o);
}
function reopen_(u, id, note) {
  const { row, o } = getRaw_(id);
  Object.assign(o, { status: 'open', closedDate: '', verify: '', updatedAt: now_() });
  writeRow_(o, row);
  log_(id, u, 'reopen', 'เปิดเรื่องใหม่' + (note ? ' · ' + clip_(note, 500) : ''));
  lineSyncItem_(u, id); secSyncItem_(u, id);
  return toClient_(o);
}

/* ================= Clinical incidents ================= */
function canSeeInc_(u, o) {
  if (has_(u, ['admin', 'rm', 'qm', 'viewer'])) return true;
  return has_(u, ['unit']) && !!u.unit && (o.unit === u.unit || o.reportUnit === u.unit);
}
function canWorkInc_(u, o) {
  if (has_(u, ['admin', 'rm'])) return true;
  return has_(u, ['unit']) && !!u.unit && (o.unit === u.unit || o.reportUnit === u.unit);
}
/** viewer เห็นภาพรวมแต่ไม่เห็น HN/ชื่อผู้รายงาน */
function incClient_(u, o) {
  const full = has_(u, ['admin', 'rm', 'qm']) || canWorkInc_(u, o);
  return {
    id: o.id, eventDate: o.eventDate, eventTime: o.eventTime, unit: o.unit, reportUnit: o.reportUnit, grp: o.grp, type: o.type, title: o.title,
    desc: o.desc, hn: full ? o.hn : '', sev: o.sev, sentinel: truthy_(o.sentinel), immediate: o.immediate,
    status: o.status || 'open', due: o.due, closed: o.closedDate || '', summary: o.summary || '', rca: o.rca || '', hrms: o.hrms || '',
    rep: truthy_(o.rep), reporter: truthy_(o.anon) ? 'ไม่ระบุตัวตน' : (full ? o.reporter : ''), anon: truthy_(o.anon),
    createdAt: o.createdAt, updatedAt: o.updatedAt
  };
}
function saveIncident_(u, f) {
  const grp = String(f.grp || '');
  if (P3.indexOf(grp) < 0) throw new Error('กรุณาเลือกกลุ่ม 3P (Patient / Personnel / People)');
  const sev = String(f.sev || '').toUpperCase();
  if (!sevOk_(grp, sev)) throw new Error(grp === 'Patient' ? 'กรุณาเลือกระดับความรุนแรง A–I' : 'กรุณาเลือกระดับความรุนแรง 1–5');
  const type = clip_(f.type, 150), desc = clip_(f.desc, 3000), title = clip_(f.title, 120);
  if (!type) throw new Error('กรุณาเลือกเป้าหมายความปลอดภัย (3P Safety Goal)');
  if (!title) throw new Error('กรุณาระบุชื่อเหตุการณ์สั้น ๆ');
  const goalOk = rows_(SH.T).some(r => r.group === grp && (r.code + ': ' + r.title) === type);
  if (!goalOk) throw new Error('เป้าหมายความปลอดภัยไม่อยู่ในรายการ');
  if (!desc) throw new Error('กรุณาเล่าเหตุการณ์');
  const eventDate = isDate_(f.eventDate) ? f.eventDate : today_();
  if (eventDate > today_()) throw new Error('วันที่เกิดเหตุต้องไม่เกินวันนี้');
  const unit = clip_(f.unit || u.unit, 100);
  if (lists_().depts.indexOf(unit) < 0) throw new Error('กรุณาเลือกหน่วยงานที่เกิดเหตุจากรายชื่อ');
  const sentinel = !!f.sentinel, lv = clinLevel_(sev, sentinel), anon = !!f.anon;
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const all = rows_(SH.I), pre = fyPrefix_('CLN', eventDate);
    const max = all.filter(r => r.id.indexOf(pre) === 0).reduce((m, r) => Math.max(m, Number(r.id.slice(pre.length)) || 0), 0);
    const id = pre + String(max + 1).padStart(4, '0');
    const rep = all.some(r => r.unit === unit && r.type === type && isDate_(r.eventDate) && diffDays_(r.eventDate, eventDate) >= 0 && diffDays_(r.eventDate, eventDate) <= 90);
    const o = {
      id, createdAt: now_(), eventDate, eventTime: /^\d{2}:\d{2}$/.test(f.eventTime || '') ? f.eventTime : '', unit,
      reportUnit: u.unit || unit, grp, type, title, desc,
      hn: grp === 'Patient' ? String(f.hn || '').replace(/[^\w-]/g, '').slice(0, 20) : '', sev, sentinel: sentinel ? 'TRUE' : 'FALSE',
      level: lv.k, levelName: lv.n, immediate: clip_(f.immediate, 1000), status: 'open',
      due: addDays_(today_(), CLIN_DAYS[lv.k]), closedDate: '', summary: '', rca: lv.k >= 3 ? 'need' : '', hrms: '',
      rep: rep ? 'TRUE' : 'FALSE', reporter: anon ? '' : (u.name || u.email), reporterEmail: anon ? '' : u.email,
      anon: anon ? 'TRUE' : 'FALSE', updatedAt: now_()
    };
    writeRow_(o, 0);
    log_(id, anon ? { name: 'ไม่ระบุตัวตน' } : u, 'create', 'รายงานความเสี่ยง ' + grp + ' ระดับ ' + sev + (sentinel ? ' (Sentinel)' : ''));
    if (lv.k === 4) notify_('🔴 ความเสี่ยง ' + grp + ' ระดับ ' + sev + (sentinel ? ' · Sentinel event' : '') + ' ' + id +
      '\nหน่วยงาน: ' + unit + '\nเป้าหมาย: ' + type + '\nต้องทบทวน RCA ภายใน ' + CLIN_DAYS[4] + ' วัน');
    return incClient_(u, o);
  } finally { lock.releaseLock(); }
}
function incAdvance_(u, id, note) {
  const { row, o } = getRaw_(id);
  if (!canWorkInc_(u, o)) throw new Error('ไม่มีสิทธิ์แก้ไขรายการนี้');
  const next = NEXT[o.status];
  if (!next) throw new Error('รายการนี้ปิดแล้ว');
  note = clip_(note, 2000);
  if (next === 'closed') {
    need_(u, ['admin', 'rm']);
    if (!note) throw new Error('กรุณาสรุปผลการทบทวน/มาตรการป้องกันก่อนปิดเรื่อง');
    o.summary = note; o.closedDate = today_();
    if (o.rca === 'need') o.rca = 'done';
  } else if (note) log_(id, u, 'note', note);
  o.status = next; o.updatedAt = now_();
  writeRow_(o, row);
  log_(id, u, 'status', 'สถานะ → ' + STC[next] + (next === 'closed' ? ' · ' + note : ''));
  lineSyncItem_(u, id); secSyncItem_(u, id);
  return incClient_(u, o);
}
function incNote_(u, id, note) {
  const { o } = getRaw_(id);
  if (!canWorkInc_(u, o)) throw new Error('ไม่มีสิทธิ์แก้ไขรายการนี้');
  note = clip_(note, 2000);
  if (!note) throw new Error('กรุณาพิมพ์ข้อความ');
  log_(id, u, 'note', note);
  return incClient_(u, o);
}
function incRegrade_(u, id, sev, sentinel) {
  const { row, o } = getRaw_(id);
  sev = String(sev || '').toUpperCase();
  if (!sevOk_(o.grp, sev)) throw new Error(o.grp === 'Patient' ? 'ระดับต้องเป็น A–I' : 'ระดับต้องเป็น 1–5');
  const oldSev = o.sev, oldLv = Number(o.level), lv = clinLevel_(sev, !!sentinel);
  Object.assign(o, { sev, sentinel: sentinel ? 'TRUE' : 'FALSE', level: lv.k, levelName: lv.n, updatedAt: now_() });
  if (lv.k >= 3 && !o.rca) o.rca = 'need';
  if (lv.k !== oldLv) o.due = addDays_(String(o.createdAt).slice(0, 10), CLIN_DAYS[lv.k]);
  writeRow_(o, row);
  log_(id, u, 'regrade', 'ปรับระดับ ' + oldSev + ' → ' + sev + (sentinel ? ' (Sentinel)' : ''));
  if (lv.k === 4 && oldLv !== 4) notify_('🔴 ปรับเป็นความเสี่ยง ' + o.grp + ' ระดับ ' + sev + ' ' + id + '\nหน่วยงาน: ' + o.unit + '\nเป้าหมาย: ' + o.type);
  lineSyncItem_(u, id); secSyncItem_(u, id);
  return incClient_(u, o);
}
function incSet_(u, id, field, value) {
  const { row, o } = getRaw_(id);
  let txt;
  if (field === 'rca') {
    if (['', 'need', 'done'].indexOf(value) < 0) throw new Error('ค่า RCA ไม่ถูกต้อง');
    o.rca = value; txt = 'RCA: ' + ({ '': 'ไม่ต้องทำ', need: 'ต้องทำ', done: 'ทำแล้ว' })[value];
  } else {
    o.hrms = value ? today_() : ''; txt = value ? 'บันทึกส่ง HRMS แล้ว' : 'ยกเลิกสถานะส่ง HRMS';
  }
  o.updatedAt = now_();
  writeRow_(o, row);
  log_(id, u, field, txt);
  lineSyncItem_(u, id); secSyncItem_(u, id);
  return incClient_(u, o);
}
function incReopen_(u, id) {
  const { row, o } = getRaw_(id);
  Object.assign(o, { status: 'open', closedDate: '', updatedAt: now_() });
  writeRow_(o, row);
  log_(id, u, 'reopen', 'เปิดเรื่องใหม่');
  lineSyncItem_(u, id); secSyncItem_(u, id);
  return incClient_(u, o);
}

/* ================= Admin: แก้ไขทุกรายการ + จัดการผู้ใช้ ================= */
const ROLES = ['admin', 'inspector', 'rm', 'qm', 'unit', 'owner', 'viewer'];
const STS = ['open', 'doing', 'verify', 'closed'];
const changed_ = (a, b, keys) => keys.filter(k => String(a[k] == null ? '' : a[k]) !== String(b[k] == null ? '' : b[k])).join(', ');
const inList_ = (arr, v, old) => arr.indexOf(v) >= 0 || v === old;

function adminFinding_(u, id, f) {
  if (tblOf_(id) !== TBL.F) throw new Error('รหัสรายการไม่ถูกต้อง');
  const { row, o } = getRaw_(id), before = Object.assign({}, o);
  const L = Math.round(Number(f.L)), S = Math.round(Number(f.S));
  if (!(L >= 1 && L <= 5 && S >= 1 && S <= 5)) throw new Error('คะแนน L/S ต้องอยู่ระหว่าง 1–5');
  if (!isDate_(f.date) || f.date > today_()) throw new Error('วันที่พบไม่ถูกต้อง');
  const desc = clip_(f.desc, 2000);
  if (!desc) throw new Error('กรุณาระบุสิ่งที่พบ');
  const ls = lists_();
  if (!inList_(ls.depts, f.dept, o.dept)) throw new Error('หน่วยงานไม่อยู่ในรายชื่อ');
  if (!inList_(ls.cats, f.cat, o.cat)) throw new Error('หมวดไม่อยู่ในรายชื่อ');
  if (!inList_(ls.owners, f.owner, o.owner)) throw new Error('ผู้รับผิดชอบไม่อยู่ในรายชื่อ');
  const life = !!f.life, lv = levelOf_(L, S, life), st = STS.indexOf(f.status) >= 0 ? f.status : o.status;
  Object.assign(o, {
    date: f.date, dept: f.dept, team: clip_(f.team, 100), cat: f.cat, desc, loc: clip_(f.loc, 200),
    L, S, score: L * S, life: life ? 'TRUE' : 'FALSE', level: lv.k, levelName: lv.n, owner: f.owner,
    cost: Math.min(Number(String(f.cost || '').replace(/[^\d.]/g, '')) || 0, 1e9), status: st,
    due: isDate_(f.due) ? f.due : addDays_(f.date, lv.days), action: clip_(f.action, 1000), verify: clip_(f.verify, 2000),
    closedDate: st === 'closed' ? (isDate_(f.closedDate) ? f.closedDate : (o.closedDate || today_())) : '', updatedAt: now_()
  });
  writeRow_(o, row);
  log_(id, u, 'admin-edit', 'admin แก้ไข: ' + (changed_(before, o, ['date', 'dept', 'team', 'cat', 'desc', 'loc', 'L', 'S', 'life', 'owner', 'cost', 'status', 'due', 'closedDate', 'action', 'verify']) || 'ไม่มีการเปลี่ยนแปลง'));
  lineSyncItem_(u, id); secSyncItem_(u, id);
  return toClient_(o);
}

function adminIncident_(u, id, f) {
  if (tblOf_(id) !== TBL.I) throw new Error('รหัสรายการไม่ถูกต้อง');
  const { row, o } = getRaw_(id), before = Object.assign({}, o);
  const grp = String(f.grp || '');
  if (P3.indexOf(grp) < 0) throw new Error('กลุ่ม 3P ไม่ถูกต้อง');
  const sev = String(f.sev || '').toUpperCase();
  if (!sevOk_(grp, sev)) throw new Error(grp === 'Patient' ? 'ระดับต้องเป็น A–I' : 'ระดับต้องเป็น 1–5');
  const type = clip_(f.type, 150);
  if (!(rows_(SH.T).some(r => r.group === grp && (r.code + ': ' + r.title) === type) || (type === o.type && grp === o.grp))) throw new Error('เป้าหมายความปลอดภัยไม่อยู่ในรายการ');
  if (!isDate_(f.eventDate) || f.eventDate > today_()) throw new Error('วันที่เกิดเหตุไม่ถูกต้อง');
  if (!inList_(lists_().depts, f.unit, o.unit)) throw new Error('หน่วยงานไม่อยู่ในรายชื่อ');
  const title = clip_(f.title, 120), desc = clip_(f.desc, 3000);
  if (!title || !desc) throw new Error('กรุณาระบุชื่อเหตุการณ์และรายละเอียด');
  const sentinel = !!f.sentinel, lv = clinLevel_(sev, sentinel), st = STS.indexOf(f.status) >= 0 ? f.status : o.status;
  const anon = truthy_(o.anon) || !!f.anon;
  Object.assign(o, {
    eventDate: f.eventDate, eventTime: /^\d{2}:\d{2}$/.test(f.eventTime || '') ? f.eventTime : '', unit: f.unit, grp, type, title, desc,
    hn: grp === 'Patient' ? String(f.hn || '').replace(/[^\w-]/g, '').slice(0, 20) : '', sev, sentinel: sentinel ? 'TRUE' : 'FALSE',
    level: lv.k, levelName: lv.n, immediate: clip_(f.immediate, 1000), status: st,
    due: isDate_(f.due) ? f.due : addDays_(String(o.createdAt).slice(0, 10), CLIN_DAYS[lv.k]),
    closedDate: st === 'closed' ? (isDate_(f.closedDate) ? f.closedDate : (o.closedDate || today_())) : '',
    summary: clip_(f.summary, 2000), rca: ['', 'need', 'done'].indexOf(f.rca) >= 0 ? f.rca : o.rca,
    hrms: f.hrms === '' ? '' : (isDate_(f.hrms) ? f.hrms : o.hrms),
    anon: anon ? 'TRUE' : 'FALSE', reporter: anon ? '' : o.reporter, reporterEmail: anon ? '' : o.reporterEmail, updatedAt: now_()
  });
  writeRow_(o, row);
  log_(id, u, 'admin-edit', 'admin แก้ไข: ' + (changed_(before, o, ['eventDate', 'eventTime', 'unit', 'grp', 'type', 'title', 'desc', 'hn', 'sev', 'sentinel', 'immediate', 'status', 'due', 'closedDate', 'summary', 'rca', 'hrms', 'anon']) || 'ไม่มีการเปลี่ยนแปลง'));
  if (lv.k === 4 && Number(before.level) !== 4) notify_('🔴 ปรับเป็นความเสี่ยง ' + grp + ' ระดับ ' + sev + ' ' + id + '\nหน่วยงาน: ' + o.unit + '\nเป้าหมาย: ' + type);
  lineSyncItem_(u, id); secSyncItem_(u, id);
  return incClient_(u, o);
}

function listUsers_() {
  return rows_(SH.U).map(r => ({
    email: String(r.email).trim().toLowerCase(), name: r.name,
    roles: String(r.role || '').toLowerCase().split(/[,\s]+/).filter(Boolean), unit: r.unit,
    active: r.active === '' || truthy_(r.active)
  }));
}
function saveUser_(u, f) {
  const email = clip_(f.email, 120).toLowerCase(), orig = clip_(f.orig, 120).toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('รูปแบบอีเมลไม่ถูกต้อง');
  const roles = (Array.isArray(f.roles) ? f.roles : []).map(String).filter((r, i, a) => ROLES.indexOf(r) >= 0 && a.indexOf(r) === i);
  if (!roles.length) throw new Error('กรุณาเลือกสิทธิ์อย่างน้อย 1 อย่าง');
  const unit = clip_(f.unit, 100);
  if ((roles.indexOf('unit') >= 0 || roles.indexOf('owner') >= 0) && !unit) throw new Error('สิทธิ์ unit/owner ต้องระบุหน่วยงาน');
  const active = f.active !== false;
  if ((orig || email) === u.email && (!active || roles.indexOf('admin') < 0)) throw new Error('ไม่สามารถลดสิทธิ์ admin หรือปิดบัญชีของตัวเองได้');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const s = sh_(SH.U), v = s.getDataRange().getDisplayValues();
    const rowOf = e => { for (let i = 1; i < v.length; i++) if (String(v[i][0]).trim().toLowerCase() === e) return i + 1; return 0; };
    const row = orig ? rowOf(orig) : 0;
    if (orig && !row) throw new Error('ไม่พบผู้ใช้เดิม');
    if ((!orig || email !== orig) && rowOf(email)) throw new Error('อีเมลนี้มีอยู่ในระบบแล้ว');
    const vals = [email, clip_(f.name, 100) || email, roles.join(','), unit, active ? 'TRUE' : 'FALSE'].map(cell_);
    if (row) s.getRange(row, 1, 1, 5).setValues([vals]); else s.appendRow(vals);
    log_('USERS', u, 'user', (row ? 'แก้ไข' : 'เพิ่ม') + 'ผู้ใช้ ' + email + ' · ' + roles.join(',') + (unit ? ' · ' + unit : '') + (active ? '' : ' · ปิดใช้งาน'));
  } finally { lock.releaseLock(); }
  return listUsers_();
}

/* ================= LINE OA: ดึงรายงานเข้า Risk Round (LineInbox) + อัปเดตสถานะกลับ ================= */
const LINE_DEFAULT_ID = '1gybS8YwRhMdLBNYfsQSkxIVOdqDPm9mBa6_7dQe5j4A';
const LST = { wait: 'รอตรวจสอบ', doing: 'กำลังตรวจสอบ', closed: 'ปิดเรื่องแล้ว' };
const LICOLS = ['rid', 'date', 'time', 'place', 'desc', 'photos', 'lineStatus', 'sevC', 'sevN', 'nrls', 'fix', 'state', 'linkedId', 'action', 'by', 'at', 'note', 'importedAt'];
function inboxSheet_() {
  let s = sh_(SH.LI);
  if (!s) { s = mk_(SpreadsheetApp.getActive(), SH.LI, LICOLS); s.getRange(1, 1, s.getMaxRows(), LICOLS.length).setNumberFormat('@'); }
  return s;
}
function lineSheet_() {
  const cfg = config_();
  const sh = SpreadsheetApp.openById(cfg.LINE_SHEET_ID || LINE_DEFAULT_ID).getSheetByName(cfg.LINE_SHEET_NAME || 'Reports');
  if (!sh) throw new Error('ไม่พบชีต Reports ในไฟล์ LINE OA');
  return sh;
}
function lineCols_(h) {
  const f = n => h.indexOf(n), s1 = h.indexOf('ระดับความเสี่ยง'), s2 = h.lastIndexOf('ระดับความเสี่ยง');
  return { id: f('Report ID'), at: f('วันเวลาแจ้ง'), place: f('ชื่อจุด'), desc: f('รายละเอียด'), photos: f('ลิงก์รูป'), status: f('สถานะ'),
    recv: f('ผู้รับเรื่อง'), recvAt: f('เวลารับเรื่อง'), closer: f('ผู้ปิดเรื่อง'), closeAt: f('เวลาปิดเรื่อง'),
    sevC: s1, sevN: s2 !== s1 ? s2 : -1, nrls: f('ลง NRLS'), fixDate: f('วันที่แก้ไข'), fix: f('ผลการแก้ไข') };
}
function parseLineDT_(s) {
  const m = String(s || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2})[:.](\d{2}))?/);
  if (!m) return { date: '', time: '' };
  let y = +m[3]; if (y > 2400) y -= 543;
  return { date: y + '-' + String(m[2]).padStart(2, '0') + '-' + String(m[1]).padStart(2, '0'), time: m[4] ? String(m[4]).padStart(2, '0') + ':' + m[5] : '' };
}
function readLineSheet_() {
  const sh = lineSheet_(), v = sh.getDataRange().getDisplayValues(), h = v[0].map(x => String(x).trim()), c = lineCols_(h);
  if (c.id < 0 || c.at < 0) throw new Error('รูปแบบชีต LINE ไม่ตรง (ไม่พบคอลัมน์ Report ID / วันเวลาแจ้ง)');
  const g = (r, i) => i >= 0 ? String(r[i] || '').trim() : '';
  return v.slice(1).filter(r => g(r, c.id)).map(r => {
    const d = parseLineDT_(g(r, c.at));
    return { rid: g(r, c.id), date: d.date, time: d.time, place: g(r, c.place), desc: g(r, c.desc),
      photos: g(r, c.photos).split(/\s+/).filter(x => /^https:\/\/drive\.google\.com\//.test(x)).join(' '),
      status: g(r, c.status), recv: g(r, c.recv), sevC: g(r, c.sevC), sevN: g(r, c.sevN), nrls: g(r, c.nrls), fix: g(r, c.fix) };
  });
}
/** ดึงรายงานใหม่จากชีต LINE เข้า LineInbox (ไม่ซ้ำ) — เรียกจาก trigger ทุก 15 นาที และตอนเปิดเว็บ (ไม่บ่อยกว่า 5 นาที) */
function syncLineInbox_(force) {
  const c = CacheService.getScriptCache();
  if (!force && c.get('line_synced')) return { added: 0, cached: true };
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return { added: 0, busy: true };
  try {
    const reps = readLineSheet_(), s = inboxSheet_(), v = s.getDataRange().getDisplayValues();
    const have = {}; for (let i = 1; i < v.length; i++) have[v[i][0]] = i + 1;
    const stateCol = LICOLS.indexOf('state') + 1, lsCol = LICOLS.indexOf('lineStatus') + 1, add = [];
    reps.forEach(r => {
      const row = have[r.rid];
      if (row) {
        if (v[row - 1][lsCol - 1] !== r.status) s.getRange(row, lsCol).setNumberFormat('@').setValue(cell_(r.status));
        if (v[row - 1][stateCol - 1] === 'new' && r.status === LST.closed) s.getRange(row, stateCol).setValue('closed_line');
        return;
      }
      add.push([r.rid, r.date, r.time, r.place, r.desc, r.photos, r.status, r.sevC, r.sevN, r.nrls, r.fix,
        r.status === LST.closed ? 'closed_line' : 'new', '', '', '', '', '', now_()].map(cell_));
    });
    if (add.length) s.getRange(s.getLastRow() + 1, 1, add.length, LICOLS.length).setNumberFormat('@').setValues(add);
    c.put('line_synced', '1', 300);
    if (add.some(r => r[11] === 'new')) notify_('📥 มีรายงานความเสี่ยงใหม่จาก LINE OA ' + add.filter(r => r[11] === 'new').length + ' เรื่อง รอทีม RM คัดแยก');
    return { added: add.length };
  } finally { lock.releaseLock(); }
}
function syncLineInboxJob() { syncLineInbox_(true); }
function inbox_() {
  return rows_(SH.LI).map(r => ({ rid: r.rid, date: r.date, time: r.time, place: r.place, desc: r.desc,
    photos: String(r.photos || '').split(/\s+/).filter(Boolean), lineStatus: r.lineStatus, sevC: r.sevC, sevN: r.sevN, fix: r.fix,
    state: r.state || 'new', linkedId: r.linkedId, action: r.action, by: r.by, at: r.at, note: r.note }));
}
const lineNow_ = () => Utilities.formatDate(new Date(), TZ, 'dd/MM/yyyy HH:mm');
const lineFixDate_ = () => { const p = today_().split('-').map(Number); return p[2] + '/' + p[1] + '/' + String(p[0] + 543).slice(2); };
/** เขียนสถานะกลับชีต LINE (ไม่ทำให้งานหลักล้มถ้าเขียนไม่ได้) */
function lineWrite_(rid, vals) {
  try {
    const sh = lineSheet_(), v = sh.getDataRange().getDisplayValues(), c = lineCols_(v[0].map(x => String(x).trim()));
    const i = v.findIndex((r, k) => k > 0 && String(r[c.id]).trim() === rid);
    if (i < 0) return false;
    Object.keys(vals).forEach(k => { if (c[k] >= 0 && vals[k] !== undefined) sh.getRange(i + 1, c[k] + 1).setNumberFormat('@').setValue(cell_(vals[k])); });
    return true;
  } catch (e) { console.warn('lineWrite', e); return false; }
}
function inboxRow_(key, val) {
  const s = inboxSheet_(), v = s.getDataRange().getDisplayValues(), col = LICOLS.indexOf(key);
  for (let i = 1; i < v.length; i++) if (v[i][col] === val) { const o = {}; LICOLS.forEach((k, j) => o[k] = v[i][j]); return { row: i + 1, o }; }
  return null;
}
function lineSyncItem_(u, itemId) {
  try {
    const hit = inboxRow_('linkedId', itemId);
    if (!hit) return;
    const { o } = getRaw_(itemId), inc = tblOf_(itemId) === TBL.I, closed = o.status === 'closed';
    const vals = { status: closed ? LST.closed : LST.doing };
    if (inc) { if (o.grp === 'Patient') { vals.sevC = o.sev; vals.sevN = ''; } else { vals.sevN = o.sev; vals.sevC = ''; } vals.nrls = o.hrms ? 'ลง' : 'ไม่ลง'; }
    if (closed) Object.assign(vals, { closer: u.name || u.email, closeAt: lineNow_(), fixDate: lineFixDate_(), fix: itemId + ': ' + clip_(inc ? o.summary : o.verify, 400) });
    else vals.fix = 'รับเข้า Risk Round ' + itemId;
    lineWrite_(hit.o.rid, vals);
    inboxSheet_().getRange(hit.row, LICOLS.indexOf('lineStatus') + 1).setValue(vals.status);
  } catch (e) { console.warn('lineSyncItem', e); }
}
function lineTriage_(u, rid, b) {
  const hit = inboxRow_('rid', String(rid || ''));
  if (!hit) throw new Error('ไม่พบรายงาน ' + rid);
  if (hit.o.state === 'linked' || hit.o.state === 'dismissed') throw new Error('รายงานนี้คัดแยกไปแล้ว');
  const as = b.as, note = clip_(b.note, 500), f = b.f || {};
  let item = null;
  if (as === 'incident') item = saveIncident_(u, Object.assign({}, f, { anon: true, eventDate: f.eventDate || hit.o.date, eventTime: f.eventTime || hit.o.time }));
  else if (as === 'env') item = saveFinding_(u, Object.assign({}, f, { team: 'แจ้งผ่าน LINE OA ' + rid, date: f.date || hit.o.date }));
  else if (as === 'dismiss') { if (!note) throw new Error('กรุณาระบุเหตุผล/การดำเนินการ'); }
  else throw new Error('เลือกการคัดแยกไม่ถูกต้อง');
  const set = { state: item ? 'linked' : 'dismissed', linkedId: item ? item.id : '', action: as, by: u.name || u.email, at: now_(), note };
  const s = inboxSheet_();
  Object.keys(set).forEach(k => s.getRange(hit.row, LICOLS.indexOf(k) + 1).setNumberFormat('@').setValue(cell_(set[k])));
  const first = hit.o.lineStatus !== LST.doing && hit.o.lineStatus !== LST.closed;
  if (item) {
    log_(item.id, u, 'line', 'รับจากรายงาน LINE OA ' + rid + (hit.o.photos ? ' (มีรูปแนบในรายงาน LINE)' : '') + (note ? ' · ' + note : ''));
    lineWrite_(rid, Object.assign({ status: LST.doing, fix: 'รับเข้า Risk Round ' + item.id }, first ? { recv: u.name || u.email, recvAt: lineNow_() } : {}));
    lineSyncItem_(u, item.id);
  } else {
    lineWrite_(rid, Object.assign({ status: LST.closed, closer: u.name || u.email, closeAt: lineNow_(), fixDate: lineFixDate_(), fix: note }, first ? { recv: u.name || u.email, recvAt: lineNow_() } : {}));
    s.getRange(hit.row, LICOLS.indexOf('lineStatus') + 1).setValue(LST.closed);
  }
  return { inbox: inbox_().find(r => r.rid === rid), item, kind: as };
}

/* ================= SecureRound (รปภ.): ดึงรายการผิดปกติเข้า Risk Round (SecInbox) + อัปเดตการติดตามกลับ ================= */
const SEC_DEFAULT_ID = '1U-bAltn5i1S0ZBPfcK5RXd9SlALI5O_j6A3S5QabNzo';
const SEC_ROLES = ['admin', 'qm', 'rm', 'inspector'];
const SICOLS = ['rid', 'kind', 'sheet', 'date', 'time', 'place', 'title', 'desc', 'sev', 'staff', 'photos', 'secStatus', 'state', 'linkedId', 'action', 'by', 'at', 'note', 'importedAt'];
function secInboxSheet_() {
  let s = sh_(SH.SI);
  if (!s) { s = mk_(SpreadsheetApp.getActive(), SH.SI, SICOLS); s.getRange(1, 1, s.getMaxRows(), SICOLS.length).setNumberFormat('@'); }
  return s;
}
function secCfg_() {
  const c = config_();
  return { id: c.SEC_SHEET_ID || SEC_DEFAULT_ID, open: c.SEC_ST_OPEN || 'รอดำเนินการ', doing: c.SEC_ST_DOING || 'รอดำเนินการ', done: c.SEC_ST_DONE || 'แก้ไขแล้ว' };
}
/** ชีตข้อมูลรายปีงบของ SecureRound: Patrols_2570, Incidents_2570, ... */
function secSheets_() {
  return SpreadsheetApp.openById(secCfg_().id).getSheets().filter(s => /^(Patrols|Incidents)_\d{4}$/.test(s.getName()));
}
function readSec_() {
  const out = [];
  secSheets_().forEach(sh => {
    const name = sh.getName(), inc = name.indexOf('Incidents_') === 0;
    const v = sh.getDataRange().getDisplayValues(), h = v[0].map(x => String(x).trim()), c = k => h.indexOf(k);
    const g = (r, k) => c(k) >= 0 ? String(r[c(k)] || '').trim() : '';
    const idk = inc ? 'inc_id' : 'log_id';
    if (c(idk) < 0) return;
    v.slice(1).forEach(r => {
      const rid = g(r, idk); if (!rid) return;
      if (!inc) { const st = g(r, 'status'); if (!st || st === 'ปกติ') return; }
      const ts = g(r, 'ts'), tm = (ts.match(/\s(\d{1,2}):(\d{2})/) || []);
      const base = { rid, kind: inc ? 'incident' : 'patrol', sheet: name, date: g(r, 'shift_date') || ts.slice(0, 10), time: tm[1] ? tm[1].padStart(2, '0') + ':' + tm[2] : '',
        staff: g(r, 'staff_name'), fnote: g(r, 'follow_note'), fby: g(r, 'follow_by'), photos: g(r, 'photos').split(/[,\s]+/).filter(x => /^[\w-]{20,}$/.test(x)).join(' '), secStatus: g(r, 'follow_status') };
      if (inc) out.push(Object.assign(base, { place: g(r, 'location'), title: g(r, 'category') + (g(r, 'location') ? ' @ ' + g(r, 'location') : ''),
        desc: [g(r, 'detail'), g(r, 'action') ? 'การดำเนินการของ รปภ.: ' + g(r, 'action') : ''].filter(Boolean).join('\n'), sev: g(r, 'severity') }));
      else out.push(Object.assign(base, { place: g(r, 'cp_name'), title: 'จุดตรวจ ' + g(r, 'cp_name') + ' — ' + g(r, 'status'), desc: g(r, 'detail') || g(r, 'status'), sev: '' }));
    });
  });
  return out;
}
/** ดึงรายการผิดปกติใหม่จาก SecureRound เข้า SecInbox (ไม่ซ้ำ) — trigger ทุก 15 นาที และตอนเปิดเว็บ (ไม่บ่อยกว่า 5 นาที) */
function syncSecInbox_(force) {
  const cache = CacheService.getScriptCache();
  if (!force && cache.get('sec_synced')) return { added: 0, cached: true };
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return { added: 0, busy: true };
  try {
    const done = secCfg_().done, reps = readSec_(), s = secInboxSheet_(), v = s.getDataRange().getDisplayValues();
    const have = {}; for (let i = 1; i < v.length; i++) have[v[i][0]] = i + 1;
    const stCol = SICOLS.indexOf('secStatus'), stateCol = SICOLS.indexOf('state'), linkCol = SICOLS.indexOf('linkedId'), add = [], moved = [];
    reps.forEach(r => {
      const row = have[r.rid];
      if (row) {
        const prev = v[row - 1][stCol];
        if (prev !== r.secStatus) s.getRange(row, stCol + 1).setNumberFormat('@').setValue(cell_(r.secStatus));
        if (v[row - 1][stateCol] === 'new' && r.secStatus === done) s.getRange(row, stateCol + 1).setValue('closed_sec');
        // v1.4.3: รายการที่รับเข้า Risk Round แล้ว และ รปภ. เพิ่งบันทึกว่าแก้ไขแล้ว → เลื่อนงานเป็นรอตรวจยืนยัน (ไม่ปิดเอง)
        else if (v[row - 1][stateCol] === 'linked' && r.secStatus === done && prev !== done && v[row - 1][linkCol]) {
          const id = secToVerify_(v[row - 1][linkCol], r);
          if (id) moved.push(id);
        }
        return;
      }
      add.push(SICOLS.map(k => k === 'state' ? (r.secStatus === done ? 'closed_sec' : 'new') : k === 'importedAt' ? now_() : (r[k] || '')).map(cell_));
    });
    if (add.length) s.getRange(s.getLastRow() + 1, 1, add.length, SICOLS.length).setNumberFormat('@').setValues(add);
    cache.put('sec_synced', '1', 300);
    const n = add.filter(r => r[stateCol] === 'new').length;
    if (n) notify_('🛡️ มีรายการผิดปกติใหม่จาก รปภ. ' + n + ' เรื่อง รอคัดแยกใน Risk Round');
    if (moved.length) notify_('🛡️ รปภ. บันทึกว่าแก้ไขแล้ว ' + moved.length + ' เรื่อง เลื่อนเป็นรอตรวจยืนยัน: ' + moved.join(', '));
    return { added: add.length, toVerify: moved.length };
  } finally { lock.releaseLock(); }
}
function syncSecInboxJob() { syncSecInbox_(true); }
/** v1.4.3: รปภ. บันทึก "แก้ไขแล้ว" ใน SecureRound → งาน ENV/3P ที่ยังเปิดอยู่เลื่อนเป็นรอตรวจยืนยัน (ENV) / รอสรุปปิด (3P)
 *  ไม่ปิดเรื่องเอง ทีมยังต้องตรวจยืนยันและปิดใน Risk Round · ไม่ส่งสถานะกลับ รปภ. (ฝั่ง รปภ. เป็น "แก้ไขแล้ว" อยู่แล้ว) */
function secToVerify_(itemId, r) {
  try {
    const { row, o } = getRaw_(itemId);
    if (o.status !== 'open' && o.status !== 'doing') return '';
    const inc = tblOf_(itemId) === TBL.I;
    o.status = 'verify'; o.updatedAt = now_();
    writeRow_(o, row);
    const own = /^Risk Round/.test(String(r.fby || ''));
    const who = !own && r.fby ? ' โดย ' + clip_(r.fby, 60) : '';
    // 3P: ไม่คัดลอกบันทึกของ รปภ. (อาจมีข้อมูลบุคคล) · ENV: แนบบันทึกสั้นๆ ให้ทีมใช้ตรวจยืนยัน
    const fn = !own && !inc && r.fnote ? ' · ' + clip_(r.fnote, 400) : '';
    log_(itemId, { name: 'SecureRound (รปภ.)' }, 'sec', 'รปภ. บันทึกว่าแก้ไขแล้ว (' + r.rid + ')' + who + fn + ' → สถานะ ' + (inc ? STC : ST).verify + ' (ตรวจยืนยันก่อนปิดเรื่อง)');
    return itemId;
  } catch (e) { console.warn('secToVerify', e); return ''; }
}
function secInbox_() {
  return rows_(SH.SI).map(r => ({ rid: r.rid, kind: r.kind, date: r.date, time: r.time, place: r.place, title: r.title, desc: r.desc, sev: r.sev, staff: r.staff,
    photos: String(r.photos || '').split(/\s+/).filter(Boolean).length, secStatus: r.secStatus, state: r.state || 'new',
    linkedId: r.linkedId, action: r.action, by: r.by, at: r.at, note: r.note }));
}
function secRow_(key, val) {
  const s = secInboxSheet_(), v = s.getDataRange().getDisplayValues(), col = SICOLS.indexOf(key);
  for (let i = 1; i < v.length; i++) if (v[i][col] === val) { const o = {}; SICOLS.forEach((k, j) => o[k] = v[i][j]); return { row: i + 1, o }; }
  return null;
}
/** เขียน follow_status / follow_note / follow_by / follow_at กลับชีต SecureRound (ไม่ทำให้งานหลักล้มถ้าเขียนไม่ได้) */
function secWrite_(hitO, status, note, by) {
  try {
    const sh = SpreadsheetApp.openById(secCfg_().id).getSheetByName(hitO.sheet);
    if (!sh) return false;
    const h = sh.getRange(1, 1, 1, sh.getLastColumn()).getDisplayValues()[0].map(x => String(x).trim());
    const idc = h.indexOf(hitO.kind === 'incident' ? 'inc_id' : 'log_id');
    const r = sh.getRange(1, idc + 1, sh.getLastRow(), 1).createTextFinder(hitO.rid).matchEntireCell(true).findNext();
    if (!r) return false;
    const vals = { follow_status: status, follow_note: clip_(note, 480), follow_by: clip_('Risk Round · ' + by, 100), follow_at: now_() };
    Object.keys(vals).forEach(k => { const c = h.indexOf(k); if (c >= 0) sh.getRange(r.getRow(), c + 1).setNumberFormat('@').setValue(cell_(vals[k])); });
    return true;
  } catch (e) { console.warn('secWrite', e); return false; }
}
/** สถานะ + การดำเนินการล่าสุดของรายการ Risk Round → ส่งกลับไปแสดงใน รปภ. */
function secSyncItem_(u, itemId) {
  try {
    const hit = secRow_('linkedId', itemId);
    if (!hit) return;
    const { o } = getRaw_(itemId), inc = tblOf_(itemId) === TBL.I, cfg = secCfg_(), closed = o.status === 'closed';
    const lbl = (inc ? STC : ST)[o.status] || o.status;
    const acts = rows_(SH.A).filter(r => r.id === itemId && r.type !== 'create' && r.type !== 'sec' && r.type !== 'line');
    // ENV: ส่งการดำเนินการล่าสุด · 3P: ส่งเฉพาะสถานะและสรุปตอนปิด (บันทึกระหว่างทบทวนอาจมีข้อมูลบุคคล)
    const last = closed ? (inc ? o.summary : o.verify) : (!inc && acts.length ? acts[acts.length - 1].text : '');
    // v1.4.3: รอตรวจยืนยันหลัง รปภ. แจ้งแก้ไขแล้ว → คง "แก้ไขแล้ว" ฝั่ง รปภ. ไว้ (ไม่ดึงกลับเข้ารายการติดตามของ รปภ.)
    const status = closed || (o.status === 'verify' && hit.o.secStatus === cfg.done) ? cfg.done : o.status === 'open' ? cfg.open : cfg.doing;
    const note = itemId + ' · ' + lbl + (last ? ' · ' + last : '');
    if (secWrite_(hit.o, status, note, u.name || u.email)) secInboxSheet_().getRange(hit.row, SICOLS.indexOf('secStatus') + 1).setValue(status);
  } catch (e) { console.warn('secSyncItem', e); }
}
function secTriage_(u, rid, b) {
  const hit = secRow_('rid', String(rid || ''));
  if (!hit) throw new Error('ไม่พบรายการ ' + rid);
  if (hit.o.state === 'linked' || hit.o.state === 'dismissed') throw new Error('รายการนี้คัดแยกไปแล้ว');
  const as = b.as, note = clip_(b.note, 500), f = b.f || {}, src = 'แจ้งโดย รปภ. ' + rid + (hit.o.staff ? ' (' + hit.o.staff + ')' : '');
  let item = null;
  if (as === 'incident') { need_(u, ['admin', 'rm', 'qm']); item = saveIncident_(u, Object.assign({}, f, { anon: true, eventDate: f.eventDate || hit.o.date, eventTime: f.eventTime || hit.o.time })); }
  else if (as === 'env') { need_(u, ['admin', 'inspector', 'qm', 'rm']); item = saveFinding_(u, Object.assign({}, f, { team: 'รปภ. (SecureRound)', loc: f.loc || hit.o.place, date: f.date || hit.o.date })); }
  else if (as === 'dismiss') { if (!note) throw new Error('กรุณาระบุเหตุผล/การดำเนินการ'); }
  else throw new Error('เลือกการคัดแยกไม่ถูกต้อง');
  const set = { state: item ? 'linked' : 'dismissed', linkedId: item ? item.id : '', action: as, by: u.name || u.email, at: now_(), note };
  const s = secInboxSheet_();
  Object.keys(set).forEach(k => s.getRange(hit.row, SICOLS.indexOf(k) + 1).setNumberFormat('@').setValue(cell_(set[k])));
  if (item) { log_(item.id, u, 'sec', 'รับจาก ' + src + (hit.o.photos ? ' (มีรูปใน SecureRound)' : '') + (note ? ' · ' + note : '')); secSyncItem_(u, item.id); }
  else if (secWrite_(hit.o, secCfg_().done, 'ปิดใน Risk Round · ' + note, u.name || u.email)) s.getRange(hit.row, SICOLS.indexOf('secStatus') + 1).setValue(secCfg_().done);
  return { sec: secInbox_().find(r => r.rid === rid), item, kind: as };
}
/** รูปจาก SecureRound (ไฟล์ส่วนตัวใน Drive) → ส่งเป็น data URL เฉพาะผู้มีสิทธิ์ และเฉพาะรูปของรายการใน SecInbox */
function secPhotos_(rid) {
  const hit = secRow_('rid', String(rid || ''));
  if (!hit) throw new Error('ไม่พบรายการ ' + rid);
  return String(hit.o.photos || '').split(/\s+/).filter(Boolean).slice(0, 4).map(id => {
    try { const bl = DriveApp.getFileById(id).getBlob(); if (bl.getBytes().length > MAX_PHOTO) return ''; return 'data:' + bl.getContentType() + ';base64,' + Utilities.base64Encode(bl.getBytes()); }
    catch (e) { return ''; }
  }).filter(Boolean);
}
/** ทดสอบการเชื่อมชีต SecureRound — รันจาก editor */
function testSecLink() { const r = syncSecInbox_(true); return 'เชื่อมชีต SecureRound ได้ · เพิ่มใหม่ ' + r.added + ' · ใน SecInbox ทั้งหมด ' + secInbox_().length; }

/* ---------------- Actions log ---------------- */
function getActions_(u, id) {
  if (tblOf_(id) === TBL.I) { const { o } = getRaw_(id); if (!canSeeInc_(u, o)) throw new Error('ไม่มีสิทธิ์ดูรายการนี้'); }
  return rows_(SH.A).filter(r => r.id === id).map(r => ({ ts: r.ts, by: r.by, type: r.type, text: r.text }));
}

/* ---------------- Photos ---------------- */
function photoFolder_() {
  const cfg = config_();
  if (cfg.PHOTO_FOLDER_ID) { try { return DriveApp.getFolderById(cfg.PHOTO_FOLDER_ID); } catch (e) { } }
  const f = DriveApp.createFolder('ENV Round Photos');
  const s = sh_(SH.C), r = s.getRange('A:A').createTextFinder('PHOTO_FOLDER_ID').matchEntireCell(true).findNext();
  if (r) s.getRange(r.getRow(), 2).setValue(f.getId()); else s.appendRow(['PHOTO_FOLDER_ID', f.getId(), '']);
  return f;
}
function savePhoto_(dataUrl, name) {
  const m = String(dataUrl).match(/^data:(image\/[\w+.-]+);base64,(.+)$/);
  if (!m) return '';
  const file = photoFolder_().createFile(Utilities.newBlob(Utilities.base64Decode(m[2]), m[1], name + '.jpg'));
  // v1.4.1: ไม่แชร์แบบ "ทุกคนที่มีลิงก์" อีกต่อไป ไฟล์เป็นส่วนตัวของบัญชีที่ deploy · หน้าเว็บขอรูปผ่านคำสั่ง photo หลังตรวจ token
  return file.getId();
}
/** ดึง file ID จากค่าที่เก็บในชีต (รองรับทั้ง ID ล้วน และลิงก์ thumbnail/แชร์แบบเดิม) */
function photoId_(v) {
  v = String(v || '').trim();
  if (!v) return '';
  const m = v.match(/[?&]id=([\w-]{20,})/) || v.match(/\/d\/([\w-]{20,})/) || v.match(/^([\w-]{20,})$/);
  return m ? m[1] : '';
}
/** รูปก่อน/หลังแก้ของรายการ ENV → data URL (เรียกได้เฉพาะผู้ที่ล็อกอินแล้ว และเฉพาะรูปที่ผูกกับรายการนั้น) */
function findingPhoto_(id, which) {
  id = String(id || '');
  if (!id || tblOf_(id) !== TBL.F) throw new Error('รหัสรายการไม่ถูกต้อง');
  const { o } = getRaw_(id);
  const fid = photoId_(which === 'after' ? o.photoAfterUrl : o.photoUrl);
  if (!fid) return '';
  try {
    const bl = DriveApp.getFileById(fid).getBlob(), b = bl.getBytes();
    if (b.length > MAX_PHOTO) return '';
    return 'data:' + bl.getContentType() + ';base64,' + Utilities.base64Encode(b);
  } catch (e) { return ''; }
}
/**
 * รันครั้งเดียวจาก editor หลังอัปเดตเป็น v1.4.1 — เปลี่ยนรูปเดิมในโฟลเดอร์รูป ENV ทุกไฟล์เป็น "ส่วนตัว"
 * (เลิกแชร์แบบทุกคนที่มีลิงก์) รันซ้ำได้ ถ้าหมดเวลาให้รันอีกครั้งจนขึ้นว่าเหลือ 0
 */
function unsharePhotos() {
  const t0 = Date.now(), it = photoFolder_().getFiles();
  let done = 0, already = 0, failed = 0, left = 0;
  while (it.hasNext()) {
    const f = it.next();
    if (Date.now() - t0 > 300000) { left++; continue; }
    try {
      if (f.getSharingAccess() === DriveApp.Access.PRIVATE) { already++; continue; }
      f.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE); done++;
    } catch (e) { failed++; console.warn(f.getId(), e); }
  }
  const msg = 'เปลี่ยนเป็นส่วนตัว ' + done + ' ไฟล์ · เป็นส่วนตัวอยู่แล้ว ' + already + ' · ไม่สำเร็จ ' + failed + ' · ยังไม่ได้ตรวจ (รันซ้ำ) ' + left;
  console.log(msg); return msg;
}

/* ---------------- Notify & digest ---------------- */
function notify_(text) {
  const cfg = config_();
  if (!cfg.TG_BOT_TOKEN || !cfg.TG_CHAT_ID) return;
  try {
    UrlFetchApp.fetch('https://api.telegram.org/bot' + cfg.TG_BOT_TOKEN + '/sendMessage', {
      method: 'post', payload: { chat_id: cfg.TG_CHAT_ID, text: text + (cfg.WEB_URL ? '\n' + cfg.WEB_URL : '') }, muteHttpExceptions: true
    });
  } catch (e) { console.warn('telegram', e); }
}
/** สรุปประจำวัน 07:00 — ENV: สูงมาก/เกินกำหนด · 3P: เฉพาะจำนวน (ไม่ส่งรายละเอียดผู้ป่วยออกนอกระบบ) */
function dailyDigest() {
  const t = today_();
  const open = rows_(SH.F).map(toClient_).filter(f => f.status !== 'closed');
  const vh = open.filter(f => levelOf_(f.L, f.S, f.life).k === 4), od = open.filter(f => f.due && f.due < t);
  const inc = rows_(SH.I).filter(o => o.status !== 'closed');
  const ih = inc.filter(o => Number(o.level) >= 3), iod = inc.filter(o => o.due && o.due < t);
  const noHrms = rows_(SH.I).filter(o => Number(o.level) >= 3 && !o.hrms);
  if (!vh.length && !od.length && !ih.length && !iod.length) return;
  const line = f => '• ' + f.id + ' ' + f.dept + ' — ' + f.desc + ' (' + f.owner + ')';
  const text = 'สรุป Risk Round ' + t +
    '\n\nENV ค้าง ' + open.length + ' · สูงมาก ' + vh.length + ' · เกินกำหนด ' + od.length + '\n' + vh.concat(od.filter(f => vh.indexOf(f) < 0)).slice(0, 15).map(line).join('\n') +
    '\n\nรายงานความเสี่ยง 3P ค้าง ' + inc.length + ' · ระดับสูงขึ้นไป ' + ih.length + ' · เกินกำหนดทบทวน ' + iod.length + ' · ระดับสูงขึ้นไปยังไม่ส่ง HRMS ' + noHrms.length;
  notify_(text);
  const cfg = config_();
  if (cfg.DIGEST_EMAIL) sendMail_(cfg.DIGEST_EMAIL, 'สรุป Risk Round ' + t, text + (cfg.WEB_URL ? '\n\n' + cfg.WEB_URL : ''));
}
function installTriggers() {
  ScriptApp.getProjectTriggers().filter(tr => ['dailyDigest', 'syncLineInboxJob', 'syncSecInboxJob'].indexOf(tr.getHandlerFunction()) >= 0).forEach(tr => ScriptApp.deleteTrigger(tr));
  ScriptApp.newTrigger('dailyDigest').timeBased().everyDays(1).atHour(7).inTimezone(TZ).create();
  ScriptApp.newTrigger('syncLineInboxJob').timeBased().everyMinutes(15).create();
  ScriptApp.newTrigger('syncSecInboxJob').timeBased().everyMinutes(15).create();
  return 'ตั้งเวลาสรุปประจำวัน 07:00 และดึงรายงาน LINE + รปภ. ทุก 15 นาทีแล้ว';
}
/** ทดสอบการเชื่อมชีต LINE — รันจาก editor */
function testLineLink() { const r = syncLineInbox_(true); return 'เชื่อมชีต LINE ได้ · เพิ่มใหม่ ' + r.added + ' · ใน LineInbox ทั้งหมด ' + inbox_().length; }

/* ===== OTP Monitor v1 — บันทึกการส่ง OTP ลงชีต "OTP Monitor" (ชีตเปิดได้เฉพาะเจ้าของ) =====
 * ใช้ otpSendEmail_(...) แทน MailApp.sendEmail(...) เฉพาะจุดที่ส่งรหัส OTP (อาร์กิวเมนต์เหมือนกันทุกอย่าง)
 * ถ้าบันทึก log ไม่สำเร็จ OTP ยังส่งตามปกติ · หลังวางโค้ดครั้งแรก ให้รัน otpMonitorTest 1 ครั้งเพื่อกดอนุญาตสิทธิ์ */
const OTP_MON = { sheetId: '1gNdu-DP1LwM6Kui4dQOPzCvQBOvHOSagKPGkVmsxLZw', app: 'RiskRound (ENV round)' };
function otpSendEmail_(a, b, c, d) {
  const to = (a && typeof a === 'object') ? a.to : a;
  try {
    if (d !== undefined) sendMail_(a, b, c, d);
    else if (b !== undefined) sendMail_(a, b, c);
    else sendMail_(a);
  } catch (e) { otpLog_(to, false); throw e; }
  otpLog_(to, true);
}
function otpLog_(to, ok) {
  try {
    const s = String(to || ''), i = s.indexOf('@');
    const masked = i < 1 ? '***' : s.slice(0, 1) + '***' + s.slice(i);
    let remaining = '', sender = '';
    try { remaining = MailApp.getRemainingDailyQuota(); } catch (e) {}
    try { sender = Session.getEffectiveUser().getEmail(); } catch (e) {}
    SpreadsheetApp.openById(OTP_MON.sheetId).getSheetByName('Log')
      .appendRow([new Date(), OTP_MON.app, sender, masked, ok ? 'OK' : 'FAIL', remaining]);
  } catch (e) { console.warn('OTP Monitor: บันทึก log ไม่สำเร็จ ' + e); }
}
/** รันจาก editor 1 ครั้ง: ขอสิทธิ์และตรวจว่าเข้าชีต OTP Monitor ได้ (ไม่เขียนข้อมูล) */
function otpMonitorTest() {
  const name = SpreadsheetApp.openById(OTP_MON.sheetId).getName();
  Logger.log('เข้าชีต ' + name + ' ได้ · บัญชี ' + Session.getEffectiveUser().getEmail() + ' · โควตาเหลือ ' + MailApp.getRemainingDailyQuota());
}

/* ===== ส่งเมลในชื่อ noreply@pscloudlab.com (18 ธ.ค. 2569) =====
 * ใช้ sendMail_(...) แทน MailApp.sendEmail(...) (อาร์กิวเมนต์เหมือนกันทุกแบบ)
 * ส่งผ่าน GmailApp ในชื่อ noreply ถ้าบัญชีที่รันสคริปต์ตั้ง "Send mail as" ไว้แล้ว ไม่งั้นส่งจากบัญชีเดิมตามปกติ */
const MAIL_FROM = 'noreply@pscloudlab.com';
const MAIL_FROM_NAME = 'รพ.ร้องกวาง (ไม่ต้องตอบกลับ)';
function sendMail_(a, b, c, d) {
  let to, subject, body, opt = {};
  if (a && typeof a === 'object') {
    to = a.to; subject = a.subject || ''; body = a.body || '';
    ['cc', 'bcc', 'htmlBody', 'attachments', 'inlineImages', 'replyTo'].forEach(k => { if (a[k] !== undefined) opt[k] = a[k]; });
    if (!body && a.htmlBody) body = String(a.htmlBody).replace(/<br\s*\/?>|<\/(p|div|li|tr)>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/[ \t]+/g, ' ').trim();
  } else {
    to = a; subject = b || ''; body = c || '';
    Object.keys(d || {}).forEach(k => { opt[k] = d[k]; });
  }
  delete opt.noReply; delete opt.from;
  opt.name = MAIL_FROM_NAME;
  let aliases = [];
  try { aliases = GmailApp.getAliases(); } catch (e) { console.warn('อ่าน alias ไม่ได้ ' + e); }
  if (aliases.indexOf(MAIL_FROM) >= 0) opt.from = MAIL_FROM;
  else console.warn('บัญชีนี้ยังไม่มี Send mail as ' + MAIL_FROM + ' — ส่งจากบัญชีเดิม');
  GmailApp.sendEmail(to, subject, body, opt);
}
/** รันจาก editor 1 ครั้งหลังวางโค้ด: กดอนุญาตสิทธิ์ Gmail แล้วส่งเมลทดสอบถึงเจ้าของสคริปต์ */
function noreplyTest() {
  const me = Session.getEffectiveUser().getEmail();
  const ok = GmailApp.getAliases().indexOf(MAIL_FROM) >= 0;
  sendMail_(me, 'ทดสอบเมล noreply · RiskRound', 'ถ้าเมลนี้แสดงผู้ส่งเป็น ' + MAIL_FROM + ' แปลว่า RiskRound ส่งเมลในชื่อใหม่ได้แล้ว');
  Logger.log((ok ? 'ส่งในชื่อ ' + MAIL_FROM : 'ยังไม่มี Send mail as ' + MAIL_FROM + ' ส่งจากบัญชีเดิม') + ' ถึง ' + me);
}
