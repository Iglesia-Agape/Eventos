-- =======================================================================
-- EVENTOS ÁGAPE - QR DINÁMICOS
-- =======================================================================
-- Códigos QR permanentes cuyo destino se puede cambiar desde el panel.
--
-- Cómo se usa:
--   1. Supabase (el proyecto de EVENTOS) > SQL Editor > New query > pega este
--      archivo > Run.
--   2. Es seguro correrlo varias veces y también sirve para actualizar si ya
--      habías corrido una versión anterior (no borra datos).
--   3. Requiere que ya exista el esquema de eventos (supabase_schema.sql):
--      usa is_admin(), events, event_accepts_registrations() y event_has_capacity().
--
-- Cómo funciona:
--   El QR impreso apunta SIEMPRE a  q.html?c=CODIGO  (tu dominio).
--   Esa página le pregunta a Supabase "¿qué hago con CODIGO?" (qr_resolve) y:
--     - modo "url":         redirige a un enlace fijo que tú eliges.
--     - modo "next_event":  redirige a la inscripción del evento abierto más próximo.
--     - modo "event_list":  muestra la lista de eventos abiertos para que la persona elija
--                           (si solo hay uno, va directo a ese).
--     - si no hay evento abierto, o el QR está apagado: muestra un mensaje de respaldo.
--   Los cambios programados (qr_schedules) se aplican solos a su hora.
--   Cada cambio queda en el historial (qr_history).
--
-- "Evento abierto" = acepta inscripciones (interruptor, fecha límite y cierre
-- automático), tiene cupo y no terminó hace más de 12 horas desde su inicio.
--
-- Seguridad:
--   - Las tablas solo las puede leer y modificar el administrador (is_admin()).
--   - El público NO lee tablas: solo puede llamar a qr_resolve(codigo).
--   - Los destinos deben empezar con http:// o https:// (nada de javascript:).
-- =======================================================================

-- 1. TABLA PRINCIPAL ---------------------------------------------------

CREATE TABLE IF NOT EXISTS public.qr_links (
  code             TEXT PRIMARY KEY
                     CHECK (code ~ '^[a-z0-9][a-z0-9_-]{1,39}$'),        -- parte final del enlace: bienvenida, ofrendas...
  name             TEXT NOT NULL
                     CHECK (char_length(name) BETWEEN 1 AND 80),         -- nombre para reconocerlo en el panel
  destination_url  TEXT,                                                 -- solo se usa en modo 'url'
  active           BOOLEAN NOT NULL DEFAULT true,                        -- apagado = muestra el mensaje de respaldo
  scans            INTEGER NOT NULL DEFAULT 0,
  last_scan_at     TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Columnas nuevas (si venías de la versión anterior)
ALTER TABLE public.qr_links ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'url';
ALTER TABLE public.qr_links ADD COLUMN IF NOT EXISTS fallback_message TEXT;   -- texto cuando no hay evento abierto / QR apagado
ALTER TABLE public.qr_links ADD COLUMN IF NOT EXISTS fallback_url TEXT;       -- botón "ir al sitio" de ese mensaje (opcional)
ALTER TABLE public.qr_links ALTER COLUMN destination_url DROP NOT NULL;

-- Reglas (se recrean para que el archivo se pueda correr varias veces)
ALTER TABLE public.qr_links DROP CONSTRAINT IF EXISTS qr_links_destination_url_check;   -- nombre de la versión anterior
ALTER TABLE public.qr_links DROP CONSTRAINT IF EXISTS qr_links_mode_check;
ALTER TABLE public.qr_links DROP CONSTRAINT IF EXISTS qr_links_dest_check;
ALTER TABLE public.qr_links DROP CONSTRAINT IF EXISTS qr_links_fallback_check;
ALTER TABLE public.qr_links ADD CONSTRAINT qr_links_mode_check
  CHECK (mode IN ('url', 'next_event', 'event_list'));
ALTER TABLE public.qr_links ADD CONSTRAINT qr_links_dest_check
  CHECK ((destination_url IS NULL OR (destination_url ~* '^https?://' AND char_length(destination_url) <= 2000))
         AND (mode <> 'url' OR destination_url IS NOT NULL));
ALTER TABLE public.qr_links ADD CONSTRAINT qr_links_fallback_check
  CHECK ((fallback_message IS NULL OR char_length(fallback_message) <= 300)
         AND (fallback_url IS NULL OR (fallback_url ~* '^https?://' AND char_length(fallback_url) <= 2000)));

ALTER TABLE public.qr_links ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS qr_links_select_admin ON public.qr_links;
CREATE POLICY qr_links_select_admin ON public.qr_links
  FOR SELECT TO authenticated USING (is_admin());
DROP POLICY IF EXISTS qr_links_insert_admin ON public.qr_links;
CREATE POLICY qr_links_insert_admin ON public.qr_links
  FOR INSERT TO authenticated WITH CHECK (is_admin());
DROP POLICY IF EXISTS qr_links_update_admin ON public.qr_links;
CREATE POLICY qr_links_update_admin ON public.qr_links
  FOR UPDATE TO authenticated USING (is_admin()) WITH CHECK (is_admin());
DROP POLICY IF EXISTS qr_links_delete_admin ON public.qr_links;
CREATE POLICY qr_links_delete_admin ON public.qr_links
  FOR DELETE TO authenticated USING (is_admin());

-- 2. CAMBIOS PROGRAMADOS -----------------------------------------------
-- "A tal fecha y hora, este QR pasa a llevar a ..." Se aplican solos (ver qr_apply_schedules).

CREATE TABLE IF NOT EXISTS public.qr_schedules (
  id               BIGSERIAL PRIMARY KEY,
  qr_code          TEXT NOT NULL REFERENCES public.qr_links(code) ON DELETE CASCADE ON UPDATE CASCADE,
  run_at           TIMESTAMPTZ NOT NULL,
  mode             TEXT NOT NULL CHECK (mode IN ('url', 'next_event', 'event_list')),
  destination_url  TEXT,
  applied_at       TIMESTAMPTZ,                                           -- NULL = pendiente
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (destination_url IS NULL OR (destination_url ~* '^https?://' AND char_length(destination_url) <= 2000)),
  CHECK (mode <> 'url' OR destination_url IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_qr_schedules_pending ON public.qr_schedules (qr_code, run_at) WHERE applied_at IS NULL;

ALTER TABLE public.qr_schedules ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS qr_schedules_select_admin ON public.qr_schedules;
CREATE POLICY qr_schedules_select_admin ON public.qr_schedules
  FOR SELECT TO authenticated USING (is_admin());
DROP POLICY IF EXISTS qr_schedules_insert_admin ON public.qr_schedules;
CREATE POLICY qr_schedules_insert_admin ON public.qr_schedules
  FOR INSERT TO authenticated WITH CHECK (is_admin());
DROP POLICY IF EXISTS qr_schedules_delete_admin ON public.qr_schedules;
CREATE POLICY qr_schedules_delete_admin ON public.qr_schedules
  FOR DELETE TO authenticated USING (is_admin());

-- 3. HISTORIAL DE CAMBIOS ----------------------------------------------
-- Se llena solo (trigger). No tiene FK a propósito: el historial de un QR eliminado se conserva.

CREATE TABLE IF NOT EXISTS public.qr_history (
  id          BIGSERIAL PRIMARY KEY,
  qr_code     TEXT NOT NULL,
  qr_name     TEXT,
  action      TEXT NOT NULL,                  -- creado | editado | eliminado
  detail      TEXT,
  changed_by  TEXT,                           -- correo del administrador, o "cambio programado"
  changed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_qr_history_code ON public.qr_history (qr_code, changed_at DESC);

ALTER TABLE public.qr_history ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS qr_history_select_admin ON public.qr_history;
CREATE POLICY qr_history_select_admin ON public.qr_history
  FOR SELECT TO authenticated USING (is_admin());
-- Sin políticas de escritura: solo el trigger (SECURITY DEFINER) puede insertar.

CREATE OR REPLACE FUNCTION public.qr_links_log()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_who    text := coalesce(nullif(current_setting('app.qr_actor', true), ''), auth.jwt() ->> 'email', 'sistema');
  v_modes  jsonb := '{"url":"enlace fijo","next_event":"próximo evento abierto","event_list":"lista de eventos abiertos"}';
  v_parts  text[] := ARRAY[]::text[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.qr_history (qr_code, qr_name, action, detail, changed_by)
    VALUES (NEW.code, NEW.name, 'creado',
            'Lleva a: ' || (v_modes ->> NEW.mode) || coalesce(' (' || NEW.destination_url || ')', ''), v_who);
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    INSERT INTO public.qr_history (qr_code, qr_name, action, detail, changed_by)
    VALUES (OLD.code, OLD.name, 'eliminado', NULL, v_who);
    RETURN OLD;
  END IF;

  -- UPDATE: los escaneos (scans / last_scan_at) no cuentan como cambio
  IF NEW.name             IS NOT DISTINCT FROM OLD.name
     AND NEW.mode         IS NOT DISTINCT FROM OLD.mode
     AND NEW.destination_url IS NOT DISTINCT FROM OLD.destination_url
     AND NEW.active       IS NOT DISTINCT FROM OLD.active
     AND NEW.fallback_message IS NOT DISTINCT FROM OLD.fallback_message
     AND NEW.fallback_url IS NOT DISTINCT FROM OLD.fallback_url THEN
    RETURN NEW;
  END IF;

  IF NEW.name IS DISTINCT FROM OLD.name THEN
    v_parts := array_append(v_parts, 'Nombre: ' || OLD.name || ' → ' || NEW.name);
  END IF;
  IF NEW.mode IS DISTINCT FROM OLD.mode THEN
    v_parts := array_append(v_parts, 'Lleva a: ' || (v_modes ->> OLD.mode) || ' → ' || (v_modes ->> NEW.mode));
  END IF;
  IF NEW.destination_url IS DISTINCT FROM OLD.destination_url THEN
    v_parts := array_append(v_parts, 'Enlace: ' || coalesce(OLD.destination_url, '(ninguno)') || ' → ' || coalesce(NEW.destination_url, '(ninguno)'));
  END IF;
  IF NEW.active IS DISTINCT FROM OLD.active THEN
    v_parts := array_append(v_parts, (CASE WHEN NEW.active THEN 'QR activado' ELSE 'QR apagado' END));
  END IF;
  IF NEW.fallback_message IS DISTINCT FROM OLD.fallback_message OR NEW.fallback_url IS DISTINCT FROM OLD.fallback_url THEN
    v_parts := array_append(v_parts, 'Mensaje de respaldo cambiado');
  END IF;

  INSERT INTO public.qr_history (qr_code, qr_name, action, detail, changed_by)
  VALUES (NEW.code, NEW.name, 'editado', array_to_string(v_parts, ' · '), v_who);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.qr_links_log() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_qr_links_log ON public.qr_links;
CREATE TRIGGER trg_qr_links_log
  AFTER INSERT OR UPDATE OR DELETE ON public.qr_links
  FOR EACH ROW EXECUTE FUNCTION public.qr_links_log();

-- 4. FUNCIONES ---------------------------------------------------------

-- Inicio de un evento (la fecha se guarda como texto 'AAAA-MM-DDTHH:MM' en hora de Honduras).
-- Si el texto no tiene ese formato o no es una fecha válida, devuelve NULL (no rompe nada).
CREATE OR REPLACE FUNCTION public.qr_event_start(p_date text)
RETURNS timestamptz LANGUAGE plpgsql STABLE AS $$
BEGIN
  IF p_date ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}' THEN
    RETURN (substring(p_date from '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}')::timestamp AT TIME ZONE 'America/Tegucigalpa');
  END IF;
  RETURN NULL;
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.qr_event_start(text) FROM PUBLIC;

-- Aplica los cambios programados que ya vencieron (de un QR, o de todos si p_code es NULL).
-- Es interna: no la puede llamar el público.
CREATE OR REPLACE FUNCTION public.qr_apply_schedules(p_code text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  s record;
BEGIN
  FOR s IN
    SELECT id, qr_code, mode, destination_url
      FROM public.qr_schedules
     WHERE applied_at IS NULL
       AND run_at <= now()
       AND (p_code IS NULL OR qr_code = p_code)
     ORDER BY run_at, id
       FOR UPDATE SKIP LOCKED
  LOOP
    PERFORM set_config('app.qr_actor', 'cambio programado', true);
    UPDATE public.qr_links
       SET mode = s.mode,
           destination_url = CASE WHEN s.mode = 'url' THEN s.destination_url ELSE NULL END,
           updated_at = now()
     WHERE code = s.qr_code;
    UPDATE public.qr_schedules SET applied_at = now() WHERE id = s.id;
  END LOOP;
  PERFORM set_config('app.qr_actor', '', true);
END;
$$;
REVOKE ALL ON FUNCTION public.qr_apply_schedules(text) FROM PUBLIC;

-- Para el panel: aplica lo vencido antes de mostrar la lista (solo administradores).
CREATE OR REPLACE FUNCTION public.qr_panel_sync()
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'No autorizado';
  END IF;
  PERFORM public.qr_apply_schedules(NULL);
END;
$$;
REVOKE ALL ON FUNCTION public.qr_panel_sync() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.qr_panel_sync() TO authenticated;

-- Función pública que usa q.html. Devuelve un JSON con lo que hay que hacer:
--   {"type":"redirect","url":"https://..."}          ir a un enlace
--   {"type":"event","event_id":"evt-..."}            ir a la inscripción de ese evento
--   {"type":"list","events":[{id,title,date}, ...]}  mostrar la lista de eventos abiertos
--   {"type":"fallback","message":..., "url":...}     no hay evento abierto, o el QR está apagado
--   {"type":"missing"}                                ese código no existe
-- Cuenta el escaneo solo si el QR está activo.
DROP FUNCTION IF EXISTS public.qr_resolve(text);
CREATE OR REPLACE FUNCTION public.qr_resolve(p_code text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_code    text := lower(coalesce(p_code, ''));
  v_q       public.qr_links%ROWTYPE;
  v_events  jsonb;
  v_count   integer;
  v_fb      jsonb;
BEGIN
  PERFORM public.qr_apply_schedules(v_code);

  SELECT * INTO v_q FROM public.qr_links WHERE code = v_code;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('type', 'missing');
  END IF;

  v_fb := jsonb_build_object('type', 'fallback', 'message', v_q.fallback_message, 'url', v_q.fallback_url);

  IF NOT v_q.active THEN
    RETURN v_fb;
  END IF;

  UPDATE public.qr_links SET scans = scans + 1, last_scan_at = now() WHERE code = v_code;

  IF v_q.mode = 'url' THEN
    RETURN jsonb_build_object('type', 'redirect', 'url', v_q.destination_url);
  END IF;

  -- Eventos abiertos, el más próximo primero (los que no tienen fecha válida, al final)
  WITH abiertos AS (
    SELECT e.id, e.title, e.date, e.created_at, public.qr_event_start(e.date) AS starts_at
      FROM public.events e
     WHERE public.event_accepts_registrations(e.id)
       AND public.event_has_capacity(e.id)
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'title', title, 'date', date)
                            ORDER BY starts_at NULLS LAST, created_at), '[]'::jsonb),
         count(*)
    INTO v_events, v_count
    FROM abiertos
   WHERE starts_at IS NULL OR starts_at + interval '12 hours' > now();

  IF v_count = 0 THEN
    RETURN v_fb;
  END IF;
  IF v_q.mode = 'next_event' OR v_count = 1 THEN
    RETURN jsonb_build_object('type', 'event', 'event_id', v_events -> 0 ->> 'id');
  END IF;
  RETURN jsonb_build_object('type', 'list', 'events', v_events);
END;
$$;
REVOKE ALL ON FUNCTION public.qr_resolve(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.qr_resolve(text) TO anon, authenticated;
