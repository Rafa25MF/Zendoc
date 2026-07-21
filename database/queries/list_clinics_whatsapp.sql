-- List clinics with/without WhatsApp configuration
SELECT id, nome, whatsapp_configured, whatsapp_number
FROM clinics
WHERE whatsapp_configured = false OR whatsapp_number IS NULL;
