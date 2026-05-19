/**
 * Supabase Client Singleton
 * Dipakai oleh semua modul untuk koneksi ke database cloud.
 */
import { createClient } from '@supabase/supabase-js';
import 'dotenv/config';

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_KEY;

if (!supabaseUrl || !supabaseKey) {
  throw new Error(
    '[FATAL] SUPABASE_URL atau SUPABASE_KEY belum diset di .env\n' +
    'Pastikan format: SUPABASE_URL=https://xxx.supabase.co (tanpa kutip)'
  );
}

export const supabase = createClient(supabaseUrl, supabaseKey, {
  auth: { persistSession: false },
  db: { schema: 'public' }
});
