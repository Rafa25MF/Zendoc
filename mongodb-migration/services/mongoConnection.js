'use strict';
const mongoose = require('mongoose');

async function connectMongo(uri) {
    if (!uri) throw new Error('MONGODB_URI nao informada');
    if (mongoose.connection.readyState === 1) return;
    await mongoose.connect(uri);
}

function isConnected() {
    return mongoose.connection.readyState === 1;
}

async function mongoHealthCheck() {
    return {
        connected: isConnected(),
        readyState: mongoose.connection.readyState,
        name: mongoose.connection.name || null
    };
}

module.exports = {
    connectMongo,
    mongoHealthCheck,
    isConnected
};
