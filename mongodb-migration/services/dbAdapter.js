'use strict';
const mongoose = require('mongoose');

const COLLECTION = 'multi_tenant_db';
let _dbFile = null;

async function initDbAdapter({ dbFile }) {
    _dbFile = dbFile || _dbFile;
    return true;
}

async function loadSnapshot() {
    if (mongoose.connection.readyState !== 1) return null;
    const col = mongoose.connection.db.collection(COLLECTION);
    const doc = await col.findOne({ _id: 'primary' });
    return doc?.data || null;
}

async function writeSnapshot(data) {
    if (mongoose.connection.readyState !== 1) return;
    const col = mongoose.connection.db.collection(COLLECTION);
    await col.updateOne(
        { _id: 'primary' },
        { $set: { data, updatedAt: new Date().toISOString(), dbFile: _dbFile || null } },
        { upsert: true }
    );
}

module.exports = {
    initDbAdapter,
    loadSnapshot,
    writeSnapshot
};
