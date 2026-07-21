require('dotenv').config();

async function scanFilePlaceholder(filePath) {
    return { clean: true, engine: 'placeholder', filePath };
}

async function run() {
    const filePath = process.argv[2];
    if (!filePath) {
        console.error('Uso: node workers/scan_worker.js <arquivo>');
        process.exit(1);
    }
    const result = await scanFilePlaceholder(filePath);
    console.log(JSON.stringify(result));
}

if (require.main === module) {
    run().catch((err) => {
        console.error('Erro no scan worker:', err.message);
        process.exit(1);
    });
}

module.exports = {
    scanFilePlaceholder
};
