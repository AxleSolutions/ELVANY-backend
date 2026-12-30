-- =========================================================================
-- ELVANY: STORE CONFIGURATION (delivery fee, free-delivery threshold, ...)
-- Run this once in your Supabase SQL Editor BEFORE using the admin
-- "Store Configuration" page. One row per setting; value is JSON so new
-- settings can be added later without a schema change.
-- If a row is missing, the backend falls back to its built-in default.
-- =========================================================================

CREATE TABLE IF NOT EXISTS public.store_config (
    key TEXT PRIMARY KEY,                      -- e.g. standardDeliveryFeeLKR
    value JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.store_config (key, value) VALUES
    ('standardDeliveryFeeLKR', '390'::jsonb),
    ('freeDeliveryThresholdLKR', '8500'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- Storefront may read; only the backend (service key) may write
ALTER TABLE public.store_config ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow read store config" ON public.store_config;
CREATE POLICY "Allow read store config"
ON public.store_config FOR SELECT
USING (true);
