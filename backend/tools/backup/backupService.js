#!/usr/bin/env node
const { spawn } = require('child_process');
const path = require('path');

const scriptDir = __dirname;
const log = (...args) => console.log(new Date().toISOString(), '[backupService]', ...args);

let lastRun = { daily: '', weekly: '', monthly: '' };

function runScript(type) {
    return new Promise((resolve, reject) => {
        const script = path.join(scriptDir, 'backup.sh');
        const child = spawn('bash', [script, type], { stdio: 'inherit', env: process.env });
        child.on('exit', (code) => {
            if (code === 0) resolve();
            else reject(new Error(`backup.sh ${type} falhou com code ${code}`));
        });
    });
}

async function tick() {
    const now = new Date();
    const hh = now.getHours();
    const mm = now.getMinutes();
    const dateKey = now.toISOString().slice(0, 10);

    if (hh === 2 && mm === 0 && lastRun.daily !== dateKey) {
        lastRun.daily = dateKey;
        log('Executando backup diario');
        await runScript('daily');
    }

    if (now.getDay() === 0 && hh === 3 && mm === 0 && lastRun.weekly !== dateKey) {
        lastRun.weekly = dateKey;
        log('Executando backup semanal');
        await runScript('weekly');
    }

    if (now.getDate() === 1 && hh === 4 && mm === 0 && lastRun.monthly !== dateKey) {
        lastRun.monthly = dateKey;
        log('Executando backup mensal');
        await runScript('monthly');
    }

    if (hh === 3 && mm === 30) {
        const prunePending = spawn('bash', [path.join(scriptDir, 'prune_pending_deletions.sh')], { stdio: 'inherit', env: process.env });
        prunePending.on('exit', () => {});
    }
}

log('Servico de backup iniciado');
setInterval(() => {
    tick().catch((error) => log('Erro no scheduler', error.message));
}, 60 * 1000);


