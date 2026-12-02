import type { Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';

export type Language = 'zh-Hant' | 'en';

export interface PageLocale {
  language: Language;
  alternate: Language;
  switchHref: string;
}

const languageCookie = 'report_language';

function isLanguage(value: string | undefined): value is Language {
  return value === 'en' || value === 'zh-Hant';
}

function preferredLanguage(header: string): Language {
  let language: Language = header.trim() ? 'en' : 'zh-Hant';
  let highestQuality = 0;
  for (const entry of header.split(',')) {
    const [tag, weight] = entry.trim().toLowerCase().split(/\s*;\s*/, 2);
    const preference = tag.split('-')[0];
    if (preference !== 'en' && preference !== 'zh') continue;
    const quality = weight === undefined ? 1 : /^q=(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(weight) ? Number(weight.slice(2)) : 0;
    if (quality > highestQuality) {
      language = preference === 'en' ? 'en' : 'zh-Hant';
      highestQuality = quality;
    }
  }
  return language;
}

export function pageLocale(c: Context): PageLocale {
  const url = new URL(c.req.url);
  const requested = c.req.query('lang');
  const saved = getCookie(c, languageCookie);
  const language = isLanguage(requested) ? requested : isLanguage(saved) ? saved : preferredLanguage(c.req.header('Accept-Language') ?? '');
  if (isLanguage(requested)) {
    setCookie(c, languageCookie, requested, {
      path: '/', maxAge: 60 * 60 * 24 * 365, httpOnly: true, sameSite: 'Lax', secure: url.protocol === 'https:',
    });
  }
  const alternate = language === 'en' ? 'zh-Hant' : 'en';
  url.searchParams.set('lang', alternate);
  return { language, alternate, switchHref: `${url.pathname}${url.search}` };
}
