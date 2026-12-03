export function runBatch(
  database: unknown,
  statements: ReadonlyArray<{ sql: string; params?: unknown[] }>,
): Array<{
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
}>;
