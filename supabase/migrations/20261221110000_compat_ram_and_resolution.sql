-- Add optional ram and resolution fields to compatibility reports and expose
-- both across snapshot, port lookup, hardware search, upsert, and delete RPCs.

ALTER TABLE public.compatibility_reports
    ADD COLUMN IF NOT EXISTS ram text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS resolution text NOT NULL DEFAULT '';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'compatibility_reports_ram_len'
    ) THEN
        ALTER TABLE public.compatibility_reports
            ADD CONSTRAINT compatibility_reports_ram_len
            CHECK (char_length(ram) <= 24);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'compatibility_reports_resolution_len'
    ) THEN
        ALTER TABLE public.compatibility_reports
            ADD CONSTRAINT compatibility_reports_resolution_len
            CHECK (char_length(resolution) <= 32);
    END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.napl_get_compatibility_summary()
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(
    jsonb_object_agg(
      grouped.port_id,
      jsonb_build_object(
        'yes', grouped.yes_count,
        'no', grouped.no_count,
        'counts', jsonb_build_object(
          'playable_60', grouped.playable_60_count,
          'playable_30', grouped.playable_30_count,
          'low_fps', grouped.low_fps_count,
          'crash', grouped.crash_count
        ),
        'inputCounts', jsonb_build_object(
          'touch', grouped.touch_count,
          'controller', grouped.controller_count
        ),
        'reports', recent.reports
      )
    ),
    '{}'::jsonb
  )
  FROM (
    SELECT
      port_id,
      count(*) FILTER (WHERE status IN ('playable_30', 'playable_60'))::integer AS yes_count,
      count(*) FILTER (WHERE status IN ('crash', 'low_fps'))::integer AS no_count,
      count(*) FILTER (WHERE status = 'playable_60')::integer AS playable_60_count,
      count(*) FILTER (WHERE status = 'playable_30')::integer AS playable_30_count,
      count(*) FILTER (WHERE status = 'low_fps')::integer AS low_fps_count,
      count(*) FILTER (WHERE status = 'crash')::integer AS crash_count,
      count(*) FILTER (WHERE 'touch' = ANY(input_methods))::integer AS touch_count,
      count(*) FILTER (WHERE 'controller' = ANY(input_methods))::integer AS controller_count
    FROM public.compatibility_reports
    GROUP BY port_id
  ) AS grouped
  CROSS JOIN LATERAL (
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'deviceId', latest.device_id,
          'deviceName', COALESCE(NULLIF(d.model, ''), latest.device_name),
          'deviceSoc', COALESCE(d.soc, ''),
          'deviceType', COALESCE(NULLIF(d.device_type, ''), 'phone'),
          'status', latest.status,
          'works', latest.status IN ('playable_30', 'playable_60'),
          'portVersion', COALESCE(latest.port_version, ''),
          'ram', COALESCE(latest.ram, ''),
          'resolution', COALESCE(latest.resolution, ''),
          'inputMethods', COALESCE(to_jsonb(latest.input_methods), '[]'::jsonb),
          'updatedAt', latest.updated_at
        )
        ORDER BY latest.updated_at DESC, latest.id DESC
      ),
      '[]'::jsonb
    ) AS reports
    FROM (
      SELECT id, device_id, device_name, status, works, port_version, ram, resolution, input_methods, updated_at
      FROM public.compatibility_reports
      WHERE port_id = grouped.port_id
      ORDER BY updated_at DESC, id DESC
      LIMIT 30
    ) AS latest
    LEFT JOIN public.devices d ON d.id = latest.device_id
  ) AS recent;
$function$;

CREATE OR REPLACE FUNCTION public.get_compatibility_for_ports(p_port_ids text[])
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(
    jsonb_object_agg(
      req.port_id,
      jsonb_build_object(
        'yes', COALESCE(agg.yes_count, 0),
        'no', COALESCE(agg.no_count, 0),
        'counts', jsonb_build_object(
          'playable_60', COALESCE(agg.playable_60_count, 0),
          'playable_30', COALESCE(agg.playable_30_count, 0),
          'low_fps', COALESCE(agg.low_fps_count, 0),
          'crash', COALESCE(agg.crash_count, 0)
        ),
        'inputCounts', jsonb_build_object(
          'touch', COALESCE(agg.touch_count, 0),
          'controller', COALESCE(agg.controller_count, 0)
        ),
        'reports', COALESCE(recent.reports, '[]'::jsonb)
      )
    ),
    '{}'::jsonb
  )
  FROM (
    SELECT DISTINCT btrim(pid) AS port_id
    FROM unnest(COALESCE(p_port_ids, '{}'::text[])) AS pid
    WHERE pid IS NOT NULL AND char_length(btrim(pid)) > 0 AND char_length(btrim(pid)) <= 120
  ) AS req
  LEFT JOIN (
    SELECT
      port_id,
      count(*) FILTER (WHERE status IN ('playable_30', 'playable_60'))::integer AS yes_count,
      count(*) FILTER (WHERE status IN ('crash', 'low_fps'))::integer AS no_count,
      count(*) FILTER (WHERE status = 'playable_60')::integer AS playable_60_count,
      count(*) FILTER (WHERE status = 'playable_30')::integer AS playable_30_count,
      count(*) FILTER (WHERE status = 'low_fps')::integer AS low_fps_count,
      count(*) FILTER (WHERE status = 'crash')::integer AS crash_count,
      count(*) FILTER (WHERE 'touch' = ANY(input_methods))::integer AS touch_count,
      count(*) FILTER (WHERE 'controller' = ANY(input_methods))::integer AS controller_count
    FROM public.compatibility_reports
    GROUP BY port_id
  ) AS agg ON agg.port_id = req.port_id
  LEFT JOIN LATERAL (
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'deviceId', latest.device_id,
          'deviceName', COALESCE(NULLIF(d.model, ''), latest.device_name),
          'deviceSoc', COALESCE(d.soc, ''),
          'deviceType', COALESCE(NULLIF(d.device_type, ''), 'phone'),
          'status', latest.status,
          'works', latest.status IN ('playable_30', 'playable_60'),
          'portVersion', COALESCE(latest.port_version, ''),
          'ram', COALESCE(latest.ram, ''),
          'resolution', COALESCE(latest.resolution, ''),
          'inputMethods', COALESCE(to_jsonb(latest.input_methods), '[]'::jsonb),
          'updatedAt', latest.updated_at
        )
        ORDER BY latest.updated_at DESC, latest.id DESC
      ),
      '[]'::jsonb
    ) AS reports
    FROM (
      SELECT id, device_id, device_name, status, port_version, ram, resolution, input_methods, updated_at
      FROM public.compatibility_reports
      WHERE port_id = req.port_id
      ORDER BY updated_at DESC, id DESC
      LIMIT 30
    ) AS latest
    LEFT JOIN public.devices d ON d.id = latest.device_id
  ) AS recent ON true;
$function$;

CREATE OR REPLACE FUNCTION public.get_compatibility_by_hardware(
    p_device_id text DEFAULT NULL,
    p_soc text DEFAULT NULL,
    p_query text DEFAULT NULL,
    p_limit integer DEFAULT 200
)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'portId', cr.port_id,
        'deviceId', cr.device_id,
        'deviceName', COALESCE(NULLIF(d.model, ''), cr.device_name),
        'deviceSoc', COALESCE(d.soc, ''),
        'deviceType', COALESCE(NULLIF(d.device_type, ''), 'phone'),
        'status', cr.status,
        'works', cr.status IN ('playable_30', 'playable_60'),
        'portVersion', COALESCE(cr.port_version, ''),
        'ram', COALESCE(cr.ram, ''),
        'resolution', COALESCE(cr.resolution, ''),
        'inputMethods', COALESCE(to_jsonb(cr.input_methods), '[]'::jsonb),
        'updatedAt', cr.updated_at
      )
      ORDER BY cr.updated_at DESC, cr.id DESC
    ),
    '[]'::jsonb
  )
  FROM (
    SELECT cr.id, cr.port_id, cr.device_id, cr.device_name, cr.status, cr.port_version, cr.ram, cr.resolution, cr.input_methods, cr.updated_at
    FROM public.compatibility_reports cr
    LEFT JOIN public.devices d ON d.id = cr.device_id
    WHERE (
      p_device_id IS NULL OR char_length(btrim(p_device_id)) = 0
      OR lower(cr.device_id) = lower(btrim(p_device_id))
    )
    AND (
      p_soc IS NULL OR char_length(btrim(p_soc)) = 0
      OR lower(COALESCE(NULLIF(d.soc, ''), cr.device_name, '')) LIKE '%' || lower(btrim(p_soc)) || '%'
    )
    AND (
      p_query IS NULL OR char_length(btrim(p_query)) = 0
      OR (
        lower(COALESCE(NULLIF(d.model, ''), cr.device_name, '')) LIKE '%' || lower(btrim(p_query)) || '%'
        OR lower(COALESCE(d.soc, '')) LIKE '%' || lower(btrim(p_query)) || '%'
        OR lower(cr.device_id) LIKE '%' || lower(btrim(p_query)) || '%'
      )
    )
    ORDER BY cr.updated_at DESC, cr.id DESC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 200), 1), 200)
  ) AS cr
  LEFT JOIN public.devices d ON d.id = cr.device_id;
$function$;

DROP FUNCTION IF EXISTS public.upsert_compatibility_report(text, text, text, boolean, text, text, text[]);

CREATE OR REPLACE FUNCTION public.upsert_compatibility_report(
    p_port_id text,
    p_token_hash text,
    p_device_id text,
    p_works boolean,
    p_status text DEFAULT NULL,
    p_port_version text DEFAULT '',
    p_input_methods text[] DEFAULT '{}'::text[],
    p_ram text DEFAULT '',
    p_resolution text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_port_id text := btrim(COALESCE(p_port_id, ''));
    v_device_id text := btrim(COALESCE(p_device_id, ''));
    v_status text;
    v_works boolean;
    v_port_version text;
    v_ram text;
    v_resolution text;
    v_input_methods text[];
    v_device_name text;
    v_report jsonb;
    yes_count integer;
    no_count integer;
    playable_60_count integer;
    playable_30_count integer;
    low_fps_count integer;
    crash_count integer;
    touch_count integer;
    controller_count integer;
    recent_reports jsonb;
BEGIN
    v_status := CASE
        WHEN p_status IN ('crash', 'low_fps', 'playable_30', 'playable_60') THEN p_status
        WHEN p_works IS TRUE THEN 'playable_30'
        WHEN p_works IS FALSE THEN 'crash'
        ELSE ''
    END;

    IF char_length(v_port_id) < 1 OR char_length(v_port_id) > 120
       OR char_length(v_device_id) < 1 OR char_length(v_device_id) > 200
       OR p_token_hash IS NULL OR char_length(p_token_hash) <> 64
       OR v_status = '' THEN
        RAISE EXCEPTION 'invalid_compatibility_report' USING ERRCODE = '22023';
    END IF;

    SELECT COALESCE(NULLIF(d.model, ''), d.id)
    INTO v_device_name
    FROM public.devices d
    WHERE d.id = v_device_id;

    IF v_device_name IS NULL THEN
        RAISE EXCEPTION 'unknown_device' USING ERRCODE = '22023';
    END IF;

    v_works := v_status IN ('playable_30', 'playable_60');
    v_port_version := left(
        btrim(regexp_replace(regexp_replace(COALESCE(p_port_version, ''), '[[:cntrl:]]', '', 'g'), '\s+', ' ', 'g')),
        40
    );
    IF v_port_version = '-' OR v_port_version = '—' OR lower(v_port_version) IN ('n/a', 'na') THEN
        v_port_version := '';
    END IF;

    v_ram := left(
        btrim(regexp_replace(regexp_replace(COALESCE(p_ram, ''), '[[:cntrl:]]', '', 'g'), '\s+', ' ', 'g')),
        24
    );
    IF v_ram = '-' OR v_ram = '—' OR lower(v_ram) IN ('n/a', 'na') THEN
        v_ram := '';
    END IF;

    v_resolution := left(
        btrim(regexp_replace(regexp_replace(replace(COALESCE(p_resolution, ''), '×', 'x'), '[[:cntrl:]]', '', 'g'), '\s+', ' ', 'g')),
        32
    );
    IF v_resolution = '-' OR v_resolution = '—' OR lower(v_resolution) IN ('n/a', 'na') THEN
        v_resolution := '';
    END IF;

    SELECT COALESCE(array_agg(m ORDER BY array_position(ARRAY['touch', 'controller']::text[], m)), '{}'::text[])
    INTO v_input_methods
    FROM (
        SELECT DISTINCT lower(btrim(item)) AS m
        FROM unnest(COALESCE(p_input_methods, '{}'::text[])) AS item
        WHERE lower(btrim(item)) IN ('touch', 'controller')
    ) AS clean_methods;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_token_hash, 1));

    UPDATE public.compatibility_reports
    SET device_name = v_device_name,
        works = v_works,
        status = v_status,
        port_version = v_port_version,
        ram = v_ram,
        resolution = v_resolution,
        input_methods = v_input_methods,
        updated_at = now()
    WHERE port_id = v_port_id
      AND token_hash = p_token_hash
      AND device_id = v_device_id;

    IF NOT FOUND THEN
        BEGIN
            INSERT INTO public.compatibility_reports (
                port_id,
                token_hash,
                device_id,
                device_name,
                works,
                status,
                port_version,
                ram,
                resolution,
                input_methods,
                updated_at
            )
            VALUES (
                v_port_id,
                p_token_hash,
                v_device_id,
                v_device_name,
                v_works,
                v_status,
                v_port_version,
                v_ram,
                v_resolution,
                v_input_methods,
                now()
            );
        EXCEPTION WHEN unique_violation THEN
            UPDATE public.compatibility_reports
            SET device_id = v_device_id,
                device_name = v_device_name,
                works = v_works,
                status = v_status,
                port_version = v_port_version,
                ram = v_ram,
                resolution = v_resolution,
                input_methods = v_input_methods,
                updated_at = now()
            WHERE port_id = v_port_id
              AND token_hash = p_token_hash;
        END;
    END IF;

    SELECT jsonb_build_object(
        'portId', cr.port_id,
        'deviceId', cr.device_id,
        'deviceName', COALESCE(NULLIF(d.model, ''), cr.device_name),
        'deviceSoc', COALESCE(d.soc, ''),
        'deviceType', COALESCE(NULLIF(d.device_type, ''), 'phone'),
        'status', cr.status,
        'works', cr.works,
        'portVersion', COALESCE(cr.port_version, ''),
        'ram', COALESCE(cr.ram, ''),
        'resolution', COALESCE(cr.resolution, ''),
        'inputMethods', COALESCE(to_jsonb(cr.input_methods), '[]'::jsonb),
        'updatedAt', cr.updated_at
    )
    INTO v_report
    FROM public.compatibility_reports cr
    LEFT JOIN public.devices d ON d.id = cr.device_id
    WHERE cr.port_id = v_port_id
      AND cr.token_hash = p_token_hash
      AND cr.device_id = v_device_id
    ORDER BY cr.updated_at DESC, cr.id DESC
    LIMIT 1;

    SELECT
        COALESCE(count(*) FILTER (WHERE status IN ('playable_30', 'playable_60')), 0)::integer,
        COALESCE(count(*) FILTER (WHERE status IN ('crash', 'low_fps')), 0)::integer,
        COALESCE(count(*) FILTER (WHERE status = 'playable_60'), 0)::integer,
        COALESCE(count(*) FILTER (WHERE status = 'playable_30'), 0)::integer,
        COALESCE(count(*) FILTER (WHERE status = 'low_fps'), 0)::integer,
        COALESCE(count(*) FILTER (WHERE status = 'crash'), 0)::integer,
        COALESCE(count(*) FILTER (WHERE 'touch' = ANY(input_methods)), 0)::integer,
        COALESCE(count(*) FILTER (WHERE 'controller' = ANY(input_methods)), 0)::integer
    INTO
        yes_count,
        no_count,
        playable_60_count,
        playable_30_count,
        low_fps_count,
        crash_count,
        touch_count,
        controller_count
    FROM public.compatibility_reports
    WHERE port_id = v_port_id;

    SELECT COALESCE(
        jsonb_agg(
            jsonb_build_object(
                'deviceId', latest.device_id,
                'deviceName', COALESCE(NULLIF(d.model, ''), latest.device_name),
                'deviceSoc', COALESCE(d.soc, ''),
                'deviceType', COALESCE(NULLIF(d.device_type, ''), 'phone'),
                'status', latest.status,
                'works', latest.status IN ('playable_30', 'playable_60'),
                'portVersion', COALESCE(latest.port_version, ''),
                'ram', COALESCE(latest.ram, ''),
                'resolution', COALESCE(latest.resolution, ''),
                'inputMethods', COALESCE(to_jsonb(latest.input_methods), '[]'::jsonb),
                'updatedAt', latest.updated_at
            )
            ORDER BY latest.updated_at DESC, latest.id DESC
        ),
        '[]'::jsonb
    )
    INTO recent_reports
    FROM (
        SELECT id, device_id, device_name, status, port_version, ram, resolution, input_methods, updated_at
        FROM public.compatibility_reports
        WHERE port_id = v_port_id
        ORDER BY updated_at DESC, id DESC
        LIMIT 30
    ) AS latest
    LEFT JOIN public.devices d ON d.id = latest.device_id;

    RETURN jsonb_build_object(
        'report', v_report,
        'summary', jsonb_build_object(
            'yes', yes_count,
            'no', no_count,
            'counts', jsonb_build_object(
                'playable_60', playable_60_count,
                'playable_30', playable_30_count,
                'low_fps', low_fps_count,
                'crash', crash_count
            ),
            'inputCounts', jsonb_build_object(
                'touch', touch_count,
                'controller', controller_count
            ),
            'reports', recent_reports
        )
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.delete_compatibility_report(
    p_port_id text,
    p_token_hash text,
    p_device_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    deleted_count integer;
    yes_count integer;
    no_count integer;
    playable_60_count integer;
    playable_30_count integer;
    low_fps_count integer;
    crash_count integer;
    touch_count integer;
    controller_count integer;
    recent_reports jsonb;
BEGIN
    IF p_port_id IS NULL OR length(p_port_id) < 1 OR length(p_port_id) > 120
       OR p_token_hash IS NULL OR length(p_token_hash) <> 64 THEN
        RAISE EXCEPTION 'invalid_compatibility_delete' USING ERRCODE = '22023';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_token_hash, 1));

    IF p_device_id IS NOT NULL AND length(trim(p_device_id)) > 0 THEN
        DELETE FROM public.compatibility_reports
        WHERE port_id = p_port_id
          AND token_hash = p_token_hash
          AND device_id = trim(p_device_id);
        GET DIAGNOSTICS deleted_count = ROW_COUNT;

        IF deleted_count = 0 THEN
            DELETE FROM public.compatibility_reports
            WHERE port_id = p_port_id
              AND token_hash = p_token_hash;
            GET DIAGNOSTICS deleted_count = ROW_COUNT;
        END IF;
    ELSE
        DELETE FROM public.compatibility_reports
        WHERE port_id = p_port_id
          AND token_hash = p_token_hash;
        GET DIAGNOSTICS deleted_count = ROW_COUNT;
    END IF;

    SELECT
        COALESCE(count(*) FILTER (WHERE status IN ('playable_30', 'playable_60')), 0)::integer,
        COALESCE(count(*) FILTER (WHERE status IN ('crash', 'low_fps')), 0)::integer,
        COALESCE(count(*) FILTER (WHERE status = 'playable_60'), 0)::integer,
        COALESCE(count(*) FILTER (WHERE status = 'playable_30'), 0)::integer,
        COALESCE(count(*) FILTER (WHERE status = 'low_fps'), 0)::integer,
        COALESCE(count(*) FILTER (WHERE status = 'crash'), 0)::integer,
        COALESCE(count(*) FILTER (WHERE 'touch' = ANY(input_methods)), 0)::integer,
        COALESCE(count(*) FILTER (WHERE 'controller' = ANY(input_methods)), 0)::integer
    INTO
        yes_count,
        no_count,
        playable_60_count,
        playable_30_count,
        low_fps_count,
        crash_count,
        touch_count,
        controller_count
    FROM public.compatibility_reports
    WHERE port_id = p_port_id;

    SELECT COALESCE(
        jsonb_agg(
            jsonb_build_object(
                'deviceId', latest.device_id,
                'deviceName', COALESCE(NULLIF(d.model, ''), latest.device_name),
                'deviceSoc', COALESCE(d.soc, ''),
                'deviceType', COALESCE(NULLIF(d.device_type, ''), 'phone'),
                'status', latest.status,
                'works', latest.status IN ('playable_30', 'playable_60'),
                'portVersion', COALESCE(latest.port_version, ''),
                'ram', COALESCE(latest.ram, ''),
                'resolution', COALESCE(latest.resolution, ''),
                'inputMethods', COALESCE(to_jsonb(latest.input_methods), '[]'::jsonb),
                'updatedAt', latest.updated_at
            )
            ORDER BY latest.updated_at DESC, latest.id DESC
        ),
        '[]'::jsonb
    )
    INTO recent_reports
    FROM (
        SELECT id, device_id, device_name, status, port_version, ram, resolution, input_methods, updated_at
        FROM public.compatibility_reports
        WHERE port_id = p_port_id
        ORDER BY updated_at DESC, id DESC
        LIMIT 30
    ) AS latest
    LEFT JOIN public.devices d ON d.id = latest.device_id;

    RETURN jsonb_build_object(
        'removed', deleted_count > 0,
        'summary', jsonb_build_object(
            'yes', yes_count,
            'no', no_count,
            'counts', jsonb_build_object(
                'playable_60', playable_60_count,
                'playable_30', playable_30_count,
                'low_fps', low_fps_count,
                'crash', crash_count
            ),
            'inputCounts', jsonb_build_object(
                'touch', touch_count,
                'controller', controller_count
            ),
            'reports', recent_reports
        )
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.napl_get_compatibility_summary() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.napl_get_compatibility_summary() FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.napl_get_compatibility_summary() TO service_role;

REVOKE ALL ON FUNCTION public.get_compatibility_for_ports(text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_compatibility_for_ports(text[]) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_compatibility_for_ports(text[]) TO service_role;

REVOKE ALL ON FUNCTION public.get_compatibility_by_hardware(text, text, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_compatibility_by_hardware(text, text, text, integer) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_compatibility_by_hardware(text, text, text, integer) TO service_role;

REVOKE ALL ON FUNCTION public.upsert_compatibility_report(text, text, text, boolean, text, text, text[], text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.upsert_compatibility_report(text, text, text, boolean, text, text, text[], text, text) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_compatibility_report(text, text, text, boolean, text, text, text[], text, text) TO service_role;

REVOKE ALL ON FUNCTION public.delete_compatibility_report(text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.delete_compatibility_report(text, text, text) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_compatibility_report(text, text, text) TO service_role;

NOTIFY pgrst, 'reload schema';
