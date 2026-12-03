import { cached, invalidateNamespace } from './cache';
import { AppError } from './db';
import type { Env } from './env';
import type { Branding } from './web/contracts';

type LogoMime = 'image/png' | 'image/jpeg' | 'image/webp';
interface BrandingRow {
  name: string;
  logo_version: string | null;
}

const maxLogoBytes = 96 * 1024;
const pngHeader = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const base64 = /^[A-Za-z0-9+/]+={0,2}(?![\s\S])/;

function publicBranding(row: BrandingRow | null): Branding {
  return {
    name: row?.name ?? 'GLsoft',
    logoUrl: row?.logo_version ? `/company-logo?v=${encodeURIComponent(row.logo_version)}` : null,
  };
}

export async function getBranding(env: Env): Promise<Branding> {
  return cached(env, 'branding', 'summary', 120_000, async () =>
    publicBranding(await env.DB.prepare('SELECT name, logo_version FROM company_branding WHERE id = 1').first<BrandingRow>()),
  );
}

function hasTag(bytes: Uint8Array, offset: number, tag: string): boolean {
  for (let i = 0; i < tag.length; i++) {
    if (bytes[offset + i] !== tag.charCodeAt(i)) return false;
  }
  return true;
}

function matchesImage(bytes: Uint8Array, mime: LogoMime): boolean {
  switch (mime) {
    case 'image/png':
      return bytes.length >= 45 && pngHeader.every((byte, index) => bytes[index] === byte) &&
        new DataView(bytes.buffer).getUint32(8) === 13 && hasTag(bytes, 12, 'IHDR') && hasTag(bytes, bytes.length - 8, 'IEND');
    case 'image/jpeg':
      return bytes.length >= 6 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff &&
        bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9;
    case 'image/webp': {
      if (bytes.length < 20 || !hasTag(bytes, 0, 'RIFF') || !hasTag(bytes, 8, 'WEBP')) return false;
      const view = new DataView(bytes.buffer);
      const chunkSize = view.getUint32(16, true);
      return view.getUint32(4, true) === bytes.length - 8 && chunkSize > 0 &&
        20 + chunkSize + (chunkSize % 2) <= bytes.length &&
        (hasTag(bytes, 12, 'VP8 ') || hasTag(bytes, 12, 'VP8L') || hasTag(bytes, 12, 'VP8X'));
    }
  }
}

function decodeLogo(mime: unknown, data: unknown): { mime: LogoMime; bytes: Uint8Array } {
  if (mime !== 'image/png' && mime !== 'image/jpeg' && mime !== 'image/webp') {
    throw new AppError(400, '公司標誌必須是 PNG、JPEG 或 WebP 圖片。');
  }
  if (typeof data !== 'string' || data.length > maxLogoBytes / 3 * 4 || data.length % 4 !== 0 || !base64.test(data)) {
    throw new AppError(400, '公司標誌必須使用標準 Base64 編碼，且不得超過 96 KiB。');
  }
  const decoded = atob(data);
  if (btoa(decoded) !== data) throw new AppError(400, '公司標誌的 Base64 編碼無效。');
  const bytes = Uint8Array.from(decoded, character => character.charCodeAt(0));
  if (!matchesImage(bytes, mime)) throw new AppError(400, '公司標誌內容與圖片格式不符。');
  return { mime, bytes };
}

export async function saveBranding(env: Env, input: Record<string, unknown>): Promise<Branding> {
  const rawName = input.name;
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  if (typeof rawName !== 'string' || !name || [...name].length > 80 || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(rawName)) {
    throw new AppError(400, '公司名稱須為 1 至 80 個字元，且不得包含控制字元。');
  }
  const logo = input.logo;
  if (logo === undefined) {
    const branding = publicBranding(await env.DB.prepare(`INSERT INTO company_branding(id, name) VALUES (1, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name RETURNING name, logo_version`).bind(name).first<BrandingRow>());
    invalidateNamespace(env, 'branding');
    return branding;
  }
  let mime: LogoMime | null = null;
  let data: string | null = null;
  let version: string | null = null;
  if (logo !== null) {
    if (typeof logo !== 'object' || Array.isArray(logo)) throw new AppError(400, '公司標誌資料格式無效。');
    const upload = logo as Record<string, unknown>;
    mime = decodeLogo(upload.mime, upload.data).mime;
    data = upload.data as string;
    version = crypto.randomUUID();
  }
  const branding = publicBranding(await env.DB.prepare(`INSERT INTO company_branding(id, name, logo_mime, logo_data, logo_version) VALUES (1, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET name = excluded.name, logo_mime = excluded.logo_mime,
      logo_data = excluded.logo_data, logo_version = excluded.logo_version RETURNING name, logo_version`)
    .bind(name, mime, data, version).first<BrandingRow>());
  invalidateNamespace(env, 'branding');
  return branding;
}

export async function readBrandLogo(env: Env): Promise<{ mime: LogoMime; bytes: Uint8Array } | null> {
  return cached(env, 'branding', 'logo', 300_000, async () => {
    const row = await env.DB.prepare('SELECT logo_mime, logo_data FROM company_branding WHERE id = 1 AND logo_data IS NOT NULL')
      .first<{ logo_mime: LogoMime; logo_data: string }>();
    return row ? decodeLogo(row.logo_mime, row.logo_data) : null;
  });
}
