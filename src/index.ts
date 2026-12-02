import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { authenticate, cleanAuth, sessionCookie } from './auth';
import { getBranding, readBrandLogo } from './branding';
import { addDays, businessDate, importCalendar, localInstant } from './calendar';
import { AppError } from './db';
import { appTimezone, type Env } from './env';
import { LlmError } from './llm';
import { processInbound, receiveMail } from './mail/inbound';
import { runReminders } from './mail/reminders';
import { api } from './web/api';
import { pageLocale } from './web/locale';
import { accessDeniedPage, appPage, confirmPage, loginPage } from './web/pages';
import { workbenchPaths } from './web/routes';
import { runWeekly } from './weekly';

const app = new Hono<{ Bindings: Env }>();

app.use('*', async (c, next) => {
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  await next();
});
app.route('/api', api);
for (const path of ['/' as const, ...Object.values(workbenchPaths)]) {
  app.get(path, async c => {
    c.header('Cache-Control', 'no-store');
    const locale = pageLocale(c);
    const [identity, branding] = await Promise.all([authenticate(c.env, undefined, getCookie(c, sessionCookie)), getBranding(c.env)]);
    if (!identity) return c.html(loginPage(locale, branding));
    if (path === workbenchPaths.admin && !identity.actor.is_pm) return c.html(accessDeniedPage(locale, branding), 403);
    const view = path === '/' ? workbenchPaths.daily : path;
    return c.html(appPage(identity.actor, { view, search: new URL(c.req.url).searchParams, branding, appTimezone: appTimezone(c.env), replyDomain: c.env.REPORT_REPLY_DOMAIN }, locale));
  });
}
app.get('/confirm-inbound', async c => {
  c.header('Cache-Control', 'no-store');
  const locale = pageLocale(c);
  const token = c.req.query('token');
  if (!token || !/^[A-Za-z0-9_-]{20,180}$/.test(token)) {
    return c.text(locale.language === 'en' ? 'Email confirmation link not found.' : '找不到郵件確認連結。', 400);
  }
  const [identity, branding] = await Promise.all([authenticate(c.env, undefined, getCookie(c, sessionCookie)), getBranding(c.env)]);
  return c.html(identity ? confirmPage(token, locale, branding) : loginPage(locale, branding));
});
app.get('/company-logo', async c => {
  const logo = await readBrandLogo(c.env);
  if (!logo) return c.notFound();
  return new Response(logo.bytes, { headers: { 'Content-Type': logo.mime, 'Cache-Control': 'public, max-age=300' } });
});
for (const asset of ['/client.js', '/styles.css', '/llms.txt', '/SKILL.md']) {
  app.get(asset, c => c.env.ASSETS.fetch(c.req.raw));
}
app.notFound(c => c.json({ error: '找不到頁面。' }, 404));
app.onError((error, c) => {
  if (error instanceof AppError) {
    if (error.status === 503 && (!(error instanceof LlmError) || error.retryable)) c.header('Retry-After', '60');
    c.header('Cache-Control', 'no-store');
    return c.json({ error: error.message, code: error.code }, error.status as ContentfulStatusCode);
  }
  console.error('request_failed', { type: error.constructor.name });
  return c.json({ error: '服務暫時無法處理，請稍後再試。' }, 500);
});

async function scheduledMaintenance(env: Env, now: Date): Promise<void> {
  const timezone = appTimezone(env);
  const today = businessDate(timezone, now);
  const maintenanceStart = localInstant(today, '03:00', timezone).getTime();
  if (now.getTime() < maintenanceStart || now.getTime() >= maintenanceStart + 5 * 60_000) return;
  const year = Number(today.slice(0, 4));
  const upcoming = Number(addDays(today, 35).slice(0, 4));
  const results = await Promise.allSettled([
    cleanAuth(env, now), importCalendar(env, year), ...(upcoming === year ? [] : [importCalendar(env, upcoming)]),
  ]);
  if (results.some(result => result.status === 'rejected')) console.warn('maintenance_incomplete', { year, upcoming });
}

export default {
  fetch: app.fetch,
  async email(message: ForwardableEmailMessage, env: Env, ctx: ExecutionContext) {
    await receiveMail(message, env);
    ctx.waitUntil(processInbound(env).catch(() => console.error('inbound_processing_failed')));
  },
  async scheduled(controller: ScheduledController, env: Env) {
    const tasks = await Promise.allSettled([
      scheduledMaintenance(env, new Date(controller.scheduledTime)),
      processInbound(env),
      runWeekly(env),
      runReminders(env),
    ]);
    if (tasks.some(result => result.status === 'rejected')) console.warn('scheduled_work_incomplete');
  },
} satisfies ExportedHandler<Env>;
