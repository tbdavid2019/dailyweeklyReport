export interface RemoteDbConfig {
  url: string;
  token: string;
  timeoutMs?: number;
}

interface RemoteStatementPayload {
  sql: string;
  params: unknown[];
}

interface RemoteQueryOutcome {
  results: Record<string, unknown>[];
  meta: {
    changes: number;
    last_row_id: number;
    duration: number;
    changed_db: boolean;
    size_after: number;
    rows_read: number;
    rows_written: number;
  };
}

interface RemoteBatchResponse {
  ok: boolean;
  error?: string;
  results?: RemoteQueryOutcome[];
}

function endpointUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  const path = url.pathname.replace(/\/+$/, '');
  url.pathname = path.endsWith('/query') ? path : `${path}/query`;
  return url.toString();
}

async function executeRemote(
  config: RemoteDbConfig,
  statements: RemoteStatementPayload[],
): Promise<D1Result<Record<string, unknown>>[]> {
  const response = await fetch(endpointUrl(config.url), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ statements }),
    signal: AbortSignal.timeout(config.timeoutMs ?? 12_000),
  });

  const payload = await response.json().catch(() => null) as RemoteBatchResponse | null;
  if (!response.ok || !payload?.ok || !Array.isArray(payload.results)) {
    const message = payload?.error || `Remote SQLite HTTP ${response.status}`;
    throw new Error(`D1_ERROR: ${message}`);
  }

  return payload.results.map(item => ({
    results: item.results ?? [],
    success: true,
    meta: item.meta ?? {
      changes: 0,
      last_row_id: 0,
      duration: 0,
      changed_db: false,
      size_after: 0,
      rows_read: 0,
      rows_written: 0,
    },
  }));
}

class RemotePreparedStatement {
  readonly #config: RemoteDbConfig;
  readonly #sql: string;
  readonly #params: unknown[];

  constructor(config: RemoteDbConfig, sql: string, params: unknown[] = []) {
    this.#config = config;
    this.#sql = sql;
    this.#params = params;
  }

  get payload(): RemoteStatementPayload {
    return { sql: this.#sql, params: this.#params };
  }

  bind(...values: unknown[]): D1PreparedStatement {
    return new RemotePreparedStatement(this.#config, this.#sql, values) as unknown as D1PreparedStatement;
  }

  async first<T = unknown>(colName?: string): Promise<T | null> {
    const [result] = await executeRemote(this.#config, [this.payload]);
    const row = result.results[0];
    if (!row) return null;
    if (colName !== undefined) return (row[colName] ?? null) as T | null;
    return row as T;
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const [result] = await executeRemote(this.#config, [this.payload]);
    return result as unknown as D1Result<T>;
  }

  async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const [result] = await executeRemote(this.#config, [this.payload]);
    return result as unknown as D1Result<T>;
  }

  async raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[]> {
    const [result] = await executeRemote(this.#config, [this.payload]);
    const rows = result.results;
    if (!rows.length) return [];
    const columns = Object.keys(rows[0]);
    const mapped = rows.map(row => columns.map(column => row[column])) as unknown as T[];
    if (options?.columnNames) return [columns as unknown as T, ...mapped];
    return mapped;
  }
}

export function createRemoteD1(config: RemoteDbConfig): D1Database {
  const db = {
    prepare(query: string): D1PreparedStatement {
      return new RemotePreparedStatement(config, query) as unknown as D1PreparedStatement;
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      if (!statements.length) return [];
      const payloads = statements.map(statement => {
        if (statement instanceof RemotePreparedStatement) return statement.payload;
        throw new Error('Invalid statement passed to remote DB batch');
      });
      return await executeRemote(config, payloads) as unknown as D1Result<T>[];
    },
    async exec(query: string): Promise<D1ExecResult> {
      const statements = query
        .split(';')
        .map(part => part.trim())
        .filter(Boolean)
        .map(sql => ({ sql, params: [] }));
      if (!statements.length) return { count: 0, duration: 0 };
      const results = await executeRemote(config, statements);
      const duration = results.reduce((sum, item) => sum + (item.meta.duration ?? 0), 0);
      return { count: results.length, duration };
    },
    withSession(): D1DatabaseSession {
      return {
        prepare: db.prepare,
        batch: db.batch,
        getBookmark: () => null,
      } as unknown as D1DatabaseSession;
    },
    async dump(): Promise<ArrayBuffer> {
      throw new Error('dump() is not implemented for remote SQLite');
    },
  };
  return db as unknown as D1Database;
}
