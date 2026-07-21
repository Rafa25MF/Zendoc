function createStockAlertsJob(stockService) {
    return async function runStockAlerts(tenantData) {
        const req = { tenantData, clinic_id: tenantData.clinicId };
        stockService.ensureCollections(tenantData);
        const low = await stockService.runLowStockAlerts(req);
        const expiry = await stockService.runExpiryAlerts(req);
        return {
            clinic_id: tenantData.clinicId || null,
            low_stock: low,
            expiry,
            ran_at: new Date().toISOString()
        };
    };
}

module.exports = {
    createStockAlertsJob
};
