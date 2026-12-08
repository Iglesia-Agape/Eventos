-- =======================================================================
-- MEJORAS V3  (ejecutar DESPUÉS de migracion_qr_dinamicos.sql; se puede repetir sin problema)
--   0. Inscripción grupal activable por evento (events.group_registration)
--   1. Eventos de varios días (events.end_date) y asistencia por día (registrations.attended_days)
--   2. Protección anti-bots: límite de inscripciones por dirección IP
--   3. Seguimiento de visitas nuevas (person_follow_up)
--   4. Estadísticas de escaneos de los QR dinámicos por día (qr_scan_log + qr_stats)
--   5. qr_resolve actualizado: registra cada escaneo y entiende los eventos de varios días
-- Ejecútalo en el proyecto de Supabase de los EVENTOS (donde ya existe is_admin()).
-- =======================================================================

-- 1. EVENTOS DE VARIOS DÍAS ---------------------------------------------
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS end_date DATE;          -- último día (NULL = evento de un solo día)
ALTER TABLE public.events ADD COLUMN IF NOT EXISTS group_registration BOOLEAN NOT NULL DEFAULT false;  -- permite inscribir a varias personas en un formulario
ALTER TABLE public.registrations ADD COLUMN IF NOT EXISTS attended_days TEXT[] NOT NULL DEFAULT '{}';  -- días 'AAAA-MM-DD' en que llegó

-- 2. ANTI-BOTS: LÍMITE POR IP ------------------------------------------
-- Supabase entrega la IP del visitante en el encabezado x-forwarded-for.
-- Límite generoso (la iglesia suele compartir el wifi): 60 inscripciones por IP cada 10 minutos.
CREATE TABLE IF NOT EXISTS public.registration_rate (
  id BIGSERIAL PRIMARY KEY,
  ip TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_registration_rate_ip_at ON public.registration_rate (ip, at DESC);
ALTER TABLE public.registration_rate ENABLE ROW LEVEL SECURITY;   -- sin políticas: solo la función de abajo la toca

CREATE OR REPLACE FUNCTION public.registrations_rate_limit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_ip text;
  v_n  integer;
BEGIN
  IF public.is_admin() THEN
    RETURN NEW;                      -- altas del administrador: sin límite
  END IF;
  BEGIN
    v_ip := split_part(coalesce(current_setting('request.headers', true)::json ->> 'x-forwarded-for', ''), ',', 1);
  EXCEPTION WHEN others THEN
    v_ip := '';
  END;
  v_ip := btrim(coalesce(v_ip, ''));
  IF v_ip = '' THEN
    RETURN NEW;                      -- sin IP conocida no se puede limitar
  END IF;

  SELECT count(*) INTO v_n FROM public.registration_rate
   WHERE ip = v_ip AND at > now() - interval '10 minutes';
  IF v_n >= 60 THEN
    RAISE EXCEPTION 'DEMASIADAS_SOLICITUDES: espera unos minutos e inténtalo de nuevo';
  END IF;

  INSERT INTO public.registration_rate (ip) VALUES (v_ip);
  IF random() < 0.02 THEN            -- limpieza ocasional
    DELETE FROM public.registration_rate WHERE at < now() - interval '1 day';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.registrations_rate_limit() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_registrations_rate_limit ON public.registrations;
CREATE TRIGGER trg_registrations_rate_limit
  BEFORE INSERT ON public.registrations
  FOR EACH ROW EXECUTE FUNCTION public.registrations_rate_limit();

-- 3. SEGUIMIENTO DE VISITAS NUEVAS -------------------------------------
-- Una fila por persona (celular normalizado): cómo va el contacto con ella.
CREATE TABLE IF NOT EXISTS public.person_follow_up (
  phone_key TEXT PRIMARY KEY,
  name TEXT,
  status TEXT NOT NULL DEFAULT 'pendiente' CHECK (status IN ('pendiente', 'contactado', 'integrado', 'no_contactar')),
  note TEXT,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.person_follow_up ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS follow_select_admin ON public.person_follow_up;
CREATE POLICY follow_select_admin ON public.person_follow_up FOR SELECT TO authenticated USING (public.is_admin());
DROP POLICY IF EXISTS follow_insert_admin ON public.person_follow_up;
CREATE POLICY follow_insert_admin ON public.person_follow_up FOR INSERT TO authenticated WITH CHECK (public.is_admin());
DROP POLICY IF EXISTS follow_update_admin ON public.person_follow_up;
CREATE POLICY follow_update_admin ON public.person_follow_up FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());
DROP POLICY IF EXISTS follow_delete_admin ON public.person_follow_up;
CREATE POLICY follow_delete_admin ON public.person_follow_up FOR DELETE TO authenticated USING (public.is_admin());

-- 4. ESCANEOS DE QR DINÁMICOS POR DÍA ----------------------------------
CREATE TABLE IF NOT EXISTS public.qr_scan_log (
  id BIGSERIAL PRIMARY KEY,
  qr_code TEXT NOT NULL,
  scanned_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_qr_scan_log_code_at ON public.qr_scan_log (qr_code, scanned_at DESC);
ALTER TABLE public.qr_scan_log ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS qr_scan_log_select_admin ON public.qr_scan_log;
CREATE POLICY qr_scan_log_select_admin ON public.qr_scan_log FOR SELECT TO authenticated USING (public.is_admin());

-- Escaneos por día (hora de Honduras) de un QR, con los días sin escaneos en 0.
DROP FUNCTION IF EXISTS public.qr_stats(text, integer);
CREATE OR REPLACE FUNCTION public.qr_stats(p_code text, p_days integer DEFAULT 30)
RETURNS TABLE (day date, scans integer) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_today date := (now() AT TIME ZONE 'America/Tegucigalpa')::date;
  v_days  integer := greatest(1, least(coalesce(p_days, 30), 365));
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'No autorizado';
  END IF;
  RETURN QUERY
    SELECT d::date, coalesce(c.n, 0)::integer
      FROM generate_series(v_today - (v_days - 1), v_today, interval '1 day') AS d
      LEFT JOIN (
        SELECT (scanned_at AT TIME ZONE 'America/Tegucigalpa')::date AS dd, count(*) AS n
          FROM public.qr_scan_log
         WHERE qr_code = lower(p_code)
           AND scanned_at >= ((v_today - (v_days - 1))::timestamp AT TIME ZONE 'America/Tegucigalpa')
         GROUP BY 1
      ) c ON c.dd = d::date
     ORDER BY 1;
END;
$$;
REVOKE ALL ON FUNCTION public.qr_stats(text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.qr_stats(text, integer) TO authenticated;

-- 5. qr_resolve: registra el escaneo y entiende eventos de varios días -----
-- Un evento sigue "vigente" hasta el final de su último día (end_date) o,
-- si es de un solo día, hasta 12 horas después de empezar.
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
  INSERT INTO public.qr_scan_log (qr_code) VALUES (v_code);

  IF v_q.mode = 'url' THEN
    RETURN jsonb_build_object('type', 'redirect', 'url', v_q.destination_url);
  END IF;

  WITH abiertos AS (
    SELECT e.id, e.title, e.date, e.created_at, public.qr_event_start(e.date) AS starts_at,
           CASE WHEN e.end_date IS NOT NULL
                THEN ((e.end_date + 1)::timestamp AT TIME ZONE 'America/Tegucigalpa')
                ELSE public.qr_event_start(e.date) + interval '12 hours'
           END AS ends_at
      FROM public.events e
     WHERE public.event_accepts_registrations(e.id)
       AND public.event_has_capacity(e.id)
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'title', title, 'date', date)
                            ORDER BY starts_at NULLS LAST, created_at), '[]'::jsonb),
         count(*)
    INTO v_events, v_count
    FROM abiertos
   WHERE ends_at IS NULL OR ends_at > now();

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
