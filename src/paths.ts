import path from 'node:path';

export const uploadDir = process.env.UPLOAD_DIR || path.join(process.cwd(), 'data', 'uploads');
export const certDir = process.env.CERT_DIR || path.join(process.cwd(), 'data', 'certs');
export const publicDir = path.join(process.cwd(), 'public');
