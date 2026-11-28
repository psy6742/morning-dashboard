/**
 * 📅 구글 캘린더(.ics) → 오늘 일정 중계 (Cloudflare Worker)  ·  v1.1 (2026-11-28)
 * ─────────────────────────────────────────────────────────────────────────────
 * 구글 캘린더의 **비공개 iCal 주소(.ics)** 를 최대 **두 개** 받아, 그날 하루 일정만 골라
 * **하나의 시간순 목록**으로 돌려줍니다. 브라우저에서 calendar.google.com을 직접 부를 수 없고(CORS·인증),
 * .ics 안에는 지난 몇 달~몇 년 치 일정이 전부 들어 있어 그대로는 쓸 수 없어서 만든 중계용입니다.
 *
 * ■ v1.1: 캘린더 2개
 *   · GCAL_ICS_URL    → 캘린더 1 (필수)
 *   · GCAL_ICS_URL_2  → 캘린더 2 (선택 — 비어 있으면 1번만으로 그대로 동작)
 *   두 주소를 **병렬로** 받아 일정을 합치고, 종일 일정 먼저·그다음 시작 시각 오름차순으로 정렬해
 *   한 목록으로 돌려줍니다(대시보드는 캘린더 구분 없이 그대로 띄웁니다).
 *   두 캘린더에 **똑같은 일정**(제목·시각·장소가 같음)이 있으면 한 번만 보여 줍니다(1번 캘린더 우선).
 *   한쪽이 실패해도 다른 쪽 일정은 그대로 돌려주고, 응답의 calendars 에 어느 쪽이 왜 실패했는지 담습니다.
 *
 * ■ 준비 ①: 구글 캘린더 비공개 .ics 주소 (캘린더마다 하나씩)
 *   calendar.google.com → ⚙️ 설정 → 왼쪽 '내 캘린더 설정'에서 캘린더 선택 →
 *   아래로 내려 '캘린더 통합' → **'iCal 형식의 비공개 주소'** 를 복사
 *   (예: https://calendar.google.com/calendar/ical/xxxx%40group.calendar.google.com/private-abc123/basic.ics)
 *   · 이 주소는 비밀번호와 같습니다. 남에게 보내지 말고 이 Worker 변수에만 넣어 주세요.
 *   · '비공개 주소 재설정'을 누르면 주소가 바뀌므로, 바뀌면 Worker 변수도 새 주소로 고쳐 주세요.
 *
 * ■ 준비 ②: 이 파일을 Cloudflare Worker로 배포
 *   1) dash.cloudflare.com → Workers & Pages → 만들기 → Worker
 *   2) 이름을 정하고(예: morning-gcal) 편집기에 이 파일 내용을 전부 붙여 넣고 배포
 *   3) Worker → 설정 → 변수 및 보안 비밀 → 추가
 *        이름: GCAL_ICS_URL    값: 1번 캘린더 .ics 주소   (보안 비밀(Secret) 권장)
 *        이름: GCAL_ICS_URL_2  값: 2번 캘린더 .ics 주소   (보안 비밀(Secret) 권장 · 2번을 쓸 때만)
 *   4) https://<이름>.<계정>.workers.dev/health 를 열어 calendars 의 cal1·cal2 상태 확인
 *   5) 등원 대시보드 ⚙️ 설정 → ⏰ 시간·휴일 → 📅 구글 캘린더 연동 에
 *      https://<이름>.<계정>.workers.dev 를 넣고 [연결 확인 / 지금 불러오기]
 *
 * ■ 응답
 *   GET /health[?date=YYYY-MM-DD]      (각 캘린더를 실제로 한 번 받아 봄 · 120초 캐시)
 *     { ok: true, configured: true|false, allOk: true|false, date: "2026-11-28",
 *       calendars: { cal1: { label, configured, ok, count, error? },
 *                    cal2: { label, configured, ok, count, error? } } }
 *   GET /  또는  GET /today?date=YYYY-MM-DD   (date를 비우면 한국 시간 오늘)
 *     { ok: true, date: "2026-11-27", partial?: true,
 *       events: [ { title: "유치원 소풍", time: "", allDay: true,  location: "어린이대공원", cal: "cal1" },
 *                 { title: "치과",        time: "15:30", allDay: false, location: "○○치과", cal: "cal2" } ],
 *       calendars: { cal1: { label, configured, ok, count, error? }, cal2: { … } } }
 *     · 종일 일정이 먼저, 그다음 시간 일정이 이른 시각부터. time은 종일 일정이면 "".
 *     · cal 은 그 일정이 온 캘린더(1번 cal1 · 2번 cal2) — 화면 표시에는 쓰지 않아도 됩니다.
 *     · 둘 다 설정이 없으면 { ok: false, error: 'not_configured', events: [], calendars } (HTTP 200).
 *     · 둘 다 읽지 못하면 { ok: false, error: <첫 실패 사유>, events: [], calendars } (HTTP 502).
 *     · 한쪽만 실패하면 ok: true · partial: true 로 **성공한 쪽 일정만** 담고 calendars 에 실패 사유.
 *   모든 응답에 CORS 헤더가 붙습니다(GET·OPTIONS).
 *
 * ■ 읽는 규칙 (RFC 5545)
 *   · 줄 이어 붙이기(unfolding: CRLF + 공백/탭), SUMMARY·DESCRIPTION·LOCATION·STATUS 값의
 *     이스케이프(\, \; \n \\) 복원
 *   · DTSTART/DTEND: VALUE=DATE(종일 YYYYMMDD) · ...Z(UTC → 한국 시간 +9시간) ·
 *     TZID=Asia/Seoul 또는 시간대 없는 로컬 시각(YYYYMMDDTHHMMSS)
 *   · 여러 날에 걸친 일정: 시작일 ≤ 그날 ≤ 끝일 (DTEND는 그 시각 '전'까지이므로 종일 일정은 하루 당김)
 *   · 반복(RRULE): DAILY · WEEKLY(+BYDAY) · MONTHLY · YEARLY, INTERVAL · UNTIL · COUNT,
 *     EXDATE로 뺀 날은 표시하지 않음, RECURRENCE-ID로 고친 회차는 원래 자리를 지우고 고친 날에 표시
 *   · STATUS:CANCELLED(취소된 일정)는 표시하지 않음
 *   · 알람(VALARM) 안의 SUMMARY 등은 일정 내용이 아니므로 건너뜀
 */
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};

const MIN_MS = 60000;
const DAY_MS = 86400000;
const KST_MIN = 540;          /* 한국 시간 = UTC+9 (분) */
const MAX_EVENTS = 200;       /* 하루에 이보다 많은 일정은 잘라 낸다(응답 크기 보호) */

/* TZID별 UTC 오프셋(분) — 여기 없는 시간대는 한국 시간으로 본다(대시보드는 한국에서만 씀) */
const TZ_OFFSET = {
  UTC: 0, 'ETC/UTC': 0, GMT: 0, Z: 0,
  'ASIA/SEOUL': KST_MIN, 'ASIA/TOKYO': KST_MIN, 'ASIA/PYONGYANG': KST_MIN,
};

const BYDAY = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

/* ───────────────────────── 응답 도우미 ───────────────────────── */
function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      ...CORS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

/* ───────────────────────── 날짜 도우미 (전부 'YYYY-MM-DD' 키로 계산) ───────────────────────── */
const pad2 = (n) => String(n).padStart(2, '0');

function kstToday() {
  return new Date(Date.now() + KST_MIN * MIN_MS).toISOString().slice(0, 10);
}

function validDateKey(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

function dayIdx(key) {
  const [y, m, d] = key.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
}
function keyOfDayIdx(idx) {
  return new Date(idx * DAY_MS).toISOString().slice(0, 10);
}
function addDaysKey(key, n) {
  return keyOfDayIdx(dayIdx(key) + n);
}
function diffDays(a, b) {
  return dayIdx(b) - dayIdx(a);
}
function dowOf(key) {
  return new Date(dayIdx(key) * DAY_MS).getUTCDay();
}
function daysInMonth(y, m1) {
  return new Date(Date.UTC(y, m1, 0)).getUTCDate();
}
function fmtHM(min) {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  return pad2(Math.floor(m / 60)) + ':' + pad2(m % 60);
}

/* ───────────────────────── .ics 글자 풀기 ───────────────────────── */
/* 줄 이어 붙이기: \r\n·\r·\n 로 나눈 뒤, 다음 줄이 공백/탭으로 시작하면 앞 줄에 붙인다 */
function unfold(text) {
  return String(text)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n[ \t]/g, '');
}

/* 같은 일을 **글자로 풀기 전 바이트에서** 한다 — 구글 .ics는 75바이트마다 줄을 접는데,
   한글은 한 글자가 3바이트라 접는 자리에서 글자가 둘로 갈린다. 글자로 푼 뒤에는 이미 깨진 글자라
   되살 수 없으므로, 줄바꿈+공백을 바이트 단계에서 지워 원래 바이트를 다시 붙인 다음 UTF-8로 읽는다. */
function unfoldBytes(bytes) {
  const out = new Uint8Array(bytes.length);
  let o = 0, i = 0;
  while (i < bytes.length) {
    const b = bytes[i];
    if (b === 0x0d || b === 0x0a) {
      let j = i;
      if (bytes[j] === 0x0d) j++;
      if (bytes[j] === 0x0a) j++;
      if (bytes[j] === 0x20 || bytes[j] === 0x09) { i = j + 1; continue; }   /* 접힌 줄 — 지운다 */
      out[o++] = 0x0a; i = j; continue;                                     /* 보통 줄바꿈은 남긴다 */
    }
    out[o++] = b; i++;
  }
  return out.subarray(0, o);
}

/* SUMMARY·LOCATION·DESCRIPTION 값의 이스케이프 복원: \, \; \n(N) \\ */
function unescapeText(v) {
  const s = String(v == null ? '' : v);
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch !== '\\') { out += ch; continue; }
    const nx = s[i + 1];
    if (nx === undefined) break;
    if (nx === 'n' || nx === 'N') out += '\n';
    else if (nx === ',' || nx === ';' || nx === '\\') out += nx;
    else out += nx;                 /* 모르는 이스케이프는 글자만 남긴다 */
    i++;
  }
  return out;
}

/* 한 줄 → { name, params, value }  (값 안의 콜론은 그대로, 따옴표 안의 콜론·세미콜론은 구분자로 보지 않음) */
function parseLine(line) {
  let inQ = false;
  let cut = -1;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') inQ = !inQ;
    else if (c === ':' && !inQ) { cut = i; break; }
  }
  if (cut < 0) return null;
  const head = line.slice(0, cut);
  const value = line.slice(cut + 1);

  /* 머리 부분(이름;파라미터=값;…)을 따옴표를 지키며 세미콜론으로 나눈다 */
  const segs = [];
  let buf = '';
  inQ = false;
  for (let i = 0; i < head.length; i++) {
    const c = head[i];
    if (c === '"') { inQ = !inQ; buf += c; continue; }
    if (c === ';' && !inQ) { segs.push(buf); buf = ''; continue; }
    buf += c;
  }
  segs.push(buf);

  const name = String(segs[0] || '').trim().toUpperCase();
  const params = {};
  for (let k = 1; k < segs.length; k++) {
    const s = segs[k];
    if (!s) continue;
    const eq = s.indexOf('=');
    if (eq < 0) { params[s.trim().toUpperCase()] = true; continue; }
    const pn = s.slice(0, eq).trim().toUpperCase();
    let pv = s.slice(eq + 1).trim();
    if (pv.length >= 2 && pv[0] === '"' && pv[pv.length - 1] === '"') pv = pv.slice(1, -1);
    params[pn] = pv;
  }
  return { name, params, value };
}

/* ───────────────────────── 날짜·시각 값 읽기 ───────────────────────── */
/* 결과: { allDay, date:'YYYY-MM-DD', min:0..1439, ms:절대시각 } — 한국 시간 벽시계 기준 */
function parseDateTime(prop) {
  if (!prop) return null;
  const v = String(prop.value == null ? '' : prop.value).trim();
  const valueType = String(prop.params && prop.params.VALUE || '').toUpperCase();

  const dateOnly = v.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (valueType === 'DATE' || (dateOnly && valueType !== 'DATE-TIME')) {
    if (!dateOnly) return null;
    const key = dateOnly[1] + '-' + dateOnly[2] + '-' + dateOnly[3];
    if (!validDateKey(key)) return null;
    return { allDay: true, date: key, min: 0, ms: dayIdx(key) * DAY_MS };
  }

  let m = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/);
  if (!m) {
    const m2 = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(Z)?$/);
    if (!m2) return null;
    m = [m2[0], m2[1], m2[2], m2[3], m2[4], m2[5], '00', m2[6]];
  }
  const y = +m[1], mo = +m[2], d = +m[3], h = +m[4], mi = +m[5], sec = +m[6];
  const isUTC = !!m[7];
  const tzid = String(prop.params && prop.params.TZID || '').trim().toUpperCase();
  let off = KST_MIN;                                   /* 시간대 표기가 없으면 한국 시간으로 본다 */
  if (isUTC) off = 0;
  else if (tzid) off = Object.prototype.hasOwnProperty.call(TZ_OFFSET, tzid) ? TZ_OFFSET[tzid] : KST_MIN;

  const ms = Date.UTC(y, mo - 1, d, h, mi, sec, 0) - off * MIN_MS;   /* 절대 시각 */
  const kst = new Date(ms + KST_MIN * MIN_MS);                       /* 한국 시간 벽시계 */
  const key = kst.getUTCFullYear() + '-' + pad2(kst.getUTCMonth() + 1) + '-' + pad2(kst.getUTCDate());
  if (!validDateKey(key)) return null;
  return { allDay: false, date: key, min: kst.getUTCHours() * 60 + kst.getUTCMinutes(), ms };
}

/* DURATION (예: PT1H30M · P2D) → 분 */
function parseDurationMin(v) {
  const s = String(v || '').trim().toUpperCase();
  const m = s.match(/^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!m) return 0;
  const [w, d, h, mi, se] = [+m[1] || 0, +m[2] || 0, +m[3] || 0, +m[4] || 0, +m[5] || 0];
  return w * 7 * 1440 + d * 1440 + h * 60 + mi + Math.round(se / 60);
}

/* ───────────────────────── RRULE 읽기 ───────────────────────── */
function parseRRule(v) {
  const out = { freq: '', interval: 1, count: 0, untilDate: '', byday: [], bymonthday: [], bymonth: [] };
  String(v || '').split(';').forEach((part) => {
    const eq = part.indexOf('=');
    if (eq < 0) return;
    const k = part.slice(0, eq).trim().toUpperCase();
    const val = part.slice(eq + 1).trim();
    if (k === 'FREQ') out.freq = val.toUpperCase();
    else if (k === 'INTERVAL') out.interval = Math.max(1, Math.min(1000, parseInt(val, 10) || 1));
    else if (k === 'COUNT') out.count = Math.max(0, Math.min(10000, parseInt(val, 10) || 0));
    else if (k === 'UNTIL') {
      const t = parseDateTime({ value: val, params: {} });
      if (t) out.untilDate = t.date;
    } else if (k === 'BYDAY') {
      val.split(',').forEach((d) => {
        const code = d.trim().toUpperCase().replace(/^[+-]?\d+/, '');   /* '2TH' → 'TH' */
        if (Object.prototype.hasOwnProperty.call(BYDAY, code)) out.byday.push(BYDAY[code]);
      });
    } else if (k === 'BYMONTHDAY') {
      val.split(',').forEach((d) => {
        const n = parseInt(d, 10);
        if (isFinite(n) && n !== 0 && Math.abs(n) <= 31) out.bymonthday.push(n);
      });
    } else if (k === 'BYMONTH') {
      val.split(',').forEach((d) => {
        const n = parseInt(d, 10);
        if (isFinite(n) && n >= 1 && n <= 12) out.bymonth.push(n);
      });
    }
  });
  if (!out.freq) return null;
  if (['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].indexOf(out.freq) < 0) {
    /* HOURLY·MINUTELY 같은 규칙은 하루 단위 대시보드에 쓸 일이 없어 '매일'로 다룬다 */
    out.freq = 'DAILY';
  }
  return out;
}

/* ───────────────────────── VEVENT 하나 → 계산용 일정 ───────────────────────── */
function buildEvent(props) {
  const first = (n) => props.find((p) => p.name === n) || null;
  const dtstart = first('DTSTART');
  if (!dtstart) return null;
  const st = parseDateTime(dtstart);
  if (!st) return null;

  const endProp = first('DTEND');
  const en = endProp ? parseDateTime(endProp) : null;
  const durProp = first('DURATION');
  const status = first('STATUS') ? unescapeText(first('STATUS').value).trim().toUpperCase() : '';
  const summary = first('SUMMARY') ? unescapeText(first('SUMMARY').value).trim() : '';
  const location = first('LOCATION') ? unescapeText(first('LOCATION').value).trim() : '';
  const description = first('DESCRIPTION') ? unescapeText(first('DESCRIPTION').value).trim() : '';
  const uid = first('UID') ? unescapeText(first('UID').value).trim() : '';

  const ridProp = first('RECURRENCE-ID');
  const rid = ridProp ? parseDateTime(ridProp) : null;

  const rruleProp = first('RRULE');
  const rrule = rruleProp ? parseRRule(rruleProp.value) : null;

  const exdates = [];
  props.forEach((p) => {
    if (p.name !== 'EXDATE') return;
    String(p.value).split(',').forEach((part) => {
      const t = parseDateTime({ value: part, params: p.params });
      if (t) exdates.push(t);
    });
  });

  const ev = {
    uid, status,
    title: summary.replace(/\s+/g, ' ').trim(),
    location: location.replace(/\s+/g, ' ').trim(),
    description,
    allDay: st.allDay,
    startDate: st.date,
    startMin: st.allDay ? 0 : st.min,
    spanDays: 0,
    durationMin: 0,
    rrule,
    exdates,
    overrideOf: rid ? (rid.date + (rid.allDay ? '' : 'T' + fmtHM(rid.min))) : '',
    overrideDate: rid ? rid.date : '',
    overrideMin: rid ? rid.min : 0,
    overrideAllDay: rid ? rid.allDay : false,
  };

  if (st.allDay) {
    let last = st.date;
    if (en && en.allDay) last = addDaysKey(en.date, -1);              /* DTEND는 그날 0시 '전'까지 */
    else if (en) last = en.min > 0 ? en.date : addDaysKey(en.date, -1);
    if (last < st.date) last = st.date;
    ev.endDate = last;
    ev.spanDays = diffDays(st.date, last);
  } else {
    let endMs;
    if (en) endMs = en.ms;
    else if (durProp) endMs = st.ms + parseDurationMin(durProp.value) * MIN_MS;
    else endMs = st.ms + MIN_MS;                                      /* 끝 시각이 없으면 1분짜리 점 일정 */
    ev.durationMin = Math.max(1, Math.round((endMs - st.ms) / MIN_MS));
    ev.spanDays = Math.min(400, Math.ceil(ev.durationMin / 1440) + 1);
  }
  return ev;
}

/* ───────────────────────── 반복 규칙 판정 ───────────────────────── */
/* 그 날짜에 '시작하는' 회차인가 (시작일 이후 · UNTIL 이내 · INTERVAL/BYDAY/BYMONTHDAY 일치) */
function startsOn(ev, key) {
  const r = ev.rrule;
  if (!r) return key === ev.startDate;
  if (key < ev.startDate) return false;
  if (r.untilDate && key > r.untilDate) return false;

  const [yS, mS, dS] = ev.startDate.split('-').map(Number);
  const [yK, mK, dK] = key.split('-').map(Number);
  const diff = diffDays(ev.startDate, key);

  switch (r.freq) {
    case 'DAILY':
      return diff % r.interval === 0;
    case 'WEEKLY': {
      const byday = r.byday.length ? r.byday : [dowOf(ev.startDate)];
      if (byday.indexOf(dowOf(key)) < 0) return false;
      const wS = dayIdx(ev.startDate) - dowOf(ev.startDate);
      const wK = dayIdx(key) - dowOf(key);
      return Math.round((wK - wS) / 7) % r.interval === 0;
    }
    case 'MONTHLY': {
      const months = (yK - yS) * 12 + (mK - mS);
      if (months < 0 || months % r.interval !== 0) return false;
      const last = daysInMonth(yK, mK);
      if (r.bymonthday.length) {
        return r.bymonthday.some((v) => (v > 0 ? dK === Math.min(v, last) : dK === last + 1 + v));
      }
      return dK === Math.min(dS, last);
    }
    case 'YEARLY': {
      const years = yK - yS;
      if (years < 0 || years % r.interval !== 0) return false;
      if (r.bymonth.length) { if (r.bymonth.indexOf(mK) < 0) return false; }
      else if (mK !== mS) return false;
      const last = daysInMonth(yK, mK);
      if (r.bymonthday.length) {
        return r.bymonthday.some((v) => (v > 0 ? dK === Math.min(v, last) : dK === last + 1 + v));
      }
      return dK === Math.min(dS, last);
    }
  }
  return false;
}

/* 시작일부터 key까지의 회차 수 — RRULE COUNT 제한을 볼 때 쓴다 */
function countUpTo(ev, key) {
  const r = ev.rrule;
  if (!r || !r.count) return 0;
  if (key < ev.startDate) return 0;
  const startIdx = dayIdx(ev.startDate);
  const keyIdx = dayIdx(key);
  const [yS, mS, dS] = ev.startDate.split('-').map(Number);
  const [yK, mK, dK] = key.split('-').map(Number);
  let n = 0;

  switch (r.freq) {
    case 'DAILY':
      return Math.floor(diffDays(ev.startDate, key) / r.interval) + 1;
    case 'WEEKLY': {
      const byday = r.byday.length ? r.byday : [dowOf(ev.startDate)];
      const wS = startIdx - dowOf(ev.startDate);
      const wK = keyIdx - dowOf(key);
      const weeks = Math.round((wK - wS) / 7);
      for (let w = 0; w * r.interval <= weeks && w < 6000; w++) {
        const base = wS + w * r.interval * 7;
        byday.forEach((wd) => {
          const idx = base + wd;
          if (idx >= startIdx && idx <= keyIdx) n++;
        });
      }
      return n;
    }
    case 'MONTHLY': {
      let y = yS, m = mS, guard = 0;
      while ((y < yK || (y === yK && m <= mK)) && guard++ < 4000) {
        if (((y - yS) * 12 + (m - mS)) % r.interval === 0) {
          const last = daysInMonth(y, m);
          if (r.bymonthday.length) {
            r.bymonthday.forEach((v) => {
              const day = v > 0 ? Math.min(v, last) : last + 1 + v;
              if (day >= 1 && day <= last && (y < yK || (y === yK && (m < mK || (m === mK && day <= dK))))) n++;
            });
          } else if (y < yK || (y === yK && m < mK) || Math.min(dS, last) <= dK) {
            n++;
          }
        }
        m++;
        if (m > 12) { m = 1; y++; }
      }
      return n;
    }
    case 'YEARLY': {
      for (let y = yS; y <= yK && y - yS < 4000; y++) {
        if ((y - yS) % r.interval !== 0) continue;
        const months = r.bymonth.length ? r.bymonth : [mS];
        months.forEach((m) => {
          if (y === yK && m > mK) return;
          const last = daysInMonth(y, m);
          const day = r.bymonthday.length
            ? (r.bymonthday[0] > 0 ? Math.min(r.bymonthday[0], last) : last + 1 + r.bymonthday[0])
            : Math.min(dS, last);
          if (day < 1 || day > last) return;
          if (y < yK || m < mK || day <= dK) n++;
        });
      }
      return n;
    }
  }
  return n;
}

/* EXDATE로 뺀 회차인가 (종일 일정은 날짜만, 시간 일정은 시작 시각까지 같아야 뺀다) */
function isExcluded(ev, key) {
  const hm = ev.allDay ? '' : fmtHM(ev.startMin);
  return ev.exdates.some((x) => {
    if (x.date !== key) return false;
    if (x.allDay || ev.allDay) return true;
    return fmtHM(x.min) === hm;
  });
}

/* 그 회차가 target 날짜에 걸치는가 */
function spanCovers(ev, startKey, targetKey) {
  if (ev.allDay) {
    const s = dayIdx(startKey);
    const e = s + ev.spanDays;
    const t = dayIdx(targetKey);
    return t >= s && t <= e;
  }
  const dayStart = dayIdx(targetKey) * 1440;
  const a = dayIdx(startKey) * 1440 + ev.startMin;
  const b = a + Math.max(1, ev.durationMin);
  return a < dayStart + 1440 && b > dayStart;
}

/* 일정 하나가 그 날 보여야 하는가 */
function coversDate(ev, targetKey) {
  if (!ev.rrule) return spanCovers(ev, ev.startDate, targetKey) && !isExcluded(ev, ev.startDate);
  const back = Math.min(400, Math.max(0, ev.spanDays));
  for (let k = 0; k <= back; k++) {
    const d = addDaysKey(targetKey, -k);
    if (d < ev.startDate) break;
    if (!startsOn(ev, d)) continue;
    if (isExcluded(ev, d)) continue;
    if (ev.rrule.count && countUpTo(ev, d) > ev.rrule.count) continue;
    if (spanCovers(ev, d, targetKey)) return true;
  }
  return false;
}

/* ───────────────────────── .ics → 일정 목록 ───────────────────────── */
function parseICS(text) {
  const lines = unfold(text).split('\n');
  const blocks = [];
  let cur = null;
  let inAlarm = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw) continue;
    const p = parseLine(raw);
    if (!p) continue;

    if (p.name === 'BEGIN') {
      const comp = String(p.value).trim().toUpperCase();
      if (comp === 'VEVENT') { cur = { props: [] }; continue; }
      if (cur && comp === 'VALARM') { inAlarm++; continue; }
      continue;
    }
    if (p.name === 'END') {
      const comp = String(p.value).trim().toUpperCase();
      if (comp === 'VEVENT') { if (cur) blocks.push(cur); cur = null; continue; }
      if (cur && comp === 'VALARM') { inAlarm = Math.max(0, inAlarm - 1); continue; }
      continue;
    }
    if (!cur || inAlarm > 0) continue;     /* 알람 안의 SUMMARY·DESCRIPTION은 일정 내용이 아니다 */
    cur.props.push(p);
  }

  const events = blocks.map((b) => buildEvent(b.props)).filter(Boolean);

  /* RECURRENCE-ID(고친 회차): 원래 자리는 마스터의 EXDATE로 지우고, 고친 일정은 단일 일정으로 둔다 */
  const masters = {};
  events.forEach((e) => {
    if (e.uid && !e.overrideOf && e.rrule) {
      if (!masters[e.uid]) masters[e.uid] = [];
      masters[e.uid].push(e);
    }
  });
  events.forEach((e) => {
    if (!e.overrideOf || !e.uid) return;
    (masters[e.uid] || []).forEach((m) => {
      m.exdates.push({ allDay: e.overrideAllDay, date: e.overrideDate, min: e.overrideMin });
    });
    e.rrule = null;      /* 고친 한 회차는 반복하지 않는다 */
  });

  return events.filter((e) => e.status !== 'CANCELLED');   /* 취소된 일정은 빼되, 위의 EXDATE 처리는 그대로 */
}

/* 그 날 일정만 골라 정렬한다 — 종일 먼저, 그다음 이른 시각 순 */
function eventsOnDate(events, dateKey) {
  const out = [];
  for (let i = 0; i < events.length && out.length < MAX_EVENTS; i++) {
    const ev = events[i];
    if (!coversDate(ev, dateKey)) continue;
    out.push({
      title: ev.title,
      time: ev.allDay ? '' : fmtHM(ev.startMin),
      allDay: ev.allDay,
      location: ev.location,
    });
  }
  out.sort((a, b) => {
    const at = a.allDay ? -1 : (+a.time.slice(0, 2)) * 60 + (+a.time.slice(3, 5));
    const bt = b.allDay ? -1 : (+b.time.slice(0, 2)) * 60 + (+b.time.slice(3, 5));
    if (at !== bt) return at - bt;
    return String(a.title || '').localeCompare(String(b.title || ''), 'ko');
  });
  return out;
}

/* ───────────────────────── 캘린더 소스 (1번 · 2번) ───────────────────────── */
/* 환경 변수 두 개를 같은 모양으로 다룬다 — 2번(GCAL_ICS_URL_2)은 비어 있어도 된다(하위 호환) */
const SOURCES = [
  { key: 'cal1', env: 'GCAL_ICS_URL',   label: '캘린더 1' },
  { key: 'cal2', env: 'GCAL_ICS_URL_2', label: '캘린더 2' },
];

/* 변수 값 다듬기: 앞뒤 따옴표·공백 제거, webcal:// → https:// */
function cleanIcsUrl(v) {
  let s = String(v == null ? '' : v).trim();
  if (s.length >= 2) {
    const a = s[0], b = s[s.length - 1];
    if ((a === '"' && b === '"') || (a === "'" && b === "'")) s = s.slice(1, -1).trim();
  }
  if (/^webcal:\/\//i.test(s)) s = 'https://' + s.replace(/^webcal:\/\//i, '');
  return s;
}

function sourceList(env) {
  return SOURCES.map((s) => ({ key: s.key, label: s.label, url: cleanIcsUrl(env && env[s.env]) }));
}

function emptyStatus(srcs) {
  const out = {};
  srcs.forEach((s) => { out[s.key] = { label: s.label, configured: !!s.url, ok: false, count: 0 }; });
  return out;
}

/* 한 캘린더: .ics 받기 → 그날 일정만. 실패해도 던지지 않고 { ok:false, error } 로 돌려준다
   (한쪽이 죽어도 다른 쪽 일정은 보여 주기 위해서) */
async function loadSource(src, dateKey) {
  let res;
  try {
    res = await fetch(src.url, {
      headers: { 'User-Agent': 'morning-dashboard-gcal/1.1 (+https://psy6742.github.io/morning-dashboard/)' },
      cf: { cacheTtl: 120, cacheEverything: true },
    });
  } catch (e) {
    return { ok: false, error: 'upstream_fetch_failed' };
  }
  if (!res || !res.ok) {
    return { ok: false, error: 'upstream_http_' + (res ? res.status : '0') };
  }

  let text = '';
  try {
    const buf = await res.arrayBuffer();
    text = new TextDecoder('utf-8').decode(unfoldBytes(new Uint8Array(buf)));
  } catch (e) {
    return { ok: false, error: 'upstream_read_failed' };
  }
  if (text.indexOf('BEGIN:VCALENDAR') < 0) return { ok: false, error: 'not_ics' };

  try {
    return { ok: true, events: eventsOnDate(parseICS(text), dateKey) };
  } catch (e) {
    return { ok: false, error: 'parse_failed' };
  }
}

/* 일정 목록 정렬 — 종일 먼저, 그다음 이른 시각 순(같은 시각이면 제목 가나다순) */
function sortByTime(list) {
  list.sort((a, b) => {
    const at = a.allDay ? -1 : (+a.time.slice(0, 2)) * 60 + (+a.time.slice(3, 5));
    const bt = b.allDay ? -1 : (+b.time.slice(0, 2)) * 60 + (+b.time.slice(3, 5));
    if (at !== bt) return at - bt;
    return String(a.title || '').localeCompare(String(b.title || ''), 'ko');
  });
  return list;
}

/* 두 캘린더를 병렬로 받아 하나의 시간순 목록으로 — 어느 캘린더 것인지는 cal 로만 남긴다 */
async function collectEvents(dateKey, env) {
  const srcs = sourceList(env);
  const calendars = emptyStatus(srcs);
  const active = srcs.filter((s) => s.url);

  if (!active.length) {
    return { ok: false, error: 'not_configured', configured: 0, events: [], calendars };
  }

  const results = await Promise.all(active.map((s) => loadSource(s, dateKey)));

  const seen = {};
  const events = [];
  let okCount = 0;

  active.forEach((s, i) => {
    const r = results[i];
    const st = calendars[s.key];
    if (!r || !r.ok) {
      st.ok = false;
      st.error = (r && r.error) || 'upstream_fetch_failed';
      return;
    }
    okCount++;
    st.ok = true;
    st.count = r.events.length;
    r.events.forEach((ev) => {
      if (events.length >= MAX_EVENTS) return;
      const k = (ev.allDay ? 'A' : 'T' + ev.time) + '|' + ev.title + '|' + (ev.location || '');
      if (seen[k]) return;                    /* 두 캘린더에 똑같이 있는 일정은 한 번만 */
      seen[k] = true;
      events.push({ title: ev.title, time: ev.time, allDay: ev.allDay, location: ev.location, cal: s.key });
    });
  });

  sortByTime(events);

  const out = { ok: okCount > 0, events, calendars };
  if (active.length - okCount > 0) out.partial = true;          /* 한쪽만 실패 */
  if (!okCount) {                                              /* 둘 다 실패 — 첫 사유를 error 에 */
    const first = active.map((s) => calendars[s.key].error).filter(Boolean)[0];
    out.error = first || 'upstream_fetch_failed';
  }
  return out;
}

/* ───────────────────────── Worker 본체 ───────────────────────── */
function dateParam(url) {
  const q = url.searchParams.get('date');
  return validDateKey(String(q || '').trim()) ? String(q).trim() : kstToday();
}

async function handleToday(url, env) {
  const date = dateParam(url);
  const r = await collectEvents(date, env);

  if (!r.ok && r.error === 'not_configured') {
    return json({ ok: false, date, error: 'not_configured', events: [], calendars: r.calendars,
      hint: 'Worker 설정의 변수 GCAL_ICS_URL (두 번째 캘린더는 GCAL_ICS_URL_2) 에 구글 캘린더 비공개 .ics 주소를 넣어 주세요.' });
  }
  if (!r.ok) {
    return json({ ok: false, date, error: r.error, events: [], calendars: r.calendars }, 502);
  }
  const body = { ok: true, date, events: r.events, calendars: r.calendars };
  if (r.partial) body.partial = true;
  return json(body);
}

/* /health — 각 캘린더를 실제로 한 번 받아 오늘 일정 수까지 알려 준다(설정 화면에서 1·2번 따로 확인) */
async function handleHealth(url, env) {
  const date = dateParam(url);
  const srcs = sourceList(env);
  const calendars = emptyStatus(srcs);
  const active = srcs.filter((s) => s.url);

  if (!active.length) {
    return json({ ok: true, configured: false, allOk: false, date, calendars });
  }

  const results = await Promise.all(active.map((s) => loadSource(s, date)));
  let okCount = 0;
  active.forEach((s, i) => {
    const r = results[i];
    const st = calendars[s.key];
    if (r && r.ok) { st.ok = true; st.count = r.events.length; okCount++; }
    else st.error = (r && r.error) || 'upstream_fetch_failed';
  });

  return json({ ok: true, configured: true, allOk: okCount === active.length,
    sourcesOk: okCount, sourcesConfigured: active.length, date, calendars });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();

    if (method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (method !== 'GET') return json({ ok: false, error: 'method_not_allowed' }, 405);

    let path = url.pathname || '/';
    path = path.replace(/\/+$/, '') || '/';

    if (path === '/health') {
      return handleHealth(url, env);
    }
    if (path === '/' || path === '/today') {
      return handleToday(url, env);
    }
    return json({ ok: false, error: 'not_found' }, 404);
  },
};

/* 테스트용: .ics 파서·반복 판정을 직접 부를 수 있게 내보낸다(Worker 동작에는 영향 없음) */
export { parseICS, eventsOnDate, parseDateTime, parseRRule, startsOn, coversDate, unfoldBytes,
  collectEvents, sourceList, cleanIcsUrl, sortByTime };
