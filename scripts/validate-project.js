'use strict';

/**
 * Fast structural validation used locally and in CI.
 * It verifies the repository layout, JavaScript syntax and local asset links.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const REQUIRED_PATHS = [
    '.env.example',
    '.gitignore',
    'README.md',
    'package.json',
    'server.js',
    'frontend/marketing/pages/index.html',
    'frontend/marketing/pages/signup.html',
    'frontend/clinic-app/index.html',
    'frontend/clinic-app/login.html',
    'frontend/clinic-app/assets/js/app.js',
    'frontend/clinic-app/assets/js/modules/loader.js',
    'frontend/shared/assets/zendoc-logo.svg',
    'frontend/shared/css/tailwind.min.css'
];
const EXCLUDED_DIRECTORIES = new Set([
    '.git', '.agents', '.codex', 'node_modules', 'coverage', 'backups',
    'logs', 'uploads', 'storage', 'wa-sessions', '.wwebjs_auth', '.wwebjs_cache'
]);

const errors = [];

function absolute(relativePath) {
    return path.join(ROOT, ...relativePath.split('/'));
}

for (const requiredPath of REQUIRED_PATHS) {
    if (!fs.existsSync(absolute(requiredPath))) {
        errors.push(`Arquivo obrigatório ausente: ${requiredPath}`);
    }
}

try {
    JSON.parse(fs.readFileSync(absolute('package.json'), 'utf8'));
    JSON.parse(fs.readFileSync(absolute('package-lock.json'), 'utf8'));
} catch (error) {
    errors.push(`JSON inválido: ${error.message}`);
}

const gitignore = fs.existsSync(absolute('.gitignore'))
    ? fs.readFileSync(absolute('.gitignore'), 'utf8')
    : '';
['.env', '/database-multi*.json', '/wa-sessions/', '/uploads/', '/backups/'].forEach((entry) => {
    if (!gitignore.includes(entry)) errors.push(`.gitignore não protege: ${entry}`);
});

function walk(directory, predicate, output = []) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (entry.isDirectory() && EXCLUDED_DIRECTORIES.has(entry.name)) continue;
        const filePath = path.join(directory, entry.name);
        if (entry.isDirectory()) walk(filePath, predicate, output);
        else if (entry.isFile() && predicate(filePath)) output.push(filePath);
    }
    return output;
}

const textExtensions = new Set([
    '.css', '.html', '.js', '.json', '.jsx', '.md', '.mjs', '.sql', '.svg',
    '.txt', '.yml', '.yaml'
]);
const textFiles = walk(ROOT, (filePath) => textExtensions.has(path.extname(filePath).toLowerCase()));
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });
for (const filePath of textFiles) {
    try {
        utf8Decoder.decode(fs.readFileSync(filePath));
    } catch (_) {
        errors.push(`Arquivo não está em UTF-8 válido: ${path.relative(ROOT, filePath)}`);
    }
}

const jsFiles = walk(ROOT, (filePath) => filePath.endsWith('.js'));
for (const filePath of jsFiles) {
    const result = spawnSync(process.execPath, ['--check', filePath], {
        cwd: ROOT,
        encoding: 'utf8'
    });
    if (result.status !== 0) {
        errors.push(`Sintaxe inválida em ${path.relative(ROOT, filePath)}: ${(result.stderr || '').trim()}`);
    }
}

const ASSET_PREFIXES = new Map([
    ['/assets/shared/', absolute('frontend/shared/')],
    ['/assets/marketing/', absolute('frontend/marketing/assets/')],
    ['/assets/clinic/', absolute('frontend/clinic-app/assets/')]
]);
const htmlFiles = walk(absolute('frontend'), (filePath) => filePath.endsWith('.html'));
const assetPattern = /(?:src|href)=["'](\/assets\/[^"'?#]+)[^"']*["']/g;

for (const htmlFile of htmlFiles) {
    const html = fs.readFileSync(htmlFile, 'utf8');
    let match;
    while ((match = assetPattern.exec(html)) !== null) {
        const assetUrl = match[1];
        const mapping = Array.from(ASSET_PREFIXES.entries()).find(([prefix]) => assetUrl.startsWith(prefix));
        if (!mapping) continue;
        const [prefix, directory] = mapping;
        const assetPath = path.join(directory, ...assetUrl.slice(prefix.length).split('/'));
        if (!fs.existsSync(assetPath)) {
            errors.push(`Asset ausente em ${path.relative(ROOT, htmlFile)}: ${assetUrl}`);
        }
    }
}

// Documentação também faz parte do produto: links locais quebrados devem falhar
// antes do commit, não depois que o README estiver público.
const markdownFiles = textFiles.filter((filePath) => path.extname(filePath).toLowerCase() === '.md');
const markdownLinkPattern = /\[[^\]]*\]\(([^)]+)\)/g;
for (const markdownFile of markdownFiles) {
    const markdown = fs.readFileSync(markdownFile, 'utf8');
    let match;
    while ((match = markdownLinkPattern.exec(markdown)) !== null) {
        let target = String(match[1] || '').trim().replace(/^<|>$/g, '');
        target = target.split(/\s+["']/)[0];
        if (!target || /^(?:https?:|mailto:|data:|#)/i.test(target)) continue;
        const localTarget = target.split(/[?#]/)[0];
        if (!localTarget) continue;
        let decodedTarget = localTarget;
        try { decodedTarget = decodeURIComponent(localTarget); } catch (_) {}
        const targetPath = path.resolve(path.dirname(markdownFile), decodedTarget);
        if (!fs.existsSync(targetPath)) {
            errors.push(`Link local ausente em ${path.relative(ROOT, markdownFile)}: ${target}`);
        }
    }
}

const secretScan = spawnSync(process.execPath, [absolute('scripts/check-secrets.js')], {
    cwd: ROOT,
    encoding: 'utf8'
});
if (secretScan.status !== 0) {
    errors.push((secretScan.stderr || secretScan.stdout || 'A varredura de segredos falhou.').trim());
}

if (errors.length) {
    console.error('[validate] Falhas encontradas:');
    errors.forEach((error) => console.error(`- ${error}`));
    process.exit(1);
}

console.log(`[validate] Estrutura válida: ${textFiles.length} arquivos UTF-8, ${jsFiles.length} JavaScript, ${htmlFiles.length} páginas e ${markdownFiles.length} documentos conferidos.`);
