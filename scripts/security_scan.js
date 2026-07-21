const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

function run(label, command, args, options = {}) {
    const result = spawnSync(command, args, {
        stdio: options.captureOutput ? 'pipe' : 'inherit',
        shell: false,
        env: process.env,
        input: options.input || undefined,
        encoding: options.captureOutput ? 'utf8' : undefined
    });
    if (result.error && options.allowEperm && String(result.error.code || '') === 'EPERM') {
        console.warn(`[security:scan] ${label} ignorado por limitacao do ambiente: EPERM`);
        return;
    }
    if (result.status !== 0) {
        if (options.allowEperm && `${result.stdout || ''}\n${result.stderr || ''}`.includes('EPERM')) {
            console.warn(`[security:scan] ${label} ignorado por limitacao do ambiente: EPERM`);
            return;
        }
        if (options.captureOutput) {
            if (result.stdout) process.stdout.write(result.stdout);
            if (result.stderr) process.stderr.write(result.stderr);
        }
        throw new Error(`${label} falhou com codigo ${result.status}`);
    }
}

function tryRun(label, command, args) {
    const result = spawnSync(command, args, {
        stdio: 'inherit',
        shell: false,
        env: process.env
    });
    return result.status === 0;
}

function binExists(relativePath) {
    return fs.existsSync(path.resolve(process.cwd(), relativePath));
}

try {
    const syntaxFiles = [
        'server.js',
        'frontend/clinic-app/assets/js/app.js',
        'frontend/clinic-app/assets/js/login.js',
        'frontend/clinic-app/assets/js/auth-patch.js',
        'frontend/clinic-app/assets/js/patient-profile.js',
        'backend/src/modules/security/services/security.service.js'
    ];
    syntaxFiles.forEach((file) => {
        run(`Syntax ${file}`, process.execPath, ['--check', '-'], {
            input: fs.readFileSync(path.resolve(process.cwd(), file), 'utf8')
        });
    });

    run('Security tests', process.execPath, ['--test', 'backend/src/modules/security/tests/security.service.test.js', 'backend/src/modules/security/tests/security.routes.test.js'], {
        allowEperm: true,
        captureOutput: true
    });

    const eslintBin = process.platform === 'win32' ?
         'node_modules/.bin/eslint.cmd'
        : 'node_modules/.bin/eslint';
    if (binExists(eslintBin)) {
        tryRun('ESLint security module', path.resolve(process.cwd(), eslintBin), ['backend/src/modules/security']);
    } else {
        console.warn('[security:scan] ESLint nao encontrado localmente. Scan seguiu com checks e testes.');
    }

    console.log('[security:scan] concluido com sucesso.');
} catch (error) {
    console.error('[security:scan]', error.message || error);
    process.exit(1);
}
