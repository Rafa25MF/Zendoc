'use strict';

/**
 * Lightweight repository secret scanner.
 *
 * It intentionally scans publishable source files only. Runtime directories and
 * the local .env are excluded because they are blocked by .gitignore and may
 * legitimately contain private clinic data.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const EXCLUDED_DIRECTORIES = new Set([
    '.git', '.agents', '.codex', '.idea', '.vscode',
    'node_modules', 'coverage', 'dist', 'build',
    'backups', 'logs', 'uploads', 'storage', 'wa-sessions',
    '.wwebjs_auth', '.wwebjs_cache'
]);
const EXCLUDED_FILES = new Set([
    '.env',
    'database.json',
    'database-multi.json',
    'database-multi.before-auth-fix-20260720.json',
    'Custos.xlsx'
]);
const BINARY_EXTENSIONS = new Set([
    '.avif', '.bmp', '.gif', '.ico', '.jpeg', '.jpg', '.mp4', '.pdf',
    '.png', '.webp', '.woff', '.woff2', '.xlsx', '.zip', '.gz'
]);
const MAX_FILE_SIZE = 5 * 1024 * 1024;

const PATTERNS = [
    ['Google API key', /AIza[0-9A-Za-z_-]{30,}/g],
    ['OpenAI API key', /\bsk-(?:proj-)?[0-9A-Za-z_-]{20,}/g],
    ['AbacatePay API key', /\babc_(?:dev|prod)_[0-9A-Za-z_-]{12,}/g],
    ['GitHub token', /\bgh[oprsu]_[0-9A-Za-z]{30,}/g],
    ['AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
    ['MongoDB credentials', /mongodb(?:\+srv)?:\/\/[^\s:"']+:[^\s@"']+@/gi],
    ['Private key', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g]
];
const ENV_SECRET_FALLBACK = /process\.env\.([A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PRIVATE_KEY|ACCESS_KEY)[A-Z0-9_]*)\s*\|\|\s*["'`]([^"'`]+)["'`]/g;

function walk(directory, output = []) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (entry.isDirectory() && EXCLUDED_DIRECTORIES.has(entry.name)) continue;
        const absolutePath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            walk(absolutePath, output);
            continue;
        }
        if (!entry.isFile() || EXCLUDED_FILES.has(entry.name)) continue;
        if (BINARY_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
        const stats = fs.statSync(absolutePath);
        if (stats.size > MAX_FILE_SIZE) continue;
        output.push(absolutePath);
    }
    return output;
}

const findings = [];
for (const filePath of walk(ROOT)) {
    const relativePath = path.relative(ROOT, filePath).replace(/\\/g, '/');
    const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
    lines.forEach((line, index) => {
        PATTERNS.forEach(([label, pattern]) => {
            pattern.lastIndex = 0;
            if (pattern.test(line)) {
                findings.push(`${relativePath}:${index + 1} [${label}]`);
            }
        });
        ENV_SECRET_FALLBACK.lastIndex = 0;
        if (ENV_SECRET_FALLBACK.test(line)) {
            findings.push(`${relativePath}:${index + 1} [Hardcoded secret fallback]`);
        }
    });
}

if (findings.length) {
    console.error('[secrets] Possíveis credenciais encontradas:');
    findings.forEach((finding) => console.error(`- ${finding}`));
    process.exit(1);
}

console.log('[secrets] Nenhuma credencial conhecida encontrada nos arquivos publicáveis.');
