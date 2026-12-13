export interface AuditRow {
  id: number;
  user_id: string;
  action: string;
  detail: string;
  ip_hash: string | null;
  created_at: number;
}

export interface AuditDTO {
  id: number;
  action: string;
  detail: string;
  createdAt: number;
}

/** Records a security-relevant account event. Never throws: auditing must not break the action itself. */
export async function audit(db: D1Database, userId: string, action: string, detail = '', ipHash: string | null = null): Promise<void> {
  try {
    await db
      .prepare('INSERT INTO audit_log (user_id, action, detail, ip_hash, created_at) VALUES (?1, ?2, ?3, ?4, ?5)')
      .bind(userId, action, detail.slice(0, 300), ipHash, Date.now())
      .run();
  } catch (err) {
    console.error('audit_write_failed', { action, error: err instanceof Error ? err.message : String(err) });
  }
}

export async function listAudit(db: D1Database, userId: string, limit = 100): Promise<AuditDTO[]> {
  const { results } = await db
    .prepare('SELECT * FROM audit_log WHERE user_id = ?1 ORDER BY created_at DESC, id DESC LIMIT ?2')
    .bind(userId, limit)
    .all<AuditRow>();
  return results.map((r) => ({ id: r.id, action: r.action, detail: r.detail, createdAt: r.created_at }));
}
