-- =======================================================================
-- EXPORTAR EL ESQUEMA REAL DE LA BASE DE DATOS
-- Pega esto en Supabase > SQL Editor (proyecto de los EVENTOS) y ejecútalo.
-- Devuelve UNA celda con todo el esquema (tablas, índices, políticas, funciones,
-- disparadores). Copia el contenido de esa celda y guárdalo como supabase_schema_real.sql
-- en el repositorio: así queda documentado lo que hoy solo existe en Supabase.
-- Es solo lectura: no modifica nada.
-- =======================================================================
WITH
t AS (
  SELECT c.relname AS tabla,
         'CREATE TABLE IF NOT EXISTS public.' || quote_ident(c.relname) || E' (\n' ||
         string_agg('  ' || quote_ident(a.attname) || ' ' || format_type(a.atttypid, a.atttypmod)
                    || CASE WHEN a.attnotnull THEN ' NOT NULL' ELSE '' END
                    || coalesce(' DEFAULT ' || pg_get_expr(d.adbin, d.adrelid), ''),
                    E',\n' ORDER BY a.attnum) || E'\n);' AS ddl,
         c.relrowsecurity AS rls
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
   WHERE c.relkind = 'r'
   GROUP BY c.relname, c.relrowsecurity
),
parts AS (
  SELECT 10 AS ord, tabla AS k, ddl AS s FROM t
  UNION ALL
  SELECT 11, tabla, 'ALTER TABLE public.' || quote_ident(tabla) || ' ENABLE ROW LEVEL SECURITY;' FROM t WHERE rls
  UNION ALL
  SELECT 20, c.conrelid::regclass::text || c.conname,
         'ALTER TABLE ' || c.conrelid::regclass || ' ADD CONSTRAINT ' || quote_ident(c.conname) || ' ' || pg_get_constraintdef(c.oid) || ';'
    FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
   WHERE n.nspname = 'public'
  UNION ALL
  SELECT 30, indexname, indexdef || ';' FROM pg_indexes
   WHERE schemaname = 'public' AND indexname NOT IN (SELECT conname FROM pg_constraint)
  UNION ALL
  SELECT 40, p.proname || p.oid::text, pg_get_functiondef(p.oid) || ';'
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.prokind = 'f'
  UNION ALL
  SELECT 50, tgname, pg_get_triggerdef(tg.oid) || ';'
    FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND NOT tg.tgisinternal
  UNION ALL
  SELECT 60, policyname,
         'CREATE POLICY ' || quote_ident(policyname) || ' ON public.' || quote_ident(tablename) ||
         ' AS ' || permissive || ' FOR ' || cmd || ' TO ' || array_to_string(roles, ', ') ||
         coalesce(E'\n  USING (' || qual || ')', '') || coalesce(E'\n  WITH CHECK (' || with_check || ')', '') || ';'
    FROM pg_policies WHERE schemaname = 'public'
  UNION ALL
  SELECT 70, policyname,
         'CREATE POLICY ' || quote_ident(policyname) || ' ON storage.objects AS ' || permissive || ' FOR ' || cmd ||
         ' TO ' || array_to_string(roles, ', ') ||
         coalesce(E'\n  USING (' || qual || ')', '') || coalesce(E'\n  WITH CHECK (' || with_check || ')', '') || ';'
    FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
)
SELECT '-- Esquema exportado el ' || to_char(now(), 'YYYY-MM-DD HH24:MI') || E'\n\n' ||
       string_agg(s, E'\n\n' ORDER BY ord, k) AS esquema_completo
  FROM parts;
