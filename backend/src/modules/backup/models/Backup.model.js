let BackupModel = null;
let BackupSchema = null;

try {
    const mongoose = require('mongoose');
    const { Schema } = mongoose;
    BackupSchema = new Schema({
        file_name: { type: String, required: true, trim: true },
        path: { type: String, required: true, trim: true },
        clinica_id: { type: Schema.Types.Mixed, index: true, required: true },
        created_at: { type: Date, default: Date.now },
        size_bytes: { type: Number, default: 0 },
        status: { type: String, enum: ['active', 'pending_deletion', 'deleted'], default: 'active' },
        deletion_at: { type: Date, default: null },
        checksum: { type: String, default: '' },
        notes: { type: String, default: '' }
    }, { collection: 'backups', versionKey: false });
    BackupModel = mongoose.models.Backup || mongoose.model('Backup', BackupSchema);
} catch (_) {}

function createBackupRecord(payload) {
    return {
        file_name: payload.file_name,
        path: payload.path,
        clinica_id: payload.clinica_id,
        created_at: payload.created_at || new Date().toISOString(),
        size_bytes: Number(payload.size_bytes || 0),
        status: payload.status || 'active',
        deletion_at: payload.deletion_at || null,
        checksum: payload.checksum || '',
        notes: payload.notes || ''
    };
}

module.exports = {
    BackupModel,
    BackupSchema,
    createBackupRecord
};


