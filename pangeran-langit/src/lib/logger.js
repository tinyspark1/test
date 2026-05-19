/**
 * Logger berbasis Pino - ringan & cepat
 * Output JSON agar mudah di-grep dan di-pipe ke file
 */
import pino from 'pino';
import 'dotenv/config';

export const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  transport: process.env.NODE_ENV !== 'production' 
    ? { target: 'pino-pretty', options: { colorize: true } }
    : undefined,
  base: {
    node: process.env.NODE_ID || 'unknown'
  }
});
