const fs = require('fs');
const path = require('path');

const DB_PATH = path.join(process.cwd(), 'database-multi.json');

function main() {
    const raw = fs.readFileSync(DB_PATH, 'utf8');
    const db = JSON.parse(raw);
    const tenants = Object.values(db.tenants || {});

    tenants.forEach((tenant) => {
        if (!Array.isArray(tenant.professionals) || tenant.professionals.length === 0) {
            tenant.professionals = [
                {
                    id: 'prof-seed-1',
                    clinica_id: tenant.clinicId || null,
                    name: 'Dra. Ana Souza',
                    cro: 'SP-12345',
                    specialties: ['Ortodontia'],
                    phone: '11911112222',
                    email: 'ana.souza@example.com',
                    commission_percent: 35,
                    active: true,
                    created_at: new Date().toISOString(),
                    updated_at: new Date().toISOString(),
                    deleted_at: null
                }
            ];
        }

        if (!Array.isArray(tenant.materials) || tenant.materials.length === 0) {
            tenant.materials = [
                {
                    id: 'mat-seed-1',
                    clinica_id: tenant.clinicId || null,
                    sku: 'RES-A2',
                    name: 'Resina composta A2',
                    category: 'restauracao',
                    unit: 'seringa',
                    quantity: 8,
                    min_quantity: 5,
                    cost_unit: 48,
                    provider: 'Dental Supply',
                    last_purchase_date: new Date().toISOString().slice(0, 10),
                    notes: '',
                    created_at: new Date().toISOString(),
                    updated_at: new Date().toISOString(),
                    deleted_at: null
                }
            ];
            tenant.materialMovements = tenant.materialMovements || [];
        }

        if (!Array.isArray(tenant.toothHistory)) tenant.toothHistory = [];
    });

    fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2), 'utf8');
    console.log('[seed] finance-and-clinic aplicado com sucesso');
}

main();

