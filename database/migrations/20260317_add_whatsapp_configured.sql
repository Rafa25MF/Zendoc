-- Add whatsapp_configured flag to clinics
ALTER TABLE clinics
    ADD COLUMN IF NOT EXISTS whatsapp_configured boolean NOT NULL DEFAULT false;

-- Backfill based on whatsapp_number
UPDATE clinics
SET whatsapp_configured = true
WHERE whatsapp_number IS NOT NULL AND whatsapp_number <> '';
