-- Support undoing (removing) user rating votes and compatibility reports,
-- returning the recalculated port summary so the UI updates immediately
-- without extra read invocations.

CREATE OR REPLACE FUNCTION public.napl_remove_vote(p_port_id text, p_token_hash text)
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
    IF p_port_id IS NULL OR length(p_port_id) < 1 OR length(p_port_id) > 120
       OR p_token_hash IS NULL OR length(p_token_hash) <> 64 THEN
        RAISE EXCEPTION 'invalid_vote' USING ERRCODE = '22023';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(p_token_hash, 0));

    DELETE FROM public.rating_votes
    WHERE port_id = p_port_id
      AND token_hash = p_token_hash;

    GET DIAGNOSTICS deleted_count = ROW_COUNT;

    SELECT count(*)::integer, COALESCE(avg(stars), 0)::numeric
    INTO port_votes, port_avg
    FROM public.rating_votes
    WHERE port_id = p_port_id;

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
        'port_id', p_port_id,
        'removed', deleted_count > 0,
        'rating', jsonb_build_object(
            'avg', CASE WHEN port_votes > 0 THEN round(port_avg, 2) ELSE 0 END,
            'votes', port_votes,
            'score', weighted_score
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
        COALESCE(count(*) FILTER (WHERE status = 'crash'), 0)::integer
    INTO
        yes_count,
        no_count,
        playable_60_count,
        playable_30_count,
        low_fps_count,
        crash_count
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
                'updatedAt', latest.updated_at
            )
            ORDER BY latest.updated_at DESC, latest.id DESC
        ),
        '[]'::jsonb
    )
    INTO recent_reports
    FROM (
        SELECT id, device_id, device_name, status, updated_at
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
            'reports', recent_reports
        )
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.napl_remove_vote(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.napl_remove_vote(text, text) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.napl_remove_vote(text, text) TO service_role;

REVOKE ALL ON FUNCTION public.delete_compatibility_report(text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.delete_compatibility_report(text, text, text) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_compatibility_report(text, text, text) TO service_role;

NOTIFY pgrst, 'reload schema';
