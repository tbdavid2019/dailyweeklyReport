export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  APP_TIMEZONE?: string;
  APP_BASE_URL?: string;
  SMTP_HOST?: string;
  SMTP_PORT?: string;
  SMTP_FROM?: string;
  SMTP_USER?: string;
  SMTP_PASS?: string;
  REPORT_REPLY_DOMAIN?: string;
  COMPANY_MAIL_DOMAIN?: string;
  TRUST_COMPANY_MAILBOX_AUTH?: string;
  LLM_BASE_URL?: string;
  LLM_API_KEY?: string;
  LLM_MODEL?: string;
  LLM_TIMEOUT_MS?: string;
  LLM_FALLBACK_BASE_URL?: string;
  LLM_FALLBACK_API_KEY?: string;
  LLM_FALLBACK_MODEL?: string;
  JIRA_BASE_URL?: string;
  JIRA_SHARED_EMAIL?: string;
  JIRA_SHARED_API_TOKEN?: string;
  JIRA_CREDENTIAL_KEY?: string;
  AUTH_SECRET?: string;
  CALENDAR_DATASET_ID?: string;
  CALENDAR_CSV_URL?: string;
  REMINDERS_ENABLED?: string;
  REMOTE_DB_URL?: string;
  REMOTE_DB_TOKEN?: string;
}

export function appTimezone(env: Env): string {
  return env.APP_TIMEZONE || 'Asia/Taipei';
}
