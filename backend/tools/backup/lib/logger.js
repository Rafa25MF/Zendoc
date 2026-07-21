const fs = require('fs');
const path = require('path');

function toLine(level, message, payload) {
    const base = `${new Date().toISOString()} [${level}] ${message}`;
    if (!payload) return base;
    try {
        return `${base} ${JSON.stringify(payload)}`;
    } catch (_) {
        return `${base} ${String(payload)}`;
    }
}

function createLogger(logPath, verbose) {
    const resolvedPath = String(logPath || '').trim() || path.join(process.cwd(), 'zendoc_backup.log');

    function write(level, message, payload) {
        const line = toLine(level, message, payload);
        try {
            fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
            fs.appendFileSync(resolvedPath, `${line}\n`);
        } catch (_) {}
        if (verbose || level === 'ERROR') {
            if (level === 'ERROR') console.error(line);
            else console.log(line);
        }
    }

    return {
        info(message, payload) { write('INFO', message, payload); },
        warn(message, payload) { write('WARN', message, payload); },
        error(message, payload) { write('ERROR', message, payload); }
    };
}

module.exports = { createLogger };


