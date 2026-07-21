const EMBEDDING_DIM = 128;

function tokenize(text) {
    return String(text || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 5000);
}

function hashToken(token) {
    let h = 2166136261;
    for (let i = 0; i < token.length; i += 1) {
        h ^= token.charCodeAt(i);
        h += (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24);
    }
    return Math.abs(h >>> 0);
}

function vectorizeText(text) {
    const vec = new Array(EMBEDDING_DIM).fill(0);
    const tokens = tokenize(text);
    if (!tokens.length) return vec;
    for (const token of tokens) {
        const idx = hashToken(token) % EMBEDDING_DIM;
        vec[idx] += 1;
    }
    const norm = Math.sqrt(vec.reduce((acc, v) => acc + (v * v), 0)) || 1;
    return vec.map(v => v / norm);
}

function cosineSimilarity(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return 0;
    let score = 0;
    for (let i = 0; i < a.length; i += 1) score += (Number(a[i]) || 0) * (Number(b[i]) || 0);
    return score;
}

module.exports = {
    EMBEDDING_DIM,
    vectorizeText,
    cosineSimilarity,
    tokenize
};
