import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

const isPlaceholder = (value: string | undefined) =>
  !value || /TU-PROYECTO|TU_CLAVE|PLACEHOLDER/i.test(value);

export const isSupabaseConfigured = Boolean(url && anonKey)
  && !isPlaceholder(url)
  && !isPlaceholder(anonKey);
export const supabase = isSupabaseConfigured
  ? createClient(url!, anonKey!)
  : null;
