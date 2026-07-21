/* eslint-disable no-console */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = process.cwd();
const REPORTS_DIR = path.join(ROOT, 'reports');

const SOURCE_EXT = new Set(['.js', '.jsx', '.ts', '.tsx', '.json', '.html', '.md']);
const IGNORE_DIRS = new Set(['node_modules', '.git', 'reports', 'storage', 'uploads', '.wwebjs_auth', '.wwebjs_cache']);

function walk(dir, files = []) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
        if (IGNORE_DIRS.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            walk(full, files);
        } else {
            if (SOURCE_EXT.has(path.extname(entry.name))) files.push(full);
        }
    }
    return files;
}

function scanPatterns(files, patterns) {
    const findings = [];
    for (const file of files) {
        const content = fs.readFileSync(file, 'utf8');
        patterns.forEach((pattern) => {
            const matches = content.matchAll(pattern.regex);
            for (const match of matches) {
                findings.push({
                    file: path.relative(ROOT, file),
                    pattern: pattern.name,
                    evidence: (match[0] || '').slice(0, 200)
                });
            }
        });
    }
    return findings;
}

function runNpmAudit() {
    const result = spawnSync('npm', ['audit', '--json'], { encoding: 'utf8' });
    if (result.error) return { error: result.error.message };
    try {
        return JSON.parse(result.stdout || '{}');
    } catch (e) {
        return { error: 'Falha ao parsear npm audit' };
    }
}

function summarizeAudit(auditJson) {
    const summary = { total: 0, critical: 0, high: 0, moderate: 0, low: 0 };
    if (auditJson.metadata.vulnerabilities) {
        Object.assign(summary, auditJson.metadata.vulnerabilities);
        summary.total = Object.values(auditJson.metadata.vulnerabilities).reduce((acc, v) => acc + v, 0);
    }
    return summary;
}

function buildSummary(report) {
    const lines = [];
    lines.push('# Resumo do Relatório de Segurança');
    lines.push('');
    lines.push(`Data: ${report.generatedAt}`);
    lines.push('');
    lines.push('## Prioridades');
    lines.push(`- P0 (Crítico): ${report.summary.p0}`);
    lines.push(`- P1 (Alto): ${report.summary.p1}`);
    lines.push(`- P2 (Médio/Baixo): ${report.summary.p2}`);
    lines.push('');
    lines.push('## npm audit');
    lines.push(`- Total: ${report.auditSummary.total}`);
    lines.push(`- Critical: ${report.auditSummary.critical}`);
    lines.push(`- High: ${report.auditSummary.high}`);
    lines.push(`- Moderate: ${report.auditSummary.moderate}`);
    lines.push(`- Low: ${report.auditSummary.low}`);
    lines.push('');
    lines.push('## Achados (amostras)');
    report.findings.slice(0, 50).forEach((f) => {
        lines.push(`- [${f.severity}] ${f.type}: ${f.file} -> ${f.evidence}`);
    });
    lines.push('');
    lines.push('## Recomendações');
    lines.push('- Corrigir secrets hard-coded, proteger rotas sem autenticação, reforçar isolamento multi-tenant.');
    lines.push('- Rever todos usos de child_process/eval e aplicar allowlist.');
    return lines.join('\n');
}

function classifyFinding(finding) {
    if (finding.type === 'hardcoded_secret') return 'P0';
    if (finding.type === 'unauthenticated_endpoint') return 'P1';
    if (finding.type === 'tenant_leak_risk') return 'P1';
    if (finding.type === 'dangerous_exec') return 'P1';
    return 'P2';
}

function main() {
    if (!fs.existsSync(REPORTS_DIR)) fs.mkdirSync(REPORTS_DIR, { recursive: true });
    const files = walk(ROOT);

    const patterns = [
        { name: 'hardcoded_secret', regex: /(API_KEY|SECRET|TOKEN|PASSWORD|JWT_SECRET|PRIVATE_KEY)\s*[:=]\s*['"][^'"]{6,}['"]/gi },
        { name: 'eval_usage', regex: /\beval\(/g },
        { name: 'child_process', regex: /\b(child_process|execSync|spawnSync|exec)\b/g }
    ];
    const patternFindings = scanPatterns(files, patterns);

    const endpointFindings = [];
    const tenantFindings = [];
    const serverFile = path.join(ROOT, 'server.js');
    if (fs.existsSync(serverFile)) {
        const content = fs.readFileSync(serverFile, 'utf8');
        const lines = content.split(/\r\n/);
        lines.forEach((line, idx) => {
            if (/app\.(get|post|put|patch|delete)\(/.test(line) && !/validateTenant|validateAdmin|requireChief|requireRoles/.test(line)) {
                endpointFindings.push({
                    file: 'server.js',
                    pattern: 'unauthenticated_endpoint',
                    evidence: `L${idx + 1}: ${line.trim()}`
                });
            }
            if (/clinic_id/.test(line) && /find\(|filter\(|where\(/.test(line) && !/clinic_id\s*[:=]/.test(line)) {
                tenantFindings.push({
                    file: 'server.js',
                    pattern: 'tenant_leak_risk',
                    evidence: `L${idx + 1}: ${line.trim()}`
                });
            }
        });
    }

    const auditJson = runNpmAudit();
    const auditSummary = summarizeAudit(auditJson);

    const findings = [
        ...patternFindings.map((f) => ({ ...f, type: f.pattern })),
        ...endpointFindings.map((f) => ({ ...f, type: 'unauthenticated_endpoint' })),
        ...tenantFindings.map((f) => ({ ...f, type: 'tenant_leak_risk' }))
    ];
    const withSeverity = findings.map((f) => ({
        ...f,
        severity: classifyFinding(f)
    }));

    const summary = {
        p0: withSeverity.filter((f) => f.severity === 'P0').length,
        p1: withSeverity.filter((f) => f.severity === 'P1').length,
        p2: withSeverity.filter((f) => f.severity === 'P2').length
    };

    const report = {
        generatedAt: new Date().toISOString(),
        auditSummary,
        findings: withSeverity,
        summary,
        auditRaw: auditJson.error ? { error: auditJson.error } : auditJson
    };
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const reportFile = path.join(REPORTS_DIR, `security-report-${day}.json`);
    fs.writeFileSync(reportFile, JSON.stringify(report, null, 2));
    fs.writeFileSync(path.join(ROOT, 'security-report-summary.md'), buildSummary(report));
    console.log('Relatório gerado:', reportFile);
}

main();
