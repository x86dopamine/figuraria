-- One-time courtesy reset. Restore free sticker and TikTok credits for
-- accounts with activity in the 24 hours before this migration runs.
DO $$
DECLARE
  cutoff_at timestamptz := now() - interval '24 hours';
  cutoff_ms bigint := (extract(epoch FROM now() - interval '24 hours') * 1000)::bigint;
  reset_ms bigint := (extract(epoch FROM now()) * 1000)::bigint;
BEGIN
  -- Website free sticker credit, consumed only after WhatsApp redemption.
  UPDATE figuraria_free_trials
  SET state='available', reservation_id=NULL, reservation_expires=NULL,
      delivery_code_hash=NULL, delivery_code=NULL, delivery_expires=NULL,
      delivery_sticker=NULL, delivery_audio=NULL, delivery_duration=NULL, used_at=NULL
  WHERE state='spent' AND used_at >= cutoff_ms;

  -- Bot sticker credit used through private chats or groups in the deployed
  -- version. A successful use is recorded with an exact timestamp.
  IF to_regclass('public.whatsapp_group_som_uses') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.whatsapp_group_som_uses
             WHERE state = ''used'' AND used_at >= $1'
      USING cutoff_at;
  END IF;

  -- Restore the bot's separate free TikTok-download credit as well.
  IF to_regclass('public.whatsapp_tiktok_free_uses') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.whatsapp_tiktok_free_uses
             WHERE state = ''used'' AND used_at >= $1'
      USING cutoff_at;
  END IF;

  -- Also support the newer combined private-credit store. Its shared
  -- updated_at intentionally qualifies any recent bot activity, as requested.
  IF to_regclass('public.figuraria_whatsapp_private_free_credits') IS NOT NULL THEN
    EXECUTE 'UPDATE public.figuraria_whatsapp_private_free_credits
             SET sticker_state = ''available'', sticker_reservation = NULL,
                 sticker_expires = NULL, tiktok_state = ''available'',
                 tiktok_reservation = NULL, tiktok_expires = NULL,
                 sticker_used_at = NULL, updated_at = $1
             WHERE updated_at >= $2'
      USING reset_ms, cutoff_ms;
  END IF;
END $$;
