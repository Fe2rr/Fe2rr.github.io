-- Link reports account ownership + user reply notifications.
-- Keeps user_id private inside Supabase; public snapshots and admin dashboards
-- only receive a boolean has_account flag (never raw user UUIDs).

ALTER TABLE public.link_reports
    ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_link_reports_user_id
    ON public.link_reports (user_id)
    WHERE user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.user_notifications (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    kind text NOT NULL DEFAULT 'report_resolved',
    report_key text NOT NULL DEFAULT '',
    port_id text NOT NULL DEFAULT '',
    game_slug text NOT NULL DEFAULT '',
    game_name text NOT NULL DEFAULT '',
    title text NOT NULL,
    message text NOT NULL DEFAULT '',
    read_at timestamptz,
    dismissed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT user_notifications_kind_check CHECK (
        kind IN ('report_resolved', 'admin_message')
    ),
    CONSTRAINT user_notifications_title_len CHECK (
        char_length(title) BETWEEN 1 AND 120
    ),
    CONSTRAINT user_notifications_message_len CHECK (
        char_length(message) <= 500
    ),
    CONSTRAINT user_notifications_meta_len CHECK (
        char_length(report_key) <= 160
        AND char_length(port_id) <= 120
        AND char_length(game_slug) <= 160
        AND char_length(game_name) <= 160
    )
);

CREATE INDEX IF NOT EXISTS idx_user_notifications_user_created
    ON public.user_notifications (user_id, created_at DESC)
    WHERE dismissed_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_notifications_user_report_key
    ON public.user_notifications (user_id, report_key)
    WHERE report_key <> '';

ALTER TABLE public.user_notifications ENABLE ROW LEVEL SECURITY;

-- Keep direct browser access locked behind the Edge Function service role.
REVOKE ALL ON TABLE public.user_notifications FROM anon, authenticated;

-- Attach account ownership to a link report only when unclaimed (never steals rows).
CREATE OR REPLACE FUNCTION public.napl_attach_link_report_user(
    p_port_id text,
    p_reporter_hash text,
    p_user_id uuid
)
RETURNS void
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    IF p_user_id IS NULL
       OR p_port_id IS NULL
       OR p_reporter_hash IS NULL
       OR length(p_reporter_hash) <> 64 THEN
        RETURN;
    END IF;

    UPDATE public.link_reports
    SET user_id = p_user_id
    WHERE port_id = p_port_id
      AND reporter_hash = p_reporter_hash
      AND user_id IS NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.napl_attach_link_report_user(text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.napl_attach_link_report_user(text, text, uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
