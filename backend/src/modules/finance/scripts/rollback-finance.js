require('dotenv').config();

const mongoose = require('mongoose');

async function main() {
    const uri = process.env.MONGODB_URI;
    if (!uri) {
        throw new Error('MONGODB_URI obrigatorio para rollback:finance');
    }

    await mongoose.connect(uri);
    const collections = ['contas_receber', 'parcelas', 'pagamentos', 'despesas', 'finance_logs'];
    for (const name of collections) {
        const exists = await mongoose.connection.db.listCollections({ name }).hasNext();
        if (exists) {
            await mongoose.connection.db.dropCollection(name);
            console.log(`[rollback:finance] ${name} removida`);
        }
    }
    await mongoose.disconnect();
}

main().catch((error) => {
    console.error('[rollback:finance]', error.message);
    process.exitCode = 1;
});
