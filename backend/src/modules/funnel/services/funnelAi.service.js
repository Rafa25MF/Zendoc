const axios = require('axios');

const GEMINI_MODEL = process.env.FUNNEL_GEMINI_MODEL || 'gemini-2.5-flash';

function isGeminiEnabled() {
    return String(process.env.FUNNEL_ENABLE_GEMINI || '').toLowerCase() === 'true';
}

function geminiKey() {
    return String(process.env.GEMINI_API_KEY || '').trim();
}

function buildGeminiUrl() {
    const key = geminiKey();
    return `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${key}`;
}

function stripEmojis(text) {
    return String(text || '')
        .replace(/[\u{1F300}-\u{1FAFF}]/gu, '')
        .replace(/[\u{2600}-\u{27BF}]/gu, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
}

async function callGemini(prompt, options = {}) {
    if (!isGeminiEnabled()) return null;
    const key = geminiKey();
    if (!key) return null;
    const parts = [{ text: prompt }];
    if (Array.isArray(options.images)) {
        options.images.forEach((img) => {
            if (!img.data || !img.mimeType) return;
            parts.push({ inlineData: { data: img.data, mimeType: img.mimeType } });
        });
    }
    const payload = {
        contents: [
            { role: 'user', parts }
        ]
    };
    const response = await axios.post(buildGeminiUrl(), payload, { timeout: 15000 });
    const text = response.data?.candidates?.[0]?.content?.parts?.map((p) => p.text).join('') || '';
    return text.trim();
}

function createFunnelAiService(options) {
    const promptService = options.promptService;

    async function generateMessage(payload) {
        const prompt = payload.prompt || '';
        const allowEmojis = payload.allowEmojis !== false;
        let text = '';
        try {
            text = await callGemini(prompt, payload) || '';
        } catch (_) {
            text = '';
        }
        if (!text) return { text: payload.fallback || 'Mensagem automatica indisponivel.', source: 'fallback' };
        return {
            text: allowEmojis ? text : stripEmojis(text),
            source: 'gemini'
        };
    }

    async function generateFileMessage(tenantData, payload) {
        const prompt = [
            promptService.composePrompt ? promptService.composePrompt(tenantData, payload.context || '') : '',
            `Gere mensagem curta e persuasiva que acompanha o arquivo ${payload.fileName} para paciente ${payload.patientName || 'Paciente'}.`,
            `Tom: ${payload.clinicTone || 'profissional e cordial'}.`,
            'CTA: agende consulta.'
        ].filter(Boolean).join('\n');
        return generateMessage({
            prompt,
            allowEmojis: payload.allowEmojis !== false,
            fallback: payload.fallback
        });
    }

    return {
        isGeminiEnabled,
        generateMessage,
        generateFileMessage
    };
}

module.exports = {
    createFunnelAiService,
    isGeminiEnabled
};
