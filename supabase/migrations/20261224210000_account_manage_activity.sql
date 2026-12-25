-- Allow signed-in accounts to edit and delete their own linked ratings and
-- compatibility reports (verified by p_user_id supplied by the Edge Function).
-- Also include input_methods in napl_get_user_activity so editing preserves them.

CREATE OR REPLACE FUNCTION public.napl_get_user_activity(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    user_ratings jsonb;
    user_reports jsonb;
BEGIN
    IF p_user_id IS NULL THEN
        RAISE EXCEPTION 'invalid_user_id' USING ERRCODE = '22023';
    END IF;

    SELECT COALESCE(
        jsonb_agg(
            jsonb_build_object(
                'port_id', rv.port_id,
                'stars', rv.stars,
                'updated_at', rv.updated_at
            )
            ORDER BY rv.updated_at DESC
        ),
        '[]'::jsonb
    )
    INTO user_ratings
    FROM (
        SELECT port_id, stars, updated_at
        FROM public.rating_votes
        WHERE user_id = p_user_id
        ORDER BY updated_at DESC
        LIMIT 200
    ) rv;

    SELECT COALESCE(
        jsonb_agg(
            jsonb_build_object(
                'port_id', cr.port_id,
                'device_id', cr.device_id,
                'status', cr.status,
                'works', cr.works,
                'port_version', cr.port_version,
                'ram', COALESCE(cr.ram, ''),
                'resolution', COALESCE(cr.resolution, ''),
                'input_methods', COALESCE(to_jsonb(cr.input_methods), '[]'::jsonb),
                'updated_at', cr.updated_at
            )
            ORDER BY cr.updated_at DESC
        ),
        '[]'::jsonb
    )
    INTO user_reports
    FROM (
        SELECT port_id, device_id, status, works, port_version, ram, resolution, input_methods, updated_at
        FROM public.compatibility_reports
        WHERE user_id = p_user_id
        ORDER BY updated_at DESC
        LIMIT 200
    ) cr;

    RETURN jsonb_build_object(
        'ratings', user_ratings,
        'reports', user_reports
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.napl_update_user_vote(
    p_user_id uuid,
    p_port_id text,
    p_stars smallint
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    updated_count integer;
    port_votes integer;
    port_avg numeric;
    global_avg numeric;
    weighted_score numeric;
BEGIN
    IF p_user_id IS NULL
       OR p_port_id IS NULL OR length(trim(p_port_id)) < 1 OR length(trim(p_port_id)) > 120
       OR p_stars IS NULL OR p_stars < 1 OR p_stars > 5 THEN
        RAISE EXCEPTION 'invalid_vote' USING ERRCODE = '22023';
    END IF;

    UPDATE public.rating_votes
    SET stars = p_stars,
        updated_at = now()
    WHERE user_id = p_user_id
      AND port_id = trim(p_port_id);

    GET DIAGNOSTICS updated_count = ROW_COUNT;

    IF updated_count = 0 THEN
        RETURN jsonb_build_object('ok', false, 'error', 'not_found');
    END IF;

    SELECT count(*)::integer, COALESCE(avg(stars), 0)::numeric
    INTO port_votes, port_avg
    FROM public.rating_votes
    WHERE port_id = trim(p_port_id);

    SELECT COALESCE(avg(stars), 0)::numeric
    INTO global_avg
    FROM public.rating_votes;

    IF port_votes > 0 THEN
        weighted_score := round(
            (port_votes::numeric / (port_votes + 5)) * port_avg
            + (5::numeric / (port_votes + 5)) * global_avg,
            2
        );
    ELSE
        weighted_score := 0;
    END IF;

    RETURN jsonb_build_object(
        'ok', true,
        'port_id', trim(p_port_id),
        'stars', p_stars,
        'rating', jsonb_build_object(
            'avg', CASE WHEN port_votes > 0 THEN round(port_avg, 2) ELSE 0 END,
            'votes', port_votes,
            'score', weighted_score
        )
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.napl_delete_user_vote(
    p_user_id uuid,
    p_port_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    deleted_count integer;
    port_votes integer;
    port_avg numeric;
    global_avg numeric;
    weighted_score numeric;
BEGIN
    IF p_user_id IS NULL
       OR p_port_id IS NULL OR length(trim(p_port_id)) < 1 OR length(trim(p_port_id)) > 120 THEN
        RAISE EXCEPTION 'invalid_vote' USING ERRCODE = '22023';
    END IF;

    DELETE FROM public.rating_votes
    WHERE user_id = p_user_id
      AND port_id = trim(p_port_id);

    GET DIAGNOSTICS deleted_count = ROW_COUNT;

    SELECT count(*)::integer, COALESCE(avg(stars), 0)::numeric
    INTO port_votes, port_avg
    FROM public.rating_votes
    WHERE port_id = trim(p_port_id);

    SELECT COALESCE(avg(stars), 0)::numeric
    INTO global_avg
    FROM public.rating_votes;

    IF port_votes > 0 THEN
        weighted_score := round(
            (port_votes::numeric / (port_votes + 5)) * port_avg
            + (5::numeric / (port_votes + 5)) * global_avg,
            2
        );
    ELSE
        weighted_score := 0;
    END IF;

    RETURN jsonb_build_object(
        'ok', true,
        'port_id', trim(p_port_id),
        'removed', deleted_count > 0,
        'rating', jsonb_build_object(
            'avg', CASE WHEN port_votes > 0 THEN round(port_avg, 2) ELSE 0 END,
            'votes', port_votes,
            'score', weighted_score
        )
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.napl_update_user_compatibility_report(
    p_user_id uuid,
    p_port_id text,
    p_device_id text,
    p_status text,
    p_port_version text DEFAULT '',
    p_ram text DEFAULT '',
    p_resolution text DEFAULT '',
    p_input_methods text[] DEFAULT '{}'::text[]
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    clean_port_id text := trim(COALESCE(p_port_id, ''));
    clean_device_id text := trim(COALESCE(p_device_id, ''));
    clean_status text := trim(COALESCE(p_status, ''));
    clean_version text := left(trim(COALESCE(p_port_version, '')), 40);
    clean_ram text := left(trim(COALESCE(p_ram, '')), 24);
    clean_resolution text := left(trim(COALESCE(p_resolution, '')), 32);
    clean_inputs text[];
    is_works boolean;
    updated_count integer;
    updated_report jsonb;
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
    IF p_user_id IS NULL
       OR length(clean_port_id) < 1 OR length(clean_port_id) > 120
       OR length(clean_device_id) < 1 OR length(clean_device_id) > 200
       OR clean_status NOT IN ('crash', 'low_fps', 'playable_30', 'playable_60') THEN
        RAISE EXCEPTION 'invalid_compatibility_update' USING ERRCODE = '22023';
    END IF;

    SELECT COALESCE(array_agg(DISTINCT m ORDER BY m), '{}'::text[])
    INTO clean_inputs
    FROM unnest(COALESCE(p_input_methods, '{}'::text[])) AS m
    WHERE m IN ('touch', 'controller');

    is_works := clean_status IN ('playable_30', 'playable_60');

    UPDATE public.compatibility_reports
    SET status = clean_status,
        works = is_works,
        port_version = clean_version,
        ram = clean_ram,
        resolution = clean_resolution,
        input_methods = clean_inputs,
        updated_at = now()
    WHERE user_id = p_user_id
      AND port_id = clean_port_id
      AND device_id = clean_device_id;

    GET DIAGNOSTICS updated_count = ROW_COUNT;

    IF updated_count = 0 THEN
        RETURN jsonb_build_object('ok', false, 'error', 'not_found');
    END IF;

    SELECT jsonb_build_object(
        'port_id', cr.port_id,
        'device_id', cr.device_id,
        'status', cr.status,
        'works', cr.works,
        'port_version', COALESCE(cr.port_version, ''),
        'ram', COALESCE(cr.ram, ''),
        'resolution', COALESCE(cr.resolution, ''),
        'input_methods', COALESCE(to_jsonb(cr.input_methods), '[]'::jsonb),
        'updated_at', cr.updated_at
    )
    INTO updated_report
    FROM public.compatibility_reports cr
    WHERE cr.user_id = p_user_id
      AND cr.port_id = clean_port_id
      AND cr.device_id = clean_device_id
    ORDER BY cr.updated_at DESC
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
    WHERE port_id = clean_port_id;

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
        WHERE port_id = clean_port_id
        ORDER BY updated_at DESC, id DESC
        LIMIT 30
    ) AS latest
    LEFT JOIN public.devices d ON d.id = latest.device_id;

    RETURN jsonb_build_object(
        'ok', true,
        'report', updated_report,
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

CREATE OR REPLACE FUNCTION public.napl_delete_user_compatibility_report(
    p_user_id uuid,
    p_port_id text,
    p_device_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    clean_port_id text := trim(COALESCE(p_port_id, ''));
    clean_device_id text := trim(COALESCE(p_device_id, ''));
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
    IF p_user_id IS NULL
       OR length(clean_port_id) < 1 OR length(clean_port_id) > 120
       OR length(clean_device_id) < 1 OR length(clean_device_id) > 200 THEN
        RAISE EXCEPTION 'invalid_compatibility_delete' USING ERRCODE = '22023';
    END IF;

    DELETE FROM public.compatibility_reports
    WHERE user_id = p_user_id
      AND port_id = clean_port_id
      AND device_id = clean_device_id;

    GET DIAGNOSTICS deleted_count = ROW_COUNT;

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
    WHERE port_id = clean_port_id;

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
        WHERE port_id = clean_port_id
        ORDER BY updated_at DESC, id DESC
        LIMIT 30
    ) AS latest
    LEFT JOIN public.devices d ON d.id = latest.device_id;

    RETURN jsonb_build_object(
        'ok', true,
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

REVOKE ALL ON FUNCTION public.napl_get_user_activity(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.napl_get_user_activity(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.napl_update_user_vote(uuid, text, smallint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.napl_update_user_vote(uuid, text, smallint) TO service_role;

REVOKE ALL ON FUNCTION public.napl_delete_user_vote(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.napl_delete_user_vote(uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.napl_update_user_compatibility_report(uuid, text, text, text, text, text, text, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.napl_update_user_compatibility_report(uuid, text, text, text, text, text, text, text[]) TO service_role;

REVOKE ALL ON FUNCTION public.napl_delete_user_compatibility_report(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.napl_delete_user_compatibility_report(uuid, text, text) TO service_role;

NOTIFY pgrst, 'reload schema';
