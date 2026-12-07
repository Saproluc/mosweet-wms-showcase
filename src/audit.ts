import { pool } from './db.js';

export async function recordAudit(input: {
  userId: number | null;
  userName: string;
  action: string;
  detail?: string;
  targetType?: string | null;
  targetId?: string | number | null;
}): Promise<void> {
  await pool.query(
    `INSERT INTO audit_log (user_id, user_name, action, target_type, target_id, detail)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      input.userId,
      input.userName.slice(0, 80),
      input.action.slice(0, 80),
      input.targetType ?? null,
      input.targetId == null ? null : String(input.targetId).slice(0, 40),
      (input.detail || '').slice(0, 500),
    ],
  );
}
