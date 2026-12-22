-- Optional ownership for new account-authenticated community activity.
-- Existing anonymous tokens and historical rows remain valid and unchanged.
-- The wrappers call the existing RPCs, then claim only unowned rows for the
-- verified user supplied by the Edge Functions.

CREATE OR REPLACE FUNCTION public.napl_submit_vote_v2(
    p_port_id text,
    p_token_hash text,
    p_stars smallint,
    p_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    result jsonb;
BEGIN
    result := public.napl_submit_vote(p_port_id, p_token_hash, p_stars);

    IF p_user_id IS NOT NULL THEN
        UPDATE public.rating_votes
        SET user_id = p_user_id
        WHERE port_id = p_port_id
          AND token_hash = p_token_hash
          AND user_id IS NULL;
    END IF;

    RETURN result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.napl_remove_vote_v2(
    p_port_id text,
    p_token_hash text,
    p_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    -- Ownership is intentionally not required: the legacy voter token remains
    -- the authority for removing its own vote, including anonymous votes.
    RETURN public.napl_remove_vote(p_port_id, p_token_hash);
END;
$function$;

CREATE OR REPLACE FUNCTION public.upsert_compatibility_report_v2(
    p_port_id text,
    p_token_hash text,
    p_device_id text,
    p_works boolean,
    p_status text DEFAULT NULL,
    p_port_version text DEFAULT '',
    p_input_methods text[] DEFAULT '{}'::text[],
    p_ram text DEFAULT '',
    p_resolution text DEFAULT '',
    p_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    result jsonb;
BEGIN
    result := public.upsert_compatibility_report(
        p_port_id,
        p_token_hash,
        p_device_id,
        p_works,
        p_status,
        p_port_version,
        p_input_methods,
        p_ram,
        p_resolution
    );

    IF p_user_id IS NOT NULL THEN
        UPDATE public.compatibility_reports
        SET user_id = p_user_id
        WHERE port_id = p_port_id
          AND token_hash = p_token_hash
          AND device_id = p_device_id
          AND user_id IS NULL;
    END IF;

    RETURN result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.delete_compatibility_report_v2(
    p_port_id text,
    p_token_hash text,
    p_device_id text DEFAULT NULL,
    p_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    -- Preserve the existing legacy-token ownership/deletion semantics.
    RETURN public.delete_compatibility_report(
        p_port_id,
        p_token_hash,
        p_device_id
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.napl_submit_vote_v2(text, text, smallint, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.napl_submit_vote_v2(text, text, smallint, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.napl_remove_vote_v2(text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.napl_remove_vote_v2(text, text, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.upsert_compatibility_report_v2(text, text, text, boolean, text, text, text[], text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_compatibility_report_v2(text, text, text, boolean, text, text, text[], text, text, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.delete_compatibility_report_v2(text, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_compatibility_report_v2(text, text, text, uuid) TO service_role;


-- Legacy compatibility reports historically hashed the complete bearer token,
-- while ratings hashed only its UUID prefix. Link each table with its own hash.
CREATE OR REPLACE FUNCTION public.napl_link_legacy_token_v2(
    p_user_id uuid,
    p_rating_token_hash text,
    p_compatibility_token_hash text
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    linked_votes integer := 0;
    linked_reports integer := 0;
BEGIN
    IF p_user_id IS NULL
       OR p_rating_token_hash IS NULL
       OR length(p_rating_token_hash) <> 64
       OR p_compatibility_token_hash IS NULL
       OR length(p_compatibility_token_hash) <> 64 THEN
        RAISE EXCEPTION 'invalid_legacy_link' USING ERRCODE = '22023';
    END IF;

    UPDATE public.rating_votes
    SET user_id = p_user_id
    WHERE token_hash = p_rating_token_hash
      AND user_id IS NULL;
    GET DIAGNOSTICS linked_votes = ROW_COUNT;

    UPDATE public.compatibility_reports
    SET user_id = p_user_id
    WHERE token_hash = p_compatibility_token_hash
      AND user_id IS NULL;
    GET DIAGNOSTICS linked_reports = ROW_COUNT;

    RETURN jsonb_build_object(
        'ok', true,
        'linked_votes', linked_votes,
        'linked_reports', linked_reports
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.napl_link_legacy_token_v2(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.napl_link_legacy_token_v2(uuid, text, text) TO service_role;

NOTIFY pgrst, 'reload schema';
