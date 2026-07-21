const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const zlib = require('zlib');
const { ensureDir } = require('./config');
const { encryptFile, decryptFile, hmacFile, sha256File } = require('./crypto');
const { readJson, writeJson, updateHistory, loadRegistry, saveRegistry, appendRegistry, appendAudit } = require('./storage');

function timestampNow() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function maskMongoUri(uri) {
    const input = String(uri || '').trim();
    if (!input) return '';
    const noCred = input.replace(/:\/\/([^:@/]+):([^@/]+)@/, '://$1:***@');
    return noCred.replace(/([&]authSource=)[^&]+/i, '$1***');
}

function listClinicIds(config) {
    const db = readJson(config.dbFile, {});
    const tenants = db.tenants || {};
    const ids = Object.values(tenants)
        .map((tenant) => String(tenant.clinicId || '').trim())
        .filter(Boolean);
    return [...new Set(ids)];
}

function ensureDiskSpace(config) {
    const result = spawnSync('df', ['-Pk', config.basePath], { encoding: 'utf8' });
    if (result.status !== 0) return;
    const lines = String(result.stdout || '').trim().split('\n');
    if (lines.length < 2) return;
    const cols = lines[1].split(/\s+/);
    const usedPercent = Number(String(cols[4] || '').replace('%', '')) || 0;
    const freePercent = 100 - usedPercent;
    if (freePercent < config.minDiskFreePercent) {
        throw new Error(`Espaco em disco insuficiente. Livre: ${freePercent}% (minimo ${config.minDiskFreePercent}%)`);
    }
}

function runCommand(cmd, args, options) {
    const result = spawnSync(cmd, args, { encoding: 'utf8', ...options });
    if (result.status !== 0) {
        const stderr = String(result.stderr || '').trim();
        const stdout = String(result.stdout || '').trim();
        throw new Error(`${cmd} falhou (${result.status}). ${stderr || stdout}`);
    }
    return result;
}

function fileSizeSafe(filePath) {
    try { return fs.statSync(filePath).size; } catch (_) { return 0; }
}

function gatherFilesRecursively(root) {
    const rows = [];
    if (!fs.existsSync(root)) return rows;
    const stack = [root];
    while (stack.length) {
        const curr = stack.pop();
        const st = fs.statSync(curr);
        if (st.isDirectory()) {
            fs.readdirSync(curr).forEach((entry) => stack.push(path.join(curr, entry)));
            continue;
        }
        rows.push(curr);
    }
    return rows;
}

function exportMongo(config, workDir, logger) {
    const outPath = path.join(workDir, 'db.archive.gz');
    const useOplog = /replicaset=/i.test(config.mongoUri);
    try {
        runCommand('mongodump', [
            `--uri=${config.mongoUri}`,
            `--archive=${outPath}`,
            '--gzip',
            ...(useOplog ? ['--oplog'] : [])
        ]);
        logger.info('mongodump finalizado', { outPath });
        return { method: 'mongodump', path: outPath };
    } catch (error) {
        logger.warn('mongodump indisponivel; usando fallback local', { error: error.message });
        const fallback = readJson(config.dbFile, {});
        const raw = Buffer.from(JSON.stringify(fallback, null, 2), 'utf8');
        fs.writeFileSync(path.join(workDir, 'db-fallback.json.gz'), zlib.gzipSync(raw));
        return { method: 'json_fallback', path: path.join(workDir, 'db-fallback.json.gz') };
    }
}

function snapshotFiles(config, backupType, workDir, logger) {
    const filesRoot = path.join(workDir, 'files');
    ensureDir(filesRoot);

    const snapshotsBase = ensureDir(path.join(config.basePath, '.snapshots', backupType));
    const nextSnap = path.join(snapshotsBase, timestampNow());
    const latestLink = path.join(snapshotsBase, 'latest');
    ensureDir(nextSnap);

    config.includePaths.forEach((src) => {
        if (!fs.existsSync(src)) return;
        const name = path.basename(src);
        const target = path.join(nextSnap, name);
        const args = ['-a', '--delete', src.endsWith(path.sep) ? src : `${src}${path.sep}`, target];
        if (fs.existsSync(latestLink)) args.unshift(`--link-dest=${path.join(latestLink, name)}`);
        try {
            runCommand('rsync', args);
        } catch (error) {
            logger.warn('rsync falhou, fallback cp', { source: src, error: error.message });
            fs.cpSync(src, target, { recursive: true, force: true });
        }
    });

    if (fs.existsSync(latestLink)) {
        try { fs.rmSync(latestLink, { recursive: true, force: true }); } catch (_) {}
    }
    try {
        fs.symlinkSync(nextSnap, latestLink, 'junction');
    } catch (_) {
        try {
            runCommand('ln', ['-sfn', nextSnap, latestLink]);
        } catch (_) {}
    }

    try {
        runCommand('cp', ['-a', `${nextSnap}${path.sep}.`, filesRoot]);
    } catch (_) {
        fs.cpSync(nextSnap, filesRoot, { recursive: true, force: true });
    }
    return { snapshotPath: nextSnap, filesRoot };
}

function buildMetadata(config, backupType, workDir, dbInfo) {
    const files = gatherFilesRecursively(workDir)
        .filter((f) => !f.endsWith('metadata.json'))
        .map((filePath) => ({
            path: path.relative(workDir, filePath),
            size_bytes: fileSizeSafe(filePath),
            sha256: sha256File(filePath)
        }));

    const totalSize = files.reduce((sum, file) => sum + Number(file.size_bytes || 0), 0);
    const metadata = {
        timestamp: new Date().toISOString(),
        backup_type: backupType,
        hostname: os.hostname(),
        node_version: process.version,
        mongo_uri_masked: maskMongoUri(config.mongoUri),
        db_export_method: dbInfo.method,
        included_paths: config.includePaths,
        files,
        total_size_bytes: totalSize,
        clinica_id: 'all'
    };
    const metadataPath = path.join(workDir, 'metadata.json');
    writeJson(metadataPath, metadata);
    return { metadata, metadataPath };
}

function packWorkDir(workDir, outputArchive) {
    runCommand('tar', ['-czf', outputArchive, '-C', workDir, '.']);
    return outputArchive;
}

function writeDigestFiles(config, backupPath, backupType, metadata, checksum) {
    const dateKey = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const digestsDir = ensureDir(path.join(config.basePath, 'digests'));
    const digestFile = path.join(digestsDir, `digest-${dateKey}.json`);
    const current = readJson(digestFile, { date: dateKey, items: [] });
    current.items.push({
        created_at: new Date().toISOString(),
        backup_path: backupPath,
        backup_type: backupType,
        hmac_sha256: checksum,
        size_bytes: fileSizeSafe(backupPath),
        metadata: {
            backup_type: metadata.backup_type,
            hostname: metadata.hostname,
            total_size_bytes: metadata.total_size_bytes
        }
    });
    writeJson(digestFile, current);

    const aggregate = JSON.stringify(current.items.map((item) => ({ backup_path: item.backup_path, hmac_sha256: item.hmac_sha256, size_bytes: item.size_bytes })));
    const dailyDigest = crypto.createHmac('sha256', config.hmacKey).update(aggregate).digest('hex');
    const dailyFile = path.join(digestsDir, `daily-digest-${dateKey}.json`);
    writeJson(dailyFile, { date: dateKey, digest: dailyDigest, total_backups: current.items.length, created_at: new Date().toISOString() });
}

function registerBackupEntries(config, backupType, encPath, checksum, metadata, logger) {
    const clinicIds = listClinicIds(config);
    const fileName = path.basename(encPath);

    const globalRecord = {
        file_name: fileName,
        path: encPath,
        clinica_id: 'all',
        created_at: new Date().toISOString(),
        size_bytes: fileSizeSafe(encPath),
        status: 'active',
        deletion_at: null,
        checksum,
        notes: `type=${backupType}`
    };
    appendRegistry(config.registryPath, globalRecord);

    clinicIds.forEach((clinicId) => {
        const clinicDir = ensureDir(path.join(config.basePath, clinicId, backupType));
        const clinicPath = path.join(clinicDir, fileName);
        try {
            if (fs.existsSync(clinicPath)) fs.unlinkSync(clinicPath);
            fs.linkSync(encPath, clinicPath);
        } catch (_) {
            fs.copyFileSync(encPath, clinicPath);
        }
        appendRegistry(config.registryPath, {
            file_name: fileName,
            path: clinicPath,
            clinica_id: clinicId,
            created_at: new Date().toISOString(),
            size_bytes: fileSizeSafe(clinicPath),
            status: 'active',
            deletion_at: null,
            checksum,
            notes: `type=${backupType};source=${encPath}`
        });
    });

    appendAudit(config.auditPath, {
        action: 'backup_created',
        clinica_id: 'all',
        timestamp: new Date().toISOString(),
        details: {
            backup_path: encPath,
            backup_type: backupType,
            clinics_linked: clinicIds.length,
            checksum
        }
    });
    logger.info('Backups registrados', { global: encPath, clinics: clinicIds.length });
}

function createBackup(config, logger, options) {
    const backupType = ['daily', 'weekly', 'monthly'].includes(options.backupType) ? options.backupType : 'daily';
    const dryRun = options.dryRun === true;
    const started = Date.now();
    ensureDiskSpace(config);

    const ts = timestampNow();
    const workDir = ensureDir(path.join(config.tmpPath, `work-${ts}-${process.pid}`));

    try {
        const dbInfo = exportMongo(config, workDir, logger);
        const fileInfo = snapshotFiles(config, backupType, workDir, logger);
        const { metadata } = buildMetadata(config, backupType, workDir, dbInfo);

        const archivePath = path.join(config.tmpPath, `backup-${ts}-full.tar.gz`);
        packWorkDir(workDir, archivePath);
        const archiveSize = fileSizeSafe(archivePath);

        const outputDir = dryRun ? ensureDir(path.join(config.tmpPath, 'dry-run-output')) : ensureDir(path.join(config.basePath, backupType));
        const encPath = path.join(outputDir, `backup-${ts}.enc`);
        encryptFile(archivePath, encPath, config.encryptionKey, {
            backup_type: backupType,
            timestamp: new Date().toISOString(),
            dry_run: dryRun,
            source_archive_size: archiveSize
        });

        const digest = hmacFile(encPath, config.hmacKey);
        writeDigestFiles(config, encPath, backupType, metadata, digest);
        registerBackupEntries(config, backupType, encPath, digest, metadata, logger);

        const duration = Math.round((Date.now() - started) / 1000);
        const result = {
            id: `backup-${ts}`,
            timestamp: new Date().toISOString(),
            path: encPath,
            size: fileSizeSafe(encPath),
            db_size: fileSizeSafe(dbInfo.path),
            files_size: gatherFilesRecursively(fileInfo.filesRoot).reduce((s, file) => s + fileSizeSafe(file), 0),
            status: 'success',
            duration_seconds: duration,
            backup_type: backupType,
            dry_run: dryRun
        };
        updateHistory(config.historyPath, result);
        logger.info('Backup concluido', result);
        return result;
    } catch (error) {
        const record = {
            id: `backup-${ts}`,
            timestamp: new Date().toISOString(),
            path: '',
            size: 0,
            db_size: 0,
            files_size: 0,
            status: 'failed',
            duration_seconds: Math.round((Date.now() - started) / 1000),
            error: error.message || String(error)
        };
        updateHistory(config.historyPath, record);
        appendAudit(config.auditPath, { action: 'backup_failed', clinica_id: 'all', timestamp: new Date().toISOString(), details: { error: error.message || String(error) } });
        logger.error('Backup falhou', { error: error.message || String(error) });
        throw error;
    } finally {
        try { fs.rmSync(workDir, { recursive: true, force: true }); } catch (_) {}
    }
}

function verifyBackup(config, logger, backupPath) {
    if (!backupPath || !fs.existsSync(backupPath)) throw new Error('Arquivo de backup nao encontrado');
    const computedHmac = hmacFile(backupPath, config.hmacKey);

    const registry = loadRegistry(config.registryPath);
    const known = registry.find((item) => String(item.path || '') === String(backupPath));
    if (known && String(known.checksum || '') !== computedHmac) {
        throw new Error('HMAC divergente em relacao ao registro');
    }
    const digestDir = path.join(config.basePath, 'digests');
    if (fs.existsSync(digestDir)) {
        const digestFiles = fs.readdirSync(digestDir).filter((file) => /^digest-\d{8}\.json$/.test(file));
        const foundDigest = digestFiles.some((file) => {
            const payload = readJson(path.join(digestDir, file), { items: [] });
            return (payload.items || []).some((item) =>
                String(item.backup_path || '') === String(backupPath) &&
                String(item.hmac_sha256 || '') === String(computedHmac)
            );
        });
        if (!foundDigest) throw new Error('Digest diario nao encontrado para este backup');
    }

    const verifyDir = ensureDir(path.join(config.tmpPath, `verify-${timestampNow()}-${process.pid}`));
    const archivePath = path.join(verifyDir, 'archive.tar.gz');
    const extractDir = ensureDir(path.join(verifyDir, 'extract'));

    try {
        decryptFile(backupPath, archivePath, config.encryptionKey);
        runCommand('tar', ['-xzf', archivePath, '-C', extractDir]);
        const metadataPath = path.join(extractDir, 'metadata.json');
        if (!fs.existsSync(metadataPath)) throw new Error('metadata.json ausente');
        const metadata = readJson(metadataPath, null);
        if (!metadata || !Array.isArray(metadata.files)) throw new Error('metadata.json invalido');
        metadata.files.forEach((entry) => {
            const target = path.join(extractDir, entry.path);
            if (!fs.existsSync(target)) throw new Error(`Arquivo ausente no restore de teste: ${entry.path}`);
            const sum = sha256File(target);
            if (String(sum) !== String(entry.sha256)) throw new Error(`Checksum divergente: ${entry.path}`);
        });
        logger.info('Verificacao OK', { backupPath, computedHmac, files: metadata.files.length });
        return { ok: true, hmac: computedHmac, files: metadata.files.length };
    } finally {
        try { fs.rmSync(verifyDir, { recursive: true, force: true }); } catch (_) {}
    }
}

function restoreBackup(config, logger, options) {
    const backupPath = options.backupPath;
    if (!backupPath || !fs.existsSync(backupPath)) throw new Error('Backup invalido');
    verifyBackup(config, logger, backupPath);

    const restoreWork = ensureDir(path.join(config.tmpPath, `restore-${timestampNow()}-${process.pid}`));
    const archivePath = path.join(restoreWork, 'archive.tar.gz');
    const extractDir = ensureDir(path.join(restoreWork, 'extract'));

    decryptFile(backupPath, archivePath, config.encryptionKey);
    if (options.preview) {
        const list = runCommand('tar', ['-tzf', archivePath]);
        logger.info('Preview restore', { backupPath });
        return { preview: list.stdout };
    }

    runCommand('tar', ['-xzf', archivePath, '-C', extractDir]);
    const target = ensureDir(path.resolve(options.targetPath || path.join(config.tmpPath, 'restore-target')));
    try {
        runCommand('cp', ['-a', `${extractDir}${path.sep}.`, target]);
    } catch (_) {
        fs.cpSync(extractDir, target, { recursive: true, force: true });
    }

    if (options.restoreDb) {
        const dbArchive = path.join(target, 'db.archive.gz');
        const fallback = path.join(target, 'db-fallback.json.gz');
        if (fs.existsSync(dbArchive)) {
            runCommand('mongorestore', [
                `--uri=${config.mongoUri}`,
                '--drop',
                `--archive=${dbArchive}`,
                '--gzip'
            ]);
            logger.info('DB restaurado via mongorestore', { dbArchive });
        } else if (fs.existsSync(fallback)) {
            logger.warn('Restore DB fallback detectado (json). Importacao automatica nao aplicada.', { fallback });
        } else {
            throw new Error('Nenhum dump de banco encontrado no backup');
        }
    }

    logger.info('Restore concluido', { backupPath, target });
    return { ok: true, target };
}

function pruneBackups(config, logger) {
    const now = Date.now();
    const registry = loadRegistry(config.registryPath);
    const report = {
        started_at: new Date().toISOString(),
        moved_to_archive_pruned: [],
        deleted_permanently: [],
        pending_deletions_removed: []
    };

    const byType = { daily: config.retentionDaily, weekly: config.retentionWeekly, monthly: config.retentionMonthly };

    Object.keys(byType).forEach((type) => {
        const dir = path.join(config.basePath, type);
        if (!fs.existsSync(dir)) return;
        const files = fs.readdirSync(dir)
            .filter((item) => item.endsWith('.enc'))
            .map((item) => path.join(dir, item))
            .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);

        const keep = byType[type];
        files.slice(keep).forEach((filePath) => {
            const archiveDir = ensureDir(path.join(config.basePath, 'archive_pruned', type, timestampNow()));
            const destination = path.join(archiveDir, path.basename(filePath));
            try {
                fs.renameSync(filePath, destination);
                report.moved_to_archive_pruned.push({ from: filePath, to: destination });
                const row = registry.find((item) => String(item.path || '') === String(filePath));
                if (row) {
                    row.path = destination;
                    row.status = 'pending_deletion';
                    row.deletion_at = new Date(Date.now() + (config.archiveGraceHours * 3600000)).toISOString();
                }
            } catch (error) {
                logger.warn('Falha ao mover para archive_pruned', { filePath, error: error.message });
            }
        });
    });

    const archivePruned = path.join(config.basePath, 'archive_pruned');
    if (fs.existsSync(archivePruned)) {
        gatherFilesRecursively(archivePruned).filter((filePath) => filePath.endsWith('.enc')).forEach((filePath) => {
            const ageHours = (now - fs.statSync(filePath).mtimeMs) / 3600000;
            if (ageHours >= config.archiveGraceHours) {
                try {
                    fs.unlinkSync(filePath);
                    report.deleted_permanently.push(filePath);
                } catch (_) {}
            }
        });
    }

    registry.forEach((row) => {
        if (row.status !== 'pending_deletion' || !row.deletion_at) return;
        if (new Date(row.deletion_at).getTime() > now) return;
        try {
            if (fs.existsSync(row.path)) fs.unlinkSync(row.path);
            row.status = 'deleted';
            report.pending_deletions_removed.push(row.path);
        } catch (_) {}
    });

    saveRegistry(config.registryPath, registry);
    report.finished_at = new Date().toISOString();
    report.total_moved = report.moved_to_archive_pruned.length;
    report.total_deleted = report.deleted_permanently.length + report.pending_deletions_removed.length;
    writeJson(path.join(config.basePath, 'prune_report.json'), report);

    appendAudit(config.auditPath, { action: 'backup_prune', clinica_id: 'all', timestamp: new Date().toISOString(), details: report });
    logger.info('Prune concluido', report);
    return report;
}

function rotateKeys(config, logger, opts) {
    const oldKey = opts.oldKey;
    const newKey = opts.newKey;
    if (!oldKey || oldKey.length !== 32 || !newKey || newKey.length !== 32) throw new Error('Chaves old/new invalidas para rotacao');

    const files = gatherFilesRecursively(config.basePath).filter((filePath) => filePath.endsWith('.enc'));
    const dryRun = opts.dryRun === true;
    const changed = [];

    files.forEach((filePath) => {
        if (dryRun) {
            changed.push({ file: filePath, mode: 'dry-run' });
            return;
        }
        const tmpArchive = path.join(config.tmpPath, `rotate-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tar.gz`);
        const tmpEnc = `${tmpArchive}.enc`;
        try {
            decryptFile(filePath, tmpArchive, oldKey);
            encryptFile(tmpArchive, tmpEnc, newKey, { rotated_at: new Date().toISOString() });
            fs.renameSync(tmpEnc, filePath);
            changed.push({ file: filePath, mode: 'rotated' });
        } finally {
            try { fs.unlinkSync(tmpArchive); } catch (_) {}
            try { fs.unlinkSync(tmpEnc); } catch (_) {}
        }
    });

    appendAudit(config.auditPath, { action: 'backup_rotate_keys', clinica_id: 'all', timestamp: new Date().toISOString(), details: { total: changed.length, dry_run: dryRun } });
    logger.info('Rotacao de chaves concluida', { total: changed.length, dryRun });
    return { total: changed.length, files: changed };
}

function backupStatus(config, limit) {
    const rows = readJson(config.historyPath, []);
    return rows.slice(0, Math.max(1, Math.min(200, Number(limit || 20) || 20)));
}

function offsiteTransfer(config, logger, opts) {
    const target = String(opts.target || config.offsiteTarget || '').trim();
    if (!target) return { skipped: true, reason: 'OFFSITE_SSH_TARGET nao configurado' };
    const source = String(opts.source || '').trim();
    if (!source || !fs.existsSync(source)) throw new Error('Arquivo de origem invalido para offsite');

    runCommand('rsync', ['-av', source, target]);
    const fileName = path.basename(source);
    const remotePath = `${target.replace(/\/$/, '')}/${fileName}`;
    const localDigest = hmacFile(source, config.hmacKey);
    const remoteDigestCmd = `openssl dgst -sha256 -hmac '${config.hmacKey.toString('hex')}' '${remotePath}' | awk '{print $NF}'`;
    const check = spawnSync('ssh', [target.split(':')[0], remoteDigestCmd], { encoding: 'utf8' });
    if (check.status !== 0) throw new Error('Falha ao verificar digest no destino offsite');
    const remoteDigest = String(check.stdout || '').trim().split('\n').pop().trim();
    if (remoteDigest && remoteDigest !== localDigest) throw new Error('Digest remoto diverge do local');

    logger.info('Transfer offsite concluida', { source, target });
    return { ok: true, source, target };
}

function cleanupClinicBackups(config, logger, clinicId, performedBy, ip) {
    const registry = loadRegistry(config.registryPath);
    const rows = registry
        .filter((row) => String(row.clinica_id || '') === String(clinicId || ''))
        .filter((row) => String(row.status || 'active') !== 'deleted')
        .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));

    if (!rows.length) {
        appendAudit(config.auditPath, { action: 'clinic_delete_backups', clinica_id: clinicId, performed_by: performedBy || null, timestamp: new Date().toISOString(), ip: ip || null, details: { backups_deleted: 0 } });
        return { backups_found: 0, backups_deleted: 0, kept: null };
    }

    if (config.nodeEnv !== 'production' && !config.forceClinicBackupDeletion) {
        appendAudit(config.auditPath, { action: 'clinic_delete_backups_skip_local', clinica_id: clinicId, performed_by: performedBy || null, timestamp: new Date().toISOString(), ip: ip || null, details: { backups_found: rows.length } });
        return { backups_found: rows.length, backups_deleted: 0, kept: rows[0].file_name || null, skipped: true };
    }

    const latest = rows[0];
    let deleted = 0;
    rows.slice(1).forEach((row) => {
        try {
            const trashDir = ensureDir(path.join(config.basePath, 'trash', timestampNow()));
            const destination = path.join(trashDir, path.basename(row.path));
            if (fs.existsSync(row.path)) fs.renameSync(row.path, destination);
            row.status = 'deleted';
            row.path = destination;
            row.deletion_at = new Date().toISOString();
            deleted += 1;
        } catch (error) {
            logger.warn('Falha ao remover backup da clinica', { clinicId, path: row.path, error: error.message });
        }
    });

    const deletionAt = new Date(Date.now() + (config.pendingDeleteDays * 86400000));
    try {
        const pendingDir = ensureDir(path.join(config.basePath, 'pending_deletion', String(clinicId)));
        const nextPath = path.join(pendingDir, path.basename(latest.path));
        if (fs.existsSync(latest.path)) fs.renameSync(latest.path, nextPath);
        latest.path = nextPath;
        latest.status = 'pending_deletion';
        latest.deletion_at = deletionAt.toISOString();
    } catch (error) {
        logger.warn('Falha ao mover ultimo backup para pending_deletion', { clinicId, error: error.message });
    }

    saveRegistry(config.registryPath, registry);
    const auditRow = {
        action: 'clinic_delete_backups',
        clinica_id: clinicId,
        performed_by: performedBy || null,
        timestamp: new Date().toISOString(),
        ip: ip || null,
        details: {
            backups_deleted: deleted,
            backup_kept: latest.file_name,
            pending_deletion_at: latest.deletion_at
        }
    };
    appendAudit(config.auditPath, auditRow);
    logger.info('Cleanup de backups da clinica concluido', auditRow.details);
    return { backups_found: rows.length, backups_deleted: deleted, kept: latest.file_name, pending_deletion_at: latest.deletion_at };
}

function prunePendingDeletions(config, logger) {
    const registry = loadRegistry(config.registryPath);
    const now = Date.now();
    let removed = 0;

    registry.forEach((row) => {
        if (String(row.status || '') !== 'pending_deletion') return;
        if (!row.deletion_at || new Date(row.deletion_at).getTime() > now) return;
        try {
            if (fs.existsSync(row.path)) fs.unlinkSync(row.path);
            row.status = 'deleted';
            removed += 1;
            appendAudit(config.auditPath, { action: 'backup_pruned', clinica_id: row.clinica_id || null, timestamp: new Date().toISOString(), details: { file: row.path } });
        } catch (error) {
            appendAudit(config.auditPath, { action: 'backup_prune_failed', clinica_id: row.clinica_id || null, timestamp: new Date().toISOString(), details: { file: row.path, error: error.message } });
        }
    });

    saveRegistry(config.registryPath, registry);
    logger.info('Prune pending_deletion concluido', { removed });
    return { removed };
}

module.exports = {
    createBackup,
    verifyBackup,
    restoreBackup,
    pruneBackups,
    rotateKeys,
    backupStatus,
    offsiteTransfer,
    cleanupClinicBackups,
    prunePendingDeletions,
    timestampNow
};


