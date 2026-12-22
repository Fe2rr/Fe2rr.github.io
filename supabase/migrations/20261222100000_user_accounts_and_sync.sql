-- Optional user accounts (Google / GitHub OAuth via Supabase Auth)
-- Minimizes stored personal data: no emails, real names, or avatars are copied
-- into public tables. All rows are scoped to auth.users(id).

CREATE TABLE IF NOT EXISTS public.user_sync_state (
    user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    favorites text[] NOT NULL DEFAULT '{}'::text[],
    notif_read_ids text[] NOT NULL DEFAULT '{}'::text[],
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.user_device_profiles (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    label text NOT NULL,
    device_id text NOT NULL DEFAULT '',
    device_name text NOT NULL DEFAULT '',
    model text NOT NULL DEFAULT '',
    soc text NOT NULL DEFAULT '',
    gpu text NOT NULL DEFAULT '',
    ram text NOT NULL DEFAULT '',
    resolution text NOT NULL DEFAULT '',
    android_version text NOT NULL DEFAULT '',
    is_default boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT user_device_profiles_label_len CHECK (char_length(label) BETWEEN 1 AND 60),
    CONSTRAINT user_device_profiles_specs_len CHECK (
        char_length(device_id) <= 200
        AND char_length(device_name) <= 160
        AND char_length(model) <= 120
        AND char_length(soc) <= 120
        AND char_length(gpu) <= 120
        AND char_length(ram) <= 24
        AND char_length(resolution) <= 32
        AND char_length(android_version) <= 24
    )
);

CREATE INDEX IF NOT EXISTS idx_user_device_profiles_user_id
    ON public.user_device_profiles (user_id, is_default DESC, updated_at DESC);

ALTER TABLE public.user_sync_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_device_profiles ENABLE ROW LEVEL SECURITY;

-- Keep direct browser access locked behind the Edge Function service role,
-- matching the project's community table hardening policy.
REVOKE ALL ON TABLE public.user_sync_state FROM anon, authenticated;
REVOKE ALL ON TABLE public.user_device_profiles FROM anon, authenticated;

-- Optional account ownership link on existing ratings and compatibility tables.
-- Never returned in public community snapshots or port summaries.
ALTER TABLE public.rating_votes
    ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.compatibility_reports
    ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_rating_votes_user_id
    ON public.rating_votes (user_id)
    WHERE user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_compatibility_reports_user_id
    ON public.compatibility_reports (user_id)
    WHERE user_id IS NOT NULL;

-- Claim unclaimed anonymous votes & compatibility reports belonging to a
-- legacy rating token hash. Never reassigns rows already owned by another user.
CREATE OR REPLACE FUNCTION public.napl_link_legacy_token(
    p_user_id uuid,
    p_token_hash text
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
       OR p_token_hash IS NULL
       OR length(p_token_hash) <> 64 THEN
        RAISE EXCEPTION 'invalid_legacy_link' USING ERRCODE = '22023';
    END IF;

    UPDATE public.rating_votes
    SET user_id = p_user_id
    WHERE token_hash = p_token_hash
      AND user_id IS NULL;
    GET DIAGNOSTICS linked_votes = ROW_COUNT;

    UPDATE public.compatibility_reports
    SET user_id = p_user_id
    WHERE token_hash = p_token_hash
      AND user_id IS NULL;
    GET DIAGNOSTICS linked_reports = ROW_COUNT;

    RETURN jsonb_build_object(
        'ok', true,
        'linked_votes', linked_votes,
        'linked_reports', linked_reports
    );
END;
$function$;

-- Return only the authenticated user's own ratings and compatibility reports.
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
                'updated_at', cr.updated_at
            )
            ORDER BY cr.updated_at DESC
        ),
        '[]'::jsonb
    )
    INTO user_reports
    FROM (
        SELECT port_id, device_id, status, works, port_version, ram, resolution, updated_at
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

REVOKE ALL ON FUNCTION public.napl_link_legacy_token(uuid, text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.napl_link_legacy_token(uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.napl_get_user_activity(uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.napl_get_user_activity(uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
