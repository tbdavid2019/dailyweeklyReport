import { invalidateAuthUser, invalidateNamespace } from './cache';
import { appTimezone, type Env } from './env';
import { AppError, emailAddress, integer, text } from './db';
import { addDays, businessDate, isDate } from './calendar';
import type { Actor } from './reports';

type Input = Record<string, unknown>;
const rosterFields = 'id,name,email,role,is_active,is_pm';
export function requirePm(actor: Actor): void {
  if (!actor.is_pm) throw new AppError(403, '此操作需要大 PM 權限。');
}

export async function listUsers(env: Env) {
  return (await env.DB.prepare(`SELECT ${rosterFields} FROM users ORDER BY name,id`).all()).results;
}

export async function setUser(env: Env, actor: Actor, input: Input, id?: number) {
  requirePm(actor);
  const name = text(input.name, '姓名', 120);
  const role = text(input.role ?? '', '職能', 60, true);
  const email = emailAddress(input.email);
  if (input.isActive !== undefined && typeof input.isActive !== 'boolean' || input.isPm !== undefined && typeof input.isPm !== 'boolean') {
    throw new AppError(400, '請提供正確的啟用與管理權限。');
  }
  try {
    if (id === undefined) {
      const created = await env.DB.prepare(`INSERT INTO users(name,email,role,is_active,is_pm) VALUES (?,?,?,?,?) RETURNING ${rosterFields}`)
        .bind(name, email, role, input.isActive === false ? 0 : 1, input.isPm === true ? 1 : 0).first();
      invalidateNamespace(env, 'matrix', 'weekly', 'reminders');
      return created;
    }
    const active = typeof input.isActive === 'boolean' ? Number(input.isActive) : null;
    const pm = typeof input.isPm === 'boolean' ? Number(input.isPm) : null;
    if (id === actor.id && (active === 0 || pm === 0)) throw new AppError(400, '請由另一位大 PM 變更你的管理權限。');
    const [updated] = await env.DB.batch([
      env.DB.prepare(`UPDATE users SET name = ?, email = ?, role = ?, is_active = COALESCE(?,is_active),
        is_pm = COALESCE(?,is_pm) WHERE id = ? AND
        ((COALESCE(?,is_active) = 1 AND COALESCE(?,is_pm) = 1) OR
          EXISTS (SELECT 1 FROM users WHERE is_pm = 1 AND is_active = 1 AND id <> ?))
        RETURNING ${rosterFields}`).bind(name, email, role, active, pm, id, active, pm, id),
      env.DB.prepare(`DELETE FROM sessions WHERE user_id = ? AND (email <> ? OR ? = 0)
        AND EXISTS (SELECT 1 FROM users WHERE id = ? AND email = ? AND is_active = COALESCE(?,is_active))`).bind(id, email, active, id, email, active),
      env.DB.prepare(`UPDATE api_tokens SET revoked_at = CURRENT_TIMESTAMP WHERE user_id = ? AND revoked_at IS NULL AND ? = 0
        AND EXISTS (SELECT 1 FROM users WHERE id = ? AND is_active = 0)`).bind(id, active, id),
    ]);
    if (!updated.results[0]) {
      const exists = await env.DB.prepare('SELECT 1 FROM users WHERE id = ?').bind(id).first();
      if (!exists) throw new AppError(404, '找不到人員。');
      throw new AppError(409, '至少需保留一位啟用中的大 PM。');
    }
    invalidateAuthUser(env, id);
    invalidateNamespace(env, 'matrix', 'weekly', 'reminders');
    return updated.results[0];
  } catch (error) {
    if (error instanceof Error && error.message.includes('UNIQUE constraint failed: users.email')) {
      throw new AppError(409, '此信箱已有人使用。');
    }
    throw error;
  }
}

export async function adminOverview(env: Env, actor: Actor) {
  requirePm(actor);
  const today = businessDate(appTimezone(env));
  const dates = Array.from({ length: 15 }, (_, i) => addDays(today, i - 7));
  const [users, units, teams, projects, memberships, leads, settings, notifications, calendar, days] = await env.DB.batch([
    env.DB.prepare(`SELECT ${rosterFields} FROM users ORDER BY name,id`),
    env.DB.prepare('SELECT id,name FROM org_units ORDER BY name'),
    env.DB.prepare('SELECT id,name,unit_id FROM teams ORDER BY name'),
    env.DB.prepare('SELECT id,name,escalation_email FROM projects ORDER BY name'),
    env.DB.prepare('SELECT id,user_id,team_id,project_id,effective_from,effective_to FROM team_memberships ORDER BY effective_from DESC,id'),
    env.DB.prepare('SELECT id,user_id,team_id,effective_from,effective_to FROM team_leads ORDER BY effective_from DESC,id'),
    env.DB.prepare('SELECT * FROM report_settings WHERE id = 1'),
    env.DB.prepare(`SELECT id,recipient,report_date,stage,status,last_error FROM notifications
      WHERE status IN ('unknown','failed','skipped','retry') ORDER BY id DESC LIMIT 100`),
    env.DB.prepare('SELECT year,MAX(imported_at) AS imported_at FROM calendar_imports GROUP BY year ORDER BY year DESC'),
    env.DB.prepare('SELECT date FROM calendar_days WHERE date BETWEEN ? AND ?').bind(dates[0], dates.at(-1)),
  ]);
  const known = new Set((days.results as { date: string }[]).map(row => row.date));
  return {
    users: users.results, units: units.results, teams: teams.results, projects: projects.results,
    memberships: memberships.results, leads: leads.results, settings: settings.results[0],
    notifications: notifications.results, calendar: calendar.results, missingCalendarDates: dates.filter(date => !known.has(date)),
  };
}

export async function setOrg(env: Env, actor: Actor, kind: 'unit' | 'team' | 'project', input: Input, id?: number) {
  requirePm(actor);
  const name = text(input.name, '名稱', 120);
  let statement: D1PreparedStatement;
  if (kind === 'unit') {
    statement = env.DB.prepare('INSERT INTO org_units(name) VALUES (?) RETURNING id,name').bind(name);
  } else if (kind === 'team') {
    statement = env.DB.prepare('INSERT INTO teams(name,unit_id) VALUES (?,?) RETURNING id,name,unit_id')
      .bind(name, integer(input.unitId, '單位'));
  } else {
    const hasEscalationEmail = Object.hasOwn(input, 'escalationEmail');
    const escalationEmail = input.escalationEmail ? emailAddress(input.escalationEmail) : null;
    statement = id === undefined
      ? env.DB.prepare('INSERT INTO projects(name,escalation_email) VALUES (?,?) RETURNING id,name,escalation_email').bind(name, escalationEmail)
      : env.DB.prepare(`UPDATE projects SET name = ?, escalation_email = CASE WHEN ? THEN ? ELSE escalation_email END
        WHERE id = ? RETURNING id,name,escalation_email`).bind(name, Number(hasEscalationEmail), escalationEmail, id);
  }
  try {
    const row = await statement.first();
    if (!row) throw new AppError(404, '找不到專案。');
    invalidateNamespace(env, 'matrix', 'weekly', 'reminders');
    return row;
  } catch (error) {
    if (error instanceof Error && /constraint failed/i.test(error.message)) throw new AppError(409, '名稱重複或指定的單位不存在。');
    throw error;
  }
}

export async function setAssignment(env: Env, actor: Actor, input: Input, lead: boolean) {
  requirePm(actor);
  const userId = integer(input.userId, '人員');
  const teamId = integer(input.teamId, '小組');
  const date = input.effectiveFrom;
  if (!isDate(date)) throw new AppError(400, '請輸入有效生效日期。');
  const table = lead ? 'team_leads' : 'team_memberships';
  const field = lead ? 'team_id' : 'user_id';
  const key = lead ? teamId : userId;
  const projectId = lead ? undefined : integer(input.projectId, '專案');
  const existing = await (lead
    ? env.DB.prepare(`SELECT id, user_id, team_id, NULL AS project_id, effective_from FROM team_leads
        WHERE team_id = ? AND effective_from <= ? AND (effective_to IS NULL OR effective_to > ?)
        ORDER BY effective_from DESC LIMIT 1`).bind(teamId, date, date)
    : env.DB.prepare(`SELECT id, user_id, team_id, project_id, effective_from FROM team_memberships
        WHERE user_id = ? AND effective_from <= ? AND (effective_to IS NULL OR effective_to > ?)
        ORDER BY effective_from DESC LIMIT 1`).bind(userId, date, date)
  ).first<{ id: number; user_id: number; team_id: number; project_id: number | null; effective_from: string }>();
  if (existing && (lead ? existing.user_id === userId : existing.team_id === teamId && existing.project_id === projectId)) {
    return { id: existing.id, unchanged: true };
  }
  const next = `(SELECT MIN(effective_from) FROM ${table} WHERE ${field} = ? AND effective_from > ?)`;
  const insert = lead
    ? env.DB.prepare(`INSERT INTO team_leads(team_id,user_id,effective_from,effective_to,changed_by)
      VALUES (?,?,?,${next},?) RETURNING id`).bind(teamId, userId, date, key, date, actor.id)
    : env.DB.prepare(`INSERT INTO team_memberships(user_id,team_id,project_id,effective_from,effective_to,changed_by)
      VALUES (?,?,?,?,${next},?) RETURNING id`).bind(userId, teamId, projectId!, date, key, date, actor.id);
  try {
    const [, added] = await env.DB.batch([
      env.DB.prepare(`UPDATE ${table} SET effective_to = ?, changed_by = ?, changed_at = CURRENT_TIMESTAMP
        WHERE ${field} = ? AND effective_from < ? AND (effective_to IS NULL OR effective_to > ?)`)
        .bind(date, actor.id, key, date, date),
      insert,
    ]);
    invalidateNamespace(env, 'matrix', 'weekly', 'reminders');
    return added.results[0];
  } catch (error) {
    if (error instanceof Error && /constraint failed|_overlap/i.test(error.message)) {
      throw new AppError(409, '同日已有指派，或指定的人員、小組及專案不存在。');
    }
    throw error;
  }
}

export async function saveNotificationSettings(env: Env, actor: Actor, input: Input) {
  requirePm(actor);
  const enabled = input.enabled_from || null;
  if (enabled !== null && !isDate(enabled)) throw new AppError(400, '催繳開始日期格式錯誤。');
  const times = ['first_time', 'second_time', 'lead_time', 'escalation_time'].map(field => {
    const value = input[field];
    if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new AppError(400, '請輸入有效的通知時間。');
    return value;
  });
  if (times[1] >= times[2]) throw new AppError(400, '組長通知時間應晚於二催。');
  const email = input.escalation_email ? emailAddress(input.escalation_email) : null;
  const updated = await env.DB.prepare(`UPDATE report_settings SET enabled_from = ?,first_time = ?,second_time = ?,lead_time = ?,
    escalation_time = ?,escalation_email = ?,updated_by = ?,updated_at = CURRENT_TIMESTAMP WHERE id = 1 RETURNING *`)
    .bind(enabled, ...times, email, actor.id).first();
  invalidateNamespace(env, 'settings', 'matrix', 'reminders');
  return updated;
}
