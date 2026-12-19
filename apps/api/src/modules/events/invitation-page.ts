import { escapeHtml as esc } from '../../common/utils/html.util';

export type InvitationView = {
  hostName: string;
  message: string | null;
  type: string;
  startTime: Date;
  durationHours: number;
  cancelled: boolean;
  branchName: string;
  location: string;
  latitude: number | null;
  longitude: number | null;
};

const TYPES: Record<string, [string, string]> = {
  birthday: ['حفل عيد ميلاد', '🎂'],
  graduation: ['حفل تخرج', '🎓'],
  family: ['مناسبة عائلية', '🏡'],
};

const fmt = (d: Date, o: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('ar-SA-u-ca-gregory', {
    timeZone: 'Asia/Riyadh',
    ...o,
  }).format(d);

export function invitationPage(v: InvitationView | null): string {
  const [label, emoji] = TYPES[v?.type ?? ''] ?? ['مناسبة خاصة', '🎉'];
  const title = v ? `دعوة: ${label} ${v.hostName}` : 'الرابط غير صالح';
  let body = '<h1>الرابط غير صالح</h1>';
  let summary = '';
  if (v) {
    const start = new Date(v.startTime);
    const end = new Date(start.getTime() + v.durationHours * 3600_000);
    const time: Intl.DateTimeFormatOptions = {
      hour: 'numeric',
      minute: '2-digit',
    };
    const day = fmt(start, { dateStyle: 'full' });
    const hours = `${fmt(start, time)} - ${fmt(end, time)}`;
    summary = `${day}، ${hours}، ${v.branchName}`;
    const place =
      v.latitude != null && v.longitude != null
        ? `${v.latitude},${v.longitude}`
        : `${v.branchName} ${v.location}`;
    const map = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`;
    body = `<div class="seal">${emoji}</div>
      <p class="muted">أنتم مدعوون إلى</p>
      <h1>${label}</h1>
      <h2>${esc(v.hostName)}</h2>
      ${v.message ? `<p class="msg">${esc(v.message)}</p>` : ''}
      ${
        v.cancelled
          ? '<p class="state">تم إلغاء هذه المناسبة.</p>'
          : `<dl>
        <dt>📅 التاريخ</dt><dd>${esc(day)}</dd>
        <dt>⏰ الوقت</dt><dd>${esc(hours)}</dd>
        <dt>📍 المكان</dt><dd>${esc(v.branchName)}<br /><small>${esc(v.location)}</small></dd>
      </dl>
      <a href="${esc(map)}" rel="noreferrer">افتح الموقع على الخريطة</a>`
      }`;
  }
  return `<!doctype html>
<html lang="ar" dir="rtl">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex" />
    <title>${esc(title)}</title>
    <meta property="og:title" content="${esc(title)}" />
    <meta property="og:description" content="${esc(summary)}" />
    <style>
      body { font-family: system-ui, sans-serif; margin: 0; min-height: 100vh; display: grid; place-items: center; background: #fff6ec; color: #2b1a0e; }
      main { background: #fff; border: 2px solid #ffe3c7; border-radius: 28px; overflow: hidden; width: min(92vw, 400px); margin: 20px 0; text-align: center; padding: 28px 24px; box-sizing: border-box; border-top: 10px solid #e10000; overflow-wrap: anywhere; }
      .seal { font-size: 56px; }
      h1 { margin: 4px 0; font-size: 28px; color: #c40000; }
      h2 { margin: 4px 0 12px; font-size: 24px; }
      .muted, small { color: #7a5a3a; }
      .msg { white-space: pre-line; line-height: 1.7; }
      .state { color: #b91c1c; font-weight: 700; }
      dl { background: #fff6ec; border-radius: 18px; padding: 16px; margin: 18px 0; }
      dt { font-weight: 700; color: #7a5a3a; font-size: 14px; }
      dd { margin: 4px 0 14px; font-weight: 700; }
      dd:last-child { margin-bottom: 0; }
      a { display: block; padding: 15px; border-radius: 14px; background: #c40000; color: #fff; text-decoration: none; font-weight: 700; }
    </style>
  </head>
  <body><main>${body}</main></body>
</html>`;
}
