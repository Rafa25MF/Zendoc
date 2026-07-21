const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient } = require('mongodb');

describe('mongodb-memory-server', () => {
    test('starts and accepts connection', async () => {
        let mongod;
        let client;
        try {
            mongod = await MongoMemoryServer.create();
            const uri = mongod.getUri();
            client = new MongoClient(uri);
            await client.connect();
            const db = client.db('testdb');
            await db.collection('ping').insertOne({ ok: true });
            const count = await db.collection('ping').countDocuments();
            expect(count).toBe(1);
        } finally {
            if (client) await client.close();
            if (mongod) await mongod.stop();
        }
    }, 60000);
});
